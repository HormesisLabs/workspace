import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { gitRun, workerTree } from './host'
import { CLEANUP_NONCE_TTL_MS, cleanUpTree, listTreeRecords, MIN_AGE_MS, previewCleanUp, recordPathOf, sealTreeRecord, sweepDecision, sweepWorkerTrees, type TreeRecord, type TreeState } from './sweep'
import { assertTreeFree, treeUnderRemoval } from './lock'

/** 435 S3 r3 (suggest-only): the sweep only CLASSIFIES; a tree goes only on the human's confirm (`cleanUpTree` with
 *  the token the preview issued), after every check again. r4: it moves to the Trash, never deleted. Real git in a
 *  temp folder; each test has a Trash folder of its own. */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-435-s3-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()
let n = 0
function repo(): string {
  const dir = join(root, 'repo' + n++)
  mkdirSync(dir, { recursive: true })
  g(dir, 'init', '-q', '-b', 'main'); writeFileSync(join(dir, 'a.txt'), 'a\n'); g(dir, 'add', 'a.txt'); g(dir, 'commit', '-q', '-m', 'init')
  return dir
}
const T0 = 1_000_000
const noDeps = async () => ({ cloned: [], copied: [], lacks: [], lacksMore: 0, setup: null, notes: [] })
async function tree(r: string, base: string, opts: { unique?: string; realDeps?: boolean } = {}) {
  const out = await workerTree({ cwd: r, projectId: 'p', label: 'w', unique: opts.unique ?? 'u' + n++, base, pressure: () => 'ok', now: () => T0, kind: 'claude', isolate: true, lead: false, sideRole: false, resume: false, spawnedByAgent: true, ...(opts.realDeps ? {} : { prepare: noDeps }) })
  if (out.isolation?.mode !== 'tree') throw new Error('expected a tree')
  return out.isolation
}
const AGED = T0 + MIN_AGE_MS + 1
const inp = (base: string, over: { now?: number; cwds?: string[] | null; git?: typeof gitRun } = {}) =>
  ({ base, git: over.git ?? gitRun, now: () => over.now ?? AGED, paneCwds: () => (over.cwds === undefined ? [] : over.cwds) })
const sweep = (base: string, over: Parameters<typeof inp>[1] = {}) => sweepWorkerTrees(inp(base, over))
/** r4: a Trash folder of the test's own, on the same volume (never the real ~/.Trash). */
const trashOf = (base: string): string => { const t = base + '-Trash'; mkdirSync(t, { recursive: true }); return t }
/** The human's whole path: preview, then confirm with its token (the tree moves to the test's Trash). */
async function humanCleansUp(base: string, t: string, over: Parameters<typeof inp>[1] = {}) {
  const p = await previewCleanUp({ ...inp(base, over), tree: t })
  if (!p?.token) return { preview: p, result: null }
  return { preview: p, result: await cleanUpTree({ ...inp(base, over), tree: t, token: p.token, trash: trashOf(base) }) }
}

