/** A read-only projection over existing durable receipts/lane records. This is
 * not another sender, scheduler or event store. No work is ever replayed here. */
import type { HealthInteraction, HealthPane } from './workspace-health/invariants'
import type { LaneRecord } from '../../shared/lanes'
import { waitingOn } from './lanes/board'
export type HandoffStage = 'queued' | 'parked' | 'delivered' | 'acknowledged' | 'working' | 'delivered-result' | 'reviewed'
export interface HandoffProgress {
  key: string
  stage: HandoffStage
  nextOwner: string | null
  /** Human decisions have no agent pane owner. */
  nextOwnerRole?: 'human'
  since: number
  reason: string
  actionable: boolean
}
export const HANDOFF_GRACE_MS = 3 * 60_000
/** null: no hand-off to progress. 524 (RC327 F1): a withdrawn one was taken back before it reached the agent; it is
 *  terminal, never queued work to check or retry. */
export function interactionProgress(i: HealthInteraction, pane: HealthPane | undefined, now: number): HandoffProgress | null {
  if (i.status === 'withdrawn') return null
  const base = { key: `interaction:${i.id}`, since: i.updatedAt, nextOwner: i.sourceKey || null }
  if (i.parked) return { ...base, stage: 'parked', reason: i.parked.draft ? 'human-draft' : 'delivery-parked', actionable: now - i.at >= HANDOFF_GRACE_MS }
  if (i.status === 'pending') return { ...base, stage: 'queued', reason: 'awaiting-delivery', actionable: now - i.at >= HANDOFF_GRACE_MS }
  if (i.answered) return { ...base, stage: 'acknowledged', reason: 'linked-reply-awaits-coordinator-review', actionable: true }
  if (i.status !== 'delivered') return { ...base, stage: 'queued', reason: `delivery-${i.status}`, actionable: true }
  // Receipt and a native turn boundary establish handling, not successful work.
  // Generic output, file mtimes and an unrelated working pane establish neither.
  const exactSession = !!pane && (!i.target.sessionId || pane.sessionId === i.target.sessionId)
  if (exactSession && pane?.transcript === undefined && ['transcript', 'hook'].includes(i.confirmation ?? '')) return { ...base, stage: 'acknowledged', reason: 'awaiting-native-turn-evidence', actionable: now - i.updatedAt >= HANDOFF_GRACE_MS }
  const prompt = pane?.transcript?.promptAt
  const turn = exactSession && prompt != null && prompt >= i.at - 2000 && prompt <= i.updatedAt + 2000 && ['transcript', 'hook'].includes(i.confirmation ?? '')
  if (turn && pane?.transcript?.turnEnded === true) return { ...base, stage: 'acknowledged', reason: 'turn-ended-outcome-needs-review', actionable: true }
  if (turn && pane?.transcript?.turnEnded === false) return { ...base, stage: 'working', nextOwner: pane.paneId, reason: 'received-prompt-open-turn', actionable: false }
  return { ...base, stage: 'delivered', reason: exactSession ? 'assignment-not-acknowledged' : 'recipient-session-changed', actionable: now - i.updatedAt >= HANDOFF_GRACE_MS }
}
export function laneProgress(lane: LaneRecord, now: number): HandoffProgress | null {
  const base = { key: `lane:${lane.id}:r${lane.round}`, since: lane.stateSince, actionable: true }
  if (lane.state === 'shipped' || lane.state === 'dropped') return null
  if (lane.state === 'working') return { ...base, stage: 'working', nextOwner: lane.owner.paneId, reason: 'owner-started', actionable: false }
  if (lane.state === 'assigned') return { ...base, stage: 'queued', nextOwner: lane.lead?.paneId ?? null, reason: 'owner-not-started', actionable: now - lane.stateSince >= HANDOFF_GRACE_MS }
  if (lane.state === 'failed') return { ...base, stage: 'reviewed', nextOwner: lane.owner.paneId, reason: 'review-failed-repair-required' }
  if (lane.state === 'escalated') return { ...base, stage: 'reviewed', nextOwner: lane.lead?.paneId ?? null, reason: 'coordinator-decision-required' }
  // Stage is an authoritative transition (including the permitted human override).
  // Never re-open a pre-stage judge obligation after it has succeeded.
  if (lane.state === 'staged') return { ...base, stage: 'reviewed', nextOwner: lane.integrator?.paneId ?? null, ...(lane.integrator ? {} : { nextOwnerRole: 'human' as const }), reason: 'release-ready-awaits-integrator' }
  if (lane.state === 'passed') {
    const role = waitingOn(lane)
    if (role === 'owner') return { ...base, stage: 'reviewed', nextOwner: lane.owner.paneId, reason: 'owner-must-post-judge-card' }
    if (role === 'human') return { ...base, stage: 'reviewed', nextOwner: null, nextOwnerRole: 'human', reason: lane.judgeCardId ? 'judge-card-awaits-human' : 'human-must-assign-integration' }
    return { ...base, stage: 'reviewed', nextOwner: lane.integrator?.paneId ?? null, reason: 'passed-awaits-integration' }
  }
  return { ...base, stage: 'delivered-result', nextOwner: lane.reviewer?.paneId ?? lane.lead?.paneId ?? null, reason: lane.gate && !lane.gateResult ? 'gate-running' : 'result-awaits-review', actionable: !(lane.gate && !lane.gateResult) }
}
