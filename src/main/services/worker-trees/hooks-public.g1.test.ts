import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'

/** G1 A3 r2 (Codex item 4): Workspace's own git calls in a public build run no repository hook. A clone may configure
 *  `core.hooksPath` to a committed folder; `git worktree add` then runs its post-checkout, and a ref move its
 *  reference-transaction hook, before anything else Workspace does. Both are project code nobody chose to run. The
 *  founder build keeps git's behaviour (that case also proves the hook is live in the fixture). */
const f = vi.hoisted(() => ({ founder: false }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'founderTools' ? f.founder : Reflect.get(t, k) }) }
})
vi.mock('../login-env', () => ({ getCachedLoginEnv: () => null }))
import { gitRun, workerTree } from './host'
import { gitWithEnv } from '../lanes/ship-proof'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-g1-hooks-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
afterEach(() => { f.founder = false })
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()
let n = 0

/** A repository whose committed `.githooks/` is its configured hooks folder; every hook appends its name to MARK. */
function project(): { dir: string; mark: string } {
  const dir = join(root, `p${++n}`)
  const mark = join(root, `hooks-ran-${n}`)
  mkdirSync(join(dir, '.githooks'), { recursive: true })
  const hook = `#!/bin/sh\necho "$(basename "$0")" >> '${mark}'\n`
  for (const name of ['post-checkout', 'reference-transaction']) { writeFileSync(join(dir, '.githooks', name), hook); chmodSync(join(dir, '.githooks', name), 0o755) }
  writeFileSync(join(dir, 'a.txt'), 'a\n')
  g(dir, 'init', '-q', '-b', 'main'); g(dir, 'add', '.'); g(dir, 'commit', '-q', '-m', 'init')
  g(dir, 'config', 'core.hooksPath', '.githooks')
  if (existsSync(mark)) rmSync(mark)
  return { dir, mark }
}
const ran = (mark: string) => existsSync(mark) ? readFileSync(mark, 'utf8').split('\n').filter(Boolean) : []
const spawnTree = (dir: string, ud: string) => workerTree({
  cwd: dir, projectId: 'p', label: 'w', unique: `u${n}`, base: join(root, ud), pressure: () => 'ok',
  kind: 'claude', isolate: true, lead: false, sideRole: false, resume: false, spawnedByAgent: true,
})

describe('G1 A3 r2: public build, no repository hook runs', () => {
  it("a worker tree is made (git worktree add) and the repository's post-checkout never runs", async () => {
    const p = project()
    const out = await spawnTree(p.dir, 'ud-public')
    expect(out.isolation?.mode).toBe('tree')
    expect(ran(p.mark)).toEqual([])
  })

  it("the integration tree's detached add and a ref move (the lanes' merge) run no hook either", async () => {
    const p = project()
    expect((await gitRun(p.dir, ['worktree', 'add', '--detach', join(root, `int${n}`), 'HEAD'])).ok).toBe(true)
    expect((await gitRun(p.dir, ['update-ref', 'refs/heads/x', 'HEAD'])).ok).toBe(true)
    expect((await gitWithEnv(p.dir, ['update-ref', 'refs/heads/y', 'HEAD'], {})).ok).toBe(true)
    expect(ran(p.mark)).toEqual([])
  })
})

describe('G1 A3 r2: founder build, unchanged', () => {
  it('the same calls run the hooks as git does (the probe sees them)', async () => {
    f.founder = true
    const p = project()
    const out = await spawnTree(p.dir, 'ud-founder')
    expect(out.isolation?.mode).toBe('tree')
    expect(ran(p.mark)).toContain('post-checkout')
    rmSync(p.mark)
    expect((await gitRun(p.dir, ['update-ref', 'refs/heads/x', 'HEAD'])).ok).toBe(true)
    expect(ran(p.mark)).toContain('reference-transaction')
  })
})
