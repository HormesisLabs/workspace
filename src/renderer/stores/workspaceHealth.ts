import { useSyncExternalStore } from 'react'
import { EMPTY_HEALTH_REPORT, type HealthReport } from '../../shared/workspace-health'

/**
 * The renderer's copy of main's Workspace Health report. Main evaluates and
 * PUSHES the finished report; this store only holds it. There is no poll and
 * no evaluation here — the UI thread never does the health work.
 */

let report: HealthReport = EMPTY_HEALTH_REPORT
const listeners = new Set<() => void>()
let unsubscribe: (() => void) | null = null

function set(next: HealthReport): void {
  report = next
  for (const l of listeners) l()
}

function connect(): void {
  if (unsubscribe) return
  const api = typeof window !== 'undefined' ? window.workspace?.health : undefined
  if (!api) return
  unsubscribe = api.onUpdated(set)
  void api.report().then((r) => { if (r && r.evaluatedAt > report.evaluatedAt) set(r) }).catch(() => {})
}

export function useWorkspaceHealth(): HealthReport {
  return useSyncExternalStore(
    (cb) => {
      connect()
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
    () => report,
  )
}

export const workspaceHealthStore = {
  set,
  get: () => report,
  /** Test seam. */
  reset(): void {
    unsubscribe?.()
    unsubscribe = null
    report = EMPTY_HEALTH_REPORT
    listeners.clear()
  },
}
