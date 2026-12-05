import { ACTIVITY_BUCKET_MS, activityBucket } from './recent-sort'

/**
 * How the PROJECTS tree orders its top-level projects. Same philosophy as
 * lib/recent-sort (whose damping this reuses): the modes answer genuinely
 * different questions, and none of them ever changes MEMBERSHIP or touches the
 * order of tabs WITHIN a project.
 *
 * ONE LEVEL ONLY, deliberately. The menu orders projects; the tabs inside a
 * project keep their existing order. Two reasons, worth keeping:
 *  - The lost-ness this solves is at project level — finding the PROJECT among
 *    dozens is the hunt; within one, a handful of tabs is scanned at a glance
 *    and remembered spatially.
 *  - Tab order is shared with the tab strip (reorderTabs). A sidebar that
 *    resorts tabs would disagree with the strip showing the same tabs, and two
 *    orders for one set of things is worse than either order.
 */

export type ProjectsSortMode = 'manual' | 'name' | 'activity' | 'attention'

export const PROJECTS_SORT_DEFAULT: ProjectsSortMode = 'manual'

export const PROJECTS_SORT_LABELS: Record<ProjectsSortMode, string> = {
  manual: 'Custom',
  name: 'Name',
  activity: 'Last activity',
  attention: 'Attention first',
}

export const PROJECTS_SORT_HINTS: Record<ProjectsSortMode, string> = {
  manual: 'The order you arranged — projects stay where you put them',
  name: 'Alphabetical, A to Z',
  activity: 'Projects whose agents (or you) were active most recently, first',
  attention: 'Projects with a blocked agent on top, your order below',
}

export function isProjectsSortMode(v: unknown): v is ProjectsSortMode {
  return v === 'manual' || v === 'name' || v === 'activity' || v === 'attention'
}

/** Which modes can meaningfully run the other way. Name (Z→A) and activity
 *  (oldest first — how you find the stale projects) reverse; MANUAL does not
 *  (the arrangement is the human's, and a mirrored arrangement is nobody's)
 *  and ATTENTION does not (blocked-last would bury exactly what the mode
 *  exists to surface). */
export const PROJECTS_SORT_REVERSIBLE: readonly ProjectsSortMode[] = ['name', 'activity']

/** The per-project signals the recency modes read. Derived from the same
 *  agent-pane poll the status dots use — no extra IPC. */
export interface ProjectOrderSignals {
  /** Bucketed (damped) last-activity per projectId. A pane's lastOutputAt
   *  covers both sides of "agent or human": typing into a pane echoes through
   *  the PTY, so human keystrokes move it too. */
  activityBucketByProject: Record<string, number>
  /** Projects with at least one agent waiting on the human right now —
   *  blocked at a prompt, or parked on a question it asked. */
  attentionProjects: ReadonlySet<string>
}

export function deriveProjectOrderSignals(
  rows: readonly {
    projectId: string | null
    state: string
    lastOutputAt?: number
  }[],
  bucketMs: number = ACTIVITY_BUCKET_MS,
): ProjectOrderSignals {
  const activityBucketByProject: Record<string, number> = {}
  const attentionProjects = new Set<string>()
  for (const r of rows) {
    if (!r.projectId) continue
    // `awaiting` counts as attention too: an agent that ended its turn on a
    // question is every bit as much the human's queue as one paused at a
    // permission prompt — it just doesn't look like it (#93).
    if (r.state === 'blocked' || r.state === 'awaiting') attentionProjects.add(r.projectId)
    const bucket = activityBucket(r.lastOutputAt ?? 0, bucketMs)
    if (bucket > (activityBucketByProject[r.projectId] ?? -1)) {
      activityBucketByProject[r.projectId] = bucket
    }
  }
  return { activityBucketByProject, attentionProjects }
}

/** 655: the same signals (equal buckets, the same attention projects): a poll that changed none re-sorts nothing. */
export function sameProjectOrderSignals(a: ProjectOrderSignals, b: ProjectOrderSignals): boolean {
  const ka = Object.keys(a.activityBucketByProject), kb = Object.keys(b.activityBucketByProject)
  if (ka.length !== kb.length || a.attentionProjects.size !== b.attentionProjects.size) return false
  for (const k of ka) if (a.activityBucketByProject[k] !== b.activityBucketByProject[k]) return false
  for (const p of a.attentionProjects) if (!b.attentionProjects.has(p)) return false
  return true
}

/**
 * Bubble child-project signals up to the ROOT the tree actually shows. A
 * grouping folder has no agents of its own — its activity and its need for
 * attention ARE its children's, and without the roll-up folders would sink to
 * the bottom of the activity order while their projects burn.
 */
export function rollUpSignals(
  signals: ProjectOrderSignals,
  memberIdsByRoot: Record<string, readonly string[]>,
): ProjectOrderSignals {
  const activityBucketByProject: Record<string, number> = {}
  const attentionProjects = new Set<string>()
  for (const [rootId, ids] of Object.entries(memberIdsByRoot)) {
    let best = -1
    for (const id of ids) {
      best = Math.max(best, signals.activityBucketByProject[id] ?? -1)
      if (signals.attentionProjects.has(id)) attentionProjects.add(rootId)
    }
    if (best >= 0) activityBucketByProject[rootId] = best
  }
  return { activityBucketByProject, attentionProjects }
}

/**
 * Order the tree's ROOTS for display. Pure, never filters, and every mode
 * falls back to the manual order for ties — Array.sort is stable, so rows the
 * mode cannot distinguish simply hold their arranged position. That is also
 * what damps the ATTENTION mode without extra machinery: blocked is a rare,
 * chunky transition, and within each partition nothing ever moves.
 */
export function sortProjectRoots<T extends { id: string; name: string }>(
  roots: readonly T[],
  mode: ProjectsSortMode,
  signals: ProjectOrderSignals,
  /** Flip the mode's primary order — honoured only for the modes in
   *  PROJECTS_SORT_REVERSIBLE; ties keep the manual arrangement either way. */
  reversed = false,
): T[] {
  const out = [...roots]
  const sign = reversed && PROJECTS_SORT_REVERSIBLE.includes(mode) ? -1 : 1
  if (mode === 'manual') return out
  if (mode === 'name') {
    out.sort(
      (a, b) => sign * a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    )
    return out
  }
  if (mode === 'activity') {
    // Bucketed timestamps (recent-sort's damping): most panes tie most of the
    // time, and a project only moves when it crosses a 30s bucket boundary —
    // never on every byte of output. Reversed = oldest bucket first, which
    // puts never-active projects on top: that IS the stale-hunt reading.
    const bucketOf = (d: T): number => signals.activityBucketByProject[d.id] ?? -1
    out.sort((a, b) => sign * (bucketOf(b) - bucketOf(a)))
    return out
  }
  // attention: blocked-agent projects float to the top, manual order within
  // each partition. Never reversed — blocked-last would bury the point.
  const needy = (d: T): number => (signals.attentionProjects.has(d.id) ? 0 : 1)
  out.sort((a, b) => needy(a) - needy(b))
  return out
}
