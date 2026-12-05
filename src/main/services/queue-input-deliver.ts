import { interactions } from './agent-interactions'
import { roles } from './agent-roles'
import { ptyManager, sanitizePasteBody } from './pty-manager'
import { raiseBriefNotReceived } from './brief-not-received'
import { tellSender } from './delivery-plumbing'
import { deliveryOf, parkedResponse, queueInputOutcome, watchForLateReceipt, type QueueInputOutcome } from './queue-input-confirm'
import { delegationCloses } from './delegation-close-host'
import { withTaskLine } from '../../shared/task-id'
import { transcriptTargetForPane, watchAgentTranscript } from './agent-receipt'
import { hookSender } from './hook-envelope'
import { tabStore } from './tab-store'
import type { AgentInteraction } from '../../shared/agent-interactions'

/**
 * One queueInput delivery, recorded in the interaction ledger: begin the
 * record, anchor the transcript receipt BEFORE typing (so only what this brief
 * provokes can confirm it), type + submit through the readiness gate, confirm,
 * finish the record with its receipt.
 *
 * Workspace Health's "Resend" uses this so a resend is exactly as gated,
 * confirmed and recorded as the original send — including WS-027 parking: a
 * touched composer answers 202 parked and the record settles later. It MIRRORS the body of
 * POST /api/agents/queue-input, which stays inline in api-server.ts because the
 * notification suites evaluate that route's own source; a parity test
 * (queue-input-deliver.test.ts) keeps the two in step.
 * Throws what typeSubmit throws (AgentNotReadyError when the agent never came
 * up); the record is marked failed first unless bytes may already have landed.
 */
