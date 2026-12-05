import { describe, expect, it } from 'vitest'
import { DEBOUNCE_MS, GitStatusWatcher, MIN_GAP_MS, SWEEP_MS, commonDirEvent, ignoredEvent, nodeGitWatchDeps, type GitWatchDeps } from './git-status-watch'
import type { GitStatus, RepoLocation } from './git-status'

/**
 * Lane 261: the Git chips refresh on events, and a burst of events never becomes a burst of `git status` processes.
 * A fake clock + fake fs.watch drive the watcher; `reads` counts what would have been git processes.
 */

function harness(opts: { recursiveTree?: boolean; watchTree?: boolean } = {}) {
  let t = 0
  const timers: Array<{ at: number; fn: () => void; id: number; every?: number }> = []
  let nextId = 1
  const watches: Array<{ path: string; recursive: boolean; emit: (f: string | null) => void; fail: (e: unknown) => void; closed: boolean }> = []
  const reads: Array<{ path: string; force: boolean }> = []
  const pushed: Array<{ root: string; status: GitStatus | null }> = []
  const statusOf = new Map<string, GitStatus | null>()
  const locate = (p: string): RepoLocation | null => {
    const m = p.match(/^(\/repo\d+(?:\/wt\d+)?)/)
    if (!m) return null
    const wt = m[1].match(/^(\/repo\d+)\/(wt\d+)$/)
    return wt ? { root: m[1], gitDir: `${wt[1]}/.git/worktrees/${wt[2]}`, worktree: true, commonDir: `${wt[1]}/.git` } : { root: m[1], gitDir: `${m[1]}/.git`, worktree: false }
  }
  const status = (root: string, dirtyCount = 0): GitStatus => ({ branch: 'main', ahead: 0, behind: 0, dirtyCount, state: dirtyCount ? 'dirty' : 'clean', root, worktree: false })
  const deps: GitWatchDeps = {
    locate,
    read: async (path, force) => { reads.push({ path, force }); return statusOf.get(path) ?? status(path) },
    watch: (path, recursive, onEvent, onError) => {
      const w = { path, recursive, emit: onEvent, fail: onError, closed: false }
      watches.push(w)
      return { close: () => { w.closed = true } }
    },
    recursiveTree: opts.recursiveTree ?? true,
    watchTree: opts.watchTree ?? opts.recursiveTree ?? true,
    setTimeout: (fn, ms) => { const id = nextId++; timers.push({ at: t + ms, fn, id }); return id },
    clearTimeout: id => { const i = timers.findIndex(x => x.id === id); if (i >= 0) timers.splice(i, 1) },
    setInterval: (fn, ms) => { const id = nextId++; timers.push({ at: t + ms, fn, id, every: ms }); return id },
    clearInterval: id => { const i = timers.findIndex(x => x.id === id); if (i >= 0) timers.splice(i, 1) },
    now: () => t,
  }
  const watcher = new GitStatusWatcher(deps, (root, s) => pushed.push({ root, status: s }))
  const flush = () => new Promise<void>(r => setTimeout(r, 0))
  async function advance(ms: number) {
    const end = t + ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const next = timers[0]
      if (!next || next.at > end) break
      t = next.at
      if (next.every) next.at += next.every
      else timers.shift()
      next.fn()
      await flush()
    }
    t = end
    await flush()
  }
  return { watcher, watches, reads, pushed, statusOf, status, advance, now: () => t, timers: () => timers.length }
}

