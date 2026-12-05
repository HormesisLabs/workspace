import { useEffect } from 'react'
import { create } from 'zustand'
import type { AgentWait, HumanAction } from './human-actions'
import { subscribeHands } from './hand-set'

/**
 * The dependency badges' counts, read by the map, the sidebar tree, the status bar and the Home toolbar (§3.8 roll-up:
 * agent → group → project). Keys are the model's: `pane:<paneId>`, `group:<projectKey>::<group>`, `project:<projectKey>`.
 * - `human` / `hands` (416, Reviewer r1 P1): the actionable set, published by the app-level producer (hand-set.ts) from the
 *   live stores, whatever view is mounted. Any reader starts it (`useHandMap`, `useBadgeItems*`); Home only reads it.
 * - `waits`: agent waits, published by Home from its work rows.
 */

export interface DependencyBadgeState {
  human: Map<string, HumanAction[]>
  /** 416: every actionable item once (the Needs-you rows), in the producer's order. Counts of what needs him count these. */
  hands: HumanAction[]
  waits: Map<string, AgentWait[]>
  /** When Home last published; 0 until it has. */
  at: number
}

const EMPTY: HumanAction[] = []
const NO_WAITS: AgentWait[] = []

export const useDependencyBadges = create<DependencyBadgeState>(() => ({ human: new Map(), hands: [], waits: new Map(), at: 0 }))

/** 416: the producer's side (hand-set.ts): the actionable items and their roll-up, nothing else. */
export function publishHands(hands: HumanAction[], human: Map<string, HumanAction[]>, at: number = Date.now()): void {
  const prev = useDependencyBadges.getState()
  if (sameLists(prev.human, human) && prev.hands.length === hands.length && prev.hands.every((h, i) => h.id === hands[i].id)) return
  useDependencyBadges.setState({ human, hands, at })
}
/** Home's side: agent waits only. */
export function publishAgentWaits(waits: Map<string, AgentWait[]>, at: number = Date.now()): void {
  if (sameLists(useDependencyBadges.getState().waits, waits)) return
  useDependencyBadges.setState({ waits, at })
}

export function publishDependencyBadges(human: Map<string, HumanAction[]>, waits: Map<string, AgentWait[]>, at: number = Date.now()): void {
  const prev = useDependencyBadges.getState()
  if (sameLists(prev.human, human) && sameLists(prev.waits, waits)) return
  useDependencyBadges.setState({ human, waits, at })
}

/** Same keys with the same item ids in the same order: a re-render with no change publishes nothing. */
export function sameLists<T extends { id: string }>(a: Map<string, T[]>, b: Map<string, T[]>): boolean {
  if (a.size !== b.size) return false
  for (const [key, list] of a) {
    const other = b.get(key)
    if (!other || other.length !== list.length) return false
    for (let i = 0; i < list.length; i++) if (list[i].id !== other[i].id) return false
  }
  return true
}

/** The badge items for one key. Stable empty arrays keep memoised rows quiet. */
export function useBadgeItems(key: string): { human: HumanAction[]; waits: AgentWait[] } {
  useHandSet()
  const human = useDependencyBadges(s => s.human.get(key) ?? EMPTY)
  const waits = useDependencyBadges(s => s.waits.get(key) ?? NO_WAITS)
  return { human, waits }
}

/** Unique union across several keys (a tab with several panes). Memoised on
 *  the store snapshot, so the selector returns the same arrays until Home
 *  publishes again. */
export function useBadgeItemsFor(keys: string[]): { human: HumanAction[]; waits: AgentWait[] } {
  useHandSet()
  const key = keys.join('\u0000')
  const human = useDependencyBadges(s => unionOf(s.human, keys, key))
  const waits = useDependencyBadges(s => unionOf(s.waits, keys, key))
  return { human, waits }
}

const unionCache = new WeakMap<object, Map<string, unknown[]>>()
function unionOf<T extends { id: string }>(map: Map<string, T[]>, keys: string[], cacheKey: string): T[] {
  let perMap = unionCache.get(map)
  if (!perMap) unionCache.set(map, perMap = new Map())
  const cached = perMap.get(cacheKey) as T[] | undefined
  if (cached) return cached
  const present = keys.map(k => map.get(k)).filter((l): l is T[] => !!l && l.length > 0)
  const merged = !present.length ? EMPTY as unknown as T[] : present.length === 1 ? present[0] : [...new Map(present.flat().map(i => [i.id, i])).values()]
  perMap.set(cacheKey, merged)
  return merged
}

/** 416: does this pane own an open Needs-you item (a hand)? The one "has a row" every surface's display state reads. */
export const paneHasRow = (human: Map<string, HumanAction[]>, paneId: string | null | undefined): boolean =>
  !!paneId && (human.get(`pane:${paneId}`)?.length ?? 0) > 0
/** 416: keep the app-level producer running while this component is mounted (ref-counted; hand-set.ts). */
export function useHandSet(): void {
  useEffect(() => subscribeHands(), [])
}
/** The hand map (the producer's roll-up), for `paneHasRow`. Starts the producer. */
export function useHandMap(): Map<string, HumanAction[]> {
  useHandSet()
  return useDependencyBadges(s => s.human)
}
/** Every actionable item once: counts of what needs him are counts of these, never of panes (Reviewer r1 P2-3). */
export function useHands(): HumanAction[] {
  useHandSet()
  return useDependencyBadges(s => s.hands)
}
/** The items a set of panes owns (a scope's count), unique by id. */
export const handsOn = (hands: readonly HumanAction[], paneIds: ReadonlySet<string>): HumanAction[] => hands.filter(h => !!h.paneId && paneIds.has(h.paneId))
