import { watch as fsWatch } from 'fs'
import { getGitStatus, locateRepo, type GitStatus, type RepoLocation } from './git-status'
import { getLogger } from './logger'

/**
 * Event-driven refresh for the Git chips (lane 261). The renderer tells main which paths it shows
 * (`setPaths`, one call per change of the visible set); main watches each distinct CHECKOUT once and
 * pushes a status only when it actually changed. No renderer polling.
 *
 * Triggers, per checkout:
 *   - its git dir (HEAD, index, refs, FETCH_HEAD…): commit, checkout, stage, fetch, pull;
 *   - a LINKED WORKTREE's common git dir too (refs/, packed-refs, config): its branch tip and upstream live there, so
 *     a fetch or a commit from another checkout moves its ahead/behind (261 r3). One OS watch per path is shared by
 *     every checkout that needs it (a repo's main checkout and all its worktrees), refcounted, closed with the last;
 *   - its working tree, recursively, on macOS (FSEvents) and on Windows with HW_GIT_TREE_WATCH=1:
 *     edits that git would report as dirty. By default Windows skips build/test churn and sweeps for unstaged edits.
 *   - a slow sweep (SWEEP_MS) ONLY for checkouts the watchers can't fully see: checkouts without a tree watch, and any checkout whose watcher failed. A fully watched checkout does no work while idle —
 *     no timer reads it (261 r2: a 120 s sweep over a 15 s cache TTL was one `git status` per checkout per sweep).
 *   - window focus re-reads every watched checkout THROUGH the cache: at most one process per checkout per focus,
 *     none if it was read in the last 15 s.
 * Cost bounds: a burst of events costs ONE `git status` after DEBOUNCE_MS of quiet, and a checkout
 * never refreshes more often than MIN_GAP_MS; git-status.ts caps processes at MAX_CONCURRENT and
 * shares in-flight reads. So 30 panes in 5 checkouts under constant edits is ≤ 5 processes / MIN_GAP_MS.
 */

export const DEBOUNCE_MS = 1_000
export const MIN_GAP_MS = 4_000
export const SWEEP_MS = 120_000

const logger = getLogger('git-status-watch')

interface Closable { close(): void }
export interface GitWatchDeps {
  locate(path: string): RepoLocation | null
  read(path: string, force: boolean): Promise<GitStatus | null>
  watch(path: string, recursive: boolean, onEvent: (file: string | null) => void, onError: (err: unknown) => void): Closable
  recursiveTree: boolean
  watchTree: boolean
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
  now(): number
}

/** Events that never change what `git status` reports (and would otherwise fire constantly). In a git dir, other
 *  worktrees' private dirs (`worktrees/<name>/…`) belong to THEIR checkouts, not this one. */
export function ignoredEvent(file: string | null, inGitDir: boolean): boolean {
  if (file == null) return false
  const f = file.replace(/\\/g, '/')
  if (inGitDir) return f.startsWith('objects/') || f.endsWith('.lock') || f.startsWith('logs/') || f.startsWith('worktrees/')
  return f === '.git' || f.startsWith('.git/') || /(^|\/)node_modules(\/|$)/.test(f)
}

/** A linked worktree's view of its common git dir: only the shared state its ahead/behind reads (null = unknown: keep). */
export function commonDirEvent(file: string | null): boolean {
  if (file == null) return true
  const f = file.replace(/\\/g, '/')
  if (f.endsWith('.lock')) return false
  return f === 'packed-refs' || f === 'config' || f === 'refs' || f.startsWith('refs/')
}

interface Sub { onEvent(file: string | null): void; onError(err: unknown): void }
interface SharedWatch { closer: Closable | null; failed: unknown; subs: Set<Sub> }

interface Watched {
  repo: RepoLocation
  closers: Closable[]
  timer: unknown
  /** When the oldest event not yet refreshed arrived (the max-wait anchor), or null. */
  pendingSince: number | null
  lastRefresh: number
  last: string | undefined
  /** The watchers can't see every change here (Linux tree, or a watcher failed): the sweep covers it. */
  blind: boolean
}

