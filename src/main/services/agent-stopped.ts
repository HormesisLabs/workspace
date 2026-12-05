import { getLogger } from './logger'
import { tabStore } from './tab-store'
import { pushToast } from './toast'

/**
 * 222: an agent that stops mid-task is a founder item, not silence.
 *
 * Two ways a pane stops: its agent process exits and leaves a bare shell (the
 * liveness sweep's `exited` verdict), or its whole terminal exits on its own
 * (pty-manager's unexpected-exit listener; the renderer then drops the pane, so
 * nothing on screen would say it was ever there). Either raises ONE sticky
 * Needs-you item, "<agent> stopped: <last line>", with the same explicit-
 * escalation standing as workspace.tasks.escalate: it stays until the founder
 * clicks or clears it, or types in that pane.
 *
 * Not raised when the founder himself typed in the pane just before (an
 * `/exit`, a Ctrl-C, `exit` at the shell): he already knows.
 */

const logger = getLogger('escalate')

/** Typing this recently before the stop means the founder did it. */
export const HUMAN_STOP_GRACE_MS = 2 * 60_000

/** The last line a person would read in the pane: escapes and box drawing stripped, clipped. */
export function lastReadableLine(raw: string, max = 140): string {
  const text = raw
    .replace(/\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/g, '')
    .replace(/\x1b[\]P^_X][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')
    .replace(/\x1b./g, '')
    .replace(/\r(?!\n)/g, '\n')
  const lines = text.split('\n').map(l => l.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/[─-╿▀-▟]+/g, ' ').replace(/\s+/g, ' ').trim())
  const line = [...lines].reverse().find(l => /[A-Za-z0-9]{2}/.test(l)) ?? ''
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

export interface StoppedAgent {
  sessionId: string
  /** Why, in a few words ("its terminal exited (code 1)", "the agent process is gone"). */
  why: string
  /** The human's last typed key in that pane, if known. */
  lastHumanTypedAt?: number
  now?: number
}

/** Raise the item. Returns its id, or undefined when it was not raised (and why is logged). */
export async function raiseAgentStopped(stop: StoppedAgent, _deps: { scrollback?: (paneId: string, max: number) => Promise<string> } = {}): Promise<string | undefined> {
  const now = stop.now ?? Date.now()
  // Capture the pane NOW: after a terminal exit the renderer removes it within moments.
  const found = tabStore.findPaneBySessionId(stop.sessionId)
  if (!found) { logger.info(`[escalate] stopped:${stop.sessionId} not raised: no pane for that session`); return undefined }
  const { leaf, tabId } = found
  const name = leaf.userTitle ?? leaf.agentIdentity?.name ?? tabStore.getTabDisplayName(tabId) ?? `Session ${stop.sessionId.slice(0, 8)}`
  if (stop.lastHumanTypedAt !== undefined && now - stop.lastHumanTypedAt < HUMAN_STOP_GRACE_MS) {
    logger.info(`[escalate] stopped:${stop.sessionId} not raised: you typed in ${name} ${Math.round((now - stop.lastHumanTypedAt) / 1000)} s before it stopped`)
    return undefined
  }
  const domainId = tabStore.getTabDomainId?.(tabId) ?? undefined
  // 237 (QA-26): the reason is the caller's plain words. The pane's last line was read here, and after an exit that
  // line is the SHELL PROMPT ("/private/tm/… ✔ 3m 24s base 08:40:37"), which says nothing to the founder.
  const incidentId = `stopped:${stop.sessionId}`
  const detail = `${name} stopped: ${stop.why}`
  logger.warn(`[escalate] ${incidentId} received: ${detail} (${stop.why})`)
  pushToast({
    severity: 'error',
    title: `${name} stopped`,
    detail,
    ttlMs: 0,
    source: { tabId, ...(domainId ? { domainId } : {}) },
    agentNotice: { kind: 'failure', sessionId: stop.sessionId, paneId: leaf.id, incidentId, sourceEvent: 'agent-stopped',
      humanRequest: { basis: 'explicit-escalation', reason: `${name} stopped mid-task (${stop.why}); nothing will continue it until you do` } },
  })
  return incidentId
}
