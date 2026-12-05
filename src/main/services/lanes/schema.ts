/**
 * Lanes v1 — the record (docs/PLAN-LANES.md §2).
 *
 * A lane is one unit of delegated work with a fixed cast: an owner who builds,
 * a reviewer who judges, an integrator who stages. The harness owns the record
 * and fires the events; agents only call `workspace.lanes.*`. Identity is the
 * PANE (paneId, stable across restarts and archive/wake) with the current PTY
 * session id cached beside it, because session ids churn.
 *
 * Small on purpose: every free-text field is capped at 2 k chars and briefs,
 * reports and reviews are FILE POINTERS, never content (§4.1).
 */

export * from '../../../shared/lanes'
import { LANE_STATES, type LaneState } from '../../../shared/lanes'

export const LANE_TEXT_CAP = 2_000
export const LANE_DEFAULT_MAX_ROUNDS = 2
export const LANE_ID = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,79}$/

/** `151/hr-live-selection` → a safe file stem. */
export function laneFileStem(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]+/g, '__')
}

export function isLaneState(v: unknown): v is LaneState {
  return typeof v === 'string' && (LANE_STATES as readonly string[]).includes(v)
}

/** A rough token count for the ≤ N-token rules. Paths and shas tokenize
 *  worse than prose; chars/3 is the conservative side (review advisory). */
export const approxTokens = (text: string): number => Math.ceil(text.length / 3)

/** Free text that must be a pointer, not content: short, and no pasted diffs. */
export function pointerProblem(label: string, value: unknown, opts: { required?: boolean } = {}): string | null {
  if (value === undefined || value === null || value === '') return opts.required ? `${label}: required (a file path, optionally with #anchor)` : null
  if (typeof value !== 'string') return `${label}: expected a string`
  if (value.length > LANE_TEXT_CAP) return `${label}: over ${LANE_TEXT_CAP} chars — briefs, reports and reviews are file pointers, not content`
  if (/^(diff --git|--- a\/|\+\+\+ b\/|@@ )/m.test(value)) return `${label}: looks like a pasted diff; point to the file instead`
  if (value.includes('\n') && value.split('\n').length > 6) return `${label}: multi-line content; point to a file instead`
  return null
}

export function textProblem(label: string, value: unknown, opts: { required?: boolean; max?: number } = {}): string | null {
  if (value === undefined || value === null || value === '') return opts.required ? `${label}: required` : null
  if (typeof value !== 'string') return `${label}: expected a string`
  if (value.length > (opts.max ?? LANE_TEXT_CAP)) return `${label}: over ${opts.max ?? LANE_TEXT_CAP} chars`
  return null
}
