import { getLogger } from './logger'
import { tabStore } from './tab-store'
import { pushToast, resolveIncidentNotice } from './toast'
import { registerToastActionPrefix } from './toast-actions'

/**
 * 445 (PM ruling 3, 20 Oct): what the founder sees when a Codex cannot start.
 *
 * pty-manager relaunches a Codex launch that dies in its start (fresh or resume) twice with backoff
 * (CODEX_RELAUNCH_BACKOFF_MS). When it still dies, this raises ONE sticky Needs-you row, "Codex could not start:
 * <Codex's own error line>", with Relaunch (the pane's same launch line, pty-manager.relaunchAgent). 437's "stopped"
 * row is not raised for Codex: one failure, one row.
 *
 * A Codex pane with no recorded conversation comes back on Codex's own picker for its folder (`codex resume`, no id),
 * never a silent fresh codex; noticeUnrecordedCodexConversation says why the picker is there.
 */

const logger = getLogger('escalate')

export const CODEX_RELAUNCH_ACTION = 'codex-start:relaunch:'

/** A live start screen needs inspection, never an automatic Enter or relaunch. */
export function updateCodexStartWaiting(event: { sessionId: string; text: string | null }): void {
  const found = tabStore.findPaneBySessionId(event.sessionId)
  if (!found) return
  const incidentId = `codex-start-waiting:${event.sessionId}`
  if (event.text === null) return resolveIncidentNotice(found.leaf.id, incidentId)
  const domainId = tabStore.getTabDomainId(found.tabId)
  pushToast({
    severity: 'warn', ttlMs: 0,
    title: `Codex is waiting: ${event.text.split('\n')[0]}`,
    detail: `${event.text}\nOpen this pane to inspect its start screen. Queued input is held.`,
    source: { tabId: found.tabId, paneId: found.leaf.id, ...(domainId ? { domainId } : {}) },
    agentNotice: { kind: 'failure', sessionId: event.sessionId, paneId: found.leaf.id, incidentId,
      sourceEvent: 'codex-start-waiting', humanRequest: { basis: 'explicit-escalation', reason: 'Codex has stayed on its start screen for 90 seconds; inspect the pane to continue' } },
  })
}

export function codexStartFailedTitle(errorLine: string | null, exitCode: number | null): string {
  if (errorLine) return `Codex could not start: ${errorLine}`
  return `Codex could not start: it exited during startup${exitCode !== null ? ` (code ${exitCode})` : ''}`
}

export interface CodexStartFailure { sessionId: string; errorLine: string | null; exitCode: number | null }

/** The row; its incident id, or undefined for a pane that is gone. */
export function raiseCodexStartFailed(f: CodexStartFailure): string | undefined {
  const found = tabStore.findPaneBySessionId(f.sessionId)
  if (!found) { logger.info(`[escalate] codex-start:${f.sessionId} not raised: no pane for that session`); return undefined }
  const { leaf, tabId } = found
  const name = leaf.userTitle ?? leaf.agentIdentity?.name ?? tabStore.getTabDisplayName(tabId) ?? `Session ${f.sessionId.slice(0, 8)}`
  const domainId = tabStore.getTabDomainId?.(tabId) ?? undefined
  const incidentId = `codex-start:${f.sessionId}`
  const title = codexStartFailedTitle(f.errorLine, f.exitCode)
  logger.warn(`[escalate] ${incidentId} received: ${name}: ${title}`)
  pushToast({
    severity: 'error',
    title,
    detail: `${name} did not start after two relaunches. Relaunch tries the same start again.`,
    ttlMs: 0,
    source: { tabId, ...(domainId ? { domainId } : {}) },
    actions: [{ label: 'Relaunch', action: `${CODEX_RELAUNCH_ACTION}${f.sessionId}` }],
    agentNotice: { kind: 'failure', sessionId: f.sessionId, paneId: leaf.id, incidentId, sourceEvent: 'codex-start-failed',
      humanRequest: { basis: 'explicit-escalation', reason: `${name} could not start; nothing will start it until you do` } },
  })
  return incidentId
}

/** The Relaunch button: the pane's own launch again; a refusal is said, never swallowed. */
export function wireCodexStartFailedActions(): () => void {
  return registerToastActionPrefix(CODEX_RELAUNCH_ACTION, (action) => {
    const sessionId = action.slice(CODEX_RELAUNCH_ACTION.length)
    void (async () => {
      const { ptyManager } = await import('./pty-manager')
      const r = await ptyManager.relaunchAgent(sessionId)
      if (!r.ok) pushToast({ severity: 'info', title: "Codex wasn't relaunched", detail: r.why, ttlMs: 8_000 })
    })().catch((err) => logger.warn(`[escalate] codex relaunch of ${sessionId} failed: ${err}`))
  })
}

/** The pane came back on Codex's picker because no conversation was ever recorded for it. */
export function noticeUnrecordedCodexConversation(p: { tabId: string; paneId: string; cwd: string; domainId?: string | null }): void {
  logger.info(`[codex] pane ${p.paneId} has no recorded conversation: started on Codex's picker for ${p.cwd}`)
  pushToast({
    severity: 'info',
    title: "This Codex agent's conversation was never recorded",
    detail: `Codex lists the conversations in ${p.cwd}: Enter resumes the one you pick, Esc starts a new one.`,
    ttlMs: 0,
    source: { tabId: p.tabId, ...(p.domainId ? { domainId: p.domainId } : {}) },
  })
}
