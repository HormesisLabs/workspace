/** 329 r3 (VERDICT-r2 probe D): map state that feeds the ONE layout document, shared by every mounted map.
 *
 *  The writer lease moves between maps (home/layout-store.ts). A map that takes it reconciles ITS model into the document,
 *  so whatever shapes membership and disclosure must be the same in every map: 201's pending groups (a dropped card's new
 *  group until the poll agrees) and the stored lists (collapsed / expanded groups, expanded runs, pinned agents). Per-mount
 *  state made Home, opened within one poll of a pane's drop, regroup the card back (and re-tidy its project twice).
 *  A cell lives while a map uses it; the next first user starts it again from `init` (storage for the stored lists). */
import { useCallback, useSyncExternalStore } from 'react'

type Cell<T> = { value: T; listeners: Set<() => void> }
const cells = new Map<string, Cell<unknown>>()

function cellOf<T>(key: string, init: () => T): Cell<T> {
  let c = cells.get(key) as Cell<T> | undefined
  if (!c) { c = { value: init(), listeners: new Set() }; cells.set(key, c as Cell<unknown>) }
  return c
}

export function setSharedMapState<T>(key: string, next: T | ((previous: T) => T)): void {
  const c = cells.get(key) as Cell<T> | undefined
  if (!c) return
  const value = typeof next === 'function' ? (next as (p: T) => T)(c.value) : next
  if (Object.is(value, c.value)) return
  c.value = value
  for (const l of [...c.listeners]) l()
}

/** `useState` whose value every mounted map shares, by `key`. */
export function useSharedMapState<T>(key: string, init: () => T): [T, (next: T | ((previous: T) => T)) => void] {
  const subscribe = useCallback((listener: () => void) => {
    const c = cellOf(key, init); c.listeners.add(listener)
    return () => { c.listeners.delete(listener); if (!c.listeners.size) queueMicrotask(() => { if (!c.listeners.size && cells.get(key) === c) cells.delete(key) }) }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const value = useSyncExternalStore(subscribe, () => cellOf(key, init).value)
  const set = useCallback((next: T | ((previous: T) => T)) => { cellOf(key, init); setSharedMapState(key, next) }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return [value, set]
}
