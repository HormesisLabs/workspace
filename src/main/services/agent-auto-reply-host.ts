/** 500: the interaction database is the reply outbox; transport stays on the existing draft-safe queue. */
import { startCodexInbox, stopCodexInbox, recoverCodexInbox } from './codex-inbox-host'
import { startRetainedInbox, recoverRetainedInbox } from './retained-inbox-host'
import { AgentAutoReply, autoReplies, setAutoReplies } from './agent-auto-reply'
import type { AgentInteraction, InteractionAgent } from '../../shared/agent-interactions'
import { interactions } from './agent-interactions'
import type { ContextUpdate } from './memory/context-delivery'
import { ptyManager, sanitizePasteBody } from './pty-manager'
import { tabStore } from './tab-store'
import { getLogger } from './logger'
import { queueInputOutcome, watchForLateReceipt } from './queue-input-confirm'
import { transcriptTargetForPane, watchAgentTranscript } from './agent-receipt'
import { InboxNotDispatchedError } from './draft-inbox'
import { FINAL_MESSAGE_TAIL_CHARS } from '../../shared/agent-question'
import { finalTextAnswers } from './lead-ownership'

const log = getLogger('agent-auto-reply')
let timer: ReturnType<typeof setInterval> | undefined

export function replyEndpoint(id: string): InteractionAgent {
  // P2 (358): the one row `[...listActiveAgentPanes(), ...listArchivedAgentPanes()].find(...)` gave, without building
  // both lists per call (the 30 s retry asks this for every pending reply; 2,478 archived panes on the founder's fleet).
  const pane = tabStore.findAgentPaneRow(id)
  return { sessionId: pane?.sessionId ?? id, paneId: pane?.paneId, title: pane?.title ?? 'Agent' }
}

/** 547: a final text goes up the chain only. */
export function finalTextRoutes(from: { paneId?: string; sessionId?: string }, sender: AgentInteraction): boolean {
  const paneId = from.paneId ?? tabStore.findPaneBySessionId(from.sessionId ?? '')?.leaf.id
  return finalTextAnswers(paneId, sender.source, sender.kind)
}

/** 547 r3: the one line goes only where a reply was expected, and never to a sleeping sender, where it would pile up. */
export function unroutedNotice(sender: AgentInteraction): boolean {
  if (sender.kind !== 'delegation' && sender.kind !== 'review') return false
  const { paneId, sessionId } = sender.source
  return !tabStore.hasArchivedAgentPane({ paneId, sessionId })
}

