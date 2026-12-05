import { attentionMetrics, suppressedHistory } from './attention-metrics'
import { classifyNeedsYou, learnable, learnedKindApplies, learnedKindLabel, needsYouAgentKey, needsYouKindKey, notAQuestionAction, parseNotAQuestion, LEARNED_EXPIRY_ACTIVE_DAYS, NOT_A_QUESTION_ACTION, wouldBeAsk, type LearnedRuleRow, type NeedsYouVerdict } from '../../shared/needs-you-class'
import type { AgentNotice } from '../../shared/agent-notification-policy'
import { routingLeadMembership } from '../../shared/lead-membership'
import { leadOfPane } from './lead-ownership'
import { addNeedsYouLearned, getNeedsYouLearnedSync, removeNeedsYouLearned } from './settings'
import { activeDaysSince } from './transcript-archive/active-days'
import { founderActiveDays } from './usage-days'
import { getLogger } from './logger'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'

/**
 * 341, main side of `shared/needs-you-class.ts`. `pushToast` asks `verdictFor` once per agent notice; an item that
 * would have been an ask but is classed otherwise never reaches Needs you or alerts. `rerouteNonAsk` sends it where its
 * class belongs: `health` → this module's ring, read by Workspace Health's live source as findings; `liveness` → a
 * hook-only line to the agent's owner lead (never typed), else the Health ring; `routing` → the log; `status` → the
 * caller emits it as a quiet routine row (history only). The learned "Not a question" rules live in settings.
 */

const logger = getLogger('needs-you')
export const NEEDS_YOU_SOURCE = 'needs-you'

/** The founder's days of use (466 s3); none readable = none counted, so nothing lapses on a missing file. */
function usageDays(): readonly string[] {
  try { return founderActiveDays().days() } catch { return [] }
}
/** 489 s2 (d): days of use since the rule was learned, and how many are left before it lapses. */
const activeDaysLeft = (at: number, days: readonly string[], now: number) => Math.max(0, LEARNED_EXPIRY_ACTIVE_DAYS - activeDaysSince(at, days, now))

/** Learned rules, read through a guard: a suite that mocks settings without them must still emit (fail open to the
 *  classifier). A rule past its days of use is read as absent (489 s2); it stays in settings.json until Undo. */
function learnedRule(agent: string, kind: string): { at: number } | undefined {
  let rule: { at: number } | undefined
  try { rule = getNeedsYouLearnedSync().find((r) => r.agent === agent && r.kind === kind) } catch { return undefined }
  return rule && activeDaysLeft(rule.at, usageDays(), Date.now()) > 0 ? rule : undefined
}
const learned = (agent: string, kind: string): boolean => !!learnedRule(agent, kind)

export function verdictFor(n: AgentNotice | undefined, p: { judge?: unknown; title?: string; detail?: string }): NeedsYouVerdict | null {
  return classifyNeedsYou(n, { judge: !!p.judge, title: p.title, detail: p.detail, learned })
}

/** The "Not a question" button for an ask (null when the notice names no agent to learn about). On an explicit ask it
 *  closes that item and learns nothing (489). */
export function notAQuestionButton(n: AgentNotice, verdict: NeedsYouVerdict, attentionKey?: string): { label: string; action: string } | null {
  if (!verdict.ask) return null
  const agent = needsYouAgentKey(n)
  return agent ? { label: 'Not a question', action: notAQuestionAction(agent, needsYouKindKey(n, verdict.kind), attentionKey, { learn: learnable(verdict) }) } : null
}

/** 489 (b): what the poster of an item kept off Needs you is told, instead of "surfaced: needs-you". */
export function suppressedReport(verdict: Extract<NeedsYouVerdict, { ask: false }>): { rule: string; cls: string; note: string; learnedAt?: number; surfaced?: string } {
  const at = verdict.learned ? learnedRule(verdict.learned.agent, verdict.learned.kind)?.at : undefined
  const note = verdict.rule === 'undeclared-escalation'
    ? 'Workspace kept this off Needs you: it declares no need. The founder has not seen it; escalate again with need (decision, secret, payment, legal, real-world, publish or review).'
    : `Workspace kept this off Needs you (${verdict.rule}); the founder has not seen it.`
  return { rule: verdict.rule, cls: verdict.cls, note, ...(at !== undefined ? { learnedAt: at } : {}) }
}

