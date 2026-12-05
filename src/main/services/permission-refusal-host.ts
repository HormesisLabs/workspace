/**
 * 421: the routes' side of permission refusals: hear one (the PermissionDenied hook), raise its ask through the one
 * attention path every agent ask takes (`pushAttributedAgentToast`: the owner hold first, the founder when there is no
 * owner or the action is his alone), and close it when the agent moves on (441 r3: a later completed tool call, or a
 * turn that ends without asking for it again). Still the founder's after 15 min with the agent idle, it moves to the lead.
 */
import type { Request, Response } from 'express'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { getLogger } from './logger'
import { hookCaller } from './hook-inbox-routes'
import { pushAttributedAgentToast } from './agent-toast-routing'
import { paneRefusalShown, resolvePaneRefusal } from './toast'
import { closeRefusalQuestion, refusalHeldByOwner, resolveQuestionOwner, routeQuestionToOwner } from './question-coordinator'
import { noteMovedOnAtStop, noteRefused, noteRefusedInTranscript, noteToolRan, refusalAtStop, shownItem, shownRefusal, type RefusalItem } from './permission-refusals'
import {
  PERMISSION_DENIED_EVENT, refusalIncident, refusalLabel, refusalText, refusalWait, refusalWhat, type PermissionRefusal, type RefusalPart,
} from '../../shared/permission-refusal'

const log = () => getLogger('permission-refusal')
const KEY_RE = /^[0-9a-f]{8,64}$/
const ACTION_RE = /^[a-z][a-z-]{1,30}$/

/** The toast of a refusal: sticky and amber like every parked ask, its text built from the fixed lists. */
export function refusalToast(r: PermissionRefusal, agent = 'Claude'): { severity: 'warn'; title: string; detail: string; ttlMs: number; wait: ReturnType<typeof refusalWait> } {
  return { severity: 'warn', ...refusalText(r, agent), ttlMs: 0, wait: refusalWait(r, agent) }
}

const CALL_ID_RE = /^[0-9a-f]{8,32}$/

/** One refused action as a hook reported it, or null: a strict tool name and call hash, a fixed action id, and a rule
 *  label only when it is one of the known rule names (r3: looked up, never passed through). */
function reported(r: { tool?: unknown; key?: unknown; action?: unknown; label?: unknown }): RefusalPart | null {
  if (typeof r.tool !== 'string' || !r.tool || r.tool.length > 200 || typeof r.key !== 'string' || !KEY_RE.test(r.key)) return null
  const label = refusalLabel(r.label)
  return { tool: r.tool, key: r.key, ...(typeof r.action === 'string' && ACTION_RE.test(r.action) ? { action: r.action } : {}), ...(label ? { label } : {}) }
}

/** The item the pane's previous one was filed under is retired: its card, and its question held by an owner. */
function retire(paneId: string, key: string): void {
  const tail = refusalIncident(key)
  stopLeadWatch(paneId)
  try { resolvePaneRefusal(paneId, tail) } catch (err) { log().warn('closing the refusal card failed', err) }
  try { closeRefusalQuestion(paneId, tail) } catch (err) { log().warn('closing the held refusal failed', err) }
}

/**
 * 441 r3 (founder, 18 Oct, ruling b): a refusal's ask that is still the FOUNDER's card after 15 minutes, while its agent
 * sits idle, moves to the agent's lead: that card closes once the lead holds it. Nothing moves without a lead (it stays
 * his, and is never raised a second time), while the agent is still working (checked again each minute), or once the
 * ask is over (rulings a and d).
 */