describe('GitStatusWatcher (lane 261)', () => {
  it('a burst of 300 file events in one checkout costs ONE git status, after the debounce', async () => {
    const h = harness()
    h.watcher.setPaths(1, ['/repo1'])
    const tree = h.watches.find(w => w.path === '/repo1' && w.recursive)!
    for (let i = 0; i < 300; i++) { tree.emit(`src/f${i % 7}.ts`); await h.advance(10) } // 3 s of constant edits
    expect(h.reads).toHaveLength(0) // still inside the trailing debounce
    await h.advance(DEBOUNCE_MS)
    expect(h.reads).toEqual([{ path: '/repo1', force: true }])
  })

  it('constant edits for 60 s refresh at most once per MIN_GAP_MS per checkout', async () => {
    const h = harness()
    h.watcher.setPaths(1, ['/repo1'])
    const tree = h.watches.find(w => w.path === '/repo1' && w.recursive)!
    // An event every 900 ms never lets the 1 s debounce go quiet — without the gap cap the chip would never refresh,
    // with a naive "refresh per event" it would be 66 processes.
    for (let i = 0; i < 66; i++) { tree.emit('a.ts'); await h.advance(900) }
    await h.advance(MIN_GAP_MS)
    expect(h.reads.length).toBeLessThanOrEqual(Math.ceil(60_000 / MIN_GAP_MS) + 1)
    // …and the chip keeps up: a refresh at least every MIN_GAP_MS while edits continue (not starved by the debounce).
    expect(h.reads.length).toBeGreaterThanOrEqual(Math.floor(59_400 / MIN_GAP_MS))
  })

  it('30 panes in 5 checkouts watch 5 checkouts, not 30 paths', () => {
    const h = harness()
    const paths = Array.from({ length: 30 }, (_, i) => `/repo${i % 5}/pkg${i}`)
    h.watcher.setPaths(1, paths)
    expect(h.watcher.watchedRoots().sort()).toEqual(['/repo0', '/repo1', '/repo2', '/repo3', '/repo4'])
    expect(h.watches).toHaveLength(10) // git dir + tree, per checkout
  })

  it('a linked worktree is its own checkout; non-repos are never watched', () => {
    const h = harness()
    h.watcher.setPaths(1, ['/repo1', '/repo1/wt2/src', '/tmp/not-a-repo'])
    expect(h.watcher.watchedRoots().sort()).toEqual(['/repo1', '/repo1/wt2'])
  })

  it('ignores events that cannot change `git status` (objects, locks, logs, node_modules, the .git inside the tree)', async () => {
    const h = harness()
    h.watcher.setPaths(1, ['/repo1'])
    const gitDir = h.watches.find(w => w.path === '/repo1/.git')!
    const tree = h.watches.find(w => w.path === '/repo1')!
    for (const f of ['objects/ab/cdef', 'index.lock', 'HEAD.lock', 'logs/HEAD']) gitDir.emit(f)
    for (const f of ['node_modules/x/y.js', 'a/node_modules/b', '.git/index', '.git']) tree.emit(f)
    await h.advance(DEBOUNCE_MS + MIN_GAP_MS)
    expect(h.reads).toHaveLength(0)
    gitDir.emit('index') // a real stage/commit
    await h.advance(DEBOUNCE_MS)
    expect(h.reads).toHaveLength(1)
  })

  it('pushes only when the status changed', async () => {
    const h = harness()
    h.watcher.setPaths(1, ['/repo1'])
    const gitDir = h.watches.find(w => w.path === '/repo1/.git')!
    gitDir.emit('index'); await h.advance(DEBOUNCE_MS)
    gitDir.emit('index'); await h.advance(MIN_GAP_MS)
    expect(h.reads).toHaveLength(2)
    expect(h.pushed).toHaveLength(1)
    h.statusOf.set('/repo1', h.status('/repo1', 3))
    gitDir.emit('index'); await h.advance(MIN_GAP_MS)
    expect(h.pushed.map(p => p.status?.dirtyCount)).toEqual([0, 3])
  })

  it('on Linux (no cheap recursive watch) only the git dir is watched, non-recursively; the sweep is the floor', async () => {
    const h = harness({ recursiveTree: false })
    h.watcher.setPaths(1, ['/repo1'])
    expect(h.watches.map(w => [w.path, w.recursive])).toEqual([['/repo1/.git', false]])
    await h.advance(SWEEP_MS)
    expect(h.reads).toEqual([{ path: '/repo1', force: false }]) // through the TTL cache
  })

  it('dropping a path closes its watchers and cancels its pending refresh; union across windows', async () => {
    const h = harness()
    h.watcher.setPaths(1, ['/repo1'])
    h.watcher.setPaths(2, ['/repo1', '/repo2'])
    h.watches.find(w => w.path === '/repo2')!.emit('a.ts')
    h.watcher.dropSender(2)
    await h.advance(DEBOUNCE_MS + MIN_GAP_MS)
    expect(h.reads).toHaveLength(0)
    expect(h.watches.filter(w => w.path.startsWith('/repo2')).every(w => w.closed)).toBe(true)
    expect(h.watches.filter(w => w.path.startsWith('/repo1')).some(w => w.closed)).toBe(false)
    h.watcher.setPaths(1, [])
    expect(h.watches.every(w => w.closed)).toBe(true)
  })

  it('r2: a fully watched checkout does ZERO work while idle — no sweep timer, no reads over 30 min', async () => {
    const h = harness()
    h.watcher.setPaths(1, ['/repo1', '/repo2'])
    expect(h.timers()).toBe(0)
    await h.advance(30 * 60_000)
    expect(h.reads).toHaveLength(0)
  })

  it('r2: a checkout whose watcher failed is swept (alone); the healthy one stays idle', async () => {
    const h = harness()
    h.watcher.setPaths(1, ['/repo1', '/repo2'])
    h.watches.find(w => w.path === '/repo2' && w.recursive && !w.path.endsWith('.git'))!.fail(new Error('EMFILE'))
    await h.advance(2 * SWEEP_MS)
    expect(h.reads).toEqual([{ path: '/repo2', force: false }, { path: '/repo2', force: false }])
    h.watcher.setPaths(1, ['/repo1']) // the blind one leaves → the sweep stops
    expect(h.timers()).toBe(0)
  })

  it('r3: a linked worktree also watches its COMMON git dir — one OS watch shared with the main checkout, refcounted', async () => {
    const h = harness()
    h.watcher.setPaths(1, ['/repo1', '/repo1/wt2', '/repo1/wt3'])
    // repo1: .git (r) + tree; wt2: its private dir + tree; wt3: same → the common dir is opened ONCE for all three
    expect(h.watches.filter(w => w.path === '/repo1/.git')).toHaveLength(1)
    expect(h.watcher.openWatches().sort()).toEqual(['/repo1 (r)', '/repo1/.git (r)', '/repo1/.git/worktrees/wt2 (r)', '/repo1/.git/worktrees/wt3 (r)', '/repo1/wt2 (r)', '/repo1/wt3 (r)'])
    h.watcher.setPaths(1, ['/repo1/wt2', '/repo1/wt3']) // the main checkout leaves; its worktrees still need the common dir
    expect(h.watches.find(w => w.path === '/repo1/.git')!.closed).toBe(false)
    h.watcher.setPaths(1, ['/repo1/wt3'])
    expect(h.watches.find(w => w.path === '/repo1/.git')!.closed).toBe(false)
    h.watcher.setPaths(1, [])
    expect(h.watches.every(w => w.closed)).toBe(true)
    expect(h.watcher.openWatches()).toEqual([])
  })

  it('r3: another checkout moving a shared ref refreshes the worktree; another worktree\'s private files refresh nobody else', async () => {
    const h = harness()
    h.watcher.setPaths(1, ['/repo1', '/repo1/wt2'])
    const common = h.watches.find(w => w.path === '/repo1/.git')!
    common.emit('refs/heads/upstream') // `git fetch` / a commit on the upstream branch elsewhere
    await h.advance(DEBOUNCE_MS)
    expect(h.reads.map(r => r.path).sort()).toEqual(['/repo1', '/repo1/wt2'])
    h.reads.length = 0
    common.emit('worktrees/wt9/index') // some other worktree staging
    common.emit('objects/ab/cd')
    await h.advance(DEBOUNCE_MS + MIN_GAP_MS)
    expect(h.reads).toHaveLength(0)
    common.emit('packed-refs')
    await h.advance(MIN_GAP_MS)
    expect(h.reads.map(r => r.path).sort()).toEqual(['/repo1', '/repo1/wt2']) // the main checkout's upstream moved too
  })

  it('r3: a failed common-dir watch makes every checkout that shares it blind (swept), and only those', async () => {
    const h = harness()
    h.watcher.setPaths(1, ['/repo1/wt2', '/repo2'])
    h.watches.find(w => w.path === '/repo1/.git')!.fail(new Error('EMFILE'))
    await h.advance(SWEEP_MS)
    expect(h.reads).toEqual([{ path: '/repo1/wt2', force: false }])
  })

  it('commonDirEvent keeps shared refs and config, drops locks and everything else', () => {
    for (const f of ['refs/heads/x', 'refs/remotes/origin/main', 'packed-refs', 'config', 'refs', null]) expect(commonDirEvent(f)).toBe(true)
    for (const f of ['refs/heads/x.lock', 'objects/ab', 'worktrees/a/index', 'index', 'HEAD', 'logs/HEAD']) expect(commonDirEvent(f)).toBe(false)
    expect(ignoredEvent('worktrees/a/index', true)).toBe(true)
  })

  it('ignoredEvent handles Windows separators', () => {
    expect(ignoredEvent('node_modules\\x\\y.js', false)).toBe(true)
    expect(ignoredEvent('objects\\ab\\cd', true)).toBe(true)
    expect(ignoredEvent('src\\a.ts', false)).toBe(false)
    expect(ignoredEvent(null, false)).toBe(false)
  })
})

