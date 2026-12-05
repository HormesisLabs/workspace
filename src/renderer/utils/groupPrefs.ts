// Per-project tab-group preferences: color overrides and collapse state.
//
// Two surfaces render the same groups — the sidebar project tree and the
// horizontal tab strip — so they have to agree on a group's color and see each
// other's edits immediately. Plain localStorage can't do that: the `storage`
// event only fires in OTHER windows, never the one that wrote. So this module
// keeps the parsed value in memory, notifies subscribers on every write, and
// exposes it through `useSyncExternalStore`. Recolor a group in the sidebar and
// the strip repaints in the same frame.
//
// Collapse state is deliberately NOT shared. The sidebar's chevron folds a
// vertical subtree; the strip's folds a horizontal run of tabs to reclaim
// width. They answer different questions, so each surface gets its own key.

import { useMemo, useSyncExternalStore } from 'react'
import { groupColorId, swatchForColorId } from './tabColors'

export type GroupSurface = 'sidebar' | 'strip'

const listeners = new Set<() => void>()
// Snapshot cache: `useSyncExternalStore` compares snapshots by identity, so
// every read of an unchanged key must return the very same object or React
// re-renders forever.
const cache = new Map<string, unknown>()

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => listeners.delete(onChange)
}

function commit(key: string, value: unknown, serialized: string): void {
  cache.set(key, value)
  try {
    localStorage.setItem(key, serialized)
  } catch {
    // Quota or private-mode failure — the in-memory value still holds for
    // this session, it just won't survive a restart.
  }
  for (const l of listeners) l()
}

// ── Color overrides ────────────────────────────────────────────────────────
// Stored as { groupName: colorId }. Absent → `groupColorId(name)` supplies the
// deterministic default, so a group always has a color without one being set.

const colorsKey = (domainId: string) => `hw.sidebar.groupColors.${domainId}`

function readColors(domainId: string): Record<string, string> {
  const key = colorsKey(domainId)
  const hit = cache.get(key)
  if (hit) return hit as Record<string, string>
  let parsed: Record<string, string> = {}
  try {
    const raw = localStorage.getItem(key)
    if (raw) parsed = JSON.parse(raw) as Record<string, string>
  } catch {
    /* corrupt entry — fall back to defaults */
  }
  cache.set(key, parsed)
  return parsed
}

export interface GroupColors {
  /** Palette id for a group — the override if set, else the name-hash default. */
  colorIdOf: (group: string) => string
  /** Hex swatch for a group, ready to drop into a style. */
  resolve: (group: string) => string
  /** Set an override, or pass null to fall back to the hashed default. */
  setColor: (group: string, colorId: string | null) => void
}

export function useGroupColors(domainId: string): GroupColors {
  const overrides = useSyncExternalStore(
    subscribe,
    () => readColors(domainId),
    () => readColors(domainId),
  )
  return useMemo(
    () => ({
      colorIdOf: (group: string) => overrides[group] ?? groupColorId(group),
      resolve: (group: string) => swatchForColorId(overrides[group] ?? groupColorId(group)),
      setColor: (group: string, colorId: string | null) => {
        const next = { ...readColors(domainId) }
        if (colorId) next[group] = colorId
        else delete next[group]
        commit(colorsKey(domainId), next, JSON.stringify(next))
      },
    }),
    [overrides, domainId],
  )
}

// ── Collapse state ─────────────────────────────────────────────────────────

const collapsedKey = (surface: GroupSurface, domainId: string) =>
  surface === 'sidebar' ? `hw.sidebar.groups.${domainId}` : `hw.strip.groups.${domainId}`

function readCollapsed(surface: GroupSurface, domainId: string): ReadonlySet<string> {
  const key = collapsedKey(surface, domainId)
  const hit = cache.get(key)
  if (hit) return hit as ReadonlySet<string>
  let parsed = new Set<string>()
  try {
    const raw = localStorage.getItem(key)
    if (raw) parsed = new Set(JSON.parse(raw) as string[])
  } catch {
    /* corrupt entry — start expanded */
  }
  cache.set(key, parsed)
  return parsed
}

export interface CollapsedGroups {
  collapsed: ReadonlySet<string>
  toggle: (group: string) => void
}

export function useCollapsedGroups(surface: GroupSurface, domainId: string): CollapsedGroups {
  const collapsed = useSyncExternalStore(
    subscribe,
    () => readCollapsed(surface, domainId),
    () => readCollapsed(surface, domainId),
  )
  return useMemo(
    () => ({
      collapsed,
      toggle: (group: string) => {
        const next = new Set(readCollapsed(surface, domainId))
        if (!next.delete(group)) next.add(group)
        commit(collapsedKey(surface, domainId), next, JSON.stringify([...next]))
      },
    }),
    [collapsed, surface, domainId],
  )
}
