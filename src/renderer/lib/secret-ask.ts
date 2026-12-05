import { SECRET_DECLINE_ACTION, SECRET_ENTER_ACTION } from '../../shared/secrets'
import type { SecretAsk } from '../../shared/secret-ask'

/**
 * 433: the renderer half of shared/secret-ask.ts. A secret request is answered in the masked dialog, never in a pane:
 * every surface that lists one (the Work rail and panel, the map's and the sidebar's Needs-you badges, Pulse, the
 * banner) sends its own action to main, which opens SecretPrompt for a request that is still pending (a stale one only
 * closes its card). No value ever passes here.
 */
export { secretAskOf, secretAskTask, type SecretAsk } from '../../shared/secret-ask'

function send(ask: SecretAsk, action: string): void {
  void Promise.resolve(window.workspace?.toastAction?.({ toastId: ask.toastId, action: `${action}${ask.requestId}` })).catch(() => undefined)
}
/** Open the masked dialog for this request. */
export function enterSecret(ask: SecretAsk): void { send(ask, SECRET_ENTER_ACTION) }
/** Tell main the founder declined it (the agent is told, by name). */
export function declineSecret(ask: SecretAsk): void { send(ask, SECRET_DECLINE_ACTION) }