describe('Windows working-tree watch policy', () => {
  it('keeps recursive git-dir events and sweeps for unstaged edits', async () => {
    const h = harness(nodeGitWatchDeps('win32', {}))
    h.watcher.setPaths(1, ['/repo1', '/repo1/wt2'])
    expect(h.watcher.openWatches().sort()).toEqual(['/repo1/.git (r)', '/repo1/.git/worktrees/wt2 (r)'])
    h.watches.find(w => w.path === '/repo1/.git')!.emit('index')
    await h.advance(DEBOUNCE_MS)
    expect(h.reads).toEqual([{ path: '/repo1', force: true }])
    h.statusOf.set('/repo1/wt2', h.status('/repo1/wt2', 1))
    await h.advance(SWEEP_MS - DEBOUNCE_MS)
    expect(h.pushed.at(-1)).toMatchObject({ root: '/repo1/wt2', status: { dirtyCount: 1 } })
  })

  it('retains the Windows opt-in, the macOS tree watch and the Linux sweep', () => {
    expect(nodeGitWatchDeps('win32', { HW_GIT_TREE_WATCH: '1' }).watchTree).toBe(true)
    expect(nodeGitWatchDeps('darwin', {}).watchTree).toBe(true)
    expect(nodeGitWatchDeps('linux', {}).watchTree).toBe(false)
  })
})