export const REFUSAL_TO_LEAD_MS = 15 * 60_000
export const REFUSAL_LEAD_RECHECK_MS = 60_000
const IDLE_STATES = new Set(['idle', 'awaiting'])
const leadWatch = new Map<string, ReturnType<typeof setTimeout>>()
function stopLeadWatch(paneId: string): void {
  clearTimeout(leadWatch.get(paneId))
  leadWatch.delete(paneId)
}
function watchForLead(paneId: string, key: string, after = REFUSAL_TO_LEAD_MS): void {
  stopLeadWatch(paneId)
  const timer = setTimeout(() => { leadWatch.delete(paneId); void toLead(paneId, key).catch((err) => log().warn('moving a refusal to its lead failed', err)) }, after)
  timer.unref?.()
  leadWatch.set(paneId, timer)
}
async function toLead(paneId: string, key: string): Promise<void> {
  const tail = refusalIncident(key)
  const founders = () => shownRefusal(paneId) === key && paneRefusalShown(paneId, tail) && !refusalHeldByOwner(paneId, tail)
  if (!founders()) return // over, replaced, or already with a lead
  let state: string | undefined
  try { state = ptyManager.getAgentStates?.()[paneId] } catch { state = undefined }
  if (!state || !IDLE_STATES.has(state)) { if (state !== 'gone') watchForLead(paneId, key, REFUSAL_LEAD_RECHECK_MS); return }
  const leaf = tabStore.findPaneBySessionId?.(paneId)
  const item = shownItem(paneId)
  if (!leaf || !item) return
  const owner = await resolveQuestionOwner(leaf.leaf.id).catch(() => null)
  if (!owner) { log().info(`${paneId.slice(0, 8)}: the refusal ask stays with the founder: the agent has no lead`); return }
  if (!founders()) return
  const toast = refusalToast(item)
  const { founderOnly: _skip, ...wait } = toast.wait
  const domainId = tabStore.getTabDomainId(leaf.tabId)
  const notice = { sourceEvent: PERMISSION_DENIED_EVENT, sessionId: paneId, paneId: leaf.leaf.id, kind: 'question' as const, turnWait: wait, incidentId: tail }
  const payload = { severity: toast.severity, title: toast.title, detail: toast.detail, ttlMs: toast.ttlMs, source: { tabId: leaf.tabId, ...(domainId ? { domainId } : {}) }, agentNotice: notice }
  // r4 (review, the agent's race probe): the hand-off carries the incident's own currency. A retire (a later tool call, a
  // moved-on Stop) while the owner's record is being published means the coordinator installs nothing and withdraws it.
  const open = () => shownRefusal(paneId) === key
  if (!await routeQuestionToOwner(payload, owner, notice, open)) { log().info(`${paneId.slice(0, 8)}: ${owner.name} could not take the refusal ask; it stays with the founder`); return }
  if (!open()) { log().info(`${paneId.slice(0, 8)}: the refusal ask was retired while it moved to ${owner.name}; nothing is held`); return }
  try { resolvePaneRefusal(paneId, tail) } catch (err) { log().warn('closing the founder\'s refusal card failed', err) }
  log().info(`${paneId.slice(0, 8)}: the refusal ask moved to ${owner.name} after 15 min with the agent idle`)
}

/**
 * r2: the refusals the Stop hook found in the turn's transcript (calls the classifier refused that did not run later
 * in the turn). The same strict fields as the hook's own report; anything else is dropped. This is what makes the fix
 * work when the PermissionDenied hook does not exist or did not fire.
 */
function noteStopRefusals(paneId: string, list: unknown): void {
  if (!Array.isArray(list)) return
  for (const raw of list.slice(0, 5)) {
    const r = (raw ?? {}) as { tool?: unknown; key?: unknown; action?: unknown; label?: unknown; callIds?: unknown }
    const refused = reported(r)
    if (!refused || !Array.isArray(r.callIds)) continue
    noteRefusedInTranscript(paneId, refused, r.callIds.filter((id): id is string => typeof id === 'string' && CALL_ID_RE.test(id)).slice(0, 20))
  }
}

/** The turn ended: the pane's refusal item to raise, if any (the human's typing since answers older ones).
 *  `turnRefusals`: what the Stop hook read in the transcript (r2), noted first.
 *  r3: `standing` when the item is already up and this turn's refusal is in it: the turn is still parked on it, and its
 *  closing words are not a second question (the route raises nothing more). */
export function stopRefusal(paneId: string, turnRefusals?: unknown, lastMessage?: unknown): RefusalItem | undefined {
  noteStopRefusals(paneId, turnRefusals)
  // 441 r3 (ruling a): a final message that no longer asks for what was refused: the agent moved on, the ask retires.
  const moved = noteMovedOnAtStop(paneId, lastMessage)
  if (moved) {
    log().info(`${paneId.slice(0, 8)}: the turn ended without asking for the refused ${moved.retired.map(refusalWhat).join(', ')}; ${moved.closes ? 'its item closes' : 'nothing raised'}`)
    if (moved.closes) retire(paneId, moved.closes)
    return undefined
  }
  let typedAt: number | undefined
  try { typedAt = ptyManager.humanKeyAt?.(paneId) } catch { /* unknown: nothing is dropped */ }
  const item = refusalAtStop(paneId, typedAt)
  if (item?.replaces) retire(paneId, item.replaces)
  if (item && !item.standing) watchForLead(paneId, item.key)
  return item
}

