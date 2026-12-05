import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { repoFacts, workerTree, type WorkerTreeInput } from './host'

/** 435 S1 against real git: the tree is made on its own branch at the base's HEAD, outside the repository; every case
 *  that cannot have one is a shared pane with its reason, and nothing is ever forced. */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-435-s1-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()
function repo(name: string, commit = true): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  g(dir, 'init', '-q', '-b', 'main')
  if (commit) { writeFileSync(join(dir, 'a.txt'), 'a\n'); g(dir, 'add', 'a.txt'); g(dir, 'commit', '-q', '-m', 'init') }
  return dir
}
const input = (cwd: string, over: Partial<WorkerTreeInput> = {}): WorkerTreeInput => ({
  cwd, projectId: 'p1', label: 'Ava V.', unique: 'u1', base: join(root, 'userdata'), pressure: () => 'ok', now: () => 7,
  kind: 'claude', isolate: true, lead: false, sideRole: false, resume: false, spawnedByAgent: true, ...over,
})

describe('435 S1: workerTree with real git', () => {
  it('makes the tree on hw/<name>-<id> from main at HEAD, in the app folder, and the pane starts there', async () => {
    const r = repo('one')
    const head = g(r, 'rev-parse', 'HEAD')
    const out = await workerTree(input(r))
    const tree = join(root, 'userdata', 'worker-trees', 'p1', 'ava-v-u1')
    expect(out).toEqual({ cwd: tree, asked: true, isolation: { mode: 'tree', tree, branch: 'hw/ava-v-u1', baseBranch: 'main', baseSha: head, main: r, at: 7,
      deps: { cloned: [], copied: [], lacks: [], lacksMore: 0, setup: null, notes: [] } } })
    expect(g(tree, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('hw/ava-v-u1')
    expect(g(tree, 'rev-parse', 'HEAD')).toBe(head)
    expect(existsSync(join(tree, 'a.txt'))).toBe(true)
    // The main checkout is untouched: same branch, clean.
    expect(g(r, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(g(r, 'status', '--porcelain')).toBe('')
  })

  it('a second spawn with the same name gets the next branch, never the first one\'s tree', async () => {
    const r = repo('two')
    const a = await workerTree(input(r, { unique: 'same' }))
    // Its branch exists now, so the second spawn's branch (and with it its folder) is the next free name.
    const b = await workerTree(input(r, { unique: 'same' }))
    expect(a.isolation).toMatchObject({ mode: 'tree', branch: 'hw/ava-v-same' })
    expect(b.isolation).toMatchObject({ mode: 'tree', branch: 'hw/ava-v-same-2' })
  })

  it('a caller inside a linked worktree branches from the MAIN checkout', async () => {
    const r = repo('three')
    const first = await workerTree(input(r, { unique: 'first' }))
    const facts = await repoFacts(first.cwd)
    expect(facts.main).toBe(r)
    const nested = await workerTree(input(first.cwd, { unique: 'nested' }))
    expect(nested.isolation).toMatchObject({ mode: 'tree', main: r })
  })

  it.each([
    ['not a repository', () => { const d = join(root, 'plain'); mkdirSync(d, { recursive: true }); return d }, 'not-a-repo'],
    ['no commit yet', () => repo('empty', false), 'no-commits'],
    ['a detached HEAD', () => { const r = repo('detached'); g(r, 'checkout', '-q', '--detach'); return r }, 'detached-head'],
  ])('%s: shared, with its reason, in the folder it would have used', async (_l, make, reason) => {
    const dir = make()
    const out = await workerTree(input(dir))
    expect(out.cwd).toBe(dir)
    expect(out.asked).toBe(true)
    expect(out.isolation).toMatchObject({ mode: 'shared', reason })
  })

  it('the disk at pause: shared, said, nothing made', async () => {
    const r = repo('disk')
    const out = await workerTree(input(r, { pressure: () => 'pause' }))
    expect(out).toMatchObject({ cwd: r, isolation: { mode: 'shared', reason: 'disk-low' } })
    expect(g(r, 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  it('a tree that cannot be made is shared with the error\'s words, never forced', async () => {
    const r = repo('refuse')
    // A file where the tree's parent folder must go: the folder cannot be made.
    mkdirSync(join(root, 'userdata-refuse'), { recursive: true })
    writeFileSync(join(root, 'userdata-refuse', 'worker-trees'), 'not a folder')
    const out = await workerTree(input(r, { base: join(root, 'userdata-refuse') }))
    expect(out).toMatchObject({ cwd: r, asked: true, isolation: { mode: 'shared', reason: 'git-refused' } })
  })

  it('S8: on by default: an agent-spawned worker in a git project gets a tree with no isolate and no project choice', async () => {
    const r = repo('bydefault')
    const out = await workerTree(input(r, { isolate: undefined, unique: 'u-default' }))
    expect(out).toMatchObject({ asked: true, isolation: { mode: 'tree', baseBranch: 'main' } })
    expect(out.cwd).not.toBe(r)
  })

  it('S8: by default, a folder that is not a git repository stays shared and says nothing; asked explicitly, it says why', async () => {
    const d = join(root, 'plain-default'); mkdirSync(d, { recursive: true })
    expect(await workerTree(input(d, { isolate: undefined }))).toEqual({ cwd: d, isolation: null, asked: false })
    expect(await workerTree(input(d, { isolate: true }))).toMatchObject({ cwd: d, asked: true, isolation: { mode: 'shared', reason: 'not-a-repo' } })
  })

  it('not asked: nothing is recorded (as before 435); isolate:false is recorded with its reason', async () => {
    const r = repo('notasked')
    // S8: "not asked" is now a project the human turned off (or a pane the default never isolates).
    expect(await workerTree(input(r, { isolate: undefined, project: 'shared' }))).toEqual({ cwd: r, isolation: null, asked: false })
    expect(await workerTree(input(r, { isolate: undefined, spawnedByAgent: false }))).toEqual({ cwd: r, isolation: null, asked: false })
    expect(await workerTree(input(r, { isolate: false }))).toMatchObject({ cwd: r, asked: false, isolation: { mode: 'shared', reason: 'not-requested' } })
    expect(await workerTree(input(r, { isolate: true, resume: true }))).toEqual({ cwd: r, isolation: null, asked: false })
  })
})
