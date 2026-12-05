import type { LaneRecord } from './lanes'

/**
 * 435 S6 r4 (Quill Z.'s r3 REJECT (1); the agent's ruling): the PASS or FAIL on the worker ↔ reviewer line is exactly what
 * the reviewer recorded: `artifacts.reviewVerdict`, written by the machine's review step with its round and cleared by
 * a new delivery. Nothing is derived from the lane's state or its generic events, so a gate, merge or rebase failure
 * and a founder rejection are never a reviewer FAIL. Pure; shared so main tests drive the real machine into it.
 */
export interface LaneVerdict { kind: 'pass' | 'fail'; round: number; laneId: string; text: string }

/** The reviewer's recorded verdict on a lane, while it stands; null when none is recorded (or a record predates r4).
 *  A recorded FAIL stands until the next delivery. A recorded PASS is drawn while the lane is passed or staged, and
 *  clears when something after it fails the lane (a merge conflict, a red gate, a founder rejection): the line shows
 *  nothing while that is pending. */
export function reviewOutcome(l: LaneRecord): { kind: 'pass' | 'fail'; round: number; at: number } | null {
  const v = l.artifacts.review ? l.artifacts.reviewVerdict : null
  if (!v) return null
  if (v.verdict === 'FAIL') return { kind: 'fail', round: v.round, at: v.at }
  return l.state === 'passed' || l.state === 'staged' ? { kind: 'pass', round: v.round, at: v.at } : null
}

/** The verdict on the line between two panes, when they are one lane's owner and reviewer (either way round): the
 *  newest recorded verdict that stands among their lanes. */
export function laneVerdictFor(aPane: string | null | undefined, bPane: string | null | undefined, lanes: readonly LaneRecord[]): LaneVerdict | null {
  if (!aPane || !bPane || aPane === bPane) return null
  const pair = (l: LaneRecord) => (l.owner.paneId === aPane && l.reviewer.paneId === bPane) || (l.owner.paneId === bPane && l.reviewer.paneId === aPane)
  let best: { l: LaneRecord; o: { kind: 'pass' | 'fail'; round: number; at: number } } | null = null
  for (const l of lanes) {
    if (!pair(l)) continue
    const o = reviewOutcome(l)
    if (o && (!best || o.at > best.o.at)) best = { l, o }
  }
  if (!best) return null
  const { kind, round } = best.o
  return { kind, round, laneId: best.l.id, text: kind === 'fail' ? `FAIL · r${round}` : 'PASS' }
}
