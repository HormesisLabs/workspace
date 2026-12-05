import { NO_WAKE_HOOK_EVENT } from '../../shared/agent-notice-presentation'
import { getLogger } from './logger'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { escalationHold, founderAsks, pushToast, resolveIncidentNotice } from './toast'
import { toastListenerReady } from './toast-listener'

/**
 * 689 (23 Nov): lead the agent (2) sat idle for hours with 9 messages parked, the founder's questions among them. No wake
 * hook was listening (the wake used her only poll; the human pressed Esc in the woken turn, and an interrupted turn
 * fires no Stop to arm another), and the only sign was a chip and a Health finding nobody had open.
 *
 * Workspace never types such mail on its own (r2, r3). The inbox re-arms the pane once (draft-inbox `noHookRearmMs`);
 * still unheard after `noHookAlertMs`, it calls `noHookAlert` and this raises ONE Needs-you item naming the agent and the
 * count, in the PM's words: "<agent> has N messages waiting and can't be woken. Open it and press Deliver now." It is a
 * declared ask with need `real-world`: only a person at the keyboard can reach that pane, so it goes to the founder, not
 * to an agent lead. It clears itself when the mail is delivered, a wake hook comes back, the human chooses Keep parked,
 * or the pane closes.
 *
 * r3 (the agent's r2 review): it counts as raised only once a window showed it, never on the attempt.
 *  - Not tried, asked again at the inbox's next sweep: no pane for the session yet (r2), or no window page listening
 *    for toasts (373's `toastListenerReady`: none open, or still loading). pushToast drops a notice then.
 *  - Raised: pushed while a page listened, and THIS push created an open founder ask (`founderAsks`: an ask under its
 *    key whose payload is new; r4).
 *  - Also settled: the founder's own attention policy put it on a board, in a digest or on mute (`escalationHold`). That
 *    is his routing, and a repeat inside the dedup window adds nothing.
 *  - Anything else (all notifications muted, below his minimum severity): not raised; pushed again at most once a
 *    minute while the inbox keeps asking.
 * Each series of asks is its own incident (stamped at its first ask, kept through its retries, new after a clear):
 * pushToast keeps an incident's key for 24 h, so a second outage, or the same one after Keep parked, under the first
 * id would be folded into a card already closed and show nothing.
 *
 * r4 (the agent's r3 review): pushToast records the dedup key and the open ask BEFORE it sends to the windows. A send that
 * throws (a frame disposed mid-publication) left an ask no window had, and the retry went out `updateOnly`: an update
 * of a row the window never received, which the renderer drops. A push that throws, or that only reaches the windows
 * as an update, now takes its half-made ask down and starts a new incident, so the next sweep sends a NEW item.
 */

const log = getLogger('escalate')

/** r3: after a push that showed nothing, the next one waits this long (the inbox asks every sweep). */
export const NO_WAKE_HOOK_RETRY_MS = 60_000

/** One incident per series of asks for one PTY session (`at`: its first ask; `n` keeps two series in one ms apart). */
export const noWakeHookIncident = (sessionId: string, at: number, n: number): string => `no-wake-hook:${sessionId}:${at}.${n}`
let series = 0

/** What the item says. The title follows the agent's name (agent-notice-presentation's NO_WAKE_HOOK_EVENT case). */
export function noWakeHookText(waiting: number): { title: string; detail: string } {
  return {
    title: `has ${waiting} message${waiting === 1 ? '' : 's'} waiting and can't be woken`,
    detail: 'Open it and press Deliver now.',
  }
}

/** Items up (or placed by his attention policy), by PTY session: the pane id is kept, so a pane closed meanwhile is
 *  still cleared. */
const raised = new Map<string, { paneId: string; incidentId: string }>()
/** r3: sessions asked for but not raised yet: why (logged once per reason), and when a push last showed nothing. */
const pending = new Map<string, { incidentId: string; why: string; pushedAt?: number; paneId?: string }>()

function notYet(sessionId: string, incidentId: string, why: string, pushed?: { at: number; paneId: string }): undefined {
  const was = pending.get(sessionId)
  if (was?.why !== why) log.info(`[escalate] ${incidentId} not raised yet: ${why} (asked again each sweep)`)
  pending.set(sessionId, { incidentId, why, pushedAt: pushed?.at ?? was?.pushedAt, paneId: pushed?.paneId ?? was?.paneId })
  return undefined
}

/** The incident id when the item is up (a window showed it, or his attention policy placed it); undefined when it is
 *  not yet, and the inbox asks again (r2, r3: the agent's reviews). */
