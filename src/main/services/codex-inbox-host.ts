/** Durable, untyped Codex briefs resume through the same inbox and receipt path. Dispatched bytes never replay. */
import { interactions, isWithdrawn } from './agent-interactions'
import { CODEX_BRIEF_HOLD_LIMIT_MS } from './draft-inbox'
import { ptyManager, sanitizePasteBody } from './pty-manager'
import { tabStore } from './tab-store'
import { autoReplies } from './agent-auto-reply'
import { transcriptTargetForPane, watchAgentTranscript } from './agent-receipt'
import { queueInputOutcome, watchForLateReceipt } from './queue-input-confirm'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { getLogger } from './logger'

const known = new Set<string>()
const recovering = new Map<string, Promise<void>>()
let running = false
let maintenance: ReturnType<typeof setInterval> | undefined
let pruning = false
export const CODEX_INBOX_MAINTENANCE_MS = 60_000
async function maintainReplyHistory(): Promise<void> {
  if (!running || pruning) return
  pruning = true
  try {
    const panes = [...tabStore.listActiveAgentPanes(), ...tabStore.listArchivedAgentPanes()]
    await interactions().pruneReplyHistory({ paneIds: panes.map(p => p.paneId), sessionIds: panes.map(p => p.sessionId) })
  } catch (error) { getLogger('codex-inbox').warn(String(error)) }
  finally { pruning = false }
}
export function startCodexInbox(): void {
  running = true
  if (!maintenance) {
    maintenance = setInterval(() => { void maintainReplyHistory() }, CODEX_INBOX_MAINTENANCE_MS)
    maintenance.unref?.()
  }
  ptyManager.setSerialInboxPersistence({
    isWithdrawn: id => interactions().isWithdrawnSync(id) !== false,
    notice: (sessionId, item, reason, close) => interactions().noticeCodexBrief(tabStore.findPaneBySessionId(sessionId)?.leaf.id, sessionId, item, reason, close),
    ready: sessionId => recoverCodexInbox(sessionId),
    save: async (sessionId, item) => {
      known.add(item.id)
      try { await interactions().saveCodexBrief(tabStore.findPaneBySessionId(sessionId)?.leaf.id, sessionId, item) }
      catch (error) { known.delete(item.id); throw error }
    },
    remove: async id => { await interactions().removeCodexBrief(id); known.delete(id) },
    // 532 item 8: Workspace sent its own typed brief after the turn ended, and Codex took it: the receipt says delivered.
    ownSent: async (_sessionId, item) => {
      if (!item.interactionId) return
      const original = await interactions().get(item.interactionId)
      if (original?.status === 'pending') await interactions().finish(original.id, 'delivered', undefined, 'transcript')
      else if (original?.status === 'delivered') await interactions().upgradeConfirmation(original.id, 'transcript')
    },
  })
  void recoverCodexInbox().catch(error => getLogger('codex-inbox').warn(String(error)))
}
export function stopCodexInbox(): void { running = false; if (maintenance) clearInterval(maintenance); maintenance = undefined }
export function recoverCodexInbox(sessionId?: string): Promise<void> {
  if (!running) return Promise.resolve()
  const key = sessionId ?? '*'
  const existing = recovering.get(key)
  if (existing) return existing
  const work = (async () => {
    if (sessionId) await recovering.get('*')
    else await Promise.all([...recovering.values()])
    const target = sessionId ? { sessionId, paneId: tabStore.findPaneBySessionId(sessionId)?.leaf.id } : undefined
    let after = 0
    for (;;) {
      const page = await interactions().pendingCodexBriefs(after, target)
      if (!running) return
      for (const row of page) {
        if (known.has(row.item.id)) continue
        const original = row.item.interactionId ? await interactions().get(row.item.interactionId) : undefined
        // 524 (RC327 R1): the receipt is the authoritative cancellation, and the store never changes it once withdrawn. A
        // withdrawn brief never replays, even when its journal row outlived the withdrawal (the row's delete is a separate
        // write that can fail, or a restart can land between the two). The leftover row is cleared; if that fails too, it
        // is still never typed.
        if (original && isWithdrawn(original)) {
          known.add(row.item.id)
          await interactions().removeCodexBrief(row.item.id).catch(error => getLogger('codex-inbox').warn(`withdrawn brief ${row.item.id} stays in the journal, never replayed: ${error}`))
          continue
        }
        const sessionId = row.paneId ? tabStore.findPaneById(row.paneId)?.leaf.sessionId : row.sessionId
        if (!sessionId || ptyManager.getSession(sessionId)?.kind !== 'codex') {
          if (row.item.noticeAt == null && Date.now() - row.item.createdAt >= CODEX_BRIEF_HOLD_LIMIT_MS) {
            await interactions().noticeCodexBrief(row.paneId, row.sessionId, { ...row.item, noticeAt: Date.now() }, 'brief is still waiting after 15 minutes: its Codex pane is unavailable; full text is retained')
          }
          continue
        }
        const startedAt = ptyManager.getSession(sessionId)?.agentStartedAt
        // 722 r3: an unrecorded dispatch is not closed as interrupted: the inbox keeps it for the human to decide.
        if (row.item.dispatchedAt != null && !row.item.dispatchOpen && startedAt != null && startedAt > row.item.dispatchedAt) {
          await interactions().noticeCodexBrief(row.paneId, sessionId, row.item, 'no reply captured: its turn was interrupted by a restart', true, true)
          known.add(row.item.id)
          continue
        }
        const pane = tabStore.listActiveAgentPanes().find(p => p.sessionId === sessionId)
        const receipt = transcriptTargetForPane(pane, ptyManager.getAssignedClaudeSessionId(sessionId))
        let watch: Awaited<ReturnType<typeof watchAgentTranscript>> | null = null
        if (!running) return
        known.add(row.item.id)
        const handle = ptyManager.restoreCodexBrief(sessionId, row.item, {
          beforeDeliver: async () => {
            watch = receipt ? await watchAgentTranscript(receipt).catch(() => null) : null
            if (original) {
              if (original.automaticReply) await interactions().finish(original.id, 'delivered', undefined, 'unconfirmed')
              else await autoReplies()?.handed(original, Date.now())
            }
          },
          onUndeliverable: async reason => { if (original) await interactions().finish(original.id, 'failed', reason) },
        })
        if (!handle) continue // an outstanding dispatch is a fence, not replayable input
        void handle.delivery.then(async result => {
          if (!original) return
          const sent = sanitizePasteBody(row.item.text.replace(/[\r\n]+$/, ''))
          const confirmation = result.submitted && watch ? await watch.confirm(sent) : null
          const outcome = queueInputOutcome(original.id, result, confirmation)
          if (outcome.interaction !== 'pending') await interactions().finish(original.id, outcome.interaction, outcome.error, outcome.body.confirmation as AgentInteraction['confirmation'])
          if (!original.automaticReply && result.submitted) await autoReplies()?.replied(original.source, original.target)
          if (confirmation?.status === 'unconfirmed' && watch && await watchForLateReceipt(watch, sent)) await interactions().upgradeConfirmation(original.id, 'transcript')
        }).catch(error => getLogger('codex-inbox').warn(String(error)))
      }
      if (page.length < 200) break
      after = page[page.length - 1].seq
    }
  })().finally(() => { recovering.delete(key) })
  recovering.set(key, work)
  return work
}
