import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { gitRun, repoFacts } from '../worker-trees/host'
import { INTEGRATION_DIR, resolveLaneBranch, runBranchGate } from './branch'
import { briefFor } from './events'
import { newLane, transition } from './machine'
import type { LaneBranch, LaneRecord } from './schema'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'

/** 435 S4: a lane delivered as a branch. Real git for the resolve and the merge check; the machine, the service and the
 *  briefs with fakes. */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-435-s4-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()
let n = 0
/** main with a.txt; a worker branch `hw/w` in a tree beside it with one commit changing b.txt. */
function setup(): { main: string; tree: string; head: string } {
  const main = join(root, 'main' + n), tree = join(root, 'tree' + n++)
  mkdirSync(main)
  g(main, 'init', '-q', '-b', 'main'); writeFileSync(join(main, 'a.txt'), 'a\n'); writeFileSync(join(main, 'b.txt'), 'b\n'); g(main, 'add', '.'); g(main, 'commit', '-q', '-m', 'init')
  g(main, 'worktree', 'add', '-q', '-b', 'hw/w', tree)
  writeFileSync(join(tree, 'b.txt'), 'b from the worker\n'); g(tree, 'commit', '-q', '-am', 'worker')
  return { main, tree, head: g(tree, 'rev-parse', 'HEAD') }
}
const facts = (d: string) => repoFacts(d, gitRun)
const iso = (s: { main: string; tree: string }) => ({ mode: 'tree' as const, tree: s.tree, branch: 'hw/w', baseBranch: 'main', baseSha: 'x', main: s.main, at: 1 })
function laneOf(b: LaneBranch, gate = ''): LaneRecord {
  const r = newLane({ id: '435/s4', title: 'S4', project: 'p', release: null, owner: { paneId: 'p-owner', sessionId: 's', name: 'Ada' }, reviewer: { paneId: 'p-rev', sessionId: 's2', name: 'Quill' }, integrator: { paneId: 'p-lead', sessionId: 's3', name: 'Lena' }, base: b.main, baseSha: null, brief: '/B.md', gate }, 1)
  return { ...r, state: 'delivered', artifacts: { ...r.artifacts, sha: b.head, branch: b, report: '/R.md' } }
}

