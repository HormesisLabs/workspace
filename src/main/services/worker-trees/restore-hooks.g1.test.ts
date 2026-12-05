import { afterEach, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { execFileSync } from 'child_process'

/** G1 A3 r3 (Codex r2 item 1): unarchiving a reclaimed pane restores its worktree; the restore fetches the rescue
 *  bundle into refs and may recreate the branch in the project's main repository, through reclaim-files' own git
 *  runner. A configured reference-transaction hook must not run there in a public build. Founder build: git's own
 *  behaviour (that case proves the hook is live in the fixture). Fixture as reclaim.717.test.ts. */
const f = vi.hoisted(() => ({ founder: false }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'founderTools' ? f.founder : Reflect.get(t, k) }) }
})
import { sealTreeRecord, treeGeneration, type TreeRecord } from './sweep'
import { Reclaimer, type ReclaimLane, type ReclaimPorts } from './reclaim'
import { restoreReclaimedTree } from './restore-tree'
import { gitEnv } from './git-env'
import { gitRun } from './host'

const roots: string[] = []
afterEach(() => { f.founder = false; for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }) })

/** A finished worker tree, reclaimed; then the main repository gets a hooks folder whose hooks append to `mark`. */
async function reclaimed() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-g1-restore-'))); roots.push(root)
  const main = join(root, 'repo'), base = join(root, 'app'), tree = join(base, 'worker-trees', 'project', 'finished-g1')
  mkdirSync(main); mkdirSync(join(base, 'worker-trees', 'project'), { recursive: true })
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git(main, 'init', '-b', 'main'); git(main, 'config', 'user.name', 'Fixture'); git(main, 'config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(main, 'file'), 'base'); git(main, 'add', '.'); git(main, 'commit', '-m', 'base')
  git(main, 'worktree', 'add', '-b', 'hw/g1', tree)
  const head = git(tree, 'rev-parse', 'HEAD')
  const record: TreeRecord = { tree, main, branch: 'hw/g1', baseBranch: 'main', baseSha: head, createdAt: Date.now() + 5_000, gen: treeGeneration(tree, 'hw/g1')! }
  sealTreeRecord(base, record)
  const lane: ReclaimLane = { id: 'g1', owner: 'fixture', state: 'shipped', proof: head }
  const ports: ReclaimPorts = { base, now: () => Date.now() + 3_600_000, paneCwds: () => [], lane: () => lane, openFiles: async () => false, freeBytes: async () => 1e12 }
  const reclaimer = new Reclaimer(ports)
  const preview = await reclaimer.preview(tree)
  expect(preview.eligible, preview.reason).toBe(true)
  expect((await reclaimer.execute(tree, preview.token!)).ok).toBe(true)
  // The branch is gone from the main repository too, so the restore recreates it (update-ref) as well as fetching.
  git(main, 'branch', '-D', 'hw/g1')
  const hooks = join(root, 'hooks'), mark = join(root, 'hooks-ran')
  mkdirSync(hooks)
  for (const name of ['reference-transaction', 'post-checkout']) { writeFileSync(join(hooks, name), `#!/bin/sh\necho "$(basename "$0")" >> '${mark}'\n`); chmodSync(join(hooks, name), 0o755) }
  git(main, 'config', 'core.hooksPath', hooks)
  return { base, tree, mark, restore: () => restoreReclaimedTree({ base, git: gitRun, tree, freeBytes: async () => 1e12 }) }
}
const ran = (mark: string) => existsSync(mark) ? readFileSync(mark, 'utf8').split('\n').filter(Boolean) : []

it('public build: the reclaimed tree comes back and no repository hook runs', async () => {
  const r = await reclaimed()
  const back = await r.restore()
  expect(back.ok, back.reason).toBe(true)
  expect(existsSync(join(r.tree, 'file'))).toBe(true)
  expect(ran(r.mark)).toEqual([])
}, 30_000)

it('founder build: the same restore runs the hook as git does (the probe sees it)', async () => {
  f.founder = true
  const r = await reclaimed()
  const back = await r.restore()
  expect(back.ok, back.reason).toBe(true)
  expect(ran(r.mark)).toContain('reference-transaction')
}, 30_000)
