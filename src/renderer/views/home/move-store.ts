import { useSyncExternalStore } from 'react'
import type { HomeDragState } from '../useHomeLayout'

/**
 * The live move's display state (ghost, Δ readout, guides, drop target) outside the map's React tree (§30.12): a pointer
 * frame updates this store and only the ghost re-renders; the map itself is moved with CSS offsets and renders once, on drop.
 */
let current: HomeDragState | undefined
const listeners = new Set<() => void>()
export const moveStore = {
  set(next: HomeDragState | undefined) { current = next; for (const l of listeners) l() },
  get: () => current,
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l) } },
}
export const useLiveDrag = () => useSyncExternalStore(moveStore.subscribe, moveStore.get, moveStore.get)
