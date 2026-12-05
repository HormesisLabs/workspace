import { routineOwner, helperBrief } from './approval-helper-host'
import { routingLeadMembership } from '../../shared/lead-membership'
import { activeMute, classifyTurnQuestion, IN_CONVERSATION_MS, leadRelayLine, routeAttention, type AttentionAsk, type AttentionClass, type AttentionLead, type AttentionMute, type AttentionRoute } from '../../shared/attention-routing'
import type { AgentNotice } from '../../shared/agent-notification-policy'
import { getLogger } from './logger'
import { ptyManager } from './pty-manager'
import { getAttentionMutesSync, getNotificationPrefsSync, setAttentionMutes } from './settings'
import { tabStore } from './tab-store'
import { registerToastActionPrefix } from './toast-actions'
import { leadOfPane } from './lead-ownership'
import type { ToastPayload } from './toast'

/**
 * Live side of attention routing (standalone slice): who an agent's question
 * or escalation reaches, decided before the toast is emitted. A worker's ask
 * is typed to its project's lead through the draft-safe inbox (source
 * `attention`) and the founder sees only a quiet board item; a lead's ask
 * reaches the founder unless they are already typing in that pane. Every
 * routed toast carries `why` and two buttons: mute this class for today,
 * or send this item to the lead now.
 */

const logger = getLogger('attention')
export const ATTENTION_SOURCE = 'attention'
const MUTE_TODAY_MS = 12 * 60 * 60_000

export interface AttentionDecision { route: AttentionRoute; ask: AttentionAsk; className: AttentionClass; summary: string; /** 222: the escalation's incident id, for the [escalate] trace. */ ref?: string }

function classOf(notice: AgentNotice): AttentionClass | null {
  // A QUESTION is never a permission. An AskUserQuestion reaches us on the same
  // native hook as a permission prompt and so carries the same
  // `native-permission` basis, which used to win here and tell the human
  // "why: a native permission prompt" about a question. Only that one case
  // changes: an explicit escalation still outranks the kind below, so an
  // escalation phrased as a question stays human-bound.
  if (notice.kind !== 'question' && (notice.humanRequest?.basis === 'native-permission' || notice.kind === 'permission')) return 'permission'
  if (notice.humanRequest?.basis === 'explicit-escalation') return 'escalation'
  if (notice.kind === 'question') return 'question'
  return null // routine / failure: the existing path decides
}

function leadsOf(projectId: string | null, exceptPaneId: string): AttentionLead[] {
  const rows = tabStore.listActiveAgentPanes().filter((p) => p.paneId !== exceptPaneId && (projectId == null || p.domainId === projectId) && routingLeadMembership(p) !== null)
  rows.sort((a, b) => b.lastActivityMs - a.lastActivityMs)
  return rows.map((p) => ({ paneId: p.paneId, sessionId: p.sessionId, name: p.title || p.displayName || p.tabTitle }))
}

/** Decide the route for a notice from `paneId`. Null when the notice is not an ask (routine / failure). */
export function decideAttention(notice: AgentNotice, paneId: string, text: { title?: string; detail?: string }, now = Date.now()): AttentionDecision | null {
  const className = classOf(notice)
  if (!className) return null
  const pane = tabStore.listActiveAgentPanes().find((p) => p.paneId === paneId)
  const name = pane?.title || pane?.displayName || pane?.tabTitle || 'an agent'
  let direct = false
  try { direct = !!getNotificationPrefsSync().agentRelationships?.[`pane:${paneId}`] } catch { /* prefs unavailable */ }
  const role: AttentionAsk['asker']['role'] = !pane ? 'unknown' : routingLeadMembership(pane) !== null || direct ? 'lead' : 'worker'
  const session = pane ? ptyManager.listSessions().find((s) => s.id === pane.sessionId) : undefined
  // 409: his own keys only. `lastHumanInputAt` is every write to the terminal, xterm's own reports included (focus, the
  // cursor position), so a pane nobody touched read as "just typed in" and a lead's real question was routed quiet.
  const humanInConversation = !!session?.lastHumanActedAt && now - session.lastHumanActedAt < IN_CONVERSATION_MS
  // The lead: spawn chain → fleet chief → project's Lead pane (lead-ownership.ts), then the other project leads for the button.
  const owner = leadOfPane(paneId)
  const others = leadsOf(pane?.domainId ?? null, paneId).filter((l) => l.paneId !== owner?.paneId)
  const ownerRow = owner ? tabStore.listActiveAgentPanes().find((p) => p.paneId === owner.paneId) : undefined
  const leads: AttentionLead[] = owner ? [{ paneId: owner.paneId, sessionId: owner.sessionId, name: ownerRow?.title || ownerRow?.displayName || ownerRow?.tabTitle || 'lead' }, ...others] : others
  const ask: AttentionAsk = { class: className, asker: { paneId, name, role, projectId: pane?.domainId ?? null }, leads, humanInConversation, mutes: getAttentionMutesSync(), now }
  const route = routeAttention(ask)
  const summary = (text.detail && text.detail.trim()) || (text.title ?? '')
  return { route, ask, className, summary: summary.slice(0, 240), ref: className === 'escalation' ? notice.incidentId : undefined }
}