export async function deliverQueueInput(input: {
  sourceSessionId: string
  targetSessionId: string
  prompt: string
  kind?: AgentInteraction['kind']
  replyTo?: string
  /** 547: a context update asks for no answer. */
  noReply?: true
  /** 414 r2: the task this brief continues (a Health resend, a retry). Checked by the ledger; an unknown id is ignored. */
  continuesTask?: string
  /** 571: told when the message reaches the agent (typed, or handed over by a hook), however long it waited. */
  onDelivered?: () => void
}): Promise<QueueInputOutcome> {
  const panes = tabStore.listActiveAgentPanes()
  // Kept identical to the inline route's endpoint (the parity test compares
  // this expression literally), role stamp included: a Health "Resend" must
  // record the same conversation the original did, and a resend is exactly the
  // case where the pane has changed and only the role still identifies anyone.
  // Best-effort — an unreadable registry costs a label, never the delivery.
  const roleOfPane = (paneId: string | undefined): string | undefined => {
    if (!paneId || typeof roles !== 'function') return undefined
    try { return roles().list().find((c) => c.paneId === paneId)?.label } catch { return undefined }
  }
  const endpoint = (sessionId: string, role?: string) => {
    const p = panes.find(p => p.sessionId === sessionId)
    return { sessionId, paneId: p?.paneId, tabId: p?.tabId, projectId: p?.domainId, title: p?.title ?? p?.tabTitle ?? 'Unidentified caller', cwd: p?.cwd, role: role ?? roleOfPane(p?.paneId) }
  }
  const targetPane = panes.find(p => p.sessionId === input.targetSessionId)
  let interactionId: string | undefined
  let delivered = false
  try {
    const item = await interactions().begin({ source: endpoint(input.sourceSessionId), target: endpoint(input.targetSessionId), text: input.prompt, kind: input.replyTo ? 'reply' : input.kind ?? 'message', replyTo: input.replyTo, ...(input.noReply ? { noReply: true as const } : {}), ...(input.continuesTask ? { taskId: input.continuesTask } : {}) })
    interactionId = item.id
    // 414: the brief ends with its task id and the closing line that names it; the ledger above keeps the brief as sent.
    if (item.taskId) input = { ...input, prompt: withTaskLine(input.prompt, item.taskId) }
    // Both providers have a receipt: Claude's transcript, Codex's rollout.
    // One resolver, so a provider cannot be silently left without one again.
    const receipt = () => {
      // A waiting message can cross an account/provider replacement (501).
      // Resolve by stable pane identity immediately before delivery.
      const currentPanes = tabStore.listActiveAgentPanes()
      const current = currentPanes.find(p => targetPane?.paneId ? p.paneId === targetPane.paneId : p.sessionId === input.targetSessionId)
      return transcriptTargetForPane(current, current || !targetPane ? ptyManager.getAssignedClaudeSessionId(current?.sessionId ?? input.targetSessionId) : null, (id) => currentPanes.some(p => p.paneId !== current?.paneId && p.claudeSessionId === id))
    }
    // WS-027 r7: the pane's inbox types this only into an UNTOUCHED composer.
    // A touched one parks it until the human clicks "Deliver now" or the agent
    // takes it at a hook boundary. The transcript receipt is anchored right
    // before the bytes go out (beforeDeliver), however long it waited.
    let watch: Awaited<ReturnType<typeof watchAgentTranscript>> | null = null
    let parked = false
    let recorded = false
    const handle = ptyManager.queueInput(input.targetSessionId, input.prompt, {
        interactionId: item.id,
      source: hookSender(panes.find(p => p.sessionId === input.sourceSessionId)),
      from: { sessionId: input.sourceSessionId, kind: input.replyTo ? 'reply' : input.kind },
      beforeDeliver: async () => {
        const target = receipt()
        watch = target ? await watchAgentTranscript(target).catch(() => null) : null
      },
      onUndeliverable: async (reason: string) => {
        if (!parked || recorded) return // the synchronous path reports its own failure
        recorded = true
        await interactions().finish(item.id, 'failed', `${reason} — not delivered`).catch(() => {})
        // 282: the sender's to resend or drop, never a founder toast.
        void tellSender({ event: 'message-not-delivered', senderSessionId: item.source.sessionId, text: `Your waiting message to ${item.target.title} was not delivered (${reason}). Resend it if it is still needed.` })
      },
    })
    const settle = async (result: Awaited<typeof handle.delivery>) => {
      // 571: the spawner of a queued pane hears that its brief arrived, however long it waited.
      if (result.typed || result.method === 'hook') input.onDelivered?.()
      const w = watch as Awaited<ReturnType<typeof watchAgentTranscript>> | null
      const confirmation = result.submitted && w
        ? await w.confirm(sanitizePasteBody(input.prompt.replace(/[\r\n]+$/, '')))
        : null
      const outcome = queueInputOutcome(item.id, result, confirmation)
      if (outcome.interaction !== 'pending' && !recorded) {
        recorded = true
        // The receipt (transcript | unconfirmed | unsupported | hook | …) is recorded so Workspace Health can see it later.
        // 524: a withdrawn message is settled too, by whoever withdrew it.
        try { if (outcome.interaction === 'withdrawn') await interactions().withdraw(item.id, (outcome.body.withdrawnBy ?? 'workspace') as 'sender' | 'human' | 'workspace'); else await interactions().finish(item.id, outcome.interaction, outcome.error, outcome.body.confirmation as 'transcript' | 'unconfirmed' | 'unsupported' | 'mismatch' | 'hook' | undefined) } catch { /* Pending receipt means uncertain delivery; never invite duplicate input. */ }
      }
      // 414: a delivered brief that names the task it replaces closes it now, not at the next sweep.
      if (item.taskId && outcome.interaction === 'delivered') {
        // The turn this brief starts or lands in, for the close rules; then what it explicitly replaces closes now.
        const how = deliveryOf(result)
        try { if (how) await interactions().noteDelivery?.(item.id, how) } catch { /* the receipt stays without a delivery mode: no turn evidence, no guess */ }
        if (how?.atStop) delegationCloses()?.handedAtStop?.(item.id) // r2: the order of this handover among the pane's turn ends
        void delegationCloses()?.followUps()
      }
      // Lane 201: a receipt that lands after the window still settles the ledger.
      if (confirmation?.status === 'unconfirmed' && w) {
        const sent = sanitizePasteBody(input.prompt.replace(/[\r\n]+$/, ''))
        void watchForLateReceipt(w, sent).then(async (ok) => { if (ok) await interactions().upgradeConfirmation(item.id, 'transcript'); else void raiseBriefNotReceived({ sessionId: item.target.sessionId, text: sent, interactionId: item.id, senderSessionId: item.source.sessionId, why: confirmation.reason }) }).catch(() => {})
      }
      return outcome
    }
    const decision = await handle.decided
    parked = decision.parked
    if (decision.parked) {
      delivered = true
      void handle.delivery.then(settle, async (err: unknown) => {
        if (recorded) return
        recorded = true
        const msg = err instanceof Error ? err.message : String(err)
        // 524 (RC327 R1): false when its sender withdrew it: the store keeps the withdrawal, and no "not delivered" goes back.
        if (await interactions().finish(item.id, 'failed', msg).catch(() => true) !== false) void tellSender({ event: 'message-not-delivered', senderSessionId: item.source.sessionId, text: `Your waiting message to ${item.target.title} was not delivered (${msg}). Resend it if it is still needed.` })
      })
      return { httpStatus: 202, interaction: 'pending', body: parkedResponse(item.id, handle.itemId, decision) } as QueueInputOutcome
    }
    const outcome = await settle(await handle.delivery)
    delivered = true
    return outcome
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (interactionId && !delivered) await interactions().finish(interactionId, 'failed', msg).catch(() => {})
    throw err
  }
}
