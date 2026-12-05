import { execFileSync } from 'child_process'
import { chmodSync, realpathSync, writeFileSync } from 'fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { trackTempDir } from '../../test-support/temp-dirs'
import { archiveCopy } from './archive'
import { ARCHIVE_RULE, decide, RETENTION_DEFAULTS, type PolicyEntry } from './policy'
import { ScratchGcService, type ScratchGcHost } from './service'

/** 534 r2: fixtures only. Every repo and copy here lives in a mkdtemp folder; nothing real is scanned or removed. */
const posix = process.platform !== 'win32'
const H = 3_600_000
const NOW = 1_800_000_000_000

let root: string
let log: string
const realPath = process.env.PATH

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-C', cwd, ...args], { encoding: 'utf8', env: hermeticEnv(process.env) }).trim()
/** One fast-import stream: `n` commits no ref keeps, so the fixture costs one process however large `n` is. */
function dangling(repo: string, n: number): void {
  let stream = ''
  for (let i = 0; i < n; i++) stream += `commit refs/heads/doomed\ncommitter T <t@e.invalid> ${1700000000 + i} +0000\ndata 2\nd\n\nfrom 0000000000000000000000000000000000000000\nM 100644 inline f\ndata ${String(i).length}\n${i}\n\nreset refs/heads/doomed\nfrom 0000000000000000000000000000000000000000\n\n`
  execFileSync('git', ['-C', repo, 'fast-import', '--quiet', '--force'], { input: stream, env: hermeticEnv(process.env) })
}
const calls = async (): Promise<string[]> => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean)
const count = (lines: string[], sub: string): number => lines.filter((l) => l.includes(sub)).length

async function unpack(archive: string): Promise<{ dir: string; bundles: Array<{ file: string; repo: string }> }> {
  const dir = trackTempDir(await mkdtemp(join(root, 'out-')))
  execFileSync('tar', ['-xzf', archive, '-C', dir], { env: hermeticEnv(process.env) })
  return { dir, bundles: JSON.parse(await readFile(join(dir, '.hw-archive-git/manifest.json'), 'utf8')).bundles }
}
const bundleRefs = (dir: string, file: string): string[] => git(root, 'bundle', 'list-heads', join(dir, '.hw-archive-git', file)).split('\n').filter(Boolean)

async function mainRepo(): Promise<string> {
  const repo = join(root, 'main')
  await mkdir(repo)
  git(repo, 'init', '-q', '-b', 'main')
  await writeFile(join(repo, 'a'), 'base\n')
  git(repo, 'add', 'a'); git(repo, 'commit', '-qm', 'base')
  return repo
}