export class GitStatusWatcher {
  private bySender = new Map<number, string[]>()
  private roots = new Map<string, Watched>()
  private sweep: unknown = null
  /** One OS watch per (path, recursive), shared by every checkout that needs it; closed with its last subscriber. */
  private shared = new Map<string, SharedWatch>()

  constructor(private deps: GitWatchDeps, private onChange: (root: string, status: GitStatus | null) => void) {}

  /** Replace one renderer's visible path set. */
  setPaths(sender: number, paths: string[]): void {
    this.bySender.set(sender, [...new Set(paths.filter(Boolean))])
    this.reconcile()
  }

  dropSender(sender: number): void {
    if (this.bySender.delete(sender)) this.reconcile()
  }

  watchedRoots(): string[] { return [...this.roots.keys()] }

  /** Test/diagnostic: the OS watches currently open, as `path` (recursive ones suffixed ` (r)`). */
  openWatches(): string[] { return [...this.shared.entries()].filter(([, w]) => w.closer).map(([k]) => k) }

  private subscribe(path: string, recursive: boolean, sub: Sub): Closable {
    const key = recursive ? `${path} (r)` : path
    let w = this.shared.get(key)
    if (!w) {
      const fresh: SharedWatch = { closer: null, failed: undefined, subs: new Set() }
      w = fresh
      this.shared.set(key, fresh)
      const fail = (err: unknown) => {
        if (fresh.failed !== undefined) return
        fresh.failed = err ?? new Error('watch failed')
        for (const s of [...fresh.subs]) s.onError(err)
      }
      try {
        fresh.closer = this.deps.watch(path, recursive, f => { for (const s of [...fresh.subs]) s.onEvent(f) }, fail)
      } catch (err) { fail(err) }
    }
    const entry = w
    entry.subs.add(sub)
    if (entry.failed !== undefined) sub.onError(entry.failed)
    return {
      close: () => {
        if (!entry.subs.delete(sub) || entry.subs.size) return
        this.shared.delete(key)
        try { entry.closer?.close() } catch { /* already closed */ }
      },
    }
  }

  /** Window focus etc.: re-read every watched checkout through the cache (cheap when fresh). */
  refreshAll(): void {
    for (const w of this.roots.values()) void this.refresh(w, false)
  }

  dispose(): void {
    for (const w of this.roots.values()) this.unwatch(w)
    this.roots.clear()
    for (const w of this.shared.values()) { try { w.closer?.close() } catch { /* ignore */ } }
    this.shared.clear()
    this.bySender.clear()
    if (this.sweep) { this.deps.clearInterval(this.sweep); this.sweep = null }
  }

  private reconcile(): void {
    const wanted = new Map<string, RepoLocation>()
    for (const paths of this.bySender.values()) {
      for (const p of paths) {
        const repo = this.deps.locate(p)
        if (repo) wanted.set(repo.root, repo)
      }
    }
    for (const [root, w] of this.roots) {
      if (!wanted.has(root)) { this.unwatch(w); this.roots.delete(root) }
    }
    for (const [root, repo] of wanted) {
      if (this.roots.has(root)) continue
      const w: Watched = { repo, closers: [], timer: null, pendingSince: null, lastRefresh: Number.NEGATIVE_INFINITY, last: undefined, blind: !this.deps.watchTree }
      this.roots.set(root, w)
      this.watchRepo(w)
    }
    this.syncSweep()
  }

  /** The sweep timer exists only while some watched checkout is blind, and reads only those. */
  private syncSweep(): void {
    const needed = [...this.roots.values()].some(w => w.blind)
    if (needed && !this.sweep) this.sweep = this.deps.setInterval(() => { for (const w of this.roots.values()) if (w.blind) void this.refresh(w, false) }, SWEEP_MS)
    if (!needed && this.sweep) { this.deps.clearInterval(this.sweep); this.sweep = null }
  }

