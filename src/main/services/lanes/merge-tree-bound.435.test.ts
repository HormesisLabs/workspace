import { afterAll, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { gitRun, type GitRun } from '../worker-trees/host'
import { mergeLaneBranch } from './branch'
import { newLane } from './machine'

// 435 S5a r7 (the agent's design ruling A): the agent's merge is built from objects. No worktree is made, so an edit in one
// cannot reach the merge (r6 refused it; now there is nothing to edit), and the published commit's parents are exactly
// the tip and the pinned head.
const root = realpathSync(mkdtempSync(join(tmpdir(), 's5a-r6-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()

it('makes no worktree at all, and publishes a merge whose parents are the tip and the pinned head', async () => {
  const main = join(root, 'repo'); mkdirSync(main)
  g(main, 'init', '-q', '-b', 'main'); writeFileSync(join(main, 'base.txt'), 'base\n'); g(main, 'add', '.'); g(main, 'commit', '-qm', 'base')
  const tip = g(main, 'rev-parse', 'HEAD')
  g(main, 'checkout', '-qb', 'worker'); writeFileSync(join(main, 'worker.txt'), 'w\n'); g(main, 'add', '.'); g(main, 'commit', '-qm', 'worker'); const head = g(main, 'rev-parse', 'HEAD')
  g(main, 'checkout', '-qb', 'elsewhere')
  const r = newLane({ id: 't/merge', title: 't', project: null, release: null, owner: { paneId: 'o', sessionId: 'o', name: 'o' }, reviewer: { paneId: 'r', sessionId: 'r', name: 'r' }, integrator: null, base: main, baseSha: null, brief: '/b', gate: '' }, 1)
  r.artifacts = { ...r.artifacts, sha: head, review: '/v', branch: { name: 'worker', head, main, baseBranch: 'main' } }
  const calls: string[][] = []
  const git: GitRun = async (cwd, args, ...rest) => { calls.push(args); return gitRun(cwd, args, ...rest) }
  const out = await mergeLaneBranch({ r, base: join(root, 'ud'), git })
  expect(out).toMatchObject({ ok: true, where: 'ref' })
  expect(calls.filter((a) => a[0] === 'worktree' && a[1] !== 'list')).toEqual([])
  expect(calls.some((a) => a.includes('merge') && !a.includes('merge-tree') && !a.includes('merge-base'))).toBe(false)
  expect(g(main, 'show', '-s', '--format=%P', 'refs/heads/main')).toBe(`${tip} ${head}`)
})