/**
 * 416 (the agent, 11 Oct): a worker's question in a project with NO lead is held by nobody. On the quiet board it was never
 * a Needs-you row, yet its pane read `awaiting` and wore a hand. It reaches the founder as his ask (a card and a Needs-you
 * row, the founder path); the decision and its reason stay the board's, as recorded.
 */
export const heldByNobody = (route: AttentionDecision['route']): boolean => route.to === 'board' && route.rule === 'worker-question-no-lead'

/** Apply a decision to the outgoing toast: quiet + why for board/lead, the relay to the lead, the two buttons. */
export async function applyAttention(d: AttentionDecision, payload: Omit<ToastPayload, 'id' | 'createdAt'>): Promise<Omit<ToastPayload, 'id' | 'createdAt'>> {
  const { route, ask } = d
  // 341 (4): the reason rides on `attention.why`, never in the detail: the detail is the ask the founder reads
  // ("why: a question from one of your leads" became the whole Needs-you title of a question with no text).
  const detail = payload.detail
  const actions = [...(payload.actions ?? [])]
  if (ask.class === 'question' || ask.class === 'escalation') {
    actions.push({ label: `Mute ${ask.class}s today${ask.asker.projectId ? ' (this project)' : ''}`, action: `attention:mute:${ask.class}:${ask.asker.projectId ?? '-'}` })
    if (route.to !== 'lead' && ask.leads[0]) actions.push({ label: `Send to ${ask.leads[0].name}`, action: `attention:to-lead:${ask.leads[0].sessionId}:${ask.asker.paneId ?? '-'}` })
  }
  logger.info(`route ${ask.class} from ${ask.asker.name} (${ask.asker.role}) → ${route.to} [${route.rule}]${route.lead ? ` lead=${route.lead.name}` : ''}`)
  if (ask.class === 'escalation') logger.info(`[escalate] ${d.ref ?? '-'} route → ${route.to} [${route.rule}] from ${ask.asker.name} (${ask.asker.role})`)
  if (route.to === 'lead' && route.lead) {
    const line = leadRelayLine({ askerName: ask.asker.name, className: ask.class, summary: d.summary, paneId: ask.asker.paneId })
    try {
      const coordinator = routineOwner(route.lead)
      const handle = ptyManager.queueInput(coordinator.sessionId, helperBrief(coordinator.sessionId, line), { source: ATTENTION_SOURCE })
      const decision = await handle.decided
      if (decision.parked) void handle.delivery.catch(() => {})
      logger.info(`relayed to ${route.lead.name}: ${decision.parked ? `parked (${decision.reason ?? 'draft'})` : 'queued'}`)
    } catch (err) {
      logger.warn(`relay to ${route.lead.name} failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (route.to === 'founder') return { ...payload, detail, actions, attention: { to: route.to, rule: route.rule, why: route.why } }
  // Board: visible in-app (Needs you row / toast list), no native notification, no sticky interrupt.
  if (heldByNobody(route)) return { ...payload, detail, actions, attention: { to: route.to, rule: route.rule, why: route.why } }
  return { ...payload, detail, actions, quiet: true, nativeFallback: false, ttlMs: payload.ttlMs === 0 ? 20_000 : payload.ttlMs, attention: { to: route.to, rule: route.rule, why: route.why, lead: route.lead?.name } }
}

export function registerAttentionToastActions(): void {
  registerToastActionPrefix('attention:mute:', (action) => {
    const [, , cls, project] = action.split(':')
    const mute: AttentionMute = { class: cls as AttentionClass, projectId: project && project !== '-' ? project : null, until: Date.now() + MUTE_TODAY_MS, note: 'toast button' }
    void setAttentionMutes([...getAttentionMutesSync(), mute]).then(() => logger.info(`muted ${cls}${mute.projectId ? ` in ${mute.projectId}` : ''} until ${new Date(mute.until).toTimeString().slice(0, 5)}`))
  })
  registerToastActionPrefix('attention:to-lead:', async (action, toastId) => {
    const [, , sessionId, paneId] = action.split(':')
    const pane = tabStore.listActiveAgentPanes().find((p) => p.paneId === paneId)
    const line = leadRelayLine({ askerName: pane?.title || pane?.displayName || 'an agent', className: 'question', summary: '', paneId: paneId && paneId !== '-' ? paneId : null })
    try { await ptyManager.queueInput(sessionId, line, { source: ATTENTION_SOURCE }).decided; logger.info(`toast ${toastId}: sent to lead ${sessionId}`) } catch (err) { logger.warn(`send to lead failed: ${err}`) }
  })
}

export { activeMute, classifyTurnQuestion }
