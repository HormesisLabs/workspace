import { NO_SLEEP, type Asleep } from '../../../shared/awake-age'
import type { LaneLeadDecision, LaneRecord } from './schema'

/**
 * The stall detector (docs/PLAN-LANES.md §3, "stall"). Pure: a record, the
 * clock and the owner's last output in, a reason or null out. No LLM.
 *
 *  - `delivered` longer than `deliveredMs` (default 10 min) without the gate
 *    finishing and the reviewer being briefed;
 *  - `reviewing` longer than `reviewingMs` (45 min) without a verdict;
 *  - `working` longer than `workingMs` (2 h) with no owner output since the
 *    state began.
 *
 * 431: "longer than" counts time awake (`asleep` gives the sleep inside the
 * state), so a sleep does not stall every open lane at the wake. The reason
 * still says the real age.
 *
 * 591: the reason is a description, not an identity: it grows by a minute
 * every minute, so the service flags a lane once per episode (`stallTold`:
 * the marker's `stalledKey` is this state, start and round), never when the
 * text changes. The owner's output
 * counts from the pane OR from the lane (`ownerOutputAt`, kept once per state),
 * and a lane its lead reopened as a hold (`heldByLead`) is not a stall.
 */

/** 591 r2: a stall episode is the lane's state, its start and its round. */
export const stallEpisode = (r: Pick<LaneRecord, 'state' | 'stateSince' | 'round'>): string => `${r.state}@${r.stateSince}#r${r.round}`

/** 591 r2: this episode's stall was already told. A marker from another episode (a write that changed the state or its
 *  start without clearing it) never suppresses a new one. A marker saved before r2 has no key: every reason starts with
 *  its state's word, and every pre-r2 write that changed the state also changed that word or cleared the marker. */
export function stallTold(r: Pick<LaneRecord, 'state' | 'stateSince' | 'round' | 'stalled' | 'stalledKey'>): boolean {
  if (!r.stalled) return false
  return r.stalledKey == null ? r.stalled.startsWith(`${r.state} `) : r.stalledKey === stallEpisode(r)
}

/** 591 r2: a record whose state or state start changed carries no stall marker from the episode before. */
export function clearStaleStall<T extends Pick<LaneRecord, 'state' | 'stateSince' | 'stalled' | 'stalledKey'>>(prev: Pick<LaneRecord, 'state' | 'stateSince'>, next: T): T {
  if ((next.state === prev.state && next.stateSince === prev.stateSince) || (!next.stalled && next.stalledKey == null)) return next
  return { ...next, stalled: null, stalledKey: null }
}

/** 591: the lead's hold on a `working` lane: the last decision is a `reopen` with `hold`, and the lane is still in the
 *  state that reopen started (any later state change ends it). */
export function heldByLead(r: Pick<LaneRecord, 'state' | 'stateSince' | 'decisions'>): LaneLeadDecision | null {
  const d = r.decisions?.at(-1)
  return r.state === 'working' && d?.kind === 'reopen' && d.hold === true && d.at === r.stateSince ? d : null
}

export interface StallThresholds {
  deliveredMs: number
  reviewingMs: number
  workingMs: number
}

export const STALL_DEFAULTS: StallThresholds = { deliveredMs: 10 * 60_000, reviewingMs: 45 * 60_000, workingMs: 2 * 60 * 60_000 }

const mins = (ms: number) => `${Math.round(ms / 60_000)} min`

export function detectStall(r: LaneRecord, now: number, ownerLastOutputAt: number | null, t: StallThresholds = STALL_DEFAULTS, asleep: Asleep = NO_SLEEP): string | null {
  const inState = now - r.stateSince
  const awake = inState - Math.max(0, Math.min(asleep(r.stateSince, now), inState))
  switch (r.state) {
    case 'delivered':
      return awake > t.deliveredMs ? `delivered ${mins(inState)} ago and the reviewer is not reviewing yet${r.gate && !r.gateResult ? ' (gate still running)' : ''}` : null
    case 'reviewing':
      return awake > t.reviewingMs ? `reviewing for ${mins(inState)} without a verdict` : null
    case 'working': {
      if (awake <= t.workingMs || heldByLead(r)) return null
      const seen = Math.max(ownerLastOutputAt ?? -Infinity, r.ownerOutputAt ?? -Infinity)
      return seen < r.stateSince ? `working for ${mins(inState)} with no owner output` : null
    }
    default:
      return null
  }
}
