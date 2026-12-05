import { afterAll, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { gitRun, type GitRun } from '../worker-trees/host'
import { mergeLaneBranch } from './branch'
import { newLane } from './machine'

// 435 S5a r6 (S4 r2's rulings, where the code lives now): the agent's merge is made in a tree bound to what Workspace
// made, which starts clean at the base tip, and its commit must hold exactly the merge of that tip and the pinned head.
const root = realpathSync(mkdtempSync(join(tmpdir(), 's5a-r6-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()

it('refuses a replacement commit with the right tree but missing base ancestry', async () => {
  const main = join(root, 'repo'); mkdirSync(main)
  g(main, 'init', '-q', '-b', 'main'); writeFileSync(join(main, 'base.txt'), 'base\n'); g(main, 'add', '.'); g(main, 'commit', '-qm', 'base')
  g(main, 'checkout', '-qb', 'worker'); writeFileSync(join(main, 'worker.txt'), 'w\n'); g(main, 'add', '.'); g(main, 'commit', '-qm', 'worker'); const head = g(main, 'rev-parse', 'HEAD')
  g(main, 'checkout', '-q', 'main'); writeFileSync(join(main, 'main-only.txt'), 'main history\n'); g(main, 'add', '.'); g(main, 'commit', '-qm', 'main advance'); const tip = g(main, 'rev-parse', 'HEAD')
  g(main, 'checkout', '-qb', 'elsewhere')
  const r = newLane({ id: 't/merge', title: 't', project: null, release: null, owner: { paneId: 'o', sessionId: 'o', name: 'o' }, reviewer: { paneId: 'r', sessionId: 'r', name: 'r' }, integrator: null, base: main, baseSha: null, brief: '/b', gate: '' }, 1)
  r.artifacts = { ...r.artifacts, sha: head, review: '/v', branch: { name: 'worker', head, main, baseBranch: 'main' } }
  const git: GitRun = async (cwd, args, ...rest) => {
    const out = await gitRun(cwd, args, ...rest)
    if (out.ok && args.includes('merge') && args.includes('--no-ff')) {
      const tree = g(cwd, 'rev-parse', 'HEAD^{tree}')
      const replacement = g(cwd, 'commit-tree', tree, '-p', head, '-m', 'replacement missing base parent')
      g(cwd, 'update-ref', 'HEAD', replacement)
    }
    return out
  }
  const out = await mergeLaneBranch({ r, base: join(root, 'ud'), git })
  console.error('ancestry evidence', JSON.stringify({tip,head,published:g(main,'rev-parse','refs/heads/main'),parents:g(main,'show','-s','--format=%P','refs/heads/main')}))
  // 435 S5a r7 (the agent, ruling A): impossible by construction. M is built from objects (merge-tree + commit-tree -p tip
  // -p head); no merge runs in any worktree, so there is no HEAD to replace and the injection above never fires. The
  // safe outcome is asserted instead: what is published is a merge whose parents are exactly the tip and the pinned head.
  expect(out.ok).toBe(true)
  expect(g(main, 'show', '-s', '--format=%P', 'refs/heads/main')).toBe(`${tip} ${head}`)
  expect(g(main, 'merge-base', '--is-ancestor', tip, 'refs/heads/main')).toBe('')
})