describe('435 S3 r3: the sweep classifies; only the human removes', () => {
  it('a new tree: record sealed with its generation; too new is kept; aged, it is eligible; the human removes it with its branch', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    const rec = JSON.parse(readFileSync(recordPathOf(t.tree), 'utf8')) as TreeRecord
    expect(rec).toMatchObject({ tree: t.tree, branch: t.branch, baseBranch: 'main', main: r, createdAt: T0 })
    expect(rec.gen).toMatchObject({ dev: expect.any(Number), ino: expect.any(Number), gitdirIno: expect.any(Number), logIno: expect.any(Number) })
    expect((await sweep(base, { now: T0 + 60_000 })).rows).toMatchObject([{ action: 'keep', reason: 'made less than 10 minutes ago' }])
    const rows = (await sweep(base)).rows
    expect(rows).toMatchObject([{ action: 'eligible', reason: 'merged into main, clean, unused', extra: [] }])
    expect(rows[0].size).toBeGreaterThan(0)
    expect(existsSync(t.tree)).toBe(true)
    const { preview, result } = await humanCleansUp(base, t.tree)
    expect(preview).toMatchObject({ eligible: true, branch: t.branch, extra: [] })
    expect(preview?.confirmText).toMatch(/^moves to Trash: /)
    expect(preview?.confirmText).toContain(`branch kept: ${t.branch}`)
    expect(result).toMatchObject({ ok: true, tree: t.tree, branchKept: t.branch })
    // r4: never deleted: the folder is in the Trash, whole. r5: so are its git admin folder and its record.
    if (!result?.ok) throw new Error('expected the move')
    expect(result.movedTo.startsWith(trashOf(base) + '/')).toBe(true)
    expect(readFileSync(join(result.movedTo, 'a.txt'), 'utf8')).toBe('a\n')
    expect(existsSync(join(result.adminMovedTo, 'HEAD'))).toBe(true)
    expect(existsSync(result.movedTo + '.hw-tree.json')).toBe(true)
    expect(existsSync(t.tree)).toBe(false)
    expect(existsSync(recordPathOf(t.tree))).toBe(false)
    // r5: the branch stays (no branch is deleted in 1.0.1); git no longer lists the tree, with no prune.
    expect(g(r, 'branch', '--list', t.branch)).toContain(t.branch)
    expect(g(r, 'worktree', 'list').split('\n')).toHaveLength(1)
    // r6: its HEAD and its index are pinned with refs, named in the preview, so ordinary pruning never loses them.
    expect(preview?.confirmText).toContain('pinned under refs/hw-trash/')
    const id = result.movedTo.split('/').pop()
    expect(result.pinnedRefs).toEqual([`refs/hw-trash/${id}/head`, `refs/hw-trash/${id}/index`])
    expect(g(r, 'rev-parse', `refs/hw-trash/${id}/head`)).toBe(g(r, 'rev-parse', t.branch))
    expect(g(r, 'rev-parse', `refs/hw-trash/${id}/index^`)).toBe(g(r, 'rev-parse', t.branch))
  })

  it('r5: never a repository-wide prune: another worktree whose folder is missing keeps its admin data', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    const other = join(root, 'other' + n++)
    g(r, 'worktree', 'add', '-q', '-b', 'human' + n, other)
    const otherAdmin = g(other, 'rev-parse', '--absolute-git-dir')
    rmSync(other, { recursive: true, force: true })
    const calls: string[][] = []
    const out = (await humanCleansUp(base, t.tree, { git: async (cwd, args, tt) => { calls.push(args); return gitRun(cwd, args, tt) } })).result
    expect(out).toMatchObject({ ok: true })
    expect(calls.some((a) => a[0] === 'worktree' && a[1] === 'prune')).toBe(false)
    expect(calls.some((a) => a[0] === 'branch')).toBe(false)
    expect(existsSync(join(otherAdmin, 'HEAD'))).toBe(true)
  })

  it('r5: the admin folder must be the one the seal recorded, or nothing moves', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    const admin = g(t.tree, 'rev-parse', '--absolute-git-dir')
    const p = await previewCleanUp({ ...inp(base), tree: t.tree })
    // Swap the admin folder for a copy (same contents, another inode): the tree's generation no longer matches.
    cpSync(admin, admin + '-copy', { recursive: true }); rmSync(admin, { recursive: true, force: true }); renameSync(admin + '-copy', admin)
    expect(await cleanUpTree({ ...inp(base), tree: t.tree, token: p!.token!, trash: trashOf(base) })).toMatchObject({ ok: false })
    expect(existsSync(t.tree)).toBe(true)
  })

  it('the sweep never changes anything: no remove, prune or branch call, whatever it finds', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const a = await tree(r, base); await tree(r, base)
    rmSync(a.tree, { recursive: true, force: true })
    const calls: string[] = []
    const spy: typeof gitRun = async (cwd, args, timeout) => { calls.push(args.slice(0, 2).join(' ')); return gitRun(cwd, args, timeout) }
    const res = await sweep(base, { git: spy })
    expect(res.rows.map((x) => x.action).sort()).toEqual(['eligible', 'gone'])
    expect(calls.filter((c) => /^(worktree (remove|prune)|branch )/.test(c))).toEqual([])
    expect(g(r, 'worktree', 'list').split('\n')).toHaveLength(3)
  })

  it('commits not merged: kept; once merged into main, eligible, and the human moves it to the Trash (branch kept)', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    writeFileSync(join(t.tree, 'work.txt'), 'w\n'); g(t.tree, 'add', 'work.txt'); g(t.tree, 'commit', '-q', '-m', 'work')
    expect((await sweep(base)).rows).toMatchObject([{ action: 'keep', reason: 'commits not merged into main' }])
    expect((await previewCleanUp({ ...inp(base), tree: t.tree }))?.token).toBeNull()
    g(r, 'merge', '-q', '--no-ff', '-m', 'merge', t.branch)
    expect((await humanCleansUp(base, t.tree)).result).toMatchObject({ ok: true, branchKept: t.branch })
    expect(readFileSync(join(r, 'work.txt'), 'utf8')).toBe('w\n')
  })

  it('uncommitted or untracked changes: kept', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    writeFileSync(join(t.tree, 'draft.txt'), 'not committed\n')
    expect((await sweep(base)).rows).toMatchObject([{ action: 'keep', reason: 'uncommitted changes' }])
  })

  it('a pane working in it or below it: kept; a sibling path does not count', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    expect((await sweep(base, { cwds: [join(t.tree, 'src')] })).rows).toMatchObject([{ action: 'keep', reason: 'a pane works in it' }])
    expect((await sweep(base, { cwds: [t.tree + '-other'] })).rows).toMatchObject([{ action: 'eligible' }])
  })

  it('a tree switched to another branch: kept', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    g(t.tree, 'checkout', '-q', '-b', 'something-else')
    expect((await sweep(base)).rows).toMatchObject([{ action: 'keep', reason: `git does not list it as a worktree of ${r} on ${t.branch}` }])
  })

  it('a folder deleted behind git\'s back: listed as gone; nothing is pruned or deleted', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    rmSync(t.tree, { recursive: true, force: true })
    expect((await sweep(base)).rows).toMatchObject([{ action: 'gone' }])
    expect(g(r, 'worktree', 'list').split('\n')).toHaveLength(2)
    expect(g(r, 'branch', '--list', t.branch)).toContain(t.branch)
    expect(existsSync(recordPathOf(t.tree))).toBe(true)
  })

  it('other ignored files (.env) are named in the preview; the confirm moves them, with the tree, to the Trash', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    writeFileSync(join(r, '.gitignore'), '.env\nnode_modules/\n'); g(r, 'add', '.gitignore'); g(r, 'commit', '-q', '-m', 'ignore')
    const t = await tree(r, base)
    writeFileSync(join(t.tree, '.env'), 'TOKEN=only-here')
    expect((await sweep(base)).rows).toMatchObject([{ action: 'eligible', extra: ['.env'] }])
    const { preview, result } = await humanCleansUp(base, t.tree)
    expect(preview?.extra).toEqual(['.env'])
    expect(preview?.confirmText).toContain('with .env')
    if (!result?.ok) throw new Error('expected the move')
    expect(readFileSync(join(result.movedTo, '.env'), 'utf8')).toBe('TOKEN=only-here')
  })

  it('r3 (F1): node_modules Workspace cloned is sealed with its manifest; any change to it keeps the tree', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    writeFileSync(join(r, '.gitignore'), 'node_modules/\n'); writeFileSync(join(r, 'package-lock.json'), '{}\n')
    g(r, 'add', '.gitignore', 'package-lock.json'); g(r, 'commit', '-q', '-m', 'deps')
    mkdirSync(join(r, 'node_modules', 'x'), { recursive: true }); writeFileSync(join(r, 'node_modules', 'x', 'index.js'), '1')
    const t = await tree(r, base, { realDeps: true })
    const rec = JSON.parse(readFileSync(recordPathOf(t.tree), 'utf8')) as TreeRecord
    expect(rec.owned).toEqual(['node_modules'])
    expect(rec.ownedDigest?.node_modules).toMatch(/^[0-9a-f]{64}$/)
    expect((await sweep(base)).rows).toMatchObject([{ action: 'eligible', extra: [] }])
    writeFileSync(join(t.tree, 'node_modules', 'x', 'index.js'), 'patched by the worker')
    expect((await sweep(base)).rows).toMatchObject([{ action: 'keep', reason: 'node_modules changed' }])
    writeFileSync(join(t.tree, 'node_modules', 'x', 'index.js'), '1')
    expect((await sweep(base)).rows).toMatchObject([{ action: 'keep', reason: 'node_modules changed' }]) // mtime differs: still changed
    // A file ADDED to node_modules is a change too.
    const t2 = await tree(r, base, { realDeps: true })
    writeFileSync(join(t2.tree, 'node_modules', 'added.js'), 'x')
    expect((await sweep(base)).rows.find((x) => x.tree === t2.tree)).toMatchObject({ action: 'keep', reason: 'node_modules changed' })
  })

  it('r3: an owned node_modules with no manifest is never eligible', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    writeFileSync(join(r, '.gitignore'), 'node_modules/\n'); g(r, 'add', '.gitignore'); g(r, 'commit', '-q', '-m', 'ignore')
    const t = await tree(r, base)
    mkdirSync(join(t.tree, 'node_modules')); writeFileSync(join(t.tree, 'node_modules', 'a'), '1')
    const { seal: _s, ...plain } = JSON.parse(readFileSync(recordPathOf(t.tree), 'utf8')) as TreeRecord & { seal?: string }
    sealTreeRecord(base, { ...plain, owned: ['node_modules'] })
    expect((await sweep(base)).rows).toMatchObject([{ action: 'keep', reason: 'node_modules could not be compared with what Workspace cloned' }])
  })

  it('r3 (F3): a tree and branch recreated at the same path and name are not the ones Workspace made: kept, and the confirm refuses', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    const sealed = readFileSync(recordPathOf(t.tree), 'utf8')
    const p = await previewCleanUp({ ...inp(base), tree: t.tree })
    g(r, 'worktree', 'remove', t.tree); g(r, 'branch', '-d', t.branch); g(r, 'worktree', 'add', '-q', '-b', t.branch, t.tree, 'main')
    expect(readFileSync(recordPathOf(t.tree), 'utf8')).toBe(sealed)
    expect((await sweep(base)).rows).toMatchObject([{ action: 'keep', reason: 'it is not the tree and branch Workspace made (recreated at the same path or name)' }])
    expect(await cleanUpTree({ ...inp(base), tree: t.tree, token: p!.token!, trash: trashOf(base) })).toMatchObject({ ok: false, reason: 'it is not the tree you looked at (made again since): look at it again' })
    expect(existsSync(t.tree)).toBe(true)
  })

  it('r3: a record from before generation records is never eligible', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    const { seal: _s, gen: _g, ...plain } = JSON.parse(readFileSync(recordPathOf(t.tree), 'utf8')) as TreeRecord & { seal?: string }
    sealTreeRecord(base, plain)
    expect((await sweep(base)).rows).toMatchObject([{ action: 'keep', reason: 'its record was made before trees were tied to their generation' }])
  })

  it('r4: only a token the preview issued confirms, once, before it expires, for its own tree', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const a = await tree(r, base), b = await tree(r, base)
    const trash = trashOf(base)
    expect(await cleanUpTree({ ...inp(base), tree: a.tree, token: 'f'.repeat(64), trash })).toMatchObject({ ok: false, reason: 'this confirm was not issued by a preview, or was used already: look at the tree again' })
    const pa = await previewCleanUp({ ...inp(base), tree: a.tree })
    expect(pa?.token).toMatch(/^[0-9a-f]{64}$/)
    expect((await previewCleanUp({ ...inp(base), tree: a.tree }))?.token).not.toBe(pa?.token) // random, not computed
    // Another tree's token: refused, and spent.
    expect(await cleanUpTree({ ...inp(base), tree: b.tree, token: pa!.token!, trash })).toMatchObject({ ok: false, reason: 'this confirm was issued for another tree: look at the tree again' })
    expect(await cleanUpTree({ ...inp(base), tree: a.tree, token: pa!.token!, trash })).toMatchObject({ ok: false, reason: 'this confirm was not issued by a preview, or was used already: look at the tree again' })
    // Expired.
    const pe = await previewCleanUp({ ...inp(base), tree: a.tree })
    expect(await cleanUpTree({ ...inp(base, { now: AGED + CLEANUP_NONCE_TTL_MS + 1 }), tree: a.tree, token: pe!.token!, trash })).toMatchObject({ ok: false, reason: 'this confirm expired: look at the tree again' })
    // Used once: the second use is refused.
    const p = await previewCleanUp({ ...inp(base), tree: a.tree })
    expect(await cleanUpTree({ ...inp(base), tree: a.tree, token: p!.token!, trash })).toMatchObject({ ok: true })
    expect(await cleanUpTree({ ...inp(base), tree: a.tree, token: p!.token!, trash })).toMatchObject({ ok: false })
    expect(existsSync(b.tree)).toBe(true)
  })

  it('r4: what changed after the preview (a new ignored file) is not lost: it is in the Trash with the tree', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    writeFileSync(join(r, '.gitignore'), '.env\n'); g(r, 'add', '.gitignore'); g(r, 'commit', '-q', '-m', 'ignore')
    const t = await tree(r, base)
    const p = await previewCleanUp({ ...inp(base), tree: t.tree })
    writeFileSync(join(t.tree, '.env'), 'arrived after the preview')
    const out = await cleanUpTree({ ...inp(base), tree: t.tree, token: p!.token!, trash: trashOf(base) })
    if (!out.ok) throw new Error(out.reason)
    expect(readFileSync(join(out.movedTo, '.env'), 'utf8')).toBe('arrived after the preview')
  })

  it('r4: no Trash folder, or one on another volume: the tree is kept', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    const p = await previewCleanUp({ ...inp(base), tree: t.tree })
    expect(await cleanUpTree({ ...inp(base), tree: t.tree, token: p!.token!, trash: join(base, 'no-such-trash') })).toMatchObject({ ok: false, reason: `there is no Trash folder at ${join(base, 'no-such-trash')}: the tree is kept` })
    expect(existsSync(t.tree)).toBe(true)
    expect(existsSync('/dev') && lstatSync('/dev').dev !== lstatSync(t.tree).dev).toBe(true)
    const p2 = await previewCleanUp({ ...inp(base), tree: t.tree })
    expect(await cleanUpTree({ ...inp(base), tree: t.tree, token: p2!.token!, trash: '/dev' })).toMatchObject({ ok: false, reason: 'the Trash (/dev) is on another volume: Workspace only moves a tree there in one step, so it is kept' })
    expect(existsSync(t.tree)).toBe(true)
  })

  it('r2: an unreadable pane list keeps every tree; a pane cwd reached through a link keeps its tree', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    expect((await sweep(base, { cwds: null })).rows).toMatchObject([{ action: 'keep', reason: 'the pane list could not be read: every tree counts as in use' }])
    const alias = join(root, 'alias' + n++); symlinkSync(t.tree, alias)
    expect((await sweep(base, { cwds: [join(alias, 'src')] })).rows).toMatchObject([{ action: 'keep', reason: 'a pane works in it' }])
  })

  it('while the human\'s removal runs, no pane or PTY may start in the tree; a pane that appears refuses the removal', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    let seen: string | null = 'not checked'
    let threw = false
    // r5: the mark is held from before the confirm's last checks through the move (its ignored scan is the last git
    // call before the move; the preview's own scan, before the mark, sees nothing).
    const spy: typeof gitRun = async (cwd, args, timeout) => {
      if (args[0] === 'status' && args.includes('--ignored=traditional')) { seen = treeUnderRemoval(join(t.tree, 'src')); try { assertTreeFree(t.tree) } catch { threw = true } }
      return gitRun(cwd, args, timeout)
    }
    expect((await humanCleansUp(base, t.tree, { git: spy })).result).toMatchObject({ ok: true })
    expect(seen).toBe(t.tree)
    expect(threw).toBe(true)
    expect(treeUnderRemoval(join(t.tree, 'src'))).toBeNull()
    // A pane registered while the checks ran: the same-tick re-read refuses.
    const t2 = await tree(r, base)
    let cwds: string[] = []
    const late: typeof gitRun = async (cwd, args, timeout) => { const res = await gitRun(cwd, args, timeout); if (args[0] === 'status') cwds = [t2.tree]; return res }
    const p = await previewCleanUp({ ...inp(base), tree: t2.tree })
    expect(await cleanUpTree({ base, git: late, now: () => AGED, paneCwds: () => cwds, tree: t2.tree, token: p!.token!, trash: trashOf(base) })).toMatchObject({ ok: false, reason: 'a pane works in it' })
    expect(existsSync(t2.tree)).toBe(true)
  })

  it('a record that names another folder, or a branch Workspace did not make, is never acted on: listed as unrecorded', async () => {
    const r = repo(), base = join(root, 'ud' + n++)
    const t = await tree(r, base)
    const rec = JSON.parse(readFileSync(recordPathOf(t.tree), 'utf8')) as TreeRecord
    writeFileSync(recordPathOf(t.tree), JSON.stringify({ ...rec, tree: r }))
    const a = await sweep(base)
    expect(a.rows).toEqual([])
    expect(a.unrecorded).toEqual([t.tree])
    writeFileSync(recordPathOf(t.tree), JSON.stringify({ ...rec, branch: 'main' }))
    expect((await sweep(base)).rows).toEqual([])
    expect(await previewCleanUp({ ...inp(base), tree: t.tree })).toBeNull()
    expect(await cleanUpTree({ ...inp(base), tree: t.tree, token: 'x', trash: trashOf(base) })).toMatchObject({ ok: false })
    expect(existsSync(t.tree)).toBe(true)
  })

  it('a folder with no record (an older tree, a stray copy) is listed and kept', async () => {
    const base = join(root, 'ud' + n++)
    mkdirSync(join(base, 'worker-trees', 'p', 'stray'), { recursive: true })
    expect(listTreeRecords(base)).toEqual({ records: [], unrecorded: [join(base, 'worker-trees', 'p', 'stray')], why: [{ path: join(base, 'worker-trees', 'p', 'stray'), why: 'no record' }] })
    expect((await sweep(base)).unrecorded).toEqual([join(base, 'worker-trees', 'p', 'stray')])
  })
})

