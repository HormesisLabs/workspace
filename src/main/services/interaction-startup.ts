import { interactions } from './agent-interactions'
import { InteractionNoticePump } from './interaction-notices'
import { ptyManager, sanitizePasteBody } from './pty-manager'
import { tabStore } from './tab-store'
import { getLogger } from './logger'
import { transcriptTargetForPane, watchAgentTranscript } from './agent-receipt'
import { watchForLateReceipt } from './queue-input-confirm'
import { DELIVERY_NOTICE_SOURCE } from '../../shared/delivery-plumbing'

let pump: InteractionNoticePump | undefined
let generation = 0
export async function startInteractionRecovery(bootAt: number): Promise<void> {
  const started = ++generation
  const store = interactions()
  // DraftInbox holds callback/receipt/hook state that cannot safely be replayed after restart.
  // Use the brief's explicit fallback: fail with original text + durable sender and human notice.
  await store.expireOrphans(bootAt)
  if (started !== generation) return
  pump = new InteractionNoticePump(store, {
    paneExists: paneId => !!tabStore.findPaneById(paneId),
    sessionForPane: paneId => tabStore.findPaneById(paneId)?.leaf.sessionId,
    deliver: async (sessionId, text) => {
      if (!ptyManager.getSession(sessionId)) return false
      const panes = tabStore.listActiveAgentPanes()
      const receipt = transcriptTargetForPane(panes.find(p => p.sessionId === sessionId), ptyManager.getAssignedClaudeSessionId(sessionId),
        id => panes.some(p => p.sessionId !== sessionId && p.claudeSessionId === id))
      let watch: Awaited<ReturnType<typeof watchAgentTranscript>> | null = null
      const result = await ptyManager.queueInput(sessionId, text, {
        source: DELIVERY_NOTICE_SOURCE,
        beforeDeliver: async () => { watch = receipt ? await watchAgentTranscript(receipt).catch(() => null) : null },
      }).delivery
      if (result.method === 'hook') return true
      const anchored = watch as Awaited<ReturnType<typeof watchAgentTranscript>> | null
      if (!result.submitted || !anchored) return false
      const sent = sanitizePasteBody(text.replace(/[\r\n]+$/, ''))
      const confirmation = await anchored.confirm(sent)
      return confirmation.status === 'confirmed' || (confirmation.status === 'unconfirmed' && await watchForLateReceipt(anchored, sent))
    },
    log: line => getLogger('interactions').warn(line),
  })
  pump.start()
}
export function stopInteractionRecovery(): void { generation++; pump?.stop(); pump = undefined }
