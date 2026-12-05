import { trackTempDir } from '../test-support/temp-dirs'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeEach, describe, expect, it } from 'vitest'
import { hermeticEnv } from '../../shared/hermetic-env'
import { clearGitStatusCache, getGitStatus, gitProcessCount, locateRepo, parsePorcelainV2 } from './git-status'

/** Lane 261: the Git chip's reader against real git — checkout resolution, worktrees, dedupe, and no index writes. */

const env = hermeticEnv(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@h', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@h' })
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' })

function repo(): string {
  const dir = realpathSync(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-261-git-'))))
  git(dir, 'init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'a.txt'), 'one')
  mkdirSync(join(dir, 'pkg', 'deep'), { recursive: true })
  writeFileSync(join(dir, 'pkg', 'deep', 'b.txt'), 'two')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'base')
  return dir
}

beforeEach(() => clearGitStatusCache())

describe('git-status (lane 261)', () => {
  it('reads branch and dirty count; a subfolder resolves to its checkout root', async () => {
    const dir = repo()
    writeFileSync(join(dir, 'a.txt'), 'changed')
    writeFileSync(join(dir, 'new.txt'), 'untracked')
    const s = await getGitStatus(join(dir, 'pkg', 'deep'))
    expect(s).toMatchObject({ branch: 'main', dirtyCount: 2, ahead: 0, behind: 0, state: 'dirty', root: dir, worktree: false })
  })

  it('r2: dirtyCount counts git status ENTRIES — a new folder of 2 untracked files is 1 change (default untracked mode)', async () => {
    const dir = repo()
    mkdirSync(join(dir, 'new-folder'))
    writeFileSync(join(dir, 'new-folder', 'x.txt'), 'x')
    writeFileSync(join(dir, 'new-folder', 'y.txt'), 'y')
    writeFileSync(join(dir, 'a.txt'), 'edited')
    expect(await getGitStatus(dir)).toMatchObject({ dirtyCount: 2, state: 'dirty' }) // a.txt + new-folder/
  })

  it('a linked worktree is its own checkout with its own branch', async () => {
    const dir = repo()
    const wt = join(dir, '.claude', 'worktrees', 'agent-1')
    git(dir, 'worktree', 'add', '-q', '-b', 'lane/261-chip', wt)
    expect(locateRepo(wt)).toMatchObject({ root: wt, worktree: true })
    const s = await getGitStatus(join(wt, 'pkg'))
    expect(s).toMatchObject({ branch: 'lane/261-chip', root: wt, worktree: true, state: 'clean' })
    expect((await getGitStatus(dir))?.worktree).toBe(false)
  })

  it('a folder outside any checkout is null and spawns nothing', async () => {
    const dir = realpathSync(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-261-plain-'))))
    const before = gitProcessCount()
    expect(await getGitStatus(dir)).toBeNull()
    expect(await getGitStatus('relative/path')).toBeNull()
    expect(gitProcessCount()).toBe(before)
  })

  it('20 concurrent reads of one checkout (30 panes, one repo) share ONE git process', async () => {
    const dir = repo()
    const before = gitProcessCount()
    const paths = Array.from({ length: 20 }, (_, i) => (i % 2 ? dir : join(dir, 'pkg')))
    const all = await Promise.all(paths.map(p => getGitStatus(p, { force: true })))
    expect(gitProcessCount() - before).toBe(1)
    expect(new Set(all.map(s => s?.root))).toEqual(new Set([dir]))
  })

  it('never writes the index (no index.lock contention with an agent committing in the same checkout)', async () => {
    const dir = repo()
    // A stat-only change (same bytes, new mtime): a plain `git status` refreshes the index and rewrites it.
    const future = new Date(Date.now() + 60_000)
    utimesSync(join(dir, 'a.txt'), future, future)
    const index = readFileSync(join(dir, '.git', 'index'))
    const s = await getGitStatus(dir, { force: true })
    expect(s?.state).toBe('clean')
    expect(readFileSync(join(dir, '.git', 'index')).equals(index)).toBe(true)
  })

  it('parses ahead/behind and detached HEAD', () => {
    const at = { root: '/r', gitDir: '/r/.git', worktree: false }
    expect(parsePorcelainV2('# branch.oid abc\n# branch.head feat\n# branch.upstream origin/feat\n# branch.ab +2 -1\n', at))
      .toMatchObject({ branch: 'feat', ahead: 2, behind: 1, dirtyCount: 0, state: 'diverged' })
    expect(parsePorcelainV2('# branch.oid abc\n# branch.head (detached)\n1 .M N... 100644 100644 100644 a b a.txt\n', at))
      .toMatchObject({ branch: null, dirtyCount: 1, state: 'dirty' })
  })
})
