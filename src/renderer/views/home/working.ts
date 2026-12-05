import { useEffect, useRef, useState } from 'react'
import type { HomeAgent } from '../home-map-model'

/**
 * hr-live-2 §6 — working is the loudest state on the board.
 *
 * A collapsed group hides its members behind a header; a working member must not disappear there. While a collapsed
 * group has a working member it is *surfaced*: its header carries the working accent and its live working count
 * (a control that selects them). L2c: it stays collapsed — surfacing never lays members out, so a status flip never
 * changes a box or moves a neighbour. The accent lingers `SURFACE_LINGER_MS` after the last member goes idle, so it
 * does not flap while an agent pauses between turns. Founder D2 holds: every non-archived agent stays on the map.
 */
export const SURFACE_LINGER_MS = 30_000
/** Working ring pulse (ms) — slow, opacity .6 → 1. */
export const WORKING_PULSE_MS = 1600

/** `${projectKey}::${group}` — the map model's group key for an agent. */
export function groupKeyOf(a: Pick<HomeAgent, 'projectId' | 'projectName' | 'group'>): string {
  return `${a.projectId ?? a.projectName ?? 'Unassigned'}::${a.group?.trim() || 'Ungrouped'}`
}

/** Group keys with at least one working member. */
export function workingGroupKeys(agents: Array<Pick<HomeAgent, 'projectId' | 'projectName' | 'group' | 'state'>>): Set<string> {
  const out = new Set<string>()
  for (const a of agents) if (a.state === 'working') out.add(groupKeyOf(a))
  return out
}

/**
 * Which collapsed groups surface right now. `lastWorking` is updated in place: the last time each collapsed
 * group had a working member. Returns the surfaced keys and when the earliest linger ends (for a re-check).
 */
export function surfacedGroups(collapsed: readonly string[], working: ReadonlySet<string>, lastWorking: Map<string, number>, now: number, lingerMs = SURFACE_LINGER_MS): { keys: string[]; nextCheckAt: number | null } {
  const keys: string[] = []
  let nextCheckAt: number | null = null
  for (const key of collapsed) {
    if (working.has(key)) { lastWorking.set(key, now); keys.push(key); continue }
    const last = lastWorking.get(key)
    if (last == null) continue
    if (now - last < lingerMs) { keys.push(key); const at = last + lingerMs; nextCheckAt = nextCheckAt == null ? at : Math.min(nextCheckAt, at) }
    else lastWorking.delete(key)
  }
  return { keys, nextCheckAt }
}

/** The surfaced collapsed groups for the model, re-evaluated when a linger ends. Stable array identity while unchanged. */
export function useSurfacedGroups(agents: HomeAgent[], collapsed: readonly string[], now: number): string[] {
  const lastWorking = useRef(new Map<string, number>())
  const [, tick] = useState(0)
  const last = useRef<string[]>([])
  const { keys, nextCheckAt } = surfacedGroups(collapsed, workingGroupKeys(agents), lastWorking.current, now)
  const next = keys.join('|') === last.current.join('|') ? last.current : keys
  last.current = next
  useEffect(() => {
    if (nextCheckAt == null) return
    const t = setTimeout(() => tick(v => v + 1), Math.max(0, nextCheckAt - Date.now()) + 5)
    return () => clearTimeout(t)
  }, [nextCheckAt])
  return next
}

/** `⏱ since` on a working card: compact, numbers only (icons-not-prose). */
export function sinceLabel(fromMs: number, now: number): string {
  const s = Math.max(0, Math.round((now - fromMs) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${Math.floor(h / 24)}d`
}
