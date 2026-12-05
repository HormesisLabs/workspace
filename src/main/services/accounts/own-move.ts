import { LOW_QUOTA_PERCENT } from './account-headroom'

/**
 * 652 (founder card 47ecd39f, 18 Nov; PM ruling 652-now-path-ruling): an agent's account move needs NO founder card
 * only when every fact below holds; anything else goes to the founder's card. Pure: the host reads the facts from
 * Workspace's own records, never from the request.
 *
 * - The caller is PROVEN: its pane token (`x-hormesis-pane-token`, minted per PTY, pane-token.ts) resolves to the same
 *   PTY session as the pane header. The header alone is any string an API caller sends.
 * - The pane to move is not the caller itself.
 * - The caller owns it: Workspace's spawn record (`leaf.spawnedByPaneId`) names the caller, or the interaction ledger
 *   holds a delegation from the caller to it.
 * - The target has a FRESH reading with MORE than 10 % of its week left (unknown, stale or ≤ 10 % → the card).
 */
export interface OwnMoveFacts {
  /** The caller's pane by its header, or null when no pane was named or resolved. */
  callerPaneId: string | null
  /** The pane token proved the caller's session (token session === header session). */
  callerProven: boolean
  paneId: string
  /** Workspace's spawn record for the pane to move. */
  spawnedByPaneId?: string | null
  /** Workspace's ledger holds a delegation from the caller to the pane. */
  delegatedByCaller: boolean
  /** Fresh % of the target's week left, or null when unknown or stale. */
  targetWeekLeft: number | null
}

export type OwnMoveVerdict =
  | { ok: true; via: 'spawned' | 'delegated'; weekLeft: number }
  | { ok: false; why: 'unidentified' | 'unproven' | 'self' | 'not-owner' | 'unknown-quota' | 'low-quota'; weekLeft?: number }

export function ownMoveVerdict(f: OwnMoveFacts): OwnMoveVerdict {
  if (!f.callerPaneId) return { ok: false, why: 'unidentified' }
  if (!f.callerProven) return { ok: false, why: 'unproven' }
  if (f.callerPaneId === f.paneId) return { ok: false, why: 'self' }
  const via = f.spawnedByPaneId === f.callerPaneId ? 'spawned' : f.delegatedByCaller ? 'delegated' : null
  if (!via) return { ok: false, why: 'not-owner' }
  if (f.targetWeekLeft === null || !Number.isFinite(f.targetWeekLeft)) return { ok: false, why: 'unknown-quota' }
  if (f.targetWeekLeft <= LOW_QUOTA_PERCENT) return { ok: false, why: 'low-quota', weekLeft: f.targetWeekLeft }
  return { ok: true, via, weekLeft: f.targetWeekLeft }
}

/** Why the founder is asked, one line on the card. */
export function cardReason(v: Exclude<OwnMoveVerdict, { ok: true }>, targetLabel: string): string {
  switch (v.why) {
    case 'unidentified': return 'no workspace pane identified the caller'
    case 'unproven': return "the caller's pane could not be proven (no matching pane token)"
    case 'self': return 'the agent asks to move itself'
    case 'not-owner': return 'the caller did not start this agent and never delegated to it'
    case 'unknown-quota': return `${targetLabel} has no fresh reading of its week`
    case 'low-quota': return `${targetLabel} has ${v.weekLeft ?? 0} % of its week left (10 % or less)`
  }
}

/** The line a card-free move leaves on the agent (its account badge, Activity inspector) and in the log. */
export function ownMoveWhy(callerTitle: string, v: Extract<OwnMoveVerdict, { ok: true }>): string {
  return `moved here by ${callerTitle}, which ${v.via === 'spawned' ? 'started' : 'delegated to'} it (no card: ${Math.round(v.weekLeft)} % of the week left)`
}
