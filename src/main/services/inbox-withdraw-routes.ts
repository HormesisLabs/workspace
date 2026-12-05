import type { Express, Request, RequestHandler } from 'express'
import type { AgentInteraction } from '../../shared/agent-interactions'
import type { InboxWithdrawResult } from './draft-inbox'

/**
 * 524 (FOLLOWUPS l.148): take back a message that is still waiting in a pane's inbox, instead of queueing a second
 * "ignore that" behind it.
 *
 *   POST /api/agents/inbox/withdraw  { interactionId, reason? }  ← workspace.agents.inbox { withdraw }
 *        200 { ok, withdrawn: true }   the message left the inbox; its interaction reads `withdrawn` (by: sender)
 *        403 only its sender may withdraw it: the calling pane is known by its pane token alone, never by the pane or pid
 *            headers (524 R1), and matched by its stable pane id, so a rotated sender still qualifies; 404 unknown interaction or no target pane; 409 not waiting any more (delivered, settled,
 *            or with the agent already: typing now, or handed to a hook)
 *        500 taken out of this session's inbox, but the withdrawal could not be recorded: a restart may still deliver it
 *
 * Success means the withdrawal is durable (RC327 R1): the receipt's `withdrawn` status is what recovery checks before it
 * replays a journaled Codex brief (codex-inbox-host.ts), so it is recorded before the route says so.
 *
 * The human's way to take one back is a chip action (a visible change: its own judge card), not this route.
 */
export interface InboxWithdrawHost {
  /** 524 R1: the calling pane from its pane token alone (`secretsCaller`, secrets/caller.ts): its stable pane id while that
   *  pane is live. The `x-hormesis-source-pane` and pid headers are caller-written; they never decide who may withdraw. */
  caller(req: Request<Record<string, string>>): { paneId: string | null; sessionId: string | null } | null
  interaction(id: string): Promise<AgentInteraction | undefined>
  /** Any id a pane has had → its stable pane id and current PTY session. */
  pane(anyId: string): { paneId: string; sessionId: string } | null
  withdraw(sessionId: string, interactionId: string): InboxWithdrawResult
  /** Record the withdrawal on the interaction (only a pending one changes). */
  record(interactionId: string, reason?: string): Promise<unknown>
}

export function installInboxWithdrawApi(app: Express, auth: RequestHandler, host: InboxWithdrawHost): void {
  app.post<Record<string, string>>('/api/agents/inbox/withdraw', auth, async (req, res) => {
    const body = (req.body ?? {}) as { interactionId?: unknown; reason?: unknown }
    const interactionId = typeof body.interactionId === 'string' ? body.interactionId.trim() : ''
    if (!interactionId) return void res.status(400).json({ error: 'interactionId (from the parked queueInput result) required' })
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : undefined
    const from = host.caller(req)?.paneId
    if (!from) return void res.status(403).json({ error: 'only the agent pane that sent the message can withdraw it (no live pane holds this pane token)' })
    const item = await host.interaction(interactionId)
    if (!item) return void res.status(404).json({ error: `no interaction ${interactionId}` })
    const sender = host.pane(item.source.paneId ?? item.source.sessionId)?.paneId ?? item.source.paneId
    if (from !== sender) return void res.status(403).json({ error: 'only its sender may withdraw this message' })
    if (item.status !== 'pending') return void res.status(409).json({ error: `nothing to withdraw: the message is ${item.status}`, status: item.status })
    const target = host.pane(item.target.paneId ?? item.target.sessionId)
    if (!target) return void res.status(404).json({ error: 'its target pane is gone; the message was settled with it' })
    const r = host.withdraw(target.sessionId, interactionId)
    if (!r.ok) return void res.status(409).json({ error: `not withdrawn: ${r.error}`, code: r.code })
    try {
      await host.record(interactionId, reason)
    } catch (error) {
      return void res.status(500).json({ ok: false, withdrawn: false, code: 'not-recorded', interactionId, error: `taken out of the inbox, but the withdrawal could not be recorded (${error instanceof Error ? error.message : String(error)}); a restart may still deliver it` })
    }
    res.json({ ok: true, withdrawn: true, interactionId, itemId: r.itemId, note: 'Withdrawn before delivery: nothing was typed into the pane.' })
  })
}
