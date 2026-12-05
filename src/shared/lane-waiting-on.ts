import type { LaneRecord, LaneWaitingOn } from './lanes'

/**
 * Who a lane waits on, the lanes service's own rule, in shared code so Home reads the same answer the lead's board does
 * (E1 r2, 357: moved unchanged from `main/services/lanes/board.ts` `waitingOn` and `machine.ts` `needsJudge`, which now
 * re-export it). Pure.
 */

/** A visible (or tier 3) lane needs the founder's approval for THIS round before it is staged or merged. */
export const needsJudge = (r: Pick<LaneRecord, 'visible' | 'tier' | 'judge' | 'round'>): boolean =>
  (!!r.visible || r.tier === 3) && !(r.judge?.verdict === 'approve' && r.judge.round === r.round)

export function laneWaitingOn(r: Pick<LaneRecord, 'state' | 'gate' | 'gateResult' | 'visible' | 'tier' | 'judge' | 'round' | 'judgeCardId' | 'integrator' | 'ask'>): LaneWaitingOn {
  switch (r.state) {
    case 'assigned': case 'working': case 'failed': return 'owner'
    case 'delivered': return r.gate && !r.gateResult ? 'gate' : 'reviewer'
    case 'reviewing': return 'reviewer'
    case 'passed': return needsJudge(r) ? (r.judgeCardId ? 'human' : 'owner') : r.integrator ? 'integrator' : 'human'
    // 389 r3: an escalated lane whose ask its lead holds (the owner is archived or closed) does not wait on the human.
    case 'escalated': return r.ask?.heldBy ? null : 'human'
    default: return null
  }
}