describe('435 S3: sweepDecision (pure)', () => {
  const gen = { dev: 1, ino: 2, birth: 3, gitdirIno: 4, logIno: 5 }
  const rec: TreeRecord = { tree: '/t', branch: 'hw/x', baseBranch: 'main', baseSha: 'a'.repeat(40), main: '/m', createdAt: 1, gen }
  const ok: TreeState = { exists: true, registered: true, onBranch: true, fromBase: true, sameGeneration: true, clean: true, ownedUnchanged: true, foreignIgnored: [], merged: true, branchExists: true, head: 'b'.repeat(40) }
  const at = { now: MIN_AGE_MS + 2, usedByPane: false as boolean | null }
  const owning = { ...rec, owned: ['node_modules'] }
  it.each([
    ['all clear', rec, ok, at, 'eligible'],
    ['a foreign ignored file (named in the preview)', rec, { ...ok, foreignIgnored: ['.env'] }, at, 'eligible'],
    ['too new', rec, ok, { now: 5, usedByPane: false }, 'keep'],
    ['in use', rec, ok, { ...at, usedByPane: true }, 'keep'],
    ['dirty', rec, { ...ok, clean: false }, at, 'keep'],
    ['not merged', rec, { ...ok, merged: false }, at, 'keep'],
    ['merge unknown', rec, { ...ok, merged: null }, at, 'keep'],
    ['off its branch', rec, { ...ok, onBranch: false }, at, 'keep'],
    ['folder gone', rec, { ...ok, exists: false }, at, 'gone'],
    ['pane list unreadable', rec, ok, { ...at, usedByPane: null }, 'keep'],
    ['not a registered worktree', rec, { ...ok, registered: false }, at, 'keep'],
    ['not from its recorded base', rec, { ...ok, fromBase: false }, at, 'keep'],
    ['ignored files unlistable', rec, { ...ok, foreignIgnored: null }, at, 'keep'],
    ['another generation', rec, { ...ok, sameGeneration: false }, at, 'keep'],
    ['no generation recorded', { ...rec, gen: undefined }, ok, at, 'keep'],
    ['owned node_modules changed', owning, { ...ok, ownedUnchanged: false }, at, 'keep'],
    ['owned node_modules unknown', owning, { ...ok, ownedUnchanged: null }, at, 'keep'],
  ] as const)('%s → %s', (_l, r, st, ctx, action) => {
    expect(sweepDecision(r as TreeRecord, st as TreeState, ctx).action).toBe(action)
  })
})