  private watchRepo(w: Watched): void {
    const onError = (err: unknown) => {
      logger.debug(`watch failed for ${w.repo.root}: ${err}`)
      if (this.roots.get(w.repo.root) === w && !w.blind) { w.blind = true; this.syncSweep() }
    }
    const rec = this.deps.recursiveTree
    w.closers.push(this.subscribe(w.repo.gitDir, rec, { onEvent: f => { if (!ignoredEvent(f, true)) this.schedule(w) }, onError }))
    // A linked worktree's shared refs live in the common dir: the same watch a main checkout of that repo opens on its
    // own gitDir (same path + mode → one OS watch). Without it, a fetch or another checkout's commit left ahead/behind
    // stale with nothing to catch it (the agent, 261 r2 verdict). On Linux (non-recursive) only packed-refs/config are
    // seen at the top level, so those worktrees are blind anyway and the sweep covers them.
    if (w.repo.commonDir) w.closers.push(this.subscribe(w.repo.commonDir, rec, { onEvent: f => { if (commonDirEvent(f)) this.schedule(w) }, onError }))
    if (this.deps.watchTree) w.closers.push(this.subscribe(w.repo.root, true, { onEvent: f => { if (!ignoredEvent(f, false)) this.schedule(w) }, onError }))
  }

  private unwatch(w: Watched): void {
    if (w.timer) this.deps.clearTimeout(w.timer)
    w.timer = null
    w.pendingSince = null
    for (const c of w.closers) { try { c.close() } catch { /* already closed */ } }
    w.closers = []
  }

  /**
   * Trailing debounce with a max wait: quiet for DEBOUNCE_MS, or MIN_GAP_MS after the first unrefreshed event
   * (so an agent editing every 900 ms can't starve the chip), and never sooner than MIN_GAP_MS after the last read.
   */
  private schedule(w: Watched): void {
    const now = this.deps.now()
    if (w.pendingSince == null) w.pendingSince = now
    if (w.timer) this.deps.clearTimeout(w.timer)
    const due = Math.max(w.lastRefresh + MIN_GAP_MS, Math.min(now + DEBOUNCE_MS, w.pendingSince + MIN_GAP_MS))
    w.timer = this.deps.setTimeout(() => { w.timer = null; w.pendingSince = null; void this.refresh(w, true) }, Math.max(0, due - now))
  }

  private async refresh(w: Watched, force: boolean): Promise<void> {
    if (force) w.lastRefresh = this.deps.now()
    const status = await this.deps.read(w.repo.root, force)
    if (this.roots.get(w.repo.root) !== w) return
    const key = JSON.stringify(status)
    if (key === w.last) return
    w.last = key
    this.onChange(w.repo.root, status)
  }
}

export function nodeGitWatchDeps(platform = process.platform, env = process.env): GitWatchDeps {
  return {
    locate: locateRepo,
    read: (path, force) => getGitStatus(path, { force }),
    watch: (path, recursive, onEvent, onError) => {
      const w = fsWatch(path, { recursive, persistent: false }, (_e, f) => onEvent(f == null ? null : String(f)))
      w.on('error', err => { onError(err); try { w.close() } catch { /* ignore */ } })
      return w
    },
    // Recursive fs.watch is one FSEvents stream on macOS and native on Windows; on Linux Node walks the
    // tree with one inotify watch per directory, which is exactly the storm this lane exists to avoid.
    recursiveTree: platform === 'darwin' || platform === 'win32',
    watchTree: platform === 'darwin' || (platform === 'win32' && env.HW_GIT_TREE_WATCH === '1'),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: h => clearTimeout(h as ReturnType<typeof setTimeout>),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: h => clearInterval(h as ReturnType<typeof setInterval>),
    now: () => Date.now(),
  }
}
