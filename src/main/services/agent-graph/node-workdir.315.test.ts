import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { trackTempDir } from '../../test-support/temp-dirs'
import { cwdWithin, ensureReadOnlyDir, ensureRunWorktree, nodeWorkdirMode, pruneRunWorkdirs, readOnlyBriefLine, readOnlyDirPath, runWorktreePath } from './node-workdir'

// 315 rule 3 (r2: opt-in per node): where a node that asks for it works. Shape: ~/Work/BirdBite with uncommitted work at
// its root, the founder-hourly-brief graph (one Codex node, scheduled), and the run's own folders under userData.

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: hermeticEnv(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }) })
let root: string, base: string
const RUN = 'r_muslg0g9_vb7a'
beforeEach(() => {
  root = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-315-root-')))
  base = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-315-userdata-')))
  git(root, 'init', '-q')
  mkdirSync(join(root, 'backend/scripts'), { recursive: true })
  writeFileSync(join(root, 'backend/scripts/prod_daily_report.py'), 'committed\n')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'base')
  writeFileSync(join(root, 'backend/scripts/prod_daily_report.py'), 'the founder\'s uncommitted work\n')
  writeFileSync(join(root, 'notes.md'), 'untracked\n')
})

describe('where a node works', () => {
  it('r2 F1: no default — unset is the project folder (scheduled or not); a node may opt in to read-only or worktree', () => {
    expect(nodeWorkdirMode({})).toBe('shared')
    expect(nodeWorkdirMode({ workdir: 'read-only' })).toBe('read-only')
    expect(nodeWorkdirMode({ workdir: 'worktree' })).toBe('worktree')
  })

  it('a node cwd inside the project is re-rooted in the run\'s folder; one outside stays the author\'s choice', () => {
    const tree = runWorktreePath(base, RUN)
    expect(cwdWithin(root, tree, undefined)).toBe(tree)
    expect(cwdWithin(root, tree, 'backend')).toBe(join(tree, 'backend'))
    expect(cwdWithin(root, tree, join(root, 'backend'))).toBe(join(tree, 'backend'))
    expect(cwdWithin(root, tree, '/opt/data')).toBe('/opt/data')
  })
})

describe('the run\'s worktree', () => {
  it('is a detached checkout of HEAD under userData — none of the shared checkout\'s uncommitted work, and nothing added to it', async () => {
    const before = git(root, 'status', '--porcelain')
    const tree = await ensureRunWorktree(root, base, RUN)
    expect(tree).toBe(runWorktreePath(base, RUN))
    expect(tree!.startsWith(base)).toBe(true)
    expect(readFileSync(join(tree!, 'backend/scripts/prod_daily_report.py'), 'utf8')).toBe('committed\n')
    expect(existsSync(join(tree!, 'notes.md'))).toBe(false)
    expect(git(tree!, 'status', '--porcelain')).toBe('')
    expect(git(root, 'status', '--porcelain')).toBe(before) // the shared checkout gains no dirt
    expect(await ensureRunWorktree(root, base, RUN)).toBe(tree) // the run's nodes share it
  })

  it('a project that is not a git repository has no checkout to share: null (the node works in the project)', async () => {
    const plain = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-315-plain-')))
    expect(await ensureRunWorktree(plain, base, RUN)).toBeNull()
  })

  it('a git refusal in a real repository fails the node instead of falling back to the shared checkout', async () => {
    await expect(ensureRunWorktree(root, base, RUN, async (_cwd, args) => args[0] === 'rev-parse' ? { ok: true, out: root, err: '' } : { ok: false, out: '', err: 'fatal: no space left' }))
      .rejects.toThrow(/could not create the run's worktree .* fatal: no space left/)
  })
})

describe('a read-only node', () => {
  it('gets an empty folder of its own and a brief line naming the project to read', () => {
    const dir = ensureReadOnlyDir(base, RUN, 'brief')
    expect(dir).toBe(readOnlyDirPath(base, RUN, 'brief'))
    expect(existsSync(dir)).toBe(true)
    expect(readOnlyBriefLine(root, dir)).toBe(`Read-only node: the project is ${root}; read it there and do not edit it. Your own folder is ${dir}; anything you write goes there.`)
  })
})

describe('pruning a run\'s folders', () => {
  it('removes a clean worktree and an empty read-only folder once the run is over and no pane works there', async () => {
    const tree = (await ensureRunWorktree(root, base, RUN))!
    ensureReadOnlyDir(base, RUN, 'brief')
    const r = await pruneRunWorkdirs({ base, runLive: () => false, paneCwds: () => [] })
    expect(r).toEqual([{ runId: RUN, removed: expect.arrayContaining(['tree', 'read-only-brief']), kept: [] }])
    expect(existsSync(tree)).toBe(false)
    expect(git(root, 'worktree', 'list')).not.toContain(tree)
  })

  it('keeps everything of a live run, a folder a pane (even an archived one) works in, a dirty worktree and a non-empty folder', async () => {
    const tree = (await ensureRunWorktree(root, base, RUN))!
    expect(await pruneRunWorkdirs({ base, runLive: () => true, paneCwds: () => [] })).toEqual([])
    expect((await pruneRunWorkdirs({ base, runLive: () => false, paneCwds: () => [join(tree, 'backend')] }))[0].kept).toEqual(['tree: a pane works in it'])
    writeFileSync(join(tree, 'backend/scripts/prod_daily_report.py'), 'the node\'s edit\n')
    const dirty = await pruneRunWorkdirs({ base, runLive: () => false, paneCwds: () => [] })
    expect(dirty[0].removed).toEqual([])
    expect(dirty[0].kept[0]).toMatch(/^tree: /)
    expect(existsSync(tree)).toBe(true) // git refused: no --force, the edit is safe
    const ro = ensureReadOnlyDir(base, RUN, 'report')
    writeFileSync(join(ro, 'report.md'), 'r\n')
    expect((await pruneRunWorkdirs({ base, runLive: () => false, paneCwds: () => [] }))[0].kept).toContain('read-only-report: not empty')
  })

  it('r2 F2: keeps a clean worktree whose node committed on its detached HEAD, until a branch holds the commit', async () => {
    const tree = (await ensureRunWorktree(root, base, RUN))!
    writeFileSync(join(tree, 'backend/scripts/prod_daily_report.py'), 'the node\'s committed work\n')
    git(tree, 'commit', '-qam', 'node: commit your work')
    const sha = git(tree, 'rev-parse', 'HEAD').trim()
    const held = await pruneRunWorkdirs({ base, runLive: () => false, paneCwds: () => [] })
    expect(held[0]).toEqual({ runId: RUN, removed: [], kept: ['tree: 1 commit on no branch or tag'] })
    expect(existsSync(tree)).toBe(true)
    git(root, 'branch', 'keep-node-work', sha) // once a branch holds it, nothing is lost by removing the tree
    expect((await pruneRunWorkdirs({ base, runLive: () => false, paneCwds: () => [] }))[0].removed).toEqual(['tree'])
    expect(git(root, 'branch', '--contains', sha)).toContain('keep-node-work')
  })

  it('r2 F2: when it cannot tell whether the commits are held, it keeps the tree', async () => {
    const tree = (await ensureRunWorktree(root, base, RUN))!
    const r = await pruneRunWorkdirs({ base, runLive: () => false, paneCwds: () => [], run: async (_cwd, args) => args[0] === 'rev-list' ? { ok: false, out: '', err: 'fatal' } : { ok: true, out: join(root, '.git'), err: '' } })
    expect(r[0].kept).toEqual(['tree: could not tell whether its commits are held'])
    expect(existsSync(tree)).toBe(true)
  })
})
