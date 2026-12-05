import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname } from 'path'

/**
 * 437 — one-time repair of what earlier restarts archived.
 *
 * Until 437 every restart archived each resumable agent pane outside a short live/asleep list: on 16 Oct five lane
 * workers owed by a live PM came back archived. A restart no longer archives (tab-store `restoreLeafSessions`); this
 * puts back the panes those restarts archived in the last REPAIR_MAX_AGE_MS, once, before the first restore of this
 * version. They then restore like every pane that was not archived at quit: asleep with no terminal, unless the live
 * shortlist starts them. Nothing is started here.
 *
 * Only `startup` (r2, PM): the restore's `suspend` stamp is the same one the live-agent budget sweep writes while the
 * app runs (`suspendLeafToJournal`), and the record cannot tell the two apart, so `suspend` archives stay archived. So
 * do the human's (`manual`), the GC's (`idle`, `budget`), a rotation's (`retire`, `rotatedTo`) and anything older.
 *
 * Durability (r3, PM): tab-store only queues a cleared row for its next flush, so the marker is written only once
 * `flush` confirms the repaired rows are on disk; an unconfirmed flush writes no marker and the next boot repairs
 * again. And a marker is never taken on trust: a pane it lists as repaired that still carries the `startup` stamp it
 * had then (a write lost to a crash, or a caller with no confirmed flush) is repaired again. Nothing else is.
 */

export const REPAIR_MAX_AGE_MS = 7 * 24 * 60 * 60_000
export const REPAIR_REASONS: ReadonlySet<string> = new Set(['startup'])

export interface RepairCandidate { paneId: string; reason: string; at: number; rotated: boolean }

/** Pure: the panes to put back, most recently archived first. */
export function planArchiveRepair(archived: readonly RepairCandidate[], now: number): string[] {
  return archived
    .filter(a => REPAIR_REASONS.has(a.reason) && !a.rotated && a.at <= now && now - a.at <= REPAIR_MAX_AGE_MS)
    .sort((a, b) => b.at - a.at || a.paneId.localeCompare(b.paneId))
    .map(a => a.paneId)
}

export interface RepairDeps {
  /** The marker that makes the repair one-time (written after the pass, with what it did). */
  markerPath: string
  list: () => RepairCandidate[]
  clear: (paneIds: readonly string[]) => number
  /** Write the cleared rows now; true only when they are on disk (tab-store `flushConfirmed`). The marker waits for it. */
  flush?: () => boolean
  now: () => number
}

export interface RepairResult { ran: boolean; cleared: number }

/** Run the repair unless its marker exists and still holds. A failure to write the marker is reported, never thrown. */
export function runArchiveRepairOnce(deps: RepairDeps): RepairResult {
  const now = deps.now()
  const done = readMarker(deps.markerPath)
  // A marker whose repair did not land: redo exactly its own panes, those still stamped `startup` from before it.
  const repair = done
    ? deps.list().filter(a => a.reason === 'startup' && !a.rotated && a.at <= done.at && done.repaired.has(a.paneId)).map(a => a.paneId)
    : planArchiveRepair(deps.list(), now)
  if (done && !repair.length) return { ran: false, cleared: 0 }
  const cleared = repair.length ? deps.clear(repair) : 0
  if (done) { if (cleared) deps.flush?.(); return { ran: true, cleared } }
  if (cleared && deps.flush && !deps.flush()) return { ran: true, cleared }
  try {
    mkdirSync(dirname(deps.markerPath), { recursive: true })
    writeFileSync(deps.markerPath, JSON.stringify({ at: now, cleared, repaired: repair }, null, 2), { mode: 0o600 })
  } catch { /* the next boot repairs again: idempotent, still nothing started */ }
  return { ran: true, cleared }
}

function readMarker(path: string): { at: number; repaired: Set<string> } | null {
  if (!existsSync(path)) return null
  try {
    const m = JSON.parse(readFileSync(path, 'utf8')) as { at?: unknown; repaired?: unknown }
    return { at: typeof m.at === 'number' ? m.at : Infinity, repaired: new Set(Array.isArray(m.repaired) ? m.repaired.filter((x): x is string => typeof x === 'string') : []) }
  } catch {
    // An unreadable marker still means the repair ran once; it names no pane to redo.
    return { at: Infinity, repaired: new Set() }
  }
}