describe('435 S4: resolveLaneBranch', () => {
  it('the owner\'s tree branch: its main and base branch, its HEAD pinned', async () => {
    const s = setup()
    const r = await resolveLaneBranch({ laneBase: s.main, branch: 'hw/w', ownerIsolation: iso(s), git: gitRun, facts })
    expect(r).toEqual({ ok: true, branch: { name: 'hw/w', head: s.head, main: s.main, baseBranch: 'main' } })
  })
  it('uncommitted work in the tree is said: only the commits are delivered', async () => {
    const s = setup()
    writeFileSync(join(s.tree, 'draft.txt'), 'x')
    const r = await resolveLaneBranch({ laneBase: s.main, branch: 'hw/w', ownerIsolation: iso(s), git: gitRun, facts })
    expect(r).toMatchObject({ ok: true, note: `Your tree has uncommitted changes: only the commits up to ${s.head.slice(0, 9)} are delivered.` })
  })
  it.each([
    ['a branch that does not exist', 'hw/nope', /^\(no-branch\) branch hw\/nope does not exist in the lane's repository$/],
    ['the base branch itself', 'main', /is the branch it would merge into/],
  ])('refused: %s', async (_l, branch, err) => {
    const s = setup()
    const r = await resolveLaneBranch({ laneBase: s.main, branch, ownerIsolation: null, git: gitRun, facts })
    expect(r.ok).toBe(false); if (!r.ok) expect(r.error).toMatch(err)
  })
  it('refused: a branch with no commit beyond its base; a base that is not a repository', async () => {
    const s = setup()
    g(s.main, 'branch', 'hw/empty')
    expect(await resolveLaneBranch({ laneBase: s.main, branch: 'hw/empty', ownerIsolation: null, git: gitRun, facts })).toEqual({ ok: false, error: 'hw/empty has no commit beyond main: commit your work on it first' })
    const plain = join(root, 'plain' + n++); mkdirSync(plain)
    const r = await resolveLaneBranch({ laneBase: plain, branch: 'hw/w', ownerIsolation: null, git: gitRun, facts })
    expect(r.ok).toBe(false); if (!r.ok) expect(r.error).toMatch(/is not a git repository with a main checkout: deliver a patch instead/)
  })
})

describe('435 S4: runBranchGate (the merge check on the base\'s CURRENT tip)', () => {
  const resolve = async (s: { main: string; tree: string }) => { const r = await resolveLaneBranch({ laneBase: s.main, branch: 'hw/w', ownerIsolation: iso(s), git: gitRun, facts }); if (!r.ok) throw new Error(r.error); return r.branch }
  const base = () => join(root, 'ud' + n++)

  it('merges clean: green, what to compare in words (no shell command) in the summary, the human\'s checkout and the worker\'s tree untouched, the integration tree gone', async () => {
    const s = setup(), b = await resolve(s), ud = base()
    const mainHead = g(s.main, 'rev-parse', 'HEAD')
    const out = await runBranchGate({ r: laneOf(b), base: ud, git: gitRun, runGate: async () => ({ ok: true, output: '' }) })
    expect(out.ok).toBe(true)
    expect(out.summary).toBe(`merges clean on main at ${mainHead.slice(0, 9)} (hw/w @${s.head.slice(0, 9)}). To read it: compare branch hw/w at ${s.head.slice(0, 12)} with main.`)
    expect(out.summary).not.toContain(s.main)
    expect(g(s.main, 'rev-parse', 'HEAD')).toBe(mainHead)
    expect(g(s.main, 'status', '--porcelain')).toBe('')
    expect(readFileSync(join(s.main, 'b.txt'), 'utf8')).toBe('b\n')
    expect(g(s.tree, 'rev-parse', 'HEAD')).toBe(s.head)
    expect(g(s.main, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9))).toEqual([s.main, s.tree])
  })

  it('the base moved and conflicts: "branch does not merge on main at <tip>: conflicts in b.txt" (a rebase for the machine)', async () => {
    const s = setup(), b = await resolve(s), ud = base()
    writeFileSync(join(s.main, 'b.txt'), 'b from main\n'); g(s.main, 'commit', '-q', '-am', 'main moved')
    const tip = g(s.main, 'rev-parse', 'HEAD').slice(0, 9)
    const out = await runBranchGate({ r: laneOf(b), base: ud, git: gitRun, runGate: async () => ({ ok: true, output: '' }) })
    expect(out).toMatchObject({ ok: false, summary: `branch does not merge on main at ${tip}: conflicts in b.txt` })
    expect(g(s.main, 'status', '--porcelain')).toBe('')
    expect(g(s.main, 'worktree', 'list').split('\n')).toHaveLength(2)
  })

  it('the base moved without a conflict: checked against the new tip, green', async () => {
    const s = setup(), b = await resolve(s), ud = base()
    writeFileSync(join(s.main, 'a.txt'), 'a moved\n'); g(s.main, 'commit', '-q', '-am', 'main moved')
    const out = await runBranchGate({ r: laneOf(b), base: ud, git: gitRun, runGate: async () => ({ ok: true, output: '' }) })
    expect(out.ok).toBe(true)
    expect(out.summary).toContain(`at ${g(s.main, 'rev-parse', 'HEAD').slice(0, 9)}`)
  })

  it('the gate command runs on the MERGED tree; red keeps that tree for the reviewer until the next check', async () => {
    const s = setup(), b = await resolve(s), ud = base()
    let seen = ''
    const red = await runBranchGate({ r: laneOf(b, 'cat b.txt'), base: ud, git: gitRun, runGate: async (cwd) => { seen = readFileSync(join(cwd, 'b.txt'), 'utf8'); return { ok: false, output: 'test failed' } } })
    expect(seen).toBe('b from the worker\n')
    expect(red).toMatchObject({ ok: false })
    // r4 (ruling 2): the gate's output is the gate log, never in the summary.
    expect(red.summary).toContain('tests failed on the merged tree')
    expect(red.summary).not.toContain('test failed')
    expect(red.gateLog).toBe('test failed')
    expect(red.clone && existsSync(red.clone)).toBe(true)
    expect(red.clone!.startsWith(join(ud, INTEGRATION_DIR))).toBe(true)
    const green = await runBranchGate({ r: laneOf(b, 'true'), base: ud, git: gitRun, runGate: async () => ({ ok: true, output: 'all green' }) })
    expect(green.ok).toBe(true)
    expect(existsSync(red.clone!)).toBe(false)
    expect(g(s.main, 'worktree', 'list').split('\n')).toHaveLength(2)
  })
})

