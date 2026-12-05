import { afterAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { gitRun, type GitRun } from '../worker-trees/host'
import { mergeInCheckout, mergeLaneBranch } from './branch'
import { newLane, transition } from './machine'
import type { LaneBranch, LaneRecord } from './schema'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'

/** 435 S5a r2 (the agent: Workspace never merges into a branch the human has checked out). An agent's lanes.merge
 *  merges only a base checked out nowhere (detached tree + compare-and-swap); otherwise it marks the lane ready, and
 *  the human's Merge (`mergeInCheckout`) runs in their checkout behind strict checks. Real git; fakes for the service. */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-435-s5-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()
let n = 0
function setup() {
  const main = join(root, 'main' + n), tree = join(root, 'tree' + n++)
  mkdirSync(main)
  g(main, 'init', '-q', '-b', 'main'); g(main, 'config', 'user.email', 'h@example.invalid'); g(main, 'config', 'user.name', 'Human')
  writeFileSync(join(main, 'a.txt'), 'a\n'); writeFileSync(join(main, 'b.txt'), 'b\n'); g(main, 'add', '.'); g(main, 'commit', '-q', '-m', 'init')
  g(main, 'worktree', 'add', '-q', '-b', 'hw/w', tree)
  writeFileSync(join(tree, 'b.txt'), 'b from the worker\n'); g(tree, 'commit', '-q', '-am', 'worker')
  const b: LaneBranch = { name: 'hw/w', head: g(tree, 'rev-parse', 'HEAD'), main, baseBranch: 'main' }
  return { main, tree, b }
}
const passed = (b: LaneBranch, over: Partial<LaneRecord> = {}): LaneRecord => {
  const r = newLane({ id: '435/s5', title: 'S5 merge', project: 'p', release: null, owner: { paneId: 'p-owner', sessionId: 's1', name: 'Ada' }, reviewer: { paneId: 'p-rev', sessionId: 's2', name: 'Quill' }, integrator: { paneId: 'p-int', sessionId: 's3', name: 'Ivy' }, lead: { paneId: 'p-lead', sessionId: 's4', name: 'Lena' }, base: b.main, baseSha: null, brief: '/B.md', gate: '' }, 1)
  return { ...r, state: 'passed', artifacts: { ...r.artifacts, sha: b.head, branch: b, report: '/R.md', review: '/V.md' }, gateResult: { ok: true, summary: 'merges clean', at: 1, durationMs: 1 }, ...over }
}
const agent = (s: ReturnType<typeof setup>, git: GitRun = gitRun) => mergeLaneBranch({ r: passed(s.b), base: join(root, 'ud' + n++), git })
const human = (s: ReturnType<typeof setup>, git: GitRun = gitRun, r = passed(s.b)) => mergeInCheckout({ r, git })

describe('435 S5a r2: the agent path never merges into a checkout', () => {
  it('base checked out in the main checkout: nothing merged; ready, naming the checkout', async () => {
    const s = setup()
    const before = g(s.main, 'rev-parse', 'HEAD')
    expect(await agent(s)).toEqual({ ok: false, kind: 'ready', code: 'base-checked-out', checkout: s.main, error: "main is checked out: Workspace never merges into a checkout; it is ready for the human's Merge there (base-checked-out)" })
    expect(g(s.main, 'rev-parse', 'HEAD')).toBe(before)
  })

  it('base checked out in another worktree: ready there, nothing merged', async () => {
    const s = setup()
    g(s.main, 'checkout', '-q', '-b', 'dev')
    const other = join(root, 'other' + n++)
    g(s.main, 'worktree', 'add', '-q', other, 'main')
    const tip = g(s.main, 'rev-parse', 'refs/heads/main')
    expect(await agent(s)).toMatchObject({ ok: false, kind: 'ready', checkout: other })
    expect(g(s.main, 'rev-parse', 'refs/heads/main')).toBe(tip)
  })

  it('base checked out nowhere: built from objects (no worktree), the ref moved by compare-and-swap; the human\'s checkout (on another branch, unsaved work) untouched', async () => {
    const s = setup()
    g(s.main, 'checkout', '-q', '-b', 'dev')
    writeFileSync(join(s.main, 'dev.txt'), 'dev work, unsaved\n')
    const tip = g(s.main, 'rev-parse', 'refs/heads/main')
    const calls: string[][] = []
    const out = await agent(s, async (cwd, args, t) => { calls.push(args); return gitRun(cwd, args, t) })
    expect(out).toMatchObject({ ok: true, where: 'ref' })
    if (!out.ok) return
    expect(g(s.main, 'rev-parse', 'refs/heads/main')).toBe(out.commit)
    expect(g(s.main, 'rev-parse', `${out.commit}^1`)).toBe(tip)
    expect(g(s.main, 'rev-parse', `${out.commit}^2`)).toBe(s.b.head)
    expect(g(s.main, 'log', '-1', '--format=%B', out.commit)).toContain('Merge hw/w (lane 435/s5: S5 merge)')
    expect(g(s.main, 'branch', '--show-current')).toBe('dev')
    expect(readFileSync(join(s.main, 'dev.txt'), 'utf8')).toBe('dev work, unsaved\n')
    expect(calls.find((a) => a[0] === 'update-ref')).toEqual(['update-ref', '-m', 'lane 435/s5: merge hw/w', 'refs/heads/main', out.commit, tip])
    expect(calls.some((a) => a[0] === 'push')).toBe(false)
    // r7 (the agent, ruling A): M is built from objects; no worktree is made, so none is removed or pruned.
    expect(calls.filter((a) => a[0] === 'worktree' && a[1] !== 'list')).toEqual([])
    expect(calls.find((a) => a[0] === '-c' && a.includes('commit-tree'))?.slice(-6, -2)).toEqual(['-p', tip, '-p', s.b.head])
  })

  it('r4: the base checked out right after the ref moved: the merge stays (no reverse move) and the result says so', async () => {
    const s = setup()
    g(s.main, 'checkout', '-q', '-b', 'dev')
    const other = join(root, 'after' + n++)
    let moved = false
    const out = await agent(s, async (cwd, args, t) => {
      const r = await gitRun(cwd, args, t)
      if (args[0] === 'update-ref' && !moved) { moved = true; g(s.main, 'worktree', 'add', '-q', other, 'main') }
      return r
    })
    expect(out).toMatchObject({ ok: true, where: 'ref' })
    if (!out.ok) return
    expect(g(s.main, 'rev-parse', 'refs/heads/main')).toBe(out.commit)
    expect(out.note).toContain("main was checked out during the merge: that checkout's branch now includes the reviewed merge")
    expect(out.note).not.toContain(other)
    // r5: words only, no command built from paths.
    expect(out.note).toContain('Run git status in that checkout to see the difference.')
    expect(out.note).not.toMatch(/checkout HEAD --|git -C /)
    expect(g(other, 'status', '--porcelain')).toBe('')
  })

  it('the base checked out by someone while the agent merged: nothing moved, ready instead', async () => {
    const s = setup()
    g(s.main, 'checkout', '-q', '-b', 'dev')
    const other = join(root, 'late' + n++)
    const tip = g(s.main, 'rev-parse', 'refs/heads/main')
    let lists = 0
    const out = await agent(s, async (cwd, args, t) => {
      if (args[0] === 'worktree' && args[1] === 'list' && ++lists === 2) g(s.main, 'worktree', 'add', '-q', other, 'main')
      return gitRun(cwd, args, t)
    })
    expect(out).toMatchObject({ ok: false, kind: 'ready', checkout: other })
    expect(g(s.main, 'rev-parse', 'refs/heads/main')).toBe(tip)
  })

  it('the branch moved after the PASS: refused, nothing merged', async () => {
    const s = setup()
    writeFileSync(join(s.tree, 'c.txt'), 'later\n'); g(s.tree, 'add', 'c.txt'); g(s.tree, 'commit', '-q', '-m', 'later')
    const out = await agent(s)
    expect(out).toMatchObject({ ok: false, kind: 'moved' })
    if (!out.ok) expect(out.error).toMatch(/^hw\/w moved after the PASS \(now [0-9a-f]{9}, reviewed [0-9a-f]{9}\): deliver again for a new review \(branch-moved\)$/)
  })

  it('fails closed when git cannot say where the base is checked out', async () => {
    const s = setup()
    g(s.main, 'checkout', '-q', '-b', 'dev')
    const tip = g(s.main, 'rev-parse', 'refs/heads/main')
    const broken: GitRun = async (cwd, args, t) => (args[0] === 'worktree' && args[1] === 'list' ? { ok: false, out: '', err: 'synthetic' } : gitRun(cwd, args, t))
    expect(await agent(s, broken)).toMatchObject({ ok: false, kind: 'git' })
    expect(await human(s, broken)).toMatchObject({ ok: false, kind: 'git' })
    expect(g(s.main, 'rev-parse', 'refs/heads/main')).toBe(tip)
  })
})

describe('435 S5a r2: the human\'s Merge in their checkout', () => {
  it('clean, on the base, nothing in progress: a merge commit of exactly the PASSed head there; autostash off on the command line', async () => {
    const s = setup()
    const before = g(s.main, 'rev-parse', 'HEAD')
    const calls: string[][] = []
    const out = await human(s, async (cwd, args, t) => { calls.push(args); return gitRun(cwd, args, t) })
    expect(out).toMatchObject({ ok: true, where: 'checkout' })
    if (!out.ok) return
    expect(g(s.main, 'rev-parse', 'HEAD')).toBe(out.commit)
    expect(g(s.main, 'rev-parse', 'HEAD^1')).toBe(before)
    expect(g(s.main, 'rev-parse', 'HEAD^2')).toBe(s.b.head)
    expect(readFileSync(join(s.main, 'b.txt'), 'utf8')).toBe('b from the worker\n')
    // r7: M is built from objects on the checkout's HEAD; no merge runs anywhere but the checkout's fast-forward.
    expect(calls.filter((a) => a.includes('merge') && !a.includes('--ff-only'))).toEqual([])
    // r3: the checkout itself only fast-forwards to that merge commit, never over an ignored file.
    expect(calls.find((a) => a.includes('--ff-only'))).toEqual(['-c', 'merge.autostash=false', 'merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', out.commit])
  })

  it('ANY unsaved change (an unrelated file, an untracked one) refuses; nothing is stashed', async () => {
    const s = setup()
    g(s.main, 'config', 'merge.autostash', 'true')
    writeFileSync(join(s.main, 'a.txt'), 'unrelated edit\n')
    const before = g(s.main, 'rev-parse', 'HEAD')
    expect(await human(s)).toMatchObject({ ok: false, kind: 'refused', code: 'unsaved-changes', checkout: s.main, error: 'the checkout has unsaved changes ("a.txt"): commit or stash them yourself, then merge (Workspace never stashes your work) (unsaved-changes)' })
    expect(readFileSync(join(s.main, 'a.txt'), 'utf8')).toBe('unrelated edit\n')
    expect(g(s.main, 'stash', 'list')).toBe('')
    g(s.main, 'checkout', '-q', '--', 'a.txt'); writeFileSync(join(s.main, 'new.txt'), 'untracked\n')
    expect(await human(s)).toMatchObject({ ok: false, kind: 'refused' })
    expect(g(s.main, 'rev-parse', 'HEAD')).toBe(before)
  })

  it('an ignored file at a path the branch adds refuses; the file is untouched', async () => {
    const s = setup()
    writeFileSync(join(s.main, '.git', 'info', 'exclude'), 'secret.txt\n')
    writeFileSync(join(s.tree, 'secret.txt'), 'worker default\n'); g(s.tree, 'add', '-f', 'secret.txt'); g(s.tree, 'commit', '-q', '-m', 'track it')
    const b = { ...s.b, head: g(s.tree, 'rev-parse', 'HEAD') }
    writeFileSync(join(s.main, 'secret.txt'), 'the human\'s own\n')
    expect(await mergeInCheckout({ r: passed(b), git: gitRun })).toMatchObject({ ok: false, kind: 'refused', code: 'ignored-files-in-the-way', checkout: s.main, error: '"secret.txt" already exist in the checkout (ignored files), and the branch adds them: move them aside yourself, then merge (ignored-files-in-the-way)' })
    expect(readFileSync(join(s.main, 'secret.txt'), 'utf8')).toBe('the human\'s own\n')
  })

  it('a merge of the human\'s in progress refuses, and it is never aborted (its staged resolution survives)', async () => {
    const s = setup()
    g(s.main, 'checkout', '-q', '-b', 'side'); writeFileSync(join(s.main, 'a.txt'), 'side\n'); g(s.main, 'commit', '-q', '-am', 'side'); g(s.main, 'checkout', '-q', 'main')
    writeFileSync(join(s.main, 'a.txt'), 'main\n'); g(s.main, 'commit', '-q', '-am', 'main')
    try { g(s.main, 'merge', 'side') } catch { /* a real conflict */ }
    writeFileSync(join(s.main, 'a.txt'), 'RESOLVED BY THE HUMAN\n'); g(s.main, 'add', 'a.txt')
    const mh = g(s.main, 'rev-parse', 'MERGE_HEAD')
    expect(await human(s)).toMatchObject({ ok: false, kind: 'refused' })
    expect(g(s.main, 'rev-parse', 'MERGE_HEAD')).toBe(mh)
    expect(readFileSync(join(s.main, 'a.txt'), 'utf8')).toBe('RESOLVED BY THE HUMAN\n')
  })

  it('not on the base branch: refused; switched away after the status read: refused, the other branch untouched', async () => {
    const s = setup()
    g(s.main, 'checkout', '-q', '-b', 'dev'); g(s.main, 'checkout', '-q', 'main')
    let switched = false
    const out = await human(s, async (cwd, args, t) => { const r = await gitRun(cwd, args, t); if (args[0] === 'status' && !switched) { switched = true; g(s.main, 'checkout', '-q', 'dev') } return r })
    expect(switched).toBe(true)
    expect(out).toMatchObject({ ok: false })
    expect(g(s.main, 'rev-parse', 'dev')).toBe(g(s.main, 'rev-parse', 'main'))
  })

  it('a new conflict: found from objects, nothing started in the checkout, which stays clean at its tip; reported as a conflict', async () => {
    const s = setup()
    writeFileSync(join(s.main, 'b.txt'), 'b from main\n'); g(s.main, 'commit', '-q', '-am', 'main moved')
    const tip = g(s.main, 'rev-parse', 'HEAD')
    // r3: the conflict is found in Workspace's own tree; the checkout never had a merge started in it.
    const calls: string[][] = []
    const out = await human(s, async (cwd, args, t) => { calls.push([cwd, ...args]); return gitRun(cwd, args, t) })
    expect(out).toMatchObject({ ok: false, kind: 'conflict', checkout: s.main })
    if (!out.ok) expect(out.error).toMatch(/^branch does not merge on main at [0-9a-f]{9}: conflicts in b\.txt \(conflict\)$/)
    expect(calls.filter((c) => c[0] === s.main && c.includes('merge') && !c.includes('--ff-only'))).toEqual([])
    expect(g(s.main, 'rev-parse', 'HEAD')).toBe(tip)
    expect(g(s.main, 'status', '--porcelain')).toBe('')
  })

  it('a base checked out nowhere is not the human path (lanes.merge does it)', async () => {
    const s = setup()
    g(s.main, 'checkout', '-q', '-b', 'dev')
    expect(await human(s)).toMatchObject({ ok: false, kind: 'refused' })
  })
})

describe('435 S5a r2: who may merge (machine + service)', () => {
  const B: LaneBranch = { name: 'hw/w', head: 'c'.repeat(40), main: '/repo', baseBranch: 'main' }
  function svc(mergeBranch: NonNullable<LaneServicePorts['mergeBranch']> = vi.fn(async () => ({ ok: true as const, commit: 'e'.repeat(40) })), mergeInCheckoutPort: LaneServicePorts['mergeInCheckout'] = vi.fn(async () => ({ ok: true as const, commit: 'f'.repeat(40) })), over: Partial<LaneRecord> = {}) {
    const store = new MemoryLaneStore()
    const s = new LaneService({
      store, pane: (id) => ({ paneId: id, sessionId: 's-' + id, name: id, projectId: 'p', lastOutputAt: null }),
      brief: async () => ({ status: 'delivered', detail: '' }), runGate: async () => ({ ok: true, summary: 'merges clean', durationMs: 1 }),
      sha256: async () => null, fileExists: () => true, escalate: () => {}, inbox: () => {}, now: () => 10, log: { info() {}, warn() {} }, mergeBranch, mergeInCheckout: mergeInCheckoutPort,
    })
    store.put(passed(B, over))
    return { s, store, mergeBranch, mergeInCheckoutPort }
  }
  it.each([
    ['the author', 'p-owner', 'author-cannot-merge'],
    ['the reviewer', 'p-rev', 'reviewer-cannot-merge'],
    ['a stranger', 'p-x', 'not-integrator'],
  ])('%s is refused before git is touched', async (_l, by, code) => {
    const { s, mergeBranch } = svc()
    expect(await s.merge('435/s5', by)).toMatchObject({ ok: false, code })
    expect(mergeBranch).not.toHaveBeenCalled()
  })
  it('r8: a merge port that throws is a code and a sentence; its words (a path) go to the log only', async () => {
    const boom = async () => { throw new Error('spawn git ENOENT in /Users/someone/secret repo') }
    const { s } = svc(vi.fn(boom), vi.fn(boom))
    const agent = await s.merge('435/s5', 'p-int')
    expect(agent).toMatchObject({ ok: false, code: 'git', error: "the merge stopped with an error; the detail is in Workspace's log (merge-error)" })
    const human = await s.mergeInCheckout('435/s5')
    expect(human).toMatchObject({ ok: false, error: "the merge stopped with an error; the detail is in Workspace's log (merge-error)" })
    expect(JSON.stringify([agent, human])).not.toContain('/Users/someone')
  })
  it('no integrator and no lead: no pane may merge; only the human', async () => {
    const { s, mergeBranch } = svc(undefined, undefined, { integrator: null, lead: null })
    expect(await s.merge('435/s5', 'p-x')).toMatchObject({ ok: false, code: 'not-integrator', error: 'this lane has no integrator or lead: only a human merges it' })
    expect(mergeBranch).not.toHaveBeenCalled()
    expect(await s.merge('435/s5', null)).toMatchObject({ ok: true, lane: { state: 'staged' } })
  })
  it('no integrator: the lead may; a stranger still may not', async () => {
    const { s } = svc(undefined, undefined, { integrator: null })
    expect(await s.merge('435/s5', 'p-x')).toMatchObject({ ok: false, code: 'not-integrator' })
    expect(await s.merge('435/s5', 'p-lead')).toMatchObject({ ok: true })
  })
  it.each([['the integrator', 'p-int'], ['the lead', 'p-lead'], ['the human', null]])('%s merges a base checked out nowhere: staged with the merge recorded', async (_l, by) => {
    const { s } = svc()
    const r = await s.merge('435/s5', by)
    expect(r).toMatchObject({ ok: true, lane: { state: 'staged', artifacts: { merged: { commit: 'e'.repeat(40), into: 'main', by: by ?? 'human' } } } })
    if (r.ok) expect(r.lane.events.at(-1)).toMatchObject({ kind: 'merged' })
  })
  it('a base checked out in the human\'s checkout: the lane stays passed, marked ready to merge there; the human\'s Merge then stages it', async () => {
    const { s, store, mergeInCheckoutPort } = svc(vi.fn(async () => ({ ok: false as const, kind: 'ready', checkout: '/repo', error: 'main is checked out in /repo' })))
    const r = await s.merge('435/s5', 'p-int')
    expect(r).toMatchObject({ ok: true, note: 'main is checked out in /repo', lane: { state: 'passed', artifacts: { readyToMerge: { checkout: '/repo', by: 'p-int' } } } })
    if (r.ok) expect(r.lane.events.at(-1)).toMatchObject({ kind: 'ready-to-merge' })
    const m = await s.mergeInCheckout('435/s5')
    expect(mergeInCheckoutPort).toHaveBeenCalledTimes(1)
    expect(m).toMatchObject({ ok: true, lane: { state: 'staged', artifacts: { merged: { commit: 'f'.repeat(40), by: 'human' }, readyToMerge: null } } })
    expect(store.get('435/s5')!.state).toBe('staged')
  })
  it('the human\'s Merge refused (dirty, in progress) changes nothing; a conflict sends the lane back as a rebase', async () => {
    const d = svc(undefined, vi.fn(async () => ({ ok: false as const, kind: 'refused', error: '/repo has unsaved changes (a.txt)' })))
    expect(await d.s.mergeInCheckout('435/s5')).toMatchObject({ ok: false, code: 'merge-refused', error: '/repo has unsaved changes (a.txt)' })
    expect(d.store.get('435/s5')!.state).toBe('passed')
    const c = svc(undefined, vi.fn(async () => ({ ok: false as const, kind: 'conflict', error: 'branch does not merge on main: conflicts in b.txt' })))
    expect(await c.s.mergeInCheckout('435/s5')).toMatchObject({ ok: true, lane: { state: 'failed', required: ['rebase: branch does not merge on main: conflicts in b.txt'] } })
  })
  it('a conflict at merge time sends the lane back as a rebase; a moved branch changes nothing', async () => {
    const c = svc(vi.fn(async () => ({ ok: false as const, kind: 'conflict', error: 'branch does not merge on main: conflicts in b.txt' })))
    expect(await c.s.merge('435/s5', 'p-int')).toMatchObject({ ok: true, lane: { state: 'failed', required: ['rebase: branch does not merge on main: conflicts in b.txt'] } })
    const m = svc(vi.fn(async () => ({ ok: false as const, kind: 'moved', error: 'hw/w moved after the PASS' })))
    expect(await m.s.merge('435/s5', 'p-int')).toMatchObject({ ok: false, code: 'branch-moved' })
    expect(m.store.get('435/s5')!.state).toBe('passed')
  })
  it('a branch lane cannot be staged without its merge; a patch lane cannot be merged; a visible lane needs Approve', () => {
    expect(transition(passed(B), { type: 'stage', by: 'p-int' }, 2)).toMatchObject({ ok: false, error: 'a branch lane is merged, not staged: workspace.lanes.merge({ id }) merges its PASSed commit' })
    const patch = { ...passed(B), artifacts: { ...passed(B).artifacts, branch: null } }
    expect(transition(patch, { type: 'merge', by: 'p-int', commit: 'e'.repeat(40) }, 2)).toMatchObject({ ok: false, code: 'not-a-branch-lane' })
    expect(transition(passed(B, { visible: true }), { type: 'merge', by: 'p-int', commit: 'e'.repeat(40) }, 2)).toMatchObject({ ok: false, code: 'judge-pending' })
    expect(transition(passed(B, { visible: true }), { type: 'merge', by: 'human', human: true, commit: 'e'.repeat(40) }, 2)).toMatchObject({ ok: true })
  })
})
