import { workGoesOn } from './answer-line'
import { neverReached } from './agent-interactions'
import { OPEN_INTERACTION_HORIZON_MS, acksHandoff, answersHandoff, wordsGoOn } from './handoff-owed'
import { describeAge } from './question-routing'

/**
 * 434 B: waiting is not idle. An agent at its prompt that handed work to another agent and is still waiting for it
 * reads "waiting on <agent>", not "idle", the same word as an agent that is done. Pure: main computes it per pane
 * (`main/services/handoff-waits-host.ts`) and it rides on the agent-pane row; every surface's display state reads it
 * (`renderer/lib/display-state.ts`).
 *
 * A delivered reply, a closed task, or a completed review can end a wait.
 * So a hand-off P → X makes P wait on X only while ALL of these hold:
 * - it is a `delegation` / `review`, not closed, not failed, no reply recorded, not reported back on (414's
 *   `reported`: X's turn ended on it with no completion line, so P has a report to read), within `HANDOFF_WAIT_HORIZON_MS`;
 * - X is another live pane that has not finished a turn since: not at its prompt having spoken after it, and (r2,
 *   the agent) no close or report-back on ANY of its tasks since, whatever it is doing now. An X that finished a turn has
 *   answered or ignored it: P has something to read, not to wait for;
 * - X has sent P nothing since (any kind: an answer often comes as a message);
 * - P has closed no task of its own since: an agent that reported DELIVERED after asking for a review is done.
 * Only an `idle` pane is given one: a working, monitoring or asking pane already says what it is doing.
 *
 * 733 (Codex RC355 review, required 3; Opus F2): "replied" and "sent P something" are read as GC reads an owed hand-off
 * (`handoff-owed.ts`): words of X's that only say the work goes on ("ACK w1, waiting.", a NOT DELIVERED in flight) answer
 * nothing, so a lead whose worker only acknowledged still reads "waiting on" it; and the horizon is GC's, so the card says
 * so for as long as GC keeps that lead awake for it (it was 24 h against GC's 72 h).
 */

export const HANDOFF_WAIT_HORIZON_MS = OPEN_INTERACTION_HORIZON_MS

/** What an idle pane waits on: the recipient of its newest open hand-off. */
export interface HandoffWait {
  /** The recipient's name as its card shows it. */
  on: string
  onPaneId: string
  /** When that hand-off was sent. */
  since: number
  /** The hand-off has not reached the recipient yet (still `pending`: parked, or waiting for its pane). */
  undelivered: boolean
  taskId?: string
  /** Other agents this pane also waits on. */
  more: number
  /** 580: every open hand-off behind this wait, the newest included: whom, and on which receipt. Home keeps these wires. */
  open: Array<{ paneId: string; receiptId: string }>
}

export interface HandoffWaitPane { paneId: string; sessionId?: string; state: string; name: string; lastAgentOutputAt: number }
export interface HandoffWaitEndpoint { paneId?: string; sessionId?: string }
export interface HandoffWaitInteraction {
  id: string; at: number; updatedAt: number
  kind: 'message' | 'delegation' | 'review' | 'reply'
  status: 'pending' | 'delivered' | 'failed' | 'uncertain' | 'withdrawn'
  source: HandoffWaitEndpoint; target: HandoffWaitEndpoint
  replyTo?: string
  closed?: { at: number } | unknown
  reported?: { at: number; line?: string }
  taskId?: string
  /** 733: the record's words (the ledger's records carry them): an ACK answers nothing. */
  text?: string | null
}

const AT_PROMPT = new Set(['idle', 'monitoring'])

