import { trackTempDir } from '../test-support/temp-dirs'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it } from 'vitest'
import { hermeticEnv } from '../../shared/hermetic-env'
import { getGitStatus, type GitStatus } from './git-status'
import { GitStatusWatcher, nodeGitWatchDeps } from './git-status-watch'

/**
 * 261 r3 — the agent's native probe (verify-elena-r2/zz-elena-worktree.test.ts), made hermetic: REAL git, REAL fs.watch.
 * A linked worktree's upstream moves from the MAIN checkout (`git update-ref` in the shared refs); the worktree's chip
 * must be pushed `behind: 1` by the watcher alone — no focus, no sweep. r2 watched only the worktree's own dirs and
 * never saw it. Skipped where the platform has no cheap recursive watch (Linux: those worktrees are swept instead).
 */
const env = hermeticEnv(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@h', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@h' })
const pause = (ms: number) => new Promise(r => setTimeout(r, ms))
const native = process.platform === 'darwin' || process.platform === 'win32'

it.runIf(native)('a linked worktree observes a shared upstream ref changed from the main checkout (Elena P. probe)', async () => {
  const dir = realpathSync(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-261-r3-common-'))))
  const main = join(dir, 'main'), wt = join(dir, 'linked')
  mkdirSync(main)
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-C', cwd, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  let watcher: GitStatusWatcher | undefined
  try {
    git(main, 'init', '-q', '-b', 'main'); writeFileSync(join(main, 'a'), 'base'); git(main, 'add', 'a'); git(main, 'commit', '-qm', 'base')
    const base = git(main, 'rev-parse', 'HEAD'); git(main, 'branch', 'upstream')
    writeFileSync(join(main, 'a'), 'next'); git(main, 'commit', '-qam', 'next'); const next = git(main, 'rev-parse', 'HEAD')
    git(main, 'worktree', 'add', '-q', '-b', 'lane', wt, base)
    git(wt, 'branch', '--set-upstream-to=upstream', 'lane')
    const deps = nodeGitWatchDeps(), errors: string[] = [], pushes: Array<GitStatus | null> = []
    const originalWatch = deps.watch
    deps.watch = (path, recursive, onEvent, onError) => originalWatch(path, recursive, onEvent, e => { errors.push(String(e)); onError(e) })
    watcher = new GitStatusWatcher(deps, (_root, s) => pushes.push(s))
    watcher.setPaths(1, [wt]); watcher.refreshAll()
    await pause(4500)
    expect(errors).toEqual([]) // a sandbox EMFILE would make this a different test (the agent's first run)
    expect(pushes.at(-1)).toMatchObject({ branch: 'lane', behind: 0 })
    pushes.length = 0
    git(main, 'update-ref', 'refs/heads/upstream', next)
    await pause(5500)
    expect(await getGitStatus(wt, { force: true })).toMatchObject({ behind: 1 })
    expect(pushes.some(s => s?.behind === 1)).toBe(true)
  } finally { watcher?.dispose() }
}, 25_000)