beforeEach(async () => {
  root = realpathSync(await mkdtemp(join(tmpdir(), 'hw-534-r2-')))
  log = join(root, 'git-calls.log')
  // A `git` first on PATH that writes down each call: the bound is on what ran, not on this machine's load.
  const bin = join(root, 'bin')
  await mkdir(bin)
  const real = execFileSync('which', ['git'], { encoding: 'utf8', env: hermeticEnv(process.env) }).trim()
  writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`)
  chmodSync(join(bin, 'git'), 0o755)
  process.env.PATH = `${bin}${delimiter}${realPath}`
})
afterEach(async () => {
  process.env.PATH = realPath
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(!posix)('R1: a linked worktree rescues only what is its own', () => {
  it('no fsck and no foreign commit, however many dangling commits the shared repo has', async () => {
    const repo = await mainRepo()
    dangling(repo, 400)
    const copy = join(root, 'hw-460-review-abc')
    git(repo, 'worktree', 'add', '-q', '--detach', copy)
    await writeFile(join(copy, 'notes.md'), 'review notes')
    await writeFile(join(copy, 'a'), 'dirty\n')
    await writeFile(log, '')
    const started = Date.now()
    const r = await archiveCopy({ path: copy, archiveRoot: join(root, 'archives'), repos: [repo], untouchedForMs: 0 })
    const ms = Date.now() - started
    if (!r.ok || !r.archive) throw new Error(JSON.stringify(r))
    const lines = await calls()
    expect(count(lines, ' fsck ')).toBe(0)
    expect(lines.length).toBeLessThan(25) // a fixed handful, not one per dangling commit
    expect(ms).toBeLessThan(20_000)
    const { dir, bundles } = await unpack(r.archive)
    expect(bundles).toEqual([])
    expect(await readFile(join(dir, 'notes.md'), 'utf8')).toBe('review notes')
    const manifest = JSON.parse(await readFile(join(dir, '.hw-archive-git/manifest.json'), 'utf8'))
    expect(manifest.patches.length).toBe(1)
  }, 120_000)

  it("keeps the worktree's own commits: an unheld detached HEAD and a per-worktree ref", async () => {
    const repo = await mainRepo()
    const copy = join(root, 'hw-461-review-abc')
    git(repo, 'worktree', 'add', '-q', '--detach', copy)
    await writeFile(join(copy, 'c'), 'kept\n'); git(copy, 'add', 'c'); git(copy, 'commit', '-qm', 'marked')
    const marked = git(copy, 'rev-parse', 'HEAD')
    git(copy, 'update-ref', 'refs/worktree/mark', marked)
    git(copy, 'reset', '-q', '--hard', 'HEAD~1')
    await writeFile(join(copy, 'd'), 'head\n'); git(copy, 'add', 'd'); git(copy, 'commit', '-qm', 'detached work')
    const head = git(copy, 'rev-parse', 'HEAD')
    const r = await archiveCopy({ path: copy, archiveRoot: join(root, 'archives'), repos: [repo], untouchedForMs: 0 })
    if (!r.ok || !r.archive) throw new Error(JSON.stringify(r))
    const { dir, bundles } = await unpack(r.archive)
    expect(bundles.length).toBe(1)
    const shas = bundleRefs(dir, bundles[0].file).map((l) => l.split(' ')[0])
    expect(shas).toEqual(expect.arrayContaining([marked, head]))
  }, 60_000)

  it('a commit only its HEAD reflog holds survives the worktree, its reflog and a gc', async () => {
    const repo = await mainRepo()
    const copy = join(root, 'hw-466-review-abc')
    git(repo, 'worktree', 'add', '-q', '--detach', copy)
    await writeFile(join(copy, 'b'), 'unique\n'); git(copy, 'add', 'b'); git(copy, 'commit', '-qm', 'reflog only')
    const lost = git(copy, 'rev-parse', 'HEAD')
    git(copy, 'reset', '-q', '--hard', 'HEAD~1')
    dangling(repo, 50)
    await writeFile(log, '')
    const r = await archiveCopy({ path: copy, archiveRoot: join(root, 'archives'), repos: [repo], untouchedForMs: 0 })
    if (!r.ok || !r.archive) throw new Error(JSON.stringify(r))
    expect(count(await calls(), ' fsck ')).toBe(0)
    const { dir, bundles } = await unpack(r.archive)
    expect(bundles.length).toBe(1)
    expect(bundleRefs(dir, bundles[0].file).length).toBe(1) // this worktree's commit, none of the 50 foreign ones
    await rm(copy, { recursive: true, force: true })
    git(repo, 'worktree', 'prune', '--expire=now'); git(repo, 'gc', '-q', '--prune=now')
    expect(() => git(repo, 'cat-file', '-e', lost)).toThrow()
    const restored = join(root, 'restored.git')
    await mkdir(restored); git(restored, 'init', '-q', '--bare')
    git(restored, 'fetch', '-q', join(dir, '.hw-archive-git', bundles[0].file), 'refs/*:refs/restored/*') // a clone skips refs/hw-rescue
    expect(git(restored, 'show', `${lost}:b`)).toBe('unique')
  }, 60_000)

  it("a branch the shared repo keeps is not bundled, even when that repo is no project repo", async () => {
    const repo = await mainRepo()
    const copy = join(root, 'hw-462-review-abc')
    git(repo, 'worktree', 'add', '-q', '-b', 'hw/own-work', copy)
    await writeFile(join(copy, 'e'), 'work\n'); git(copy, 'add', 'e'); git(copy, 'commit', '-qm', 'work')
    const r = await archiveCopy({ path: copy, archiveRoot: join(root, 'archives'), repos: [], untouchedForMs: 0 })
    if (!r.ok || !r.archive) throw new Error(JSON.stringify(r))
    expect((await unpack(r.archive)).bundles).toEqual([])
  }, 60_000)

  it('a submodule (a `.git` FILE whose object store dies with the copy) still gets the full rescue', async () => {
    const child = join(root, 'child')
    await mkdir(child); git(child, 'init', '-q', '-b', 'main')
    await writeFile(join(child, 'c'), '1\n'); git(child, 'add', 'c'); git(child, 'commit', '-qm', 'child')
    const copy = join(root, 'hw-463-review-abc')
    await mkdir(copy); git(copy, 'init', '-q', '-b', 'main')
    git(copy, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', child, 'sub')
    git(copy, 'commit', '-qm', 'add sub')
    const sub = join(copy, 'sub')
    await writeFile(join(sub, 'c'), '2\n'); git(sub, 'add', 'c'); git(sub, 'commit', '-qm', 'lost')
    const lost = git(sub, 'rev-parse', 'HEAD')
    git(sub, 'reset', '-q', '--hard', 'HEAD~1'); git(sub, 'reflog', 'expire', '--expire=now', '--all')
    const r = await archiveCopy({ path: copy, archiveRoot: join(root, 'archives'), repos: [], untouchedForMs: 0 })
    if (!r.ok || !r.archive) throw new Error(JSON.stringify(r))
    const { dir, bundles } = await unpack(r.archive)
    const subBundle = bundles.find((b) => b.repo === 'sub')
    if (!subBundle) throw new Error(JSON.stringify(bundles))
    expect(bundleRefs(dir, subBundle.file).map((l) => l.split(' ')[0])).toContain(lost)
  }, 60_000)

  it('a worktree whose shared repo sits inside the copy gets the full rescue: its objects go with the copy', async () => {
    const copy = join(root, 'hw-464-review-abc')
    await mkdir(copy)
    const inner = join(copy, 'inner')
    await mkdir(inner); git(inner, 'init', '-q', '-b', 'main')
    await writeFile(join(inner, 'a'), '1\n'); git(inner, 'add', 'a'); git(inner, 'commit', '-qm', 'base')
    git(inner, 'worktree', 'add', '-q', '--detach', join(copy, 'wt'))
    const wt = join(copy, 'wt')
    await writeFile(join(wt, 'b'), '2\n'); git(wt, 'add', 'b'); git(wt, 'commit', '-qm', 'gone')
    const gone = git(wt, 'rev-parse', 'HEAD')
    git(wt, 'reset', '-q', '--hard', 'HEAD~1'); git(wt, 'reflog', 'expire', '--expire=now', '--all')
    const r = await archiveCopy({ path: copy, archiveRoot: join(root, 'archives'), repos: [], untouchedForMs: 0 })
    if (!r.ok || !r.archive) throw new Error(JSON.stringify(r))
    const { dir, bundles } = await unpack(r.archive)
    expect(bundles.flatMap((b) => bundleRefs(dir, b.file)).join('\n')).toContain(gone)
  }, 60_000)
})

describe.skipIf(!posix)('R1: a standalone repo keeps its fsck, in one pinning call', () => {
  it('every dangling commit is bundled with one update-ref and no per-commit check', async () => {
    const repo = await mainRepo()
    const copy = join(root, 'hw-465-review-abc')
    git(root, 'clone', '-q', repo, copy)
    dangling(copy, 300)
    await writeFile(log, '')
    const r = await archiveCopy({ path: copy, archiveRoot: join(root, 'archives'), repos: [repo], untouchedForMs: 0 })
    if (!r.ok || !r.archive) throw new Error(JSON.stringify(r))
    const lines = await calls()
    expect(count(lines, ' fsck ')).toBe(1)
    expect(count(lines, ' update-ref ')).toBeLessThanOrEqual(1)
    expect(count(lines, ' cat-file -t ')).toBe(0)
    const { dir, bundles } = await unpack(r.archive)
    expect(bundleRefs(dir, bundles[0].file).length).toBe(300)
  }, 120_000)
})

describe.skipIf(!posix)('S1: an adopted copy keeps every file but only its own commits', () => {
  it('an adopted standalone clone bundles no branch a project repo already holds', async () => {
    const repo = await mainRepo()
    for (let i = 0; i < 20; i++) git(repo, 'branch', `hw/other-${i}`)
    const copy = join(root, 'hw-460-review-s1')
    git(root, 'clone', '-q', repo, copy)
    await writeFile(join(copy, 'a'), 'base\n') // the same bytes as the repo: preserveAll archives it anyway
    const r = await archiveCopy({ path: copy, archiveRoot: join(root, 'archives'), repos: [repo], untouchedForMs: 0, preserveAll: true })
    if (!r.ok || !r.archive) throw new Error(JSON.stringify(r))
    const { dir, bundles } = await unpack(r.archive)
    expect(bundles).toEqual([])
    expect(await readFile(join(dir, 'a'), 'utf8')).toBe('base\n')
  }, 60_000)

  it('a commit the project repo lacks is still bundled for an adopted clone', async () => {
    const repo = await mainRepo()
    const copy = join(root, 'hw-460-review-s2')
    git(root, 'clone', '-q', repo, copy)
    await writeFile(join(copy, 'n'), 'own\n'); git(copy, 'add', 'n'); git(copy, 'commit', '-qm', 'own')
    const own = git(copy, 'rev-parse', 'HEAD')
    const r = await archiveCopy({ path: copy, archiveRoot: join(root, 'archives'), repos: [repo], untouchedForMs: 0, preserveAll: true })
    if (!r.ok || !r.archive) throw new Error(JSON.stringify(r))
    const { dir, bundles } = await unpack(r.archive)
    expect(bundles.flatMap((b) => bundleRefs(dir, b.file)).join('\n')).toContain(own)
  }, 60_000)
})

const copyEntry = (over: Partial<PolicyEntry>): PolicyEntry =>
  ({ path: '/private/tmp/hw-534-copy', kind: 'hw-dir', bytes: 1, mtime: NOW - 100 * H, registered: true, owner: { kind: 'ended', endedAt: NOW - 100 * H }, ...over })

describe('R2: a copy stays while its owner pane exists', () => {
  it.each(['open', 'archived'] as const)('lane shipped, owner pane %s, session ended: kept', (ownerPane) => {
    expect(decide(copyEntry({ laneOpen: false, ownerPane }), RETENTION_DEFAULTS, NOW).decision).toBe('keep')
  })
  it('an archived owner pane keeps its copy on an open lane too, however old', () => {
    expect(decide(copyEntry({ laneOpen: null, ownerPane: 'archived' }), RETENTION_DEFAULTS, NOW).decision).toBe('keep')
  })
  it('a pane whose state could not be read is not proof it is gone', () => {
    expect(decide(copyEntry({ laneOpen: false, ownerPane: null }), RETENTION_DEFAULTS, NOW).decision).toBe('keep')
  })
  it('the pane closed: a closed lane still admits the copy, rescue first', () => {
    expect(decide(copyEntry({ laneOpen: false, ownerPane: 'closed' }), RETENTION_DEFAULTS, NOW)).toMatchObject({ decision: 'delete', rule: ARCHIVE_RULE, basis: 'lane-closed' })
  })
  it('no pane was ever recorded: a closed lane still admits the copy', () => {
    expect(decide(copyEntry({ laneOpen: false }), RETENTION_DEFAULTS, NOW)).toMatchObject({ decision: 'delete', basis: 'lane-closed' })
  })

  const path = '/private/tmp/hw-534-copy'
  const hostWith = (paneState: () => 'open' | 'archived' | 'closed' | null, calls: string[], onArchive?: () => void): ScratchGcHost => ({
    listDirs: async () => [{ path, kind: 'hw-dir', bytes: 100, mtime: NOW - 100 * H, ownerSessionId: 'pty-x', laneId: 'lane-1' }],
    liveSessionIds: async () => new Set(), openPaths: async () => new Set(),
    disk: async () => ({ freeBytes: 1, totalBytes: 100 }), remove: async () => { calls.push('remove') },
    appendLog: () => {}, forgetRegistration: () => {}, autoEnabled: () => true,
    registrations: () => [{ path, ownerSessionId: 'pty-x', ownerPaneId: 'pane-x', laneId: 'lane-1', registeredAt: 1 }],
    ownerStatus: () => ({ kind: 'ended', endedAt: NOW - 100 * H }), laneOpen: () => false, paneState,
    protectedRoots: () => [], scratchRoots: () => ['/private/tmp'], now: () => NOW,
    log: { info: () => {}, warn: () => {} },
    archiveCopy: async () => { calls.push('archive'); onArchive?.(); return { ok: true, archive: '/a.tgz', files: 1, bytes: 1 } },
    beginArchive: async () => 'marker', changedSince: async () => false,
  })

  it('apply keeps the copy when the pane reappears before the rescue', async () => {
    let state: 'open' | 'closed' = 'closed'
    const calls: string[] = []
    const s = new ScratchGcService(hostWith(() => state, calls))
    await s.scan()
    state = 'open'
    const r = await s.apply()
    expect(r.deleted).toEqual([])
    expect(calls).toEqual([])
    expect(r.skipped[0].reason).toContain('pane')
  })

  it('apply keeps the copy when the pane reappears during the rescue', async () => {
    let state: 'open' | 'closed' = 'closed'
    const calls: string[] = []
    const s = new ScratchGcService(hostWith(() => state, calls, () => { state = 'open' }))
    await s.scan()
    const r = await s.apply()
    expect(r.deleted).toEqual([])
    expect(calls).toEqual(['archive'])
  })

  it.each(['open', 'archived'] as const)('a human confirm naming the copy of a %s pane removes nothing', async (state) => {
    const calls: string[] = []
    const s = new ScratchGcService(hostWith(() => state, calls))
    await s.scan()
    expect(s.copies()[0].cleanable).toBe(false)
    const r = await s.apply({ confirm: true, paths: [path] })
    expect(r.deleted).toEqual([])
    expect(calls).toEqual([])
  })

  it('a human confirm keeps the copy when the pane reappears before or during the rescue', async () => {
    let state: 'open' | 'closed' = 'closed'
    const calls: string[] = []
    const s = new ScratchGcService(hostWith(() => state, calls, () => { state = 'open' }))
    await s.scan()
    expect((await s.apply({ confirm: true, paths: [path] })).deleted).toEqual([])
    expect(calls).toEqual(['archive'])
    state = 'closed'
    await s.scan()
    state = 'open'
    calls.length = 0
    expect((await s.apply({ confirm: true, paths: [path] })).deleted).toEqual([])
    expect(calls).toEqual([])
  })

  it('X1: an owner pane restored during the final process read keeps its copy', async () => {
    let state: 'open' | 'closed' = 'closed'
    const calls: string[] = []
    const host = hostWith(() => state, calls)
    let reads = 0
    host.liveSessionIds = async () => {
      // scan, apply preflight, then post-archive refresh. The live host snapshots
      // PTY ids BEFORE awaiting ps/lsof; a pane can restore during that await.
      if (++reads === 3) state = 'open'
      return new Set()
    }
    const s = new ScratchGcService(host)
    await s.scan()
    const r = await s.apply({ confirm: true, paths: [path] })
    expect(state).toBe('open')
    expect(r.deleted).toEqual([])
    expect(calls).toEqual(['archive'])
  })

  it('534 r3: the last pane check and the rm request are one synchronous step', async () => {
    // After the rescue, every pane read schedules the pane's reopening for the next microtask. Any await between the
    // final check and the request would let it land first; the request must still see the pane closed.
    let state: 'open' | 'closed' = 'closed', armed = false
    const calls: string[] = [], seenAtRemove: string[] = []
    const host = hostWith(() => { const now = state; if (armed) queueMicrotask(() => { state = 'open' }); return now }, calls, () => { armed = true })
    host.remove = async () => { seenAtRemove.push(state); calls.push('remove') }
    const s = new ScratchGcService(host)
    await s.scan()
    await s.apply({ confirm: true, paths: [path] })
    expect(seenAtRemove).toEqual(['closed'])
  })

  it('534 r3: an owner session that came back during the process read keeps the copy', async () => {
    let back = false
    const calls: string[] = []
    const host = hostWith(() => 'closed', calls)
    let reads = 0
    host.liveSessionIds = async () => { if (++reads === 3) back = true; return new Set() } // the stale snapshot
    host.liveSessionIdsNow = () => new Set(back ? ['pty-x'] : [])
    const s = new ScratchGcService(host)
    await s.scan()
    const r = await s.apply({ confirm: true, paths: [path] })
    expect(r.deleted).toEqual([])
    expect(r.skipped[0].reason).toBe('owner resumed while archiving: kept')
    expect(calls).toEqual(['archive'])
  })

  it('with the pane closed the rescue and removal still run', async () => {
    const calls: string[] = []
    const s = new ScratchGcService(hostWith(() => 'closed', calls))
    await s.scan()
    expect((await s.apply()).deleted.length).toBe(1)
    expect(calls).toEqual(['archive', 'remove'])
  })
})

describe('S2: session temp stays while its pane can resume', () => {
  const scratch = (owner: PolicyEntry['owner']): PolicyEntry => ({ path: '/private/tmp/claude-501/p/s', kind: 'scratchpad', bytes: 1, mtime: NOW - 100 * H, owner })
  it('an archived pane keeps it, even days later', () => {
    expect(decide(scratch({ kind: 'ended', endedAt: NOW - 100 * H, paneArchived: true }), RETENTION_DEFAULTS, NOW).decision).toBe('keep')
  })
  it('a closed pane still gets the immediate rescue', () => {
    expect(decide({ ...scratch({ kind: 'ended', endedAt: NOW, paneClosed: true }), mtime: NOW }, RETENTION_DEFAULTS, NOW)).toMatchObject({ decision: 'delete', basis: 'session-closed' })
  })
  it('an ended session with no pane on record keeps the 24 h rule', () => {
    expect(decide(scratch({ kind: 'ended', endedAt: NOW - 25 * H }), RETENTION_DEFAULTS, NOW)).toMatchObject({ decision: 'delete', basis: 'session-ended' })
  })
})

describe('S3 and S4', () => {
  it('the Settings text promises a restore only for resumes from Workspace', async () => {
    const src = await readFile(join(process.cwd(), 'src/renderer/components/shared/TranscriptArchive.tsx'), 'utf8')
    expect(src).not.toContain('restored before you resume.')
    expect(src).toContain('when you resume from Workspace')
  })

  it('the budget warning goes only to a lead with a live terminal', async () => {
    const { budgetWarningTarget } = await import('../disk-usage/model')
    expect(budgetWarningTarget({ sessionId: 's1' }, {})).toBe('s1')
    expect(budgetWarningTarget({ sessionId: 's1', archived: { at: 1 } }, {})).toBeNull()
    expect(budgetWarningTarget({ sessionId: 's1', restoring: true }, {})).toBeNull() // asleep: a queued message would wake it
    expect(budgetWarningTarget({ sessionId: 's1' }, { suspendedUntilReveal: true })).toBeNull() // queued for a slot
    expect(budgetWarningTarget({ sessionId: 's1' }, { pendingAutoCommand: 'claude --resume x' })).toBeNull()
    expect(budgetWarningTarget({ sessionId: 's1' }, undefined)).toBeNull() // no process at all
    expect(budgetWarningTarget(undefined, {})).toBeNull()
  })
})
