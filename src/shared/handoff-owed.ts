import { neverReached } from './agent-interactions'
import { workGoesOn } from './answer-line'

/**
 * 733 (Codex RC355 review, required 3; Opus F2): ONE reading of "this hand-off is still owed", the one Agent GC keeps a
 * lead awake by (`main/services/agent-gc.ts` `handoffInFlight`, 724c). Before, three readers disagreed: GC counted an
 * "ACK w1, waiting." reply as no answer and kept the lead awake up to its horizon, while Home's open set
 * (`delegation-close.ts` `openHandoffs`) and the lead's card (`handoff-wait.ts`) counted it as the answer, and the sidebar
 * kept only undelivered messages. At 25 h the ACKed, sleeping worker lost its card on Home and its row in the sidebar.
 *
 * Owed: a delegation or review that reached its target (not failed or withdrawn), is not closed, was sent inside
 * `OPEN_INTERACTION_HORIZON_MS`, and has no delivered reply that answers it. A reply whose own lines only say the work goes
 * on (`workGoesOn`: an ACK, a NOT DELIVERED in flight) answers nothing.
 *
 * Readers: GC (keeps the sender awake), Home's fold and the sidebar's never-fold set (keep both ends visible), the lead's
 * "waiting on" (`handoff-wait.ts`). Home's ledger holds only the newest receipts, so main also hands Home and the sidebar
 * the ends of every owed hand-off over GC's horizon (`main/services/handoff-waits-host.ts` `owedHandoffEndsFor`, IPC
 * `agents:owed-handoff-ends`); Work's rows still come from that ledger alone. 414's close engine keeps `openHandoffs`: a
 * task's open row in Work and its close rules are not this.
 */

/** GC's horizon for open hand-offs: past it, a hand-off keeps nobody awake and nobody on the map. */
export const OPEN_INTERACTION_HORIZON_MS = 72 * 3_600_000

export interface OwedInteraction {
  id: string
  at: number
  kind: string
  status: string
  replyTo?: string
  closed?: unknown
  /** The record's words (the renderer and the ledger have them). */
  text?: string | null
  /** GC's snapshot reads the words once (`agent-gc-host.ts` `toGc`) and carries only this. */
  goesOn?: boolean
}

/** The record's own words only say the work goes on (724c `workGoesOn`), read once per record object: the lead's waits run
 *  every agent-pane poll (2 s) over GC's 72 h of records, and a record's words never change. GC's flag wins when present. */
const goesOnRead = new WeakMap<object, boolean>()
export function wordsGoOn(r: Pick<OwedInteraction, 'text' | 'goesOn'>): boolean {
  if (r.goesOn !== undefined) return r.goesOn
  let v = goesOnRead.get(r)
  if (v === undefined) { v = workGoesOn(r.text); goesOnRead.set(r, v) }
  return v
}

/** A delivered record on a hand-off whose words only say the work goes on (an "ACK, waiting"): the recipient spoke on it
 *  and answered nothing. GC reads the words of a `reply` only (`toGc`). */
export function acksHandoff(r: Pick<OwedInteraction, 'kind' | 'status' | 'replyTo' | 'text' | 'goesOn'>): boolean {
  if (!r.replyTo || r.status !== 'delivered') return false
  return r.goesOn ?? (r.kind === 'reply' && wordsGoOn(r))
}

/** A record that answers the hand-off it replies to: delivered, and not words that only say the work goes on. Any other
 *  record that names a hand-off answers it, as GC has always counted. */
export function answersHandoff(r: Pick<OwedInteraction, 'kind' | 'status' | 'replyTo' | 'text' | 'goesOn'>): boolean {
  return !!r.replyTo && r.status === 'delivered' && !acksHandoff(r)
}

/** Every hand-off in `items` still owed at `now`. */
export function owedHandoffs<T extends OwedInteraction>(items: readonly T[], now: number): T[] {
  const answered = new Set(items.filter(answersHandoff).map(r => r.replyTo!))
  return items.filter(i => (i.kind === 'delegation' || i.kind === 'review') && !neverReached(i.status) && !i.closed
    && now - i.at <= OPEN_INTERACTION_HORIZON_MS && !answered.has(i.id))
}

/** Both ends of every owed hand-off: the panes Home and the sidebar never fold for it. */
export function owedHandoffEnds(items: readonly (OwedInteraction & { source: { paneId?: string | null }; target: { paneId?: string | null } })[], now: number): string[] {
  return owedHandoffs(items, now).flatMap(r => [r.source.paneId, r.target.paneId]).filter((id): id is string => !!id)
}
