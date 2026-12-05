import { useSyncExternalStore } from 'react'
import type { InterruptedAgent, InterruptedReport } from '../../shared/restart-resume'

/**
 * Restart-resume (D38): the agents whose turn the restart cut off, pushed by
 * main after every scan, refresh or Continue. One subscription for the whole
 * window; the sidebar badge, the Home tile and the status bar chip read it.
 */

const EMPTY: InterruptedReport = { bootAt: 0, scannedAt: null, agents: [], runs: [] }

let report: InterruptedReport = EMPTY
let paneIds: ReadonlySet<string> = new Set()
let byPane: ReadonlyMap<string, InterruptedAgent> = new Map()
let subscriberCount = 0
let off: (() => void) | null = null
const listeners = new Set<() => void>()

function set(next: InterruptedReport | null | undefined): void {
  // Defensive: a test double or a main that has not booted the service yet
  // may answer with nothing; the chip then simply stays absent.
  if (!next || !Array.isArray(next.agents)) return
  report = { ...next, runs: Array.isArray(next.runs) ? next.runs : [] }
  paneIds = new Set(next.agents.map((a) => a.paneId))
  byPane = new Map(next.agents.map((a) => [a.paneId, a]))
  for (const l of listeners) l()
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  subscriberCount++
  if (subscriberCount === 1) {
    const api = window.workspace?.interrupted
    if (api) {
      try {
        const unsubscribe = api.onUpdated?.(set)
        off = typeof unsubscribe === 'function' ? unsubscribe : null
        void Promise.resolve(api.report?.()).then(set).catch(() => undefined)
      } catch { /* preload not ready */ }
    }
  }
  return () => {
    listeners.delete(cb)
    subscriberCount--
    if (subscriberCount === 0) { off?.(); off = null }
  }
}

export function useInterruptedReport(): InterruptedReport {
  return useSyncExternalStore(subscribe, () => report)
}

/** Pane ids currently marked Interrupted — the sidebar badge's question. */
export function useInterruptedPaneIds(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => paneIds)
}

export function useInterruptedByPane(): ReadonlyMap<string, InterruptedAgent> {
  return useSyncExternalStore(subscribe, () => byPane)
}

export const interruptedStore = {
  /** Continue one pane through main (draft-safe). The report is pushed back. */
  continue: (paneId: string) => window.workspace.interrupted.continue(paneId),
  continueAll: (paneIds?: string[]) => window.workspace.interrupted.continueAll(paneIds),
  /** Test seam. */
  __set: set,
}