export async function sendAutomaticReply(original: AgentInteraction, text: string): Promise<boolean> {
  // Idempotent in SQLite (499 r3): a restart reuses this receipt, and links it to the captured answer atomically.
  const reply = await interactions().begin({ source: original.target, target: original.source,
    kind: 'reply', replyTo: original.id, automaticReply: true, text })
  const target = replyEndpoint(original.source.paneId ?? original.source.sessionId)
  const session = ptyManager.getSession(target.sessionId)
  // Closed sender: full captured text + linked receipt stay in SQLite for the next retry.
  if (!session || await ptyManager.agentExitedNow(target.sessionId)) return false
  const panes = tabStore.listActiveAgentPanes()
  const pane = panes.find(p => p.sessionId === target.sessionId)
  const receipt = transcriptTargetForPane(pane, ptyManager.getAssignedClaudeSessionId(target.sessionId))
  let watch: Awaited<ReturnType<typeof watchAgentTranscript>> | null = null
  const pointer = `\n\n[Truncated. Full answer: workspace.agents.lastMessage({ paneId: '${original.target.paneId ?? original.target.sessionId}' }); stored reply ${reply.id}.]`
  const shown = text.length > 12000 ? text.slice(0, 12000 - pointer.length) + pointer : text
  const prompt = `From ${original.target.title} · automatic reply to ${original.id}\n\n${shown}`
  // Persist uncertainty BEFORE any queue side effect: a crash must never replay possibly submitted bytes.
  await interactions().finish(reply.id, 'delivered', undefined, 'unconfirmed')
  let handle: ReturnType<typeof ptyManager.queueInput>
  try {
    handle = ptyManager.queueInput(target.sessionId, prompt, {
        interactionId: reply.id,
      source: original.target.title, replaceKey: `auto-reply:${original.id}`,
      from: { sessionId: replyEndpoint(original.target.paneId ?? original.target.sessionId).sessionId, kind: 'reply' },
      beforeDeliver: async () => { watch = receipt ? await watchAgentTranscript(receipt).catch(() => null) : null },
    })
  } catch (error) {
    await interactions().finish(reply.id, 'failed', `Automatic reply dispatch uncertain: ${error}`)
    throw error
  }
  void handle.delivery.then(async result => {
    const confirmation = result.submitted && watch ? await watch.confirm(sanitizePasteBody(prompt)) : null
    const outcome = queueInputOutcome(reply.id, result, confirmation)
    if (outcome.interaction !== 'pending') await interactions().finish(reply.id, outcome.interaction, outcome.error,
      outcome.body.confirmation as AgentInteraction['confirmation'])
    else if (result.typed) await interactions().finish(reply.id, 'failed', 'Typed but not submitted; check the recipient before retrying', 'left-in-composer')
    // Receipt delays must not make the retry tick type the same answer again. The SQL row remains readable meanwhile.
    if ((confirmation?.status === 'unconfirmed' || (result.typed && !result.submitted)) && watch) {
      if (await watchForLateReceipt(watch, sanitizePasteBody(prompt))) await interactions().finish(reply.id, 'delivered', undefined, 'transcript')
    }
  }).catch(async error => {
    if (error instanceof InboxNotDispatchedError) {
      await interactions().retryUndispatchedAutomaticReply(reply.id).catch(saveError => log.warn(String(saveError)))
      return
    }
    log.warn(`reply ${reply.id} remains in SQLite: ${error}`)
    await interactions().finish(reply.id, 'failed', `Automatic reply dispatch uncertain: ${error}`).catch(saveError => log.warn(String(saveError)))
  })
    .finally(() => autoReplies()?.released(original.id))
  return true
}

export function startAutoReplies(): void {
  if (autoReplies()) return
  // 499 r3 supplies these public methods; no database internals are accessed by the router.
  const router = new AgentAutoReply({ state: interactions(),
    send: sendAutomaticReply, log: error => log.warn(String(error)), finalTextRoutes, unroutedNotice })
  setAutoReplies(router)
  startCodexInbox()
  startRetainedInbox() // 532 item 4: parked messages kept across a quit go to their pane's new session
  void router.retry()
  timer = setInterval(() => {
    void router.retry(); void recoverCodexInbox().catch(error => log.warn(String(error)))
    void recoverRetainedInbox().catch(error => log.warn(String(error)))
  }, 30_000)
  timer.unref?.()
}
export function stopAutoReplies(): void { stopCodexInbox(); if (timer) clearInterval(timer); timer = undefined }

/** Reserve event order before handover; the synchronous Stop result decides whether this text is final for older rows. */
export function autoReplyStop(id: string, text: string | undefined, capture: () => boolean = () => true): void {
  const from = replyEndpoint(id)
  const answer = text && text.length >= FINAL_MESSAGE_TAIL_CHARS
    ? `${text}\n\n[Final-message tail. Full answer: workspace.agents.lastMessage({ paneId: '${from.paneId ?? id}' }).]` : text
  void autoReplies()?.ended({ from, text: answer, at: Date.now(), humanKeyAt: ptyManager.humanKeyAt(from.sessionId) }, capture)
}

/** A successful publish counts even if its recipient is closed and no queueInput follows. */
export function autoReplyMemory(caller: string | null, update: ContextUpdate): void {
  if (caller && update.recipientId) void autoReplies()?.replied(replyEndpoint(caller), replyEndpoint(update.recipientId.replace(/^pane:/, '')))
}