export function raiseNoWakeHook(sessionId: string, alert: { waiting: number; since: number }, now = Date.now()): string | undefined {
  const up = raised.get(sessionId)
  if (up) return up.incidentId
  const before = pending.get(sessionId)
  const incidentId = before?.incidentId ?? noWakeHookIncident(sessionId, now, ++series)
  const found = tabStore.findPaneBySessionId(sessionId)
  if (!found) return notYet(sessionId, incidentId, 'no pane for that session')
  if (!toastListenerReady()) return notYet(sessionId, incidentId, 'no window is open to show it')
  if (before?.pushedAt !== undefined && now - before.pushedAt < NO_WAKE_HOOK_RETRY_MS) return undefined
  const { leaf, tabId } = found
  const name = leaf.userTitle ?? leaf.agentIdentity?.name ?? tabStore.getTabDisplayName(tabId) ?? `Session ${sessionId.slice(0, 8)}`
  const { title, detail } = noWakeHookText(alert.waiting)
  const domainId = tabStore.getTabDomainId?.(tabId) ?? undefined
  // r4: the asks this incident already has, so only one THIS push created counts (an update leaves the payload as is).
  const had = new Set(founderAsks().filter(a => a.payload.agentNotice?.incidentId === incidentId).map(a => a.payload.id))
  let key: string | undefined
  try {
    key = pushToast({
      severity: 'warn',
      title,
      detail,
      ttlMs: 0,
      source: { tabId, paneId: leaf.id, ...(domainId ? { domainId } : {}) },
      agentNotice: { kind: 'failure', sessionId, paneId: leaf.id, incidentId, sourceEvent: NO_WAKE_HOOK_EVENT,
        needsYou: { ask: 'escalation', need: 'real-world' },
        humanRequest: { basis: 'explicit-escalation', reason: `${name} ${title}. ${detail}` } },
    })
  } catch (err) {
    return startOver(sessionId, leaf.id, incidentId, `the window send failed (${err instanceof Error ? err.message : String(err)})`)
  }
  const shown = key !== undefined && founderAsks().some(a => a.key === key && !had.has(a.payload.id))
  const placed = shown ? undefined : escalationHold(incidentId)
  // Through the dedup as an update only: the windows may never have had the item it would update.
  if (!shown && !placed && key !== undefined) return startOver(sessionId, leaf.id, incidentId, 'it reached the windows only as an update')
  if (!shown && !placed) return notYet(sessionId, incidentId, 'the notice was not shown (notifications muted or below his minimum severity)', { at: now, paneId: leaf.id })
  pending.delete(sessionId)
  raised.set(sessionId, { paneId: leaf.id, incidentId })
  log.warn(`[escalate] ${incidentId} ${shown ? 'raised' : `placed by his attention policy (${placed!.surfaced})`}: ${name} ${title} (no wake hook since ${new Date(alert.since).toISOString()})`)
  return incidentId
}

/** r4: a push that left no item a window received: take any half-made ask down and start a new incident, so the next
 *  sweep sends the item as NEW (the old key sits in pushToast's dedup, and a repeat would be an update). */
function startOver(sessionId: string, paneId: string, incidentId: string, why: string): undefined {
  try { resolveIncidentNotice(paneId, incidentId) } catch { /* nothing up to take down, or the windows are going */ }
  const was = pending.get(sessionId)
  if (was?.why !== why) log.warn(`[escalate] ${incidentId} not raised: ${why}; sent again as a new item at the next sweep`)
  pending.set(sessionId, { incidentId: noWakeHookIncident(sessionId, Date.now(), ++series), why })
  return undefined
}

export function resolveNoWakeHook(sessionId: string): void {
  const was = pending.get(sessionId)
  pending.delete(sessionId)
  const r = raised.get(sessionId)
  // A push that showed nothing has nothing up; resolving its key anyway is harmless and leaves no card behind.
  if (!r) { if (was?.paneId) resolveIncidentNotice(was.paneId, was.incidentId); return }
  raised.delete(sessionId)
  log.info(`[escalate] ${r.incidentId} closed: its mail was delivered, a wake hook came back, or it was kept parked`)
  resolveIncidentNotice(r.paneId, r.incidentId)
}

/** The listener tells the inbox whether the item is really up (raise) or down (clear). */
export function startWakeHookNotice(): void {
  ptyManager.setNoHookAlertListener?.((sessionId, alert) => {
    if (alert) return raiseNoWakeHook(sessionId, alert) !== undefined
    resolveNoWakeHook(sessionId)
    return true
  })
}
export function stopWakeHookNotice(): void { ptyManager.setNoHookAlertListener?.(null) }
