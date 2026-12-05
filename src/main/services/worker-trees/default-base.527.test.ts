import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { repoFacts, workerTree, type WorkerTreeInput } from './host'

/** 527 (BirdBite, 29 Oct): an isolated worker's tree branched from whatever the main checkout had checked out
 *  (docs/master-plan-v33 at 772ca85c1), so its lane merged into that branch and failed its gate on unrelated
 *  conflicts. A tree now starts from the project's default branch (origin/HEAD, as a local branch). */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-527-base-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()
const input = (cwd: string, over: Partial<WorkerTreeInput> = {}): WorkerTreeInput => ({
  cwd, projectId: 'p1', label: 'Ava V.', unique: 'u1', base: join(root, 'userdata'), pressure: () => 'ok', now: () => 7,
  kind: 'claude', isolate: true, lead: false, sideRole: false, resume: false, spawnedByAgent: true, ...over,
})

/** main at A, a docs branch one commit further at B and checked out; origin/HEAD → origin/main (at A) when `remote`. */
function project(name: string, { remote = true }: { remote?: boolean } = {}) {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  g(dir, 'init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'a.txt'), 'a\n'); g(dir, 'add', 'a.txt'); g(dir, 'commit', '-q', '-m', 'init')
  const a = g(dir, 'rev-parse', 'HEAD')
  g(dir, 'checkout', '-q', '-b', 'docs/master-plan-v33')
  writeFileSync(join(dir, 'plan.md'), 'v33\n'); g(dir, 'add', 'plan.md'); g(dir, 'commit', '-q', '-m', 'plan')
  const b = g(dir, 'rev-parse', 'HEAD')
  if (remote) {
    g(dir, 'update-ref', 'refs/remotes/origin/main', a)
    g(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  }
  return { dir, a, b }
}

describe('527: an isolated tree starts from the default branch, not the checkout\'s current one', () => {
  it('main checkout on docs/master-plan-v33: the tree is on main\'s commit and records main as its base', async () => {
    const p = project('docs-checked-out')
    expect(await repoFacts(p.dir)).toMatchObject({ branch: 'docs/master-plan-v33', headSha: p.b, defaultBranch: 'main', defaultSha: p.a })
    const out = await workerTree(input(p.dir, { unique: 'docs' }))
    expect(out.isolation).toMatchObject({ mode: 'tree', baseBranch: 'main', baseSha: p.a, main: p.dir })
    const tree = (out.isolation as { tree: string }).tree
    expect(g(tree, 'rev-parse', 'HEAD')).toBe(p.a)
    // The main checkout is untouched.
    expect(g(p.dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('docs/master-plan-v33')
  })

  it('a detached main checkout still gets a tree when there is a default branch', async () => {
    const p = project('detached')
    g(p.dir, 'checkout', '-q', '--detach')
    const out = await workerTree(input(p.dir, { unique: 'detached' }))
    expect(out.isolation).toMatchObject({ mode: 'tree', baseBranch: 'main', baseSha: p.a })
  })

  it('no origin/HEAD, or no local branch of its name: as before, the checkout\'s branch at HEAD', async () => {
    const none = project('no-remote', { remote: false })
    expect((await repoFacts(none.dir)).defaultBranch).toBeNull()
    expect((await workerTree(input(none.dir, { unique: 'none' }))).isolation).toMatchObject({ mode: 'tree', baseBranch: 'docs/master-plan-v33', baseSha: none.b })
    const gone = project('no-local-main')
    g(gone.dir, 'branch', '-q', '-D', 'main')
    expect((await repoFacts(gone.dir)).defaultBranch).toBeNull()
    expect((await workerTree(input(gone.dir, { unique: 'gone' }))).isolation).toMatchObject({ mode: 'tree', baseBranch: 'docs/master-plan-v33', baseSha: gone.b })
  })
})

describe('571: a tree starts from the freshest base, or the one the lead named', () => {
  it('origin is ahead of a stale local main: the tree is on origin\'s commit, and the base it records is origin/main', async () => {
    const p = project('origin-ahead')
    g(p.dir, 'checkout', '-q', 'main')
    writeFileSync(join(p.dir, 'b.txt'), 'b\n'); g(p.dir, 'add', 'b.txt'); g(p.dir, 'commit', '-q', '-m', 'upstream')
    const upstream = g(p.dir, 'rev-parse', 'HEAD')
    g(p.dir, 'update-ref', 'refs/remotes/origin/main', upstream)
    g(p.dir, 'reset', '-q', '--hard', p.a) // the local main the founder's checkout left behind
    const out = await workerTree(input(p.dir, { unique: 'fresh1' }))
    expect(out.isolation).toMatchObject({ mode: 'tree', baseBranch: 'origin/main', baseSha: upstream })
    expect(g((out.isolation as { tree: string }).tree, 'rev-parse', 'HEAD')).toBe(upstream)
    expect(g(p.dir, 'rev-parse', 'refs/heads/main')).toBe(p.a) // the local branch is never moved
  })

  it('local main is ahead of origin (unpushed work): local stays the base', async () => {
    const p = project('local-ahead')
    g(p.dir, 'checkout', '-q', 'main')
    writeFileSync(join(p.dir, 'c.txt'), 'c\n'); g(p.dir, 'add', 'c.txt'); g(p.dir, 'commit', '-q', '-m', 'local')
    const local = g(p.dir, 'rev-parse', 'HEAD')
    expect(await repoFacts(p.dir, undefined, {})).toMatchObject({ defaultBranch: 'main', defaultSha: local })
  })

  it('diverged: local stays the base; which side is fresher is not ours to guess', async () => {
    const p = project('diverged')
    g(p.dir, 'checkout', '-q', 'main')
    writeFileSync(join(p.dir, 'u.txt'), 'u\n'); g(p.dir, 'add', 'u.txt'); g(p.dir, 'commit', '-q', '-m', 'upstream')
    g(p.dir, 'update-ref', 'refs/remotes/origin/main', g(p.dir, 'rev-parse', 'HEAD'))
    g(p.dir, 'reset', '-q', '--hard', p.a)
    writeFileSync(join(p.dir, 'l.txt'), 'l\n'); g(p.dir, 'add', 'l.txt'); g(p.dir, 'commit', '-q', '-m', 'local')
    expect(await repoFacts(p.dir, undefined, {})).toMatchObject({ defaultBranch: 'main', defaultSha: g(p.dir, 'rev-parse', 'HEAD') })
  })

  it('a stale read for anything but a spawn stays as it was: no fetch, no origin', async () => {
    const calls: string[][] = []
    const p = project('no-fetch')
    const git = async (cwd: string, args: string[]) => { calls.push(args); try { return { ok: true, out: g(cwd, ...args), err: '' } } catch { return { ok: false, out: '', err: 'x' } } }
    await repoFacts(p.dir, git)
    expect(calls.some((a) => a[0] === 'fetch')).toBe(false)
    await repoFacts(p.dir, git, {})
    expect(calls.some((a) => a[0] === 'fetch')).toBe(true)
  })

  it('a base the lead names wins, and the tree and its record follow it (lane 571 itself was cut from a stale main)', async () => {
    const p = project('named-base')
    // Neither HEAD (docs, at B) nor the default branch's name: only the named branch's own commit can pass.
    g(p.dir, 'branch', 'auto/release328.1-integration', p.a)
    const out = await workerTree(input(p.dir, { unique: 'named1', baseBranch: 'auto/release328.1-integration' }))
    expect(out.isolation).toMatchObject({ mode: 'tree', baseBranch: 'auto/release328.1-integration', baseSha: p.a })
    expect(g((out.isolation as { tree: string }).tree, 'rev-parse', 'HEAD')).toBe(p.a)
  })

  it('a named base that does not exist is said, never swapped for another', async () => {
    const p = project('named-missing')
    const out = await workerTree(input(p.dir, { unique: 'named2', baseBranch: 'nope' }))
    expect(out.isolation).toMatchObject({ mode: 'shared', detail: expect.stringContaining('base nope does not exist') })
  })
})