/** 489 s2 (c, e): every learned rule as Settings lists it, newest first; `paneId` narrows it to that pane's own. */
export function learnedRules(opts: { paneId?: string } = {}, now = Date.now()): LearnedRuleRow[] {
  let rules: Array<{ agent: string; kind: string; at: number; label?: string }> = []
  try { rules = getNeedsYouLearnedSync() } catch { return [] }
  if (opts.paneId) rules = rules.filter((r) => r.agent === `pane:${opts.paneId}`)
  const days = usageDays()
  let hidden: ReturnType<typeof suppressedHistory> = []
  try { hidden = suppressedHistory() } catch { /* no audit: counts read 0 */ }
  return rules.map((r) => {
    const left = activeDaysLeft(r.at, days, now)
    const inert = !learnedKindApplies(r.kind)
    const mine = hidden.filter((e) => e.agent === r.agent && e.source === r.kind && e.at >= r.at)
    return { agent: r.agent, kind: r.kind, kindLabel: learnedKindLabel(r.kind), name: ruleAgentName(r.agent, r.label), learnedAt: r.at,
      active: !inert && left > 0, inert, activeDaysLeft: left, hidden: mine.length, ...(mine.length ? { lastHiddenAt: mine[mine.length - 1].at } : {}) }
  }).sort((a, b) => b.learnedAt - a.learnedAt)
}
function ruleAgentName(agent: string, label?: string): string {
  const paneId = agent.startsWith('pane:') ? agent.slice('pane:'.length) : undefined
  try {
    const pane = paneId ? tabStore.findPaneById?.(paneId) : undefined
    const name = pane ? tabStore.getTabDisplayName?.(pane.tabId) : undefined
    if (name) return name
  } catch { /* named by its key */ }
  return label || (paneId ? `pane ${paneId.slice(0, 8)}` : agent)
}
/** 489 s2 (c): the founder's Undo on one rule. */
export async function forgetLearnedNotAsk(agent: string, kind: string): Promise<boolean> {
  const removed = await removeNeedsYouLearned({ agent, kind })
  logger.info(`not a question: ${agent} × ${kind} ${removed ? 'forgotten (Undo in Settings)' : 'was not learned'}`)
  return removed
}

export type NotAQuestionRule = { agentKey: string; kindKey: string; attentionKey?: string }
const notAskListeners = new Set<(rule: NotAQuestionRule) => void>()
/** 341 r3 (verdict r2 P2): the producer of an item that has its own life (a judge card) retires it when it is marked. */
export function onNotAQuestion(fn: (rule: NotAQuestionRule) => void): () => void {
  notAskListeners.add(fn)
  return () => { notAskListeners.delete(fn) }
}

/** The click: remember (agent, kind) when the ask was inferred, then close the item it was pressed on, and tell its
 *  producer. On an explicit ask nothing is remembered (489): the click closes that one item. */
export async function learnNotAQuestion(action: string, resolve: (attentionKey: string) => void): Promise<boolean> {
  const rule = parseNotAQuestion(action)
  if (!rule) return false
  if (rule.learn) {
    await addNeedsYouLearned({ agent: rule.agentKey, kind: rule.kindKey })
    logger.info(`not a question: ${rule.agentKey} × ${rule.kindKey} learned; its inferred asks of this kind are no longer asks`)
  } else logger.info(`not a question: ${rule.agentKey} × ${rule.kindKey} is an explicit ask: this item closes, nothing is learned`)
  try { attentionMetrics().record({ kind: 'not-needed', key: rule.attentionKey ?? rule.agentKey, source: rule.kindKey, rule: 'human:not-a-question' }) } catch (err) { logger.warn('feedback audit failed', err) }
  if (rule.attentionKey) resolve(rule.attentionKey)
  for (const fn of notAskListeners) {
    try { fn(rule) } catch (err) { logger.warn('not a question: a producer failed to retire its item', err) }
  }
  return true
}
export { NOT_A_QUESTION_ACTION }

// ── Health ────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface ReroutedNotice { key: string; cls: 'health' | 'liveness'; title: string; detail?: string; agent: string; projectId?: string; paneId?: string; sessionId?: string; at: number; rule: string }
const HEALTH_RING_MAX = 200
/** Kept this long for Health; the producer re-raises a problem that persists (perma: once per episode). */
export const REROUTED_HEALTH_MS = 6 * 60 * 60_000
const ring = new Map<string, ReroutedNotice>()

/** What Workspace Health shows as findings (live-source `reroutedNotices`), newest last. */
export function reroutedNotices(now = Date.now()): ReroutedNotice[] {
  for (const [k, r] of ring) if (now - r.at > REROUTED_HEALTH_MS) ring.delete(k)
  return [...ring.values()]
}
/** A producer's problem is over (its incident resolved): the finding goes too. */
export function clearRerouted(key: string): void { ring.delete(key) }