describe('435 S4: the machine and the service', () => {
  const B: LaneBranch = { name: 'hw/w', head: 'c'.repeat(40), main: '/repo', baseBranch: 'main' }
  const fresh = (gate = '') => newLane({ id: '435/s4', title: 'S4', project: 'p', release: null, owner: { paneId: 'p-owner', sessionId: 's', name: 'Ada' }, reviewer: { paneId: 'p-rev', sessionId: 's2', name: 'Quill' }, integrator: { paneId: 'p-lead', sessionId: 's3', name: 'Lena' }, base: '/repo', baseSha: null, brief: '/B.md', gate }, 1)
  const ok = (t: ReturnType<typeof transition>) => { if (!t.ok) throw new Error(t.error); return t }

  it('a branch delivery pins the head, always runs the merge check (even with no gate command), and a PASS waits for it', () => {
    const t = ok(transition(fresh(''), { type: 'deliver', by: 'p-owner', branch: B, report: '/R.md' }, 2))
    expect(t.effects).toEqual([{ kind: 'run-gate' }])
    expect(t.record.artifacts).toMatchObject({ patch: null, sha: B.head, branch: B, report: '/R.md' })
    expect(transition(t.record, { type: 'review', by: 'p-rev', verdict: 'PASS', reviewPath: '/V.md' }, 3)).toMatchObject({ ok: false, code: 'gate-pending', error: 'the merge check is still running; its result unlocks the verdict' })
  })
  it('a conflict is a rebase (no round spent); a PASS on a red check is a FAIL', () => {
    const d = ok(transition(fresh(''), { type: 'deliver', by: 'p-owner', branch: B, report: '/R.md' }, 2)).record
    const reb = ok(transition(d, { type: 'gate', ok: false, summary: 'branch does not merge on main at abc: conflicts in b.txt', durationMs: 1 }, 3))
    expect(reb.record).toMatchObject({ state: 'failed', round: 1, required: ['rebase: branch does not merge on main at abc: conflicts in b.txt'] })
    expect(reb.effects).toEqual([{ kind: 'brief-owner-rebase' }])
    const again = ok(transition(reb.record, { type: 'deliver', by: 'p-owner', branch: { ...B, head: 'd'.repeat(40) }, report: '/R.md' }, 4)).record
    expect(again.round).toBe(1)
    const reviewing = ok(transition(again, { type: 'gate', ok: false, summary: 'merges clean on main at x\ngate failed on the merged tree:\nboom', durationMs: 1 }, 5)).record
    expect(ok(transition(reviewing, { type: 'review', by: 'p-rev', verdict: 'PASS', reviewPath: '/V.md' }, 6)).record.state).toBe('failed')
  })
  it('the briefs: the reviewer gets the branch, what to compare in words and "never merge it yourself"; the owner\'s fix and rebase name the branch; the integrator merges exactly the head', () => {
    const d = ok(transition(fresh(''), { type: 'deliver', by: 'p-owner', branch: B, report: '/R.md' }, 2)).record
    const rv = ok(transition(d, { type: 'gate', ok: true, summary: 'merges clean on main at 123456789 (hw/w @ccccccccc). Diff: …', durationMs: 1 }, 3)).record
    const rev = briefFor(rv, { kind: 'brief-reviewer-delivered' })!.text
    expect(rev).toContain(`Branch: hw/w at ${'c'.repeat(12)} (merges into main).`)
    expect(rev).toContain(`To read it: compare branch hw/w at ${'c'.repeat(12)} with main.`)
    expect(rev).not.toMatch(/git -C|\/repo/)
    expect(rev).toContain('never merge it yourself')
    const reb = ok(transition(d, { type: 'gate', ok: false, summary: 'branch does not merge on main at abc: conflicts in b.txt', durationMs: 1 }, 3)).record
    expect(briefFor(reb, { kind: 'brief-owner-rebase' })!.text).toContain("hw/w does not merge on main's current tip (round 1; no review round spent) — conflicts in b.txt. In your tree, rebase or merge main into your branch")
    const failed = ok(transition(rv, { type: 'review', by: 'p-rev', verdict: 'FAIL', reviewPath: '/V.md', required: ['x'] }, 4)).record
    expect(briefFor(failed, { kind: 'brief-owner-failed' })!.text).toContain('commit them on hw/w, then deliver again with workspace.lanes.deliver({ id, branch: "hw/w", report }).')
    const passed = ok(transition(rv, { type: 'review', by: 'p-rev', verdict: 'PASS', reviewPath: '/V.md' }, 4)).record
    expect(briefFor(passed, { kind: 'brief-integrator-passed' })!.text).toContain('Merge exactly that commit: workspace.lanes.merge({ id: "435/s4" }). The author never merges it.')
  })

  function service(resolveBranch?: LaneServicePorts['resolveBranch']) {
    const store = new MemoryLaneStore()
    const svc = new LaneService({
      store, pane: (id) => ({ paneId: id, sessionId: 's-' + id, name: id, projectId: 'p', lastOutputAt: null }),
      brief: async () => ({ status: 'delivered', detail: '' }), runGate: async () => ({ ok: true, summary: 'merges clean', durationMs: 1 }),
      sha256: async () => null, fileExists: (p) => ['/R.md', '/B.md', '/repo'].includes(p), escalate: () => {}, inbox: () => {}, now: () => 10,
      log: { info() {}, warn() {} }, ...(resolveBranch ? { resolveBranch } : {}),
    })
    return { svc, store }
  }
  const make = async (s: LaneService) => { const c = await s.create({ id: '435/s4', title: 'S4', owner: 'p-owner', reviewer: 'p-rev', integrator: 'p-lead', base: '/repo', brief: '/B.md' }, 'p-lead'); if (!c.ok) throw new Error(c.error) }

  it('the service: branch XOR patch; owner only; the resolver decides; its note travels with the result', async () => {
    const { svc } = service(async (_l, owner, branch) => (branch === 'hw/w' && owner === 'p-owner' ? { ok: true, branch: B, note: 'Your tree has uncommitted changes: only the commits up to ccccccccc are delivered.' } : { ok: false, error: `branch ${branch} does not exist in /repo` }))
    await make(svc)
    expect(await svc.deliver('435/s4', { branch: 'hw/w', patch: '/p.patch', sha: 'a'.repeat(64), report: '/R.md' }, 'p-owner')).toMatchObject({ ok: false, error: 'deliver either { branch, report } or { patch, sha, report }, not both' })
    expect(await svc.deliver('435/s4', { branch: 'hw/w', report: '/R.md' }, 'p-rev')).toMatchObject({ ok: false, code: 'not-owner' })
    expect(await svc.deliver('435/s4', { branch: 'hw/../x', report: '/R.md' }, 'p-owner')).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await svc.deliver('435/s4', { branch: 'hw/nope', report: '/R.md' }, 'p-owner')).toMatchObject({ ok: false, error: 'branch hw/nope does not exist in /repo' })
    // 482: the docs line is given here so the resolver's note travels alone (a missing docs line adds its own reminder).
    const ok1 = await svc.deliver('435/s4', { branch: 'hw/w', report: '/R.md', docs: 'none — test fixture' }, 'p-owner')
    expect(ok1).toMatchObject({ ok: true, note: 'Your tree has uncommitted changes: only the commits up to ccccccccc are delivered.' })
    if (ok1.ok) expect(ok1.lane.artifacts.branch).toEqual(B)
  })
  it('without a resolver (an older host) a branch delivery is refused in words', async () => {
    const { svc } = service()
    await make(svc)
    expect(await svc.deliver('435/s4', { branch: 'hw/w', report: '/R.md' }, 'p-owner')).toMatchObject({ ok: false, error: 'branch delivery is not available here; deliver a patch' })
  })
})
