import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { gitRun, repoFacts } from '../worker-trees/host'
import { mergeLaneBranch, resolveLaneBranch, runBranchGate } from './branch'
import { newLane } from './machine'
import type { LaneBranch, LaneRecord } from './schema'

/** 449 s1, item 2 (BirdBite release/impersonation-stop, 20 Oct): the lane's base was a linked worktree ON the delivered
 *  branch; the merge check took the MAIN checkout's branch (docs/master-plan-v33) and failed as a rebase, while the
 *  release target (origin/main) merged clean. The target is now: the lane's own `target` (lanes.create / repoint), else
 *  the owner's tree's base branch, else the base folder's OWN branch, else the repository's default branch. */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-449-target-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()
let n = 0
/** BirdBite's shape: the main checkout is on `docs/plan` (its AuthContext conflicts with the fix); `origin/main` (the
 *  default branch) and `release/x` do not; the fix lives in a linked worktree `imp` on `fix/imp`. */
function setup(opts: { originHead?: boolean } = {}) {
  const main = join(root, 'repo' + n), imp = join(root, 'imp' + n), rel = join(root, 'rel' + n++)
  mkdirSync(main)
  g(main, 'init', '-q', '-b', 'main'); writeFileSync(join(main, 'AuthContext.tsx'), 'v0\n'); g(main, 'add', '.'); g(main, 'commit', '-q', '-m', 'init')
  const init = g(main, 'rev-parse', 'HEAD')
  g(main, 'update-ref', 'refs/remotes/origin/main', init)
  if (opts.originHead !== false) g(main, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  g(main, 'branch', 'release/x')
  g(main, 'checkout', '-q', '-b', 'docs/plan'); writeFileSync(join(main, 'AuthContext.tsx'), 'docs\n'); g(main, 'commit', '-q', '-am', 'docs')
  g(main, 'worktree', 'add', '-q', '-b', 'fix/imp', imp, init)
  writeFileSync(join(imp, 'AuthContext.tsx'), 'fix\n'); g(imp, 'commit', '-q', '-am', 'fix')
  g(main, 'worktree', 'add', '-q', rel, 'release/x')
  return { main, imp, rel, init, head: g(imp, 'rev-parse', 'HEAD') }
}
const facts = (d: string) => repoFacts(d, gitRun)
const resolve = (laneBase: string, target?: string | null, ownerIsolation: Parameters<typeof resolveLaneBranch>[0]['ownerIsolation'] = null) =>
  resolveLaneBranch({ laneBase, branch: 'fix/imp', ownerIsolation, git: gitRun, facts, target })
function laneOf(b: LaneBranch): LaneRecord {
  const r = newLane({ id: 'release/impersonation-stop', title: 'Imp', project: 'p', release: null, owner: { paneId: 'p-o', sessionId: 's', name: 'Mila' }, reviewer: { paneId: 'p-r', sessionId: 's2', name: 'Hana' }, integrator: null, lead: { paneId: 'p-lead', sessionId: 's3', name: 'BigLead' }, base: b.main, baseSha: null, brief: '/B.md', gate: '' }, 1)
  return { ...r, state: 'passed', artifacts: { ...r.artifacts, sha: b.head, branch: b, report: '/R.md', review: '/REV.md' } }
}

describe('449 s1: the merge check uses the lane\'s base, or its target — never the main checkout\'s branch', () => {
  it('the live case: base = a linked worktree on the delivered branch → the repository\'s default branch (origin/main), said in the note; it merges clean', async () => {
    const s = setup()
    const r = await resolve(s.imp)
    expect(r).toMatchObject({ ok: true, branch: { name: 'fix/imp', head: s.head, main: s.main, baseBranch: 'origin/main', baseRef: 'refs/remotes/origin/main' } })
    if (!r.ok) return
    expect(r.note).toMatch(/merges into origin\/main, the repository's default branch/)
    expect(r.note).toMatch(/workspace\.lanes\.repoint/)
    const gate = await runBranchGate({ r: { ...laneOf(r.branch), state: 'delivered' }, base: join(root, 'ud' + n++), git: gitRun, runGate: async () => ({ ok: true, output: '' }) })
    expect(gate).toMatchObject({ ok: true, baseTip: s.init })
    expect(gate.summary).toMatch(/^merges clean on origin\/main at /)
  })

  it('base = a linked worktree on another branch → THAT branch (the base\'s own), not the main checkout\'s', async () => {
    const s = setup()
    expect(await resolve(s.rel)).toMatchObject({ ok: true, branch: { baseBranch: 'release/x' } })
  })

  it('base = the main checkout → its branch, as before (no baseRef: refs/heads/<branch>)', async () => {
    const s = setup()
    const r = await resolve(s.main)
    expect(r).toMatchObject({ ok: true, branch: { baseBranch: 'docs/plan' } })
    if (r.ok) expect(r.branch.baseRef).toBeUndefined()
  })

  it('an explicit target wins over the base and over the owner\'s tree; a local one or a remote-tracking one; a missing one is refused', async () => {
    const s = setup()
    expect(await resolve(s.imp, 'main')).toMatchObject({ ok: true, branch: { baseBranch: 'main' } })
    expect(await resolve(s.main, 'origin/main')).toMatchObject({ ok: true, branch: { baseBranch: 'origin/main', baseRef: 'refs/remotes/origin/main' } })
    const iso = { mode: 'tree' as const, tree: s.imp, branch: 'fix/imp', baseBranch: 'docs/plan', baseSha: 'x', main: s.main, at: 1 }
    expect(await resolve(s.main, 'release/x', iso)).toMatchObject({ ok: true, branch: { baseBranch: 'release/x' } })
    expect(await resolve(s.main, null, iso)).toMatchObject({ ok: true, branch: { baseBranch: 'docs/plan' } })
    const missing = await resolve(s.imp, 'origin/nope')
    expect(missing).toEqual({ ok: false, error: "(no-target-branch) the lane's target origin/nope is not a branch in the lane's repository: your lead sets it with workspace.lanes.repoint({ id, target })" })
  })

  it('no target, base on the delivered branch, no default branch: refused in words (never the main checkout\'s branch)', async () => {
    const s = setup({ originHead: false })
    const r = await resolve(s.imp)
    expect(r).toEqual({ ok: false, error: "(no-target) the lane's base is on fix/imp itself, so it names no branch to merge into: your lead sets one with workspace.lanes.repoint({ id, target })" })
  })

  it('a remote-tracking target is checked, never merged into: lanes.merge refuses with nothing changed', async () => {
    const s = setup()
    const r = await resolve(s.imp)
    if (!r.ok) throw new Error(r.error)
    const before = g(s.main, 'rev-parse', 'refs/remotes/origin/main')
    const out = await mergeLaneBranch({ r: laneOf(r.branch), base: join(root, 'ud' + n++), git: gitRun })
    expect(out).toMatchObject({ ok: false, kind: 'refused', code: 'remote-target' })
    expect(g(s.main, 'rev-parse', 'refs/remotes/origin/main')).toBe(before)
  })
})