const relayed = new Map<string, number>()
const RELAY_REPEAT_MS = 60 * 60_000

type Emit = { title: string; detail?: string; source?: { domainId?: string; tabId?: string; domainName?: string; tabName?: string }; agentNotice?: AgentNotice }

/** The agent's owner lead: its pane's lead (spawn chain → fleet chief → project lead), else, for an agent with no pane
 *  yet (a perma agent before its first turn), the project's most recently active lead. */
function ownerLead(n: AgentNotice, projectId: string | undefined): { sessionId: string; name: string } | undefined {
  const rows = tabStore.listActiveAgentPanes()
  const name = (paneId: string) => { const r = rows.find((p) => p.paneId === paneId); return r?.title || r?.displayName || r?.tabTitle || 'its lead' }
  if (n.paneId) {
    const lead = leadOfPane(n.paneId, rows)
    return lead ? { sessionId: lead.sessionId, name: name(lead.paneId) } : undefined
  }
  if (!projectId) return undefined
  const lead = rows.filter((r) => r.domainId === projectId && routingLeadMembership(r) !== null).sort((a, b) => b.lastActivityMs - a.lastActivityMs)[0]
  return lead ? { sessionId: lead.sessionId, name: name(lead.paneId) } : undefined
}

/**
 * Where a non-ask goes. Returns true when it was fully handled (nothing to emit), false when the caller should still
 * emit it as a quiet routine row (`status`).
 */
export function rerouteNonAsk(payload: Emit, verdict: Extract<NeedsYouVerdict, { ask: false }>, now = Date.now()): boolean {
  const n = payload.agentNotice
  const agentName = payload.source?.tabName ?? (n ? needsYouAgentKey(n) : undefined) ?? 'an agent'
  const text = payload.detail ? `${payload.title}: ${payload.detail}` : payload.title
  logger.info(`${verdict.cls} [${verdict.rule}] kept off Needs you: ${agentName} · ${text.slice(0, 160)}`)
  // 489 (f): the log rotates within hours; the audit keeps what each learned rule hid (no titles, by the audit's rule).
  if (verdict.learned) {
    const at = learnedRule(verdict.learned.agent, verdict.learned.kind)?.at
    try { attentionMetrics().record({ kind: 'suppressed', key: n?.incidentId ?? verdict.learned.agent, source: verdict.learned.kind, rule: verdict.rule, agent: verdict.learned.agent, ...(at !== undefined ? { learnedAt: at } : {}) }) } catch (err) { logger.warn('suppression audit failed', err) }
  }
  if (verdict.cls === 'routing') return true
  if (verdict.cls === 'status') return false
  const key = n?.incidentId ?? `${n?.paneId ?? n?.sessionId ?? '-'}:${payload.title}`
  if (verdict.cls === 'liveness' && n) {
    let lead: ReturnType<typeof ownerLead>
    try { lead = ownerLead(n, payload.source?.domainId) } catch { lead = undefined }
    if (lead && lead.sessionId !== n.sessionId) {
      const at = relayed.get(`${key}\u0000${lead.sessionId}`)
      if (at === undefined || now - at > RELAY_REPEAT_MS) {
        relayed.set(`${key}\u0000${lead.sessionId}`, now)
        if (relayed.size > 500) relayed.delete(relayed.keys().next().value!)
        const line = `[liveness] ${agentName}: ${text.replace(/\s+/g, ' ').slice(0, 400)} (Workspace sent this to you, its lead, not to the founder: restart or re-brief it, or escalate with a declared need if only he can act.)`
        try {
          const handle = ptyManager.queueInput(lead.sessionId, line, { source: NEEDS_YOU_SOURCE, hookOnly: true })
          void handle.delivery?.catch?.(() => {})
          logger.info(`liveness → ${lead.name} (hook-only line)`)
        } catch (err) { logger.warn(`liveness relay to ${lead.name} failed: ${err instanceof Error ? err.message : String(err)}`) }
      }
      return true
    }
  }
  ring.set(key, { key, cls: verdict.cls, title: payload.title, ...(payload.detail ? { detail: payload.detail } : {}), agent: agentName,
    ...(payload.source?.domainId ? { projectId: payload.source.domainId } : {}), ...(n?.paneId ? { paneId: n.paneId } : {}), ...(n?.sessionId ? { sessionId: n.sessionId } : {}),
    at: now, rule: verdict.rule })
  if (ring.size > HEALTH_RING_MAX) ring.delete(ring.keys().next().value!)
  return true
}

export { wouldBeAsk }
