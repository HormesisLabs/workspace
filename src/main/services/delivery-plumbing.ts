import { routineSession, helperBrief } from './approval-helper-host'
import { getLogger } from './logger'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { DELIVERY_NOTICE_SOURCE, isInformationalPlumbing, type DeliveryPlumbingEvent } from '../../shared/delivery-plumbing'

/**
 * 282: where a delivery/handoff outcome goes: the SENDING agent's pane, never the founder
 * (shared/delivery-plumbing.ts has the rule). The message is queued like any agent message
 * (draft-safe: a touched composer parks it). A sender that is gone, asleep or unknown is not
 * woken and not replaced by the founder: the outcome is logged, and the record it came from
 * (interaction ledger, run start issues) still says what happened.
 */
const logger = getLogger('delivery-plumbing')
export { DELIVERY_NOTICE_SOURCE }

export type TellResult = 'sender' | 'nobody'

export async function tellSender(opts: { event: DeliveryPlumbingEvent; senderSessionId?: string | null; text: string }): Promise<TellResult> {
  const { event, senderSessionId } = opts
  const line = `[workspace] ${opts.text}`
  // A live pane only: queueInput wakes an archived pane, and a delivery note is not worth a wake.
  if (!senderSessionId || !ptyManager.getSession?.(senderSessionId)) {
    logger.info(`${event}: no live sending agent${senderSessionId ? ` (${senderSessionId})` : ''}; not told to anyone: ${opts.text.slice(0, 300)}`)
    return 'nobody'
  }
  try {
    // 505: a Fable/Codex LEAD's delivery-watch goes to its Opus approvals helper; anyone else's own notice stays its own.
    // An asleep helper is not woken for a delivery note either: the sender keeps it then.
    const routed = routineSession(senderSessionId, { leadsOnly: true })
    const target = routed !== senderSessionId && ptyManager.getSession?.(routed) ? routed : senderSessionId
    // 667c: a LEAD's note that asks nothing of it (a queued pane started, a brief parked or typed with no receipt yet)
    // goes to its project's Secretary. A lead with an approvals helper keeps 505's route; anyone else keeps their own.
    if (target === senderSessionId && isInformationalPlumbing(event)) {
      const paneId = tabStore.findLeafBySession?.(senderSessionId)?.paneId
      if (paneId && (await import('./lanes/host')).routineNotice(paneId, line)) {
        logger.info(`${event}: sender ${senderSessionId} is a lead with a Secretary; the note went to it`)
        return 'sender'
      }
    }
    const handle = ptyManager.queueInput(target, helperBrief(target, line), { source: DELIVERY_NOTICE_SOURCE })
    void handle.delivery.catch(() => {}) // parked or typed, the inbox owns it now
    await handle.decided
    logger.info(`${event}: told sender ${senderSessionId}${target !== senderSessionId ? ` via its approvals helper ${target}` : ''}`)
    return 'sender'
  } catch (err) {
    logger.warn(`${event}: sender ${senderSessionId} could not take it (${err instanceof Error ? err.message : String(err)}); not told to anyone`)
    return 'nobody'
  }
}