export function handoffWaits({ now, panes, interactions }: { now: number; panes: readonly HandoffWaitPane[]; interactions: readonly HandoffWaitInteraction[] }): Map<string, HandoffWait> {
  const byPane = new Map(panes.map(p => [p.paneId, p]))
  const bySession = new Map(panes.filter(p => p.sessionId).map(p => [p.sessionId!, p]))
  const paneOf = (e: HandoffWaitEndpoint | undefined) => (e?.paneId ? byPane.get(e.paneId) : undefined) ?? (e?.sessionId ? bySession.get(e.sessionId) ?? byPane.get(e.sessionId) : undefined)
  // 733: a reply counts once it answers (`answersHandoff`); one still on its way, or one that only says the work goes on, is
  // no answer. Before, any reply record (even an undelivered one) ended the wait.
  const replied = new Set(interactions.filter(answersHandoff).map(r => r.replyTo!))
  // 733 r2 (Codex review r1, item 4): hand-offs whose recipient spoke on them only to say the work goes on.
  const acked = new Set(interactions.filter(acksHandoff).map(r => r.replyTo!))
  // Per pair, the latest time X sent P anything. Per pane, the latest close of a task it was given (the sender rule), and
  // the latest end of a turn on one: a close or a report-back (r2, the recipient rule).
  const reports = new Set<string>()
  const lastSent = new Map<string, number>(), lastClosed = new Map<string, number>(), lastTurnEnd = new Map<string, number>()
  for (const r of interactions) {
    const s = paneOf(r.source)?.paneId, t = paneOf(r.target)?.paneId
    // 733: words that only say the work goes on (an ACK) are not "X sent P something": they answer nothing.
    if (s && t && !wordsGoOn(r)) lastSent.set(`${s}→${t}`, Math.max(lastSent.get(`${s}→${t}`) ?? 0, r.at))
    if (r.reported) {
      if (workGoesOn(r.reported.line)) acked.add(r.id)
      else reports.add(r.id)
    }
    const closedAt = closeTime(r.closed), reportedAt = reports.has(r.id) ? closeTime(r.reported) : undefined
    if (t && closedAt !== undefined) lastClosed.set(t, Math.max(lastClosed.get(t) ?? 0, closedAt))
    if (t) for (const at of [closedAt, reportedAt]) if (at !== undefined) lastTurnEnd.set(t, Math.max(lastTurnEnd.get(t) ?? 0, at))
  }
  const open = new Map<string, Array<{ i: HandoffWaitInteraction; x: HandoffWaitPane }>>()
  for (const i of interactions) {
    if (i.kind !== 'delegation' && i.kind !== 'review') continue
    if (i.closed || reports.has(i.id) || neverReached(i.status) || replied.has(i.id) || now - i.at > HANDOFF_WAIT_HORIZON_MS) continue
    const p = paneOf(i.source), x = paneOf(i.target)
    if (!p || !x || p.paneId === x.paneId || p.state !== 'idle' || x.state === 'gone') continue
    // Back at its prompt since the hand-off reads as answered (434 B: an answer the ledger missed), unless the recipient's
    // only word on it was an ACK (733 r2): then going back to its prompt is that ACK's turn ending, and the hand-off stays
    // owed as GC reads it until a real answer, a message, a close or a report. `lastAgentOutputAt` is no turn clock: any
    // output (a status-line redraw) moves it.
    if (AT_PROMPT.has(x.state) && x.lastAgentOutputAt > i.updatedAt && !acked.has(i.id)) continue
    // r2 (the agent, P2): X finished a turn after the hand-off (it closed or reported back on any task since), whatever it
    // is doing now: its current busy state is no evidence that it has not answered.
    if ((lastTurnEnd.get(x.paneId) ?? 0) > i.at) continue
    if ((lastSent.get(`${x.paneId}→${p.paneId}`) ?? 0) > i.at) continue
    if ((lastClosed.get(p.paneId) ?? 0) > i.at) continue
    open.set(p.paneId, [...(open.get(p.paneId) ?? []), { i, x }])
  }
  const out = new Map<string, HandoffWait>()
  for (const [paneId, list] of open) {
    const newest = list.reduce((a, b) => (b.i.at > a.i.at ? b : a))
    const others = new Set(list.map(w => w.x.paneId)); others.delete(newest.x.paneId)
    out.set(paneId, { on: newest.x.name, onPaneId: newest.x.paneId, since: newest.i.at, undelivered: newest.i.status === 'pending', ...(newest.i.taskId ? { taskId: newest.i.taskId } : {}), more: others.size, open: list.map(w => ({ paneId: w.x.paneId, receiptId: w.i.id })) })
  }
  return out
}

const closeTime = (c: unknown): number | undefined => (c && typeof c === 'object' && typeof (c as { at?: unknown }).at === 'number' ? (c as { at: number }).at : undefined)

/** "waiting on the agent · 12m", "waiting on the agent · not delivered", "waiting on the agent +1 · 3h". */
export function handoffWaitText(w: HandoffWait, now: number): string {
  return `waiting on ${w.on}${w.more ? ` +${w.more}` : ''} · ${w.undelivered ? 'not delivered' : describeAge(now - w.since).replace(/ ago$/, '')}`
}
