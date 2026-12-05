import { gitExe } from './win-tool-paths'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { existsSync, readFileSync, statSync } from 'fs'
import { dirname, isAbsolute, join, resolve } from 'path'
import { getLogger } from './logger'
import type { GitChipStatus } from '../../shared/git-status'

/**
 * Per-path git status: branch, ahead/behind, dirty count. Powers the sidebar
 * and map Git chips so users can see "what's not committed where" across 30+
 * projects and their agents' worktrees at a glance.
 *
 * We shell out to `git status --porcelain=v2 --branch` (machine-readable,
 * stable since git 2.11). Cost rules (lane 261 — 30+ panes must not storm):
 *   - every path resolves to its repo ROOT first; panes in the same checkout share one entry;
 *   - concurrent reads of one root share one process (in-flight dedupe);
 *   - at most MAX_CONCURRENT git processes run at once, the rest queue;
 *   - `--no-optional-locks`: a status never takes index.lock, so it can't make an agent's own
 *     `git commit` fail with "index.lock exists", and never rewrites the index (which would
 *     re-trigger the .git watcher in git-status-watch.ts — a refresh loop).
 * Results are cached for CACHE_TTL_MS; `force` skips the cache (the watcher uses it).
 */

const run = promisify(execFile)
const logger = getLogger('git-status')
const CACHE_TTL_MS = 15_000
export const MAX_CONCURRENT = 2
/** How far up from a cwd we look for a checkout (a pane can sit in a deep subfolder). */
const MAX_WALK_UP = 40

export type GitStatus = GitChipStatus

export interface RepoLocation {
  /** Checkout root. */
  root: string
  /** The git dir holding HEAD/index for this checkout (for a linked worktree, `<repo>/.git/worktrees/<name>`). */
  gitDir: string
  worktree: boolean
  /** Linked worktrees only: the repository's COMMON git dir, where the shared refs, packed-refs and config live
   *  (branch tips, upstreams) — what ahead/behind is computed from (261 r3). Absent for ordinary checkouts, whose
   *  gitDir already is the common dir. */
  commonDir?: string
}

interface CacheEntry {
  status: GitStatus | null
  fetchedAt: number
}

const cache = new Map<string, CacheEntry>()
const inflight = new Map<string, Promise<GitStatus | null>>()
let running = 0
const queue: Array<() => void> = []
let spawned = 0

/** Test/measurement hook: how many git processes this module has started. */
export function gitProcessCount(): number { return spawned }

/** A linked worktree's common git dir: `<gitDir>/commondir` (relative to gitDir), else `<repo>/.git` two levels up. */
function commonDirOf(gitDir: string): string {
  try {
    const rel = readFileSync(join(gitDir, 'commondir'), 'utf8').trim()
    if (rel) return resolve(gitDir, rel)
  } catch { /* older git or pruned: fall back to the layout */ }
  return dirname(dirname(gitDir))
}

/** Resolve a path to its checkout (walking up), or null when it isn't inside one. */
export function locateRepo(path: string): RepoLocation | null {
  if (!path || !isAbsolute(path)) return null
  let dir = resolve(path)
  for (let i = 0; i < MAX_WALK_UP; i++) {
    const dotGit = join(dir, '.git')
    if (existsSync(dotGit)) {
      try {
        if (statSync(dotGit).isDirectory()) return { root: dir, gitDir: dotGit, worktree: false }
        // A linked worktree (or submodule): `.git` is a file `gitdir: <path>`.
        const m = readFileSync(dotGit, 'utf8').match(/^gitdir:\s*(.+)\s*$/m)
        if (!m) return null
        const gitDir = resolve(dir, m[1].trim())
        const worktree = /[\\/]worktrees[\\/][^\\/]+$/.test(gitDir)
        return worktree ? { root: dir, gitDir, worktree, commonDir: commonDirOf(gitDir) } : { root: dir, gitDir, worktree }
      } catch {
        return null
      }
    }
    const up = dirname(dir)
    if (up === dir) return null
    dir = up
  }
  return null
}

function deriveState(s: Pick<GitStatus, 'dirtyCount' | 'ahead' | 'behind'>): GitStatus['state'] {
  if (s.dirtyCount > 0) return 'dirty'
  if (s.ahead > 0 && s.behind > 0) return 'diverged'
  if (s.ahead > 0) return 'ahead'
  if (s.behind > 0) return 'behind'
  return 'clean'
}

/**
 * Parse `git status --porcelain=v2 --branch`. Header lines:
 *   # branch.oid <sha|(initial)>
 *   # branch.head <name|(detached)>
 *   # branch.upstream <name>             (optional)
 *   # branch.ab +<ahead> -<behind>       (only when upstream is set)
 * Every following line is one entry — a changed/staged file, or an untracked file or collapsed untracked FOLDER
 * (default `--untracked-files=normal`, on purpose: see GitChipStatus.dirtyCount). dirtyCount counts entries.
 */
export function parsePorcelainV2(stdout: string, repo: RepoLocation): GitStatus {
  let branch: string | null = null
  let ahead = 0
  let behind = 0
  let dirtyCount = 0
  for (const raw of stdout.split('\n')) {
    if (raw.length === 0) continue
    if (raw.startsWith('# branch.head ')) {
      const name = raw.slice('# branch.head '.length).trim()
      branch = name === '(detached)' ? null : name
      continue
    }
    if (raw.startsWith('# branch.ab ')) {
      const m = raw.match(/\+(\d+)\s+-(\d+)/)
      if (m) {
        ahead = Number(m[1])
        behind = Number(m[2])
      }
      continue
    }
    if (raw.startsWith('#')) continue
    dirtyCount++
  }
  return { branch, ahead, behind, dirtyCount, state: deriveState({ dirtyCount, ahead, behind }), root: repo.root, worktree: repo.worktree }
}

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) await new Promise<void>(r => queue.push(r))
  running++
  try {
    return await fn()
  } finally {
    running--
    queue.shift()?.()
  }
}

async function fetchGitStatus(repo: RepoLocation): Promise<GitStatus | null> {
  try {
    const { stdout } = await withSlot(() => {
      spawned++
      return run(
        gitExe(),
        // `-c color.status=false` is paranoia — porcelain output is uncoloured, but some user configs override.
        ['--no-optional-locks', '-c', 'color.status=false', '-C', repo.root, 'status', '--porcelain=v2', '--branch'],
        { timeout: 5_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
      )
    })
    return parsePorcelainV2(stdout, repo)
  } catch (err) {
    // Errors are silent in the UI (the chip hides); logged here.
    logger.debug(`git status failed for ${repo.root}: ${err}`)
    return null
  }
}

/**
 * Public: cached read. Returns the last-known status if within TTL; otherwise
 * refreshes (sharing any read already in flight for the same checkout).
 * Paths outside a checkout return null without spawning anything.
 */
export async function getGitStatus(path: string, opts: { force?: boolean } = {}): Promise<GitStatus | null> {
  const repo = locateRepo(path)
  if (!repo) return null
  const key = repo.root
  const entry = cache.get(key)
  if (!opts.force && entry && Date.now() - entry.fetchedAt < CACHE_TTL_MS) return entry.status
  const pending = inflight.get(key)
  if (pending) return pending
  const p = fetchGitStatus(repo).then(status => {
    cache.set(key, { status, fetchedAt: Date.now() })
    return status
  }).finally(() => { inflight.delete(key) })
  inflight.set(key, p)
  return p
}

/** Drop cached entries — for path changes or full refresh. */
export function clearGitStatusCache(path?: string): void {
  if (path) cache.delete(locateRepo(path)?.root ?? path)
  else cache.clear()
}
