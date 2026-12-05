import { formatJudgeLine, type JudgeCard } from '../../shared/judge'

/**
 * The reply path: a decision goes back to the posting agent.
 *
 * Order is fixed. The decision is STORED first (judge-store), then delivered;
 * delivery can wait, the decision never does. Delivery goes through the
 * pane's draft-safe inbox (WS-027, `ptyManager.queueInput`), which is the
 * only thing in Workspace allowed to type into an agent pane: it types only
 * into an untouched composer, otherwise the line waits — visibly, on the
 * pane's chip — until the human clicks "Deliver now" or the agent's own
 * top-level hook boundary takes it (a subagent's hook never does). Nothing
 * here ever writes to a PTY.
 *
 * Idempotent per card: one inbox item per card+version, ever. The ledger on
 * the card (`delivery.state`) plus the in-flight set below stop a second
 * submit while one is outstanding, and the store never downgrades a
 * delivered line back to waiting, so a retry after a restart cannot send
 * twice — the worst case after a crash mid-flight is one more line, after
 * the inbox settled the first as undeliverable.
 */

export interface ReplyPane {
  sessionId: string
  kind: 'claude' | 'codex' | 'antigravity'
}

export interface InboxHandleLike {
  itemId: string
  decided: Promise<{ parked: boolean; reason?: string; waiting: number }>
  delivery: Promise<{ typed: boolean; submitted: boolean; method: 'bracketed-paste' | 'raw' | 'hook'; leftInComposer?: boolean; retained?: boolean }>
}

type PaneRow = { paneId: string; sessionId: string; kind: 'claude' | 'codex' | 'antigravity' }

/** 516: the pane a judge answer goes to — live, asleep or archived. An archived pane is not gone: the inbox
 *  (`ptyManager.queueInput` → the archived waker) wakes it with its conversation, as for every other message. */
export function replyPaneOf(paneId: string, store: { listActiveAgentPanes(): PaneRow[]; listArchivedAgentPanes?(): PaneRow[] }): ReplyPane | null {
  const row = store.listActiveAgentPanes().find((p) => p.paneId === paneId) ?? store.listArchivedAgentPanes?.().find((p) => p.paneId === paneId)
  return row ? { sessionId: row.sessionId, kind: row.kind } : null
}

export interface ReplyPort {
  /** The PTY behind the card's pane, live or archived (`replyPaneOf`); null when the pane is gone. */
  paneFor(paneId: string): ReplyPane | null
  /** `ptyManager.queueInput`: the draft-safe inbox. Throws when the pane is gone. */
  queue(sessionId: string, text: string, meta: { source: string; onUndeliverable: (reason: string) => Promise<void> }): InboxHandleLike
  mark(id: string, state: 'inbox' | 'parked' | 'typed' | 'hook', detail?: string): void
  /** Cards with an inbox item outstanding in THIS process. */
  inflight: Set<string>
}

export type ReplyOutcome =
  | { state: 'typed' | 'hook' }
  /** In the inbox, waiting for the human's click or the agent's hook. */
  | { state: 'inbox'; reason: string }
  | { state: 'parked'; reason: string }
  | { state: 'skipped'; reason: 'in-flight' | 'delivered' | 'no-pane' }

/** Who the agent sees as the sender in the hook envelope / chip. Names the
 *  server-side check so the agent can verify rather than trust the line. */
export function judgeReplySource(card: Pick<JudgeCard, 'id'>): string {
  return `Hormesis Workspace judge card ${card.id} (decision made by the human in the Judge viewer; verify with workspace.judge.get)`
}

/** Deliver one closed card's line through the inbox, recording each step on
 *  the card. Resolves once the inbox has decided (typed now, or waiting);
 *  the final typed/hook mark lands when the inbox settles. */
export async function deliverJudgeReply(card: JudgeCard, port: ReplyPort): Promise<ReplyOutcome> {
  if (port.inflight.has(card.id)) return { state: 'skipped', reason: 'in-flight' }
  if (card.delivery.state === 'typed' || card.delivery.state === 'hook' || card.delivery.state === 'acknowledged') return { state: 'skipped', reason: 'delivered' }
  // 193: the pane is on a permission dialog; typing would answer the dialog.
  // The decision went back through the waiting hook (permission-approvals).
  if (card.answerChannel === 'permission-hook') {
    port.mark(card.id, 'hook', card.state === 'expired' ? 'closed unanswered; the prompt stays in the agent\'s pane' : 'answered through the permission hook')
    return { state: 'hook' }
  }
  const paneId = card.provenance.paneId
  if (!paneId) {
    port.mark(card.id, 'parked', 'no agent pane recorded; the decision waits on the card')
    return { state: 'skipped', reason: 'no-pane' }
  }
  const pane = port.paneFor(paneId)
  if (!pane) {
    port.mark(card.id, 'parked', 'agent pane is gone; the decision waits on the card')
    return { state: 'parked', reason: 'pane-gone' }
  }
  port.inflight.add(card.id)
  let handle: InboxHandleLike
  try {
    handle = port.queue(pane.sessionId, formatJudgeLine(card), {
      source: judgeReplySource(card),
      onUndeliverable: async (reason) => {
        port.inflight.delete(card.id)
        port.mark(card.id, 'parked', reason)
      },
    })
  } catch (err) {
    port.inflight.delete(card.id)
    port.mark(card.id, 'parked', `inbox refused: ${err instanceof Error ? err.message : String(err)}`)
    return { state: 'parked', reason: 'inbox-refused' }
  }
  // The item exists now: record it BEFORE anything can settle, so a retry
  // tick in between sees `inbox` and leaves it alone.
  port.mark(card.id, 'inbox', `inbox item ${handle.itemId} in pane ${paneId}`)
  void handle.delivery.then(
    (r) => {
      port.inflight.delete(card.id)
      if (r.retained) return // 524 R2: Workspace quit; the card stays `inbox` and the restarted inbox delivers it
      if (r.method === 'hook') port.mark(card.id, 'hook', 'handed to the agent at its hook boundary')
      else if (r.leftInComposer) port.mark(card.id, 'typed', 'inserted into the composer by the human (not submitted yet)')
      else port.mark(card.id, 'typed', `typed into pane ${paneId}`)
    },
    (err: unknown) => {
      port.inflight.delete(card.id)
      port.mark(card.id, 'parked', err instanceof Error ? err.message : String(err))
    },
  )
  let decision: Awaited<InboxHandleLike['decided']>
  try {
    decision = await handle.decided
  } catch (err) {
    port.inflight.delete(card.id)
    port.mark(card.id, 'parked', err instanceof Error ? err.message : String(err))
    return { state: 'parked', reason: 'inbox-refused' }
  }
  if (decision.parked) {
    const reason = decision.reason ?? 'waiting'
    port.mark(card.id, 'inbox', `${pane.kind === 'codex' ? 'waiting for the human to deliver it (Codex has no hook channel)' : "waiting for the human to deliver it or the agent's next hook boundary"} — ${reason}`)
    return { state: 'inbox', reason }
  }
  return { state: 'typed' }
}
