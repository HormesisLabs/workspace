import { getLogger } from './logger'
import { tabStore } from './tab-store'
import { tellSender, type TellResult } from './delivery-plumbing'

/**
 * 230 (QA-1/QA-2): a brief that was typed and submitted but never showed up in
 * the agent's transcript — not even after the late-receipt window — is lost
 * until someone looks. The sender was told at once (ok:false); this tells it
 * again once the late window closes, with the recipient named.
 *
 * 282: the SENDER, never the founder ("I shouldn't get these things"). Only the
 * sending agent can resend or give up; with no live sender it is logged.
 */
const logger = getLogger('escalate')

export async function raiseBriefNotReceived(opts: { sessionId: string; text: string; interactionId?: string; senderSessionId?: string | null; why?: string }): Promise<TellResult> {
  const found = tabStore.findPaneBySessionId(opts.sessionId)
  const name = found ? found.leaf.userTitle ?? found.leaf.agentIdentity?.name ?? tabStore.getTabDisplayName(found.tabId) ?? `session ${opts.sessionId.slice(0, 8)}` : `session ${opts.sessionId.slice(0, 8)}`
  const firstLine = opts.text.trim().split('\n')[0].slice(0, 120)
  const text = `Your message to ${name} never reached its conversation${opts.why ? ` (${opts.why})` : ''}: “${firstLine}”. Check its pane and resend it if it is still needed.`
  const told = await tellSender({ event: 'brief-not-received', senderSessionId: opts.senderSessionId, text })
  logger.info(`[delivery] brief-lost:${opts.interactionId ?? opts.sessionId} told=${told}`)
  return told
}
