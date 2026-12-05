/**
 * How the Recent list is ordered. Three modes, because they answer genuinely
 * different questions and no single order answers all of them.
 *
 * MEMBERSHIP IS NOT AFFECTED BY ANY OF THIS. Who is in the list stays a
 * recency-with-hysteresis decision made in main (tabStore.listRecentAgentTabs);
 * these only decide the ORDER of whoever is already there. A sort control that
 * quietly changed the contents would make the list impossible to reason about.
 */

import { stableTitleKey } from '../../shared/title-key'

export type RecentSortMode = 'stable' | 'interaction' | 'activity'

export const RECENT_SORT_DEFAULT: RecentSortMode = 'stable'

export const RECENT_SORT_LABELS: Record<RecentSortMode, string> = {
  stable: 'Project & name',
  interaction: 'Last interaction',
  activity: 'Last activity',
}

export const RECENT_SORT_HINTS: Record<RecentSortMode, string> = {
  stable: 'Rows hold their position, so you can reach for a place instead of reading',
  interaction: 'Most recently touched by you, first',
  activity: 'Most recently active — yours or the agent’s',
}

export function isRecentSortMode(v: unknown): v is RecentSortMode {
  return v === 'stable' || v === 'interaction' || v === 'activity'
}

/** Every Recent mode is a total order, so every one can meaningfully run the
 *  other way (Z→A; least-recently-touched first — how you find what to close).
 *  Reversal flips the PRIMARY key only; ties keep the ascending stable key, so
 *  a reversed list is still deterministic, not a mirror of arbitrary ties. */
export const RECENT_SORT_REVERSIBLE: readonly RecentSortMode[] = [
  'stable',
  'interaction',
  'activity',
]

/**
 * Damping for the ACTIVITY mode.
 *
 * A pane's output timestamp moves continuously, so sorting on it raw would
 * reorder the list on every poll — motion that makes a list unusable and is
 * worse than any of the three modes done properly. Rounding to a coarse bucket
 * means most panes tie most of the time, and a row only moves when it crosses a
 * bucket boundary. Within a bucket the stable key breaks the tie, so the order
 * is a pure function of (bucket, key): re-rendering cannot change it, and no
 * timer is needed to hold it still.
 */
export const ACTIVITY_BUCKET_MS = 30_000

export function activityBucket(at: number, bucketMs: number = ACTIVITY_BUCKET_MS): number {
  return Math.floor(at / bucketMs)
}

export interface SortableRecentRow {
  tabId: string
  projectName?: string | null
  domainId: string | null
  title: string
  /** When the HUMAN last engaged — typing, or activating the tab. */
  lastInteractionAt: number
  sessionIds: string[]
}

/**
 * The stable key — project, then title, then id as a tiebreak. Mirrors main's
 * ordering rule, and is used ONLY to break ties in the recency modes so equal
 * timestamps never render in an arbitrary (and therefore unstable) order.
 */
export function stableKey(row: SortableRecentRow): string {
  const project = (row.projectName ?? row.domainId ?? '~').toLowerCase()
  return `${project}\0${stableTitleKey(row.title)}\0${row.tabId}`
}

/**
 * Order `rows` for display. Pure, and never filters — same rows out as in.
 *
 * `lastOutputBySession` is the agent-activity signal (main reports it with the
 * pane states). A row's activity is the later of "the human touched it" and
 * "its agent produced something", so a pane you are typing in does not sink
 * below a chatty background one.
 */
export function sortRecentRows<T extends SortableRecentRow>(
  rows: readonly T[],
  mode: RecentSortMode,
  lastOutputBySession: Record<string, number> = {},
  bucketMs: number = ACTIVITY_BUCKET_MS,
  /** Flip the mode's PRIMARY order (see RECENT_SORT_REVERSIBLE). */
  reversed = false,
): T[] {
  // The reversal sign applies to the primary key ONLY — the stable tie-break
  // stays ascending, so reversing never mirrors arbitrary tie order.
  const sign = reversed ? -1 : 1
  // STABLE is main's order, passed through untouched. Main already sorts by
  // project-then-title and owns that rule; re-sorting here would duplicate it,
  // and two copies of one rule drift. The renderer only ever REORDERS for the
  // two modes main knows nothing about. A total order with no ties, so
  // reversing it IS the mirror.
  if (mode === 'stable') return reversed ? [...rows].reverse() : [...rows]
  const out = [...rows]
  if (mode === 'interaction') {
    out.sort(
      (a, b) =>
        sign * (b.lastInteractionAt - a.lastInteractionAt) ||
        stableKey(a).localeCompare(stableKey(b)),
    )
    return out
  }
  const activityOf = (r: T): number => {
    let at = r.lastInteractionAt
    for (const s of r.sessionIds) at = Math.max(at, lastOutputBySession[s] ?? 0)
    return at
  }
  out.sort((a, b) => {
    const ba = activityBucket(activityOf(b), bucketMs)
    const aa = activityBucket(activityOf(a), bucketMs)
    return sign * (ba - aa) || stableKey(a).localeCompare(stableKey(b))
  })
  return out
}