/** A call ran in this pane. 441 r3 (ruling a): the agent completed a later tool call, so every refusal open in the pane
 *  is over (its retry, or it moved on), and the item raised for them closes. */
export function refusalToolRan(paneId: string, toolKey: unknown): void {
  if (typeof toolKey !== 'string' || !KEY_RE.test(toolKey)) return
  const done = noteToolRan(paneId, toolKey)
  if (!done) return
  log().info(`${paneId.slice(0, 8)}: ${done.ran ? 'the refused call ran on a later attempt' : 'a later tool call completed'}: the refused ${done.retired.map(refusalWhat).join(', ')} ${done.retired.length > 1 ? 'are' : 'is'} over${done.closes ? '; its item closes' : ''}`)
  if (done.closes) retire(paneId, done.closes)
}

/** Raise (or update) the ask of one refusal, outside a Stop: its second time in a turn that is still running. */
async function raiseNow(paneId: string, r: PermissionRefusal): Promise<void> {
  watchForLead(paneId, r.key)
  const toast = refusalToast(r)
  const leaf = tabStore.findPaneBySessionId?.(paneId)
  const domainId = leaf ? tabStore.getTabDomainId(leaf.tabId) : undefined
  await pushAttributedAgentToast({
    agentNotice: { sourceEvent: PERMISSION_DENIED_EVENT, sessionId: paneId, kind: 'question', turnWait: toast.wait },
    severity: toast.severity, title: toast.title, detail: toast.detail, ttlMs: toast.ttlMs,
    source: leaf ? { tabId: leaf.tabId, ...(domainId ? { domainId } : {}) } : undefined,
  }, paneId, undefined, refusalIncident(r.key))
}

/** POST /api/agent-permission-denied, from the hook script. Only ids and strict names are accepted. */
export async function handlePermissionDenied(req: Request, res: Response): Promise<void> {
  const b = (req.body ?? {}) as { paneId?: unknown; tool?: unknown; key?: unknown; action?: unknown; label?: unknown; callId?: unknown; subagent?: unknown; sessionId?: unknown; claudePid?: unknown }
  if (typeof b.paneId !== 'string' || !b.paneId || typeof b.tool !== 'string' || !b.tool || b.tool.length > 200 || typeof b.key !== 'string' || !KEY_RE.test(b.key)) {
    return void res.status(400).json({ error: 'paneId, tool and key required' })
  }
  // A subagent's refusal, or one in another Claude session of this pane (a nested `claude -p`), is not this pane's.
  if (b.subagent === true) return void res.json({ ok: true, suppressed: 'subagent' })
  if (typeof ptyManager.hookIsForeign === 'function' && ptyManager.hookIsForeign(b.paneId, 'PermissionDenied', hookCaller(b.sessionId, b.claudePid))) {
    return void res.json({ ok: true, suppressed: 'foreign-session' })
  }
  if (typeof tabStore.findLeafBySession === 'function' && typeof ptyManager.getSession === 'function' && !tabStore.findLeafBySession(b.paneId) && !ptyManager.getSession(b.paneId)) {
    return void res.json({ ok: true, suppressed: 'unknown-pane' })
  }
  const due = noteRefused(b.paneId, reported(b)!, Date.now(), typeof b.callId === 'string' && CALL_ID_RE.test(b.callId) ? b.callId : undefined)
  if (due?.replaces) retire(b.paneId, due.replaces)
  log().info(`${b.paneId.slice(0, 8)}: the permission check refused ${refusalWhat({ tool: b.tool, action: typeof b.action === 'string' ? b.action : undefined })}${due ? ` (${due.count} times: raised now)` : ''}`)
  res.json({ ok: true, ...(due ? { raised: true } : {}) })
  if (due) await raiseNow(b.paneId, due).catch((err) => log().warn('raising a repeated refusal failed', err))
}
