import { afterEach, expect, it, vi } from 'vitest'
import { appendFileSync, chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { execFileSync } from 'child_process'
import { manifestDigest, sameGeneration, sealTreeRecord, sweepWorkerTrees, treeGeneration, type TreeRecord } from './sweep'
import { Reclaimer, type ReclaimLane, type ReclaimPorts } from './reclaim'
import { restoreReclaimedTree } from './restore-tree'
import { assertTreeRestored, ReclaimedTreeError, reclaimedMarkerFor, RECLAIMED_SUFFIX } from './reclaimed'
import { reclaimCwds } from './reclaim-cwds'
import { gitEnv } from './git-env'
import { gitRun } from './host'

const roots: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }) })

async function fixture(opts: { deps?: boolean; age?: number } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-717-fixture-'))); roots.push(root)
  const main = join(root, 'repo'), base = join(root, 'app'), tree = join(base, 'worker-trees', 'project', 'finished-717')
  mkdirSync(main); mkdirSync(join(base, 'worker-trees', 'project'), { recursive: true })
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git(main, 'init', '-b', 'main'); git(main, 'config', 'user.name', 'Fixture'); git(main, 'config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(main, 'file'), 'base'); writeFileSync(join(main, '.gitignore'), 'node_modules/\n'); writeFileSync(join(main, 'package-lock.json'), '{}')
  git(main, 'add', '.'); git(main, 'commit', '-m', 'base')
  git(main, 'worktree', 'add', '-b', 'hw/717', tree)
  const head = git(tree, 'rev-parse', 'HEAD')
  let record: TreeRecord = { tree, main, branch: 'hw/717', baseBranch: 'main', baseSha: head, createdAt: Date.now() + (opts.age ?? 5_000), gen: treeGeneration(tree, 'hw/717')! }
  if (opts.deps) {
    for (const dir of [main, tree]) { mkdirSync(join(dir, 'node_modules', 'dep'), { recursive: true }); writeFileSync(join(dir, 'node_modules', 'dep', 'index.js'), 'module.exports = 1'); utimesSync(join(dir, 'node_modules', 'dep', 'index.js'), 1_000_000, 1_000_000) }
    record = { ...record, owned: ['node_modules'], ownedDigest: { node_modules: (await manifestDigest(join(tree, 'node_modules')))! } }
  }
  sealTreeRecord(base, record)
  const lane: ReclaimLane = { id: '717', owner: 'fixture', state: 'shipped', proof: head }
  const ports: ReclaimPorts = { base, now: () => Date.now() + 3_600_000, paneCwds: () => [], lane: () => lane, openFiles: async () => false, freeBytes: async () => 1e12 }
  const reflog = join(main, '.git', 'logs', 'refs', 'heads', 'hw', '717')
  return { root, main, base, tree, head, git, record, ports, reflog, reclaimer: new Reclaimer(ports) }
}
/** What `git gc` (reflog expire) does: the same lines in a new file (a new inode). */
const rewrite = (path: string, text = readFileSync(path, 'utf8')) => { writeFileSync(path + '.new', text); renameSync(path + '.new', path) }
async function reclaim(f: Awaited<ReturnType<typeof fixture>>) {
  const preview = await f.reclaimer.preview(f.tree)
  expect(preview.eligible, preview.reason).toBe(true)
  const result = await f.reclaimer.execute(f.tree, preview.token!)
  expect(result.ok, result.reason).toBe(true)
  return result
}
const restore = (f: Awaited<ReturnType<typeof fixture>>) => restoreReclaimedTree({ base: f.base, git: gitRun, tree: f.tree, freeBytes: async () => 1e12 })

const later = { now: () => Date.now() + 3_600_000 }
/** Both users of the generation check: the reclaim preview and the human's Trash sweep. */
async function verdicts(f: Awaited<ReturnType<typeof fixture>>) {
  const preview = await f.reclaimer.preview(f.tree)
  const row = (await sweepWorkerTrees({ base: f.base, git: gitRun, ...later, paneCwds: () => [] })).rows[0]
  return { reclaim: preview.eligible, reason: preview.reason, trash: row.action, trashReason: row.reason }
}

it('717a: a changed device number (a restart) is the same tree', async () => {
  const f = await fixture()
  sealTreeRecord(f.base, { ...f.record, gen: { ...f.record.gen!, dev: f.record.gen!.dev + 1 } })
  expect(await f.reclaimer.list()).toMatchObject([{ eligible: true }])
  expect(await verdicts(f)).toMatchObject({ reclaim: true, trash: 'eligible' })
})

it('717a: a reflog git rewrote (gc), whose creation predates the record, is the same branch', async () => {
  const f = await fixture()
  rewrite(f.reflog)
  expect(treeGeneration(f.tree, 'hw/717')!.logIno).not.toBe(f.record.gen!.logIno)
  expect(await verdicts(f)).toMatchObject({ reclaim: true, trash: 'eligible' })
})

const recreateBranch = (f: Awaited<ReturnType<typeof fixture>>) => {
  f.git(f.tree, 'checkout', '--detach'); f.git(f.main, 'branch', '-D', 'hw/717'); f.git(f.main, 'branch', 'hw/717', f.head); f.git(f.tree, 'checkout', 'hw/717')
}
const expectRecreatedKept = async (f: Awaited<ReturnType<typeof fixture>>) => {
  const v = await verdicts(f)
  expect(v).toMatchObject({ reclaim: false, trash: 'keep' }); expect(v.reason).toContain('generation changed'); expect(v.trashReason).toContain('recreated')
}

it('717a: a branch really deleted and created again right after the record is kept', async () => {
  const f = await fixture({ age: 0 })
  recreateBranch(f)
  // Whether the new reflog gets a new inode is up to the filesystem (ext4 hands the freed one straight back); only
  // the verdict matters.
  await expectRecreatedKept(f)
})

it('717a: a recreated branch whose reflog got the very same inode back (ext4) is kept, on every filesystem', async () => {
  const f = await fixture({ age: 0 })
  recreateBranch(f)
  // What ext4 does on its own: the record's reflog inode is the one the recreated branch has now.
  sealTreeRecord(f.base, { ...f.record, gen: { ...f.record.gen!, logIno: treeGeneration(f.tree, 'hw/717')!.logIno } })
  await expectRecreatedKept(f)
})

it('717a: an old record (no reflog birth time) is kept when its branch was recreated on the same inode', async () => {
  const f = await fixture({ age: 0 })
  recreateBranch(f)
  const { logBirth: _dropped, ...old } = { ...f.record.gen!, logIno: treeGeneration(f.tree, 'hw/717')!.logIno }
  sealTreeRecord(f.base, { ...f.record, gen: old })
  await expectRecreatedKept(f)
})

it('717a: an old record (no reflog birth time) of an untouched branch passes only on its creation line', async () => {
  const f = await fixture()
  const { logBirth: _dropped, ...old } = f.record.gen!
  sealTreeRecord(f.base, { ...f.record, gen: old })
  expect(await verdicts(f)).toMatchObject({ reclaim: true, trash: 'eligible' })
  // Sealed in the second the branch was created: the creation line is no evidence, so it is kept.
  const created = Number(/> (\d+) [+-]\d{4}\t/.exec(readFileSync(f.reflog, 'utf8'))![1])
  sealTreeRecord(f.base, { ...f.record, createdAt: created * 1000 + 500, gen: old })
  expect(await verdicts(f)).toMatchObject({ reclaim: false, trash: 'keep' })
})

it('717a: an untouched branch sealed in the second it was created is the same branch', async () => {
  const f = await fixture()
  const created = Number(/> (\d+) [+-]\d{4}\t/.exec(readFileSync(f.reflog, 'utf8'))![1])
  sealTreeRecord(f.base, { ...f.record, createdAt: created * 1000 + 500 })
  expect(await verdicts(f)).toMatchObject({ reclaim: true, trash: 'eligible' })
})

it('717a: an unknown reflog birth time (0) is no proof', async () => {
  const f = await fixture()
  const gen = { ...f.record.gen!, logBirth: 0 }
  const rec = { ...f.record, createdAt: Number(/> (\d+) [+-]\d{4}\t/.exec(readFileSync(f.reflog, 'utf8'))![1]) * 1000 + 500, gen }
  expect(sameGeneration(rec, gen)).toBe(false)
  expect(sameGeneration({ ...rec, createdAt: f.record.createdAt }, gen)).toBe(true)
})

it.each(['creation expired', 'emptied', 'unreadable line', 'created after the record', 'created in the record second', 'two creations', 'creation not at the base', 'creation not first'])('717a: keeps a tree whose rewritten reflog has: %s', async kind => {
  const f = await fixture()
  const original = readFileSync(f.reflog, 'utf8').split('\n')[0]
  const at = (ms: number, to = f.head) => `${'0'.repeat(40)} ${to} F <f@x> ${Math.floor(ms / 1000)} +0000\tbranch: Created from HEAD`
  const ordinary = `${f.head} ${f.head} F <f@x> ${Math.floor(f.record.createdAt / 1000) + 5} +0000\tcommit: later`
  const text: Record<string, string[]> = {
    'creation expired': [ordinary], emptied: [], 'unreadable line': [original, 'garbage'],
    'created after the record': [at(f.record.createdAt + 5_000)], 'created in the record second': [at(f.record.createdAt)],
    'two creations': [original, at(f.record.createdAt - 30_000)], 'creation not at the base': [at(f.record.createdAt - 30_000, 'a'.repeat(40))],
    'creation not first': [ordinary, original],
  }
  rewrite(f.reflog, text[kind].map(l => l + '\n').join(''))
  const preview = await f.reclaimer.preview(f.tree)
  expect(preview.eligible).toBe(false); expect(preview.reason).toContain('generation changed')
  const row = (await sweepWorkerTrees({ base: f.base, git: gitRun, ...later, paneCwds: () => [] })).rows[0]
  expect(row.action).toBe('keep')
})

it('717a: another tree folder (inode) is still refused', async () => {
  const f = await fixture()
  sealTreeRecord(f.base, { ...f.record, gen: { ...f.record.gen!, ino: f.record.gen!.ino + 1 } })
  expect((await f.reclaimer.preview(f.tree)).reason).toContain('generation changed')
})

it('717d: a record whose folder is gone is not a candidate', async () => {
  const f = await fixture()
  f.git(f.main, 'worktree', 'remove', f.tree)
  expect(await f.reclaimer.list()).toEqual([])
})

it('717b: only an awake pane, or an archived pane with an open lane, holds its folder', () => {
  const leaf = (id: string, cwd: string | undefined, archived: boolean) => ({ id, cwd, archived })
  const tabs = [
    { cwd: '/tab-asleep', leaves: [leaf('a', '/asleep', true)] },
    { cwd: '/tab-awake', leaves: [leaf('b', '/awake', false), leaf('c', '/busy-owner', true), leaf('d', undefined, true)] },
    { cwd: '/tab-inherit', leaves: [leaf('e', undefined, false)] },
  ]
  expect(reclaimCwds(tabs, new Set(['c'])).sort()).toEqual(['/awake', '/busy-owner', '/tab-awake', '/tab-inherit'])
})

it.each(['untouched', 'executable bit', 'same-size bytes, same mtime'])('717e: node_modules (%s) is always archived and comes back as it was', async kind => {
  const f = await fixture({ deps: true })
  const dep = join(f.tree, 'node_modules', 'dep', 'index.js')
  if (kind === 'executable bit') chmodSync(dep, 0o755)
  if (kind === 'same-size bytes, same mtime') { const at = lstatSync(dep); writeFileSync(dep, 'module.exports = 2'); utimesSync(dep, 1_000_000, 1_000_000); expect(lstatSync(dep).mtimeMs).toBe(at.mtimeMs) }
  const mode = lstatSync(dep).mode, text = readFileSync(dep, 'utf8')
  const result = await reclaim(f)
  expect(execFileSync('tar', ['-tzf', join(result.rescue!, 'tree.tgz')], { encoding: 'utf8', env: gitEnv() })).toContain('node_modules/dep/index.js')
  const back = await restore(f)
  expect(back.ok, back.reason).toBe(true)
  expect(lstatSync(dep).mode).toBe(mode); expect(readFileSync(dep, 'utf8')).toBe(text)
}, 30_000)

it('717 restore: the linked worktree returns with its branch, index and files, and can be reclaimed again', async () => {
  const f = await fixture()
  writeFileSync(join(f.tree, 'file'), 'staged'); f.git(f.tree, 'add', 'file'); writeFileSync(join(f.tree, 'file'), 'unstaged')
  const status = f.git(f.tree, 'status', '--porcelain')
  await reclaim(f)
  expect(() => assertTreeRestored(f.tree)).toThrow(ReclaimedTreeError)
  expect(() => assertTreeRestored(join(f.tree, 'sub'))).toThrow(/rescue/)
  f.git(f.main, 'reflog', 'expire', '--expire=now', '--all'); f.git(f.main, 'gc', '--prune=now')
  const back = await restore(f)
  expect(back.ok, back.reason).toBe(true)
  expect(() => assertTreeRestored(f.tree)).not.toThrow()
  expect(existsSync(f.tree + RECLAIMED_SUFFIX)).toBe(false)
  expect(f.git(f.tree, 'status', '--porcelain')).toBe(status)
  expect(f.git(f.tree, 'show', ':file')).toBe('staged')
  expect(f.git(f.tree, 'symbolic-ref', '--short', 'HEAD')).toBe('hw/717')
  expect(f.git(f.main, 'worktree', 'list')).toContain(f.tree)
  const again = await f.reclaimer.preview(f.tree)
  expect(again.eligible, again.reason).toBe(true)
}, 30_000)

it.each(['corrupt archive', 'branch checked out elsewhere', 'forged marker', 'low disk'])('717 restore: %s fails closed and names the rescue', async kind => {
  const f = await fixture()
  const result = await reclaim(f)
  if (kind === 'corrupt archive') appendFileSync(join(result.rescue!, 'tree.tgz'), 'x')
  if (kind === 'branch checked out elsewhere') f.git(f.main, 'worktree', 'add', join(f.root, 'elsewhere'), 'hw/717')
  if (kind === 'forged marker') {
    const m = JSON.parse(readFileSync(f.tree + RECLAIMED_SUFFIX, 'utf8')), fake = join(f.root, 'fake'); mkdirSync(fake)
    for (const n of ['manifest.json', 'tree.tgz', 'admin.tgz', 'history.bundle']) copyFileSync(join(result.rescue!, n), join(fake, n))
    writeFileSync(f.tree + RECLAIMED_SUFFIX, JSON.stringify({ ...m, rescue: fake }))
  }
  const back = await restoreReclaimedTree({ base: f.base, git: gitRun, tree: f.tree, freeBytes: async () => kind === 'low disk' ? 1 : 1e12 })
  expect(back.ok).toBe(false); expect(existsSync(f.tree)).toBe(false)
  expect(back.reason).toContain(reclaimedMarkerFor(f.tree)!.rescue)
  expect(() => assertTreeRestored(f.tree)).toThrow(ReclaimedTreeError)
}, 30_000)

it('717: a present marker blocks: recreated empty folder, subfolder, link into it, unreadable marker', async () => {
  const f = await fixture()
  const result = await reclaim(f)
  mkdirSync(f.tree)
  expect(() => assertTreeRestored(f.tree)).toThrow(result.rescue!)
  mkdirSync(join(f.tree, 'sub'))
  expect(() => assertTreeRestored(join(f.tree, 'sub'))).toThrow(result.rescue!)
  const link = join(f.root, 'link'); symlinkSync(f.tree, link)
  expect(() => assertTreeRestored(link)).toThrow(result.rescue!)
  rmSync(join(f.tree, 'sub'), { recursive: true })
  const marker = readFileSync(f.tree + RECLAIMED_SUFFIX, 'utf8')
  for (const bad of ['', '{', '{"tree":1}']) {
    writeFileSync(f.tree + RECLAIMED_SUFFIX, bad)
    expect(() => assertTreeRestored(f.tree)).toThrow(/worker-tree-rescue/)
    expect((await restore(f)).ok).toBe(false)
  }
  writeFileSync(f.tree + RECLAIMED_SUFFIX, marker)
  // A verified restore clears it, also over the empty folder.
  const back = await restore(f)
  expect(back.ok, back.reason).toBe(true)
  expect(() => assertTreeRestored(f.tree)).not.toThrow()
}, 30_000)

it('717 restore: a folder with anything in it is not overwritten', async () => {
  const f = await fixture()
  await reclaim(f)
  mkdirSync(f.tree); writeFileSync(join(f.tree, 'mine'), 'x')
  expect((await restore(f)).ok).toBe(false)
  expect(readFileSync(join(f.tree, 'mine'), 'utf8')).toBe('x')
}, 30_000)

it.each(['tree destination occupied', 'admin destination occupied', 'admin cannot be renamed back', 'tree cannot be renamed back'])('717: a failed rollback (%s) keeps the marker and every start blocked', async kind => {
  const f = await fixture(), preview = await f.reclaimer.preview(f.tree)
  const admin = f.git(f.tree, 'rev-parse', '--absolute-git-dir')
  const locked = kind === 'admin cannot be renamed back' ? dirname(admin) : kind === 'tree cannot be renamed back' ? dirname(f.tree) : null
  const original = f.ports.openFiles
  // Asked about the quarantine only after both originals have moved there.
  f.ports.openFiles = async path => {
    if (!path.includes('.reclaim-')) return original(path)
    if (kind === 'tree destination occupied') mkdirSync(f.tree)
    if (kind === 'admin destination occupied') mkdirSync(admin)
    if (locked) chmodSync(locked, 0o500)
    return true
  }
  let result
  try { result = await f.reclaimer.execute(f.tree, preview.token!) } finally { if (locked) chmodSync(locked, 0o700) }
  expect(result.ok).toBe(false); expect(result.reason).toContain('interrupted tree retained')
  expect(existsSync(f.tree + RECLAIMED_SUFFIX)).toBe(true)
  expect(() => assertTreeRestored(f.tree)).toThrow(result.rescue!)
}, 30_000)

it('717: a refused execute whose rollback succeeds leaves no reclaimed marker', async () => {
  const f = await fixture(), preview = await f.reclaimer.preview(f.tree)
  const original = f.ports.openFiles
  f.ports.openFiles = async path => path.includes('.reclaim-') || original(path)
  expect((await f.reclaimer.execute(f.tree, preview.token!)).ok).toBe(false)
  expect(existsSync(f.tree + RECLAIMED_SUFFIX)).toBe(false)
  expect(existsSync(f.tree)).toBe(true); expect(() => assertTreeRestored(f.tree)).not.toThrow()
}, 30_000)

it('717c: a dropped lane whose work is in the installed build needs no bundle; HEAD must be in it', async () => {
  const f = await fixture()
  f.ports.lane = () => ({ id: '717', owner: 'fixture', state: 'dropped', proof: f.head, released: true })
  expect((await f.reclaimer.preview(f.tree)).eligible).toBe(true)
  f.git(f.tree, 'commit', '--allow-empty', '-m', 'not released')
  expect((await f.reclaimer.preview(f.tree)).eligible).toBe(false)
})
