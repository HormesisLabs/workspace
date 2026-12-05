import type { TabChange } from './terminalStore'

/** 508: a reconcile still unsettled after this is abandoned (its signal aborts, so a late answer applies nothing) and its
 *  changes are retried, so one hung getMany can no longer hold every later tab update. */
export const RECONCILE_TIMEOUT_MS = 10_000

/** One canonical fetch/application at a time, started at most once per frame. */
export function createTabChangeQueue(reconcile: (changes: TabChange[], signal: AbortSignal) => Promise<void>) {
  const pending = new Map<string, TabChange>()
  let frame: number | null = null, retry: ReturnType<typeof setTimeout> | null = null
  let busy = false, disposed = false
  const merge = (changes: TabChange[]) => {
    for (const change of changes) {
      const previous = pending.get(change.id)
      pending.set(change.id, { ...change, kind: previous?.kind === 'added' && change.kind === 'updated' ? 'added' : change.kind })
    }
  }
  const schedule = () => {
    if (disposed || busy || frame !== null || retry !== null || !pending.size) return
    frame = requestAnimationFrame(() => {
      frame = null
      const changes = [...pending.values()]; pending.clear(); busy = true
      const controller = new AbortController()
      let settled = false
      const settle = (failed: boolean, error?: unknown) => {
        if (settled) return
        settled = true; clearTimeout(timer)
        if (failed && !disposed) {
          // Preserve newer queued changes; failed rows are retried, never silently lost.
          const newer = [...pending.values()]; pending.clear(); merge(changes); merge(newer)
          if (controller.signal.aborted) console.warn('[tabs] batch reconciliation timed out; retrying', error)
          else console.error('[tabs] batch reconciliation failed; retrying', error)
          retry = setTimeout(() => { retry = null; schedule() }, 1000)
        }
        busy = false; schedule()
      }
      const timer = setTimeout(() => { controller.abort(); settle(true, new Error(`reconcile unsettled after ${RECONCILE_TIMEOUT_MS} ms`)) }, RECONCILE_TIMEOUT_MS)
      reconcile(changes, controller.signal).then(() => settle(false), error => settle(true, error))
    })
  }
  return {
    enqueue(changes: TabChange[]) { if (!disposed) { merge(changes); schedule() } },
    dispose() { disposed = true; pending.clear(); if (frame !== null) cancelAnimationFrame(frame); if (retry !== null) clearTimeout(retry) },
  }
}
