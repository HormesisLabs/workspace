import { useCallback, useSyncExternalStore } from 'react'
import type { GitChipStatus } from '../../shared/git-status'

/**
 * The renderer's copy of main's Git statuses (lane 261). Components ask for a PATH (a project folder or an
 * agent's cwd); the store tells main the visible set once per change (batched), reads each new path once,
 * and otherwise only receives main's pushes (git-status-watch.ts). There is no renderer poll: 30 chips are
 * 30 map lookups, not 30 timers.
 */

type Api = NonNullable<Window['workspace']>['git']

const statuses = new Map<string, GitChipStatus | null>()
/** path → its checkout root, learned from the last NON-null reading and never erased by a null one (a git timeout or
 *  error): the association is what lets the recovery push for `/repo` reach a pane in `/repo/pkg` (261 r2, P2). */
const rootOf = new Map<string, string>()
const refs = new Map<string, number>()
const listeners = new Map<string, Set<() => void>>()
let unsubscribe: (() => void) | null = null
let flushTimer: ReturnType<typeof setTimeout> | null = null
let sentKey = ''
export const WATCH_BATCH_MS = 50

function api(): Api | undefined {
  return typeof window !== 'undefined' ? window.workspace?.git : undefined
}

function emit(path: string): void {
  for (const l of listeners.get(path) ?? []) l()
}

function set(path: string, status: GitChipStatus | null): void {
  const prev = statuses.get(path)
  if (prev !== undefined && JSON.stringify(prev) === JSON.stringify(status)) return
  statuses.set(path, status)
  if (status) rootOf.set(path, status.root)
  emit(path)
}

const isInside = (path: string, root: string): boolean => path.startsWith(root) && (path.length === root.length || path[root.length] === '/' || path[root.length] === '\\')

/**
 * A pushed status is per checkout ROOT: every visible path inside that checkout takes it. A visible path whose root was
 * never learned (its first read failed) and that lies under `root` is re-read instead — it may sit in a nested
 * checkout, so only main can say which root it belongs to (answered from main's cache, and pushes are rate-limited).
 */
function onPushed(root: string, status: GitChipStatus | null): void {
  for (const path of refs.keys()) {
    const known = rootOf.get(path)
    if (path === root || known === root) set(path, status)
    else if (known === undefined && isInside(path, root)) read(path)
  }
}

function read(p: string): void {
  void api()?.status(p).then(s => { if (refs.has(p)) set(p, s ?? null) }, () => { if (refs.has(p)) set(p, null) })
}

function connect(): void {
  if (unsubscribe) return
  const git = api()
  if (!git?.onChanged) return
  unsubscribe = git.onChanged(({ root, status }) => onPushed(root, status))
}

function scheduleFlush(): void {
  if (flushTimer) return
  flushTimer = setTimeout(flush, WATCH_BATCH_MS)
}

function flush(): void {
  flushTimer = null
  const git = api()
  if (!git) return
  for (const p of statuses.keys()) if (!refs.has(p)) { statuses.delete(p); rootOf.delete(p) }
  const paths = [...refs.keys()].sort()
  const key = paths.join('\n')
  if (key !== sentKey) {
    sentKey = key
    void git.watch?.(paths)?.catch?.(() => {})
  }
  for (const p of paths) {
    if (statuses.has(p)) continue
    statuses.set(p, null) // claimed: one read per path
    read(p)
  }
}

function retain(path: string): void {
  refs.set(path, (refs.get(path) ?? 0) + 1)
  scheduleFlush()
}

function release(path: string): void {
  const n = (refs.get(path) ?? 0) - 1
  if (n > 0) { refs.set(path, n); return }
  refs.delete(path)
  scheduleFlush() // the flush prunes it, so an unmount+remount in one commit keeps its reading
}

/** The Git status for a folder, or null (not a checkout, not read yet, or git failed — all show nothing). */
export function useGitStatus(path: string | null | undefined): GitChipStatus | null {
  const subscribe = useCallback((cb: () => void) => {
    if (!path) return () => {}
    connect()
    let ls = listeners.get(path)
    if (!ls) listeners.set(path, (ls = new Set()))
    ls.add(cb)
    retain(path)
    return () => {
      ls!.delete(cb)
      if (!ls!.size) listeners.delete(path)
      release(path)
    }
  }, [path])
  return useSyncExternalStore(subscribe, () => (path ? statuses.get(path) ?? null : null))
}

export const gitStatusStore = {
  get: (path: string) => statuses.get(path) ?? null,
  watched: () => [...refs.keys()],
  /** Test seams. */
  push: onPushed,
  flushNow: () => { if (flushTimer) { clearTimeout(flushTimer); flushTimer = null } flush() },
  reset(): void {
    unsubscribe?.()
    unsubscribe = null
    if (flushTimer) clearTimeout(flushTimer)
    flushTimer = null
    sentKey = ''
    statuses.clear()
    rootOf.clear()
    refs.clear()
    listeners.clear()
  },
}
