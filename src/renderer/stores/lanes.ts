import { useSyncExternalStore } from 'react'
import type { LaneRecord } from '../../shared/lanes'

/**
 * Lanes v1 (docs/PLAN-LANES.md): the lane records main keeps, pushed on every
 * change. One subscription per window; the WORK panel rows and the hourglass
 * counts read it. Type-only import from main (the record shape).
 */

let lanes: readonly LaneRecord[] = []
let subscriberCount = 0
let off: (() => void) | null = null
const listeners = new Set<() => void>()

function setAll(next: LaneRecord[] | undefined): void {
  if (!Array.isArray(next)) return
  lanes = next
  for (const l of listeners) l()
}

function setOne(payload: { lane: LaneRecord } | undefined): void {
  if (!payload?.lane?.id) return
  const at = lanes.findIndex((l) => l.id === payload.lane.id)
  lanes = at >= 0 ? lanes.map((l, i) => (i === at ? payload.lane : l)) : [...lanes, payload.lane]
  for (const l of listeners) l()
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  subscriberCount++
  if (subscriberCount === 1) {
    const api = (window.workspace as unknown as { lanes?: { list: (f?: unknown) => Promise<{ lanes: LaneRecord[] }>; onUpdated?: (cb: (p: { lane: LaneRecord }) => void) => () => void } }).lanes
    if (api) {
      try {
        const unsubscribe = api.onUpdated?.(setOne)
        off = typeof unsubscribe === 'function' ? unsubscribe : null
        void Promise.resolve(api.list({})).then((r) => setAll(r?.lanes)).catch(() => undefined)
      } catch { /* preload not ready */ }
    }
  }
  return () => {
    listeners.delete(cb)
    subscriberCount--
    if (subscriberCount === 0) { off?.(); off = null }
  }
}

export function useLanes(): readonly LaneRecord[] {
  return useSyncExternalStore(subscribe, () => lanes)
}

export const lanesStore = { __set: setAll }

/** 416: non-React readers (the app-level hand set, views/home/hand-set.ts). `subscribeLanes` keeps the feed open. */
export const subscribeLanes = (cb: () => void): (() => void) => subscribe(cb)
export const lanesNow = (): readonly LaneRecord[] => lanes
