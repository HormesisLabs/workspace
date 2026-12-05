import type { AgentNotice } from './agent-notification-policy'
import { type FounderOnly } from './question-routing'
import { judgeAttentionKey, type JudgeCard } from './judge'

/**
 * 341 (founder, 5 Oct: "still getting notifications from agents that don't need a response, mostly Codex"): what may
 * reach Needs you as an ASK, by declaration, not by default. Before, anything an agent or the system emitted with
 * `kind: 'question'` or an `explicit-escalation` basis became "<agent> asks: …" with Open to answer: a perma agent's
 * delivery receipt ("typed, but the agent read none of it"), its liveness check (339), a judge card logged as
 * `unspecified-agent-event`. Only four kinds are asks:
 *   - `question`: a real AskUserQuestion / Codex request_user_input, a turn that ENDED on a question to the human, or a
 *     worker's question its owner handed over;
 *   - `permission`: a prompt in the pane only the human can answer (a native permission, a Claude dialog);
 *   - `judge`: a judge card;
 *   - `escalation`: an explicit escalate WITH a declared need (`EscalationNeed`). Undeclared prose is status.
 * Actual interruption additionally requires the attention admission rule.
 * Everything else gets a non-ask class with a destination: `health` (delivery and receipt problems → Workspace Health),
 * `liveness` (an agent late or stopped → its owner lead, else Health), `routing` (nowhere), `status` (card state and the
 * quiet history only). A notice with no producer stamp at all (`unspecified-agent-event`) is never an ask.
 * Pure: main (toast.ts) enforces it, the renderer and the replay read it.
 */

export type AskKind = 'question' | 'permission' | 'judge' | 'escalation'
export const ESCALATION_NEEDS = ['decision', 'secret', 'payment', 'legal', 'real-world', 'publish', 'review'] as const
export type EscalationNeed = typeof ESCALATION_NEEDS[number]
export type NonAskClass = 'health' | 'liveness' | 'routing' | 'status'

/** A producer's declaration (main-owned; `tasks.escalate` validates the agent's `need` before it lands here). */
export type NeedsYouDeclaration =
  | { ask: AskKind; need?: EscalationNeed }
  | { nonAsk: NonAskClass; why?: string }

/** `calm` (671): an inferred ask whose agent's own report says it is not blocked. It stays an ask, in Needs you with its
 *  text and its "Not a question", but never a card, a sound or a banner. The value is the rule, `osc7501:<state>`. */
export type NeedsYouVerdict =
  | { ask: true; kind: AskKind; need?: EscalationNeed; rule: string; calm?: string }
  | { ask: false; cls: NonAskClass; rule: string; learned?: { agent: string; kind: string } }

/** 671: an agent's own OSC 7501 report (Program Status Protocol rev 0.4), as main hands it over. msg is never carried. */
export interface AgentReport {
  state: 'idle' | 'working' | 'done' | 'blocked' | 'error'
  /** With `blocked` only. The spec: permission = an approval, question = the user must type an answer, auth = a login. */
  kind?: 'permission' | 'question' | 'auth'
}
/** Does the report itself say the human must answer? Only `blocked` with a question or a permission. A kindless blocked
 *  (Claude 2.1.329's usage-limit dialog sends msg "dialog open") and `auth` (a sign-in) are not questions (671 D2). */
export const reportAsks = (r: AgentReport): boolean => r.state === 'blocked' && (r.kind === 'question' || r.kind === 'permission')
/** The inferred asks a report may calm: a turn that ENDED on what reads as a question or a go-ahead, and a prose founder
 *  route. Never a refusal turn-end (a refused tool call, the closest thing to a permission: kept loud, 671 D1(c)), and
 *  never an explicit ask (a prompt, AskUserQuestion, request_user_input, a judge card, a declared escalation). */
const REPORT_CALMS: ReadonlySet<string> = new Set(['turn-end:question', 'turn-end:go-ahead', 'founder-route'])
export function reportCalms(verdict: NeedsYouVerdict, report: AgentReport | undefined): boolean {
  return !!report && verdict.ask && REPORT_CALMS.has(verdict.rule) && !reportAsks(report)
}

/** 671 D3: where an ask came from, in words for its row. Read from the verdict's rule, so it can never disagree with it. */
export type AskSource = 'prompt' | 'last-message' | 'declared'
export function askSource(verdict: Extract<NeedsYouVerdict, { ask: true }>): AskSource {
  if (verdict.rule.startsWith('turn-end:') || verdict.rule === 'founder-route') return 'last-message'
  if (['native-prompt', 'agent-dialog', 'prompt', 'ask-user-question', 'direct-user'].includes(verdict.rule) || verdict.rule === 'declared:permission') return 'prompt'
  return 'declared'
}

/** Producer stamps (`AgentNotice.sourceEvent`) the classifier reads. */
export const JUDGE_CARD_EVENT = 'judge-card'
export const TASKS_ESCALATE_EVENT = 'tasks-escalate'
export const LANE_ESCALATED_EVENT = 'lane-escalated'
export const PERMA_EVENT = 'perma-agent'
const COMPONENT_FOR_HUMAN_EVENT = 'component-for-human' // = shared/component-for-human.ts (not imported: that module pulls UI types)

/** A perma agent's supervisor notice (incident `perma:<root>::<id>:<kind>`) is never an ask: a late output is liveness
 *  (its owner lead, 339); a turn or brief that did not land, a spawn or wake that failed, an unreadable brief are
 *  delivery and health problems. */
export function permaNeedsYou(incidentId: string): NeedsYouDeclaration {
  return { nonAsk: /:liveness$/.test(incidentId) ? 'liveness' : 'health' }
}

export function isEscalationNeed(v: unknown): v is EscalationNeed {
  return typeof v === 'string' && (ESCALATION_NEEDS as readonly string[]).includes(v)
}

const FOUNDER_ONLY_NEED: Record<FounderOnly, EscalationNeed> = { secret: 'secret', money: 'payment', legal: 'legal', 'real-world': 'real-world', publish: 'publish' }

/** The need a producer DECLARED on this notice (`tasks.escalate`'s `need`), if any. */
export function declaredNeed(n: Pick<AgentNotice, 'needsYou'>): EscalationNeed | undefined {
  const d = n.needsYou
  return d && 'ask' in d && isEscalationNeed(d.need) ? d.need : undefined
}

/**
 * 341 r2 (verdict P1, backlog 299): a DECLARED founder-only need (secret, payment, legal, real-world, publish) skips
 * the lead whatever the text says; prose (`founderOnlyAsk`, `founderTopic`) is only the fallback for an undeclared ask.
 */
export function declaredFounderOnly(n: Pick<AgentNotice, 'needsYou'>): FounderOnly | null {
  const need = declaredNeed(n)
  if (!need) return null
  return (Object.keys(FOUNDER_ONLY_NEED) as FounderOnly[]).find((k) => FOUNDER_ONLY_NEED[k] === need) ?? null
}

/**
 * Would the pre-341 pipeline have made this an ask? (A question or permission kind, or any human-request basis.)
 * Only these are re-classed; a routine or failure notice without a human basis keeps its path untouched.
 */
export function wouldBeAsk(n: Pick<AgentNotice, 'kind' | 'humanRequest'> | undefined): boolean {
  return !!n && (n.kind === 'question' || n.kind === 'permission' || !!n.humanRequest)
}

/** The agent half of a learned "Not a question" rule: the most stable name the notice carries. A perma agent has no
 *  pane before its first turn, so its incident (`perma:<root>::<id>:<kind>`) names it. */
export function needsYouAgentKey(n: Pick<AgentNotice, 'paneId' | 'sessionId' | 'conversationId' | 'incidentId' | 'runId' | 'nodeId'>): string | undefined {
  const perma = n.incidentId?.match(/^(perma:.+::[^:]+):[^:]+$/)
  if (perma) return perma[1]
  if (n.paneId) return `pane:${n.paneId}`
  if (n.runId && n.nodeId) return `node:${n.runId}:${n.nodeId}`
  if (n.sessionId) return `session:${n.sessionId}`
  if (n.conversationId) return `conversation:${n.conversationId}`
  return undefined
}

/** The kind half: what the item claimed to be and who produced it ("question:claude-hook:notification"). */
export function needsYouKindKey(n: Pick<AgentNotice, 'kind' | 'sourceEvent' | 'humanRequest'>, claimed?: AskKind): string {
  return `${claimed ?? (n.humanRequest?.basis === 'explicit-escalation' ? 'escalation' : n.kind)}:${n.sourceEvent ?? 'unspecified-agent-event'}`
}

export interface NeedsYouContext {
  /** The payload carries a judge card. */
  judge?: boolean
  title?: string
  detail?: string
  /** A learned "Not a question" for (agent, kind): the founder said this agent's items of this kind need no answer.
   *  Read for inferred asks only (489, `learnable`). */
  learned?: (agentKey: string, kindKey: string) => boolean
}

/**
 * 489 (the agent, 25 Oct): may a learned "Not a question" demote this ask? Only an INFERRED one: a turn that ended on what
 * reads as a question (a refusal turn-end included), a prose founder route. An explicit ask (a judge card, a declared
 * escalation, a prompt or dialog in the pane, AskUserQuestion, request_user_input, a lead's hand-over) blocks an agent and
 * is never demoted: on 25 Oct one click on two stale picks withdrew a blocking release card 8 h 42 m later.
 */
export function learnable(verdict: NeedsYouVerdict): boolean {
  return verdict.ask && (verdict.rule.startsWith('turn-end:') || verdict.rule === 'founder-route')
}

/** What this item is, before anyone routes it. Null for a payload that is no agent notice (system toasts keep their path). */
export function classifyNeedsYou(n: AgentNotice | undefined, ctx: NeedsYouContext = {}): NeedsYouVerdict | null {
  if (!n) return null
  const verdict = classify(n, ctx)
  // 5: the founder's "Not a question" outranks every inference, for that agent and kind only (489: inferences only).
  if (verdict.ask && ctx.learned && learnable(verdict)) {
    const agent = needsYouAgentKey(n)
    const kind = needsYouKindKey(n, verdict.kind)
    if (agent && ctx.learned(agent, kind)) return { ask: false, cls: 'status', rule: 'learned:not-a-question', learned: { agent, kind } }
  }
  // 671 (founder, 20 Nov: "questions that aren't questions"; PM ruling D1): the agent's own word outranks the guess. On
  // 19-20 Nov 3 of the 5 false asks were a lead's status report read as a go-ahead while its report said `done`, and every
  // rule he taught since 24 Oct is of this kind. After the learned rule: what he taught removes it, this only quiets it.
  if (verdict.ask && n.agentReport && reportCalms(verdict, n.agentReport)) return { ...verdict, calm: `osc7501:${n.agentReport.state}` }
  return verdict
}

function classify(n: AgentNotice, ctx: NeedsYouContext): NeedsYouVerdict {
  const d = n.needsYou
  if (d && 'nonAsk' in d) return { ask: false, cls: d.nonAsk, rule: `declared:${d.nonAsk}` }
  if (ctx.judge || n.incidentId?.startsWith('judge:') || n.sourceEvent === JUDGE_CARD_EVENT) return { ask: true, kind: 'judge', rule: 'judge-card' }
  if (d && 'ask' in d) return { ask: true, kind: d.ask, ...(d.need ? { need: d.need } : {}), rule: `declared:${d.ask}${d.need ? `:${d.need}` : ''}` }
  const basis = n.humanRequest?.basis
  // A prompt in the pane: a native permission (Claude or Codex, after its auto-review hold), a lead that could not
  // approve and handed it back, a Claude dialog (trust, login) that only keys in the pane answer.
  if (n.kind === 'permission' && (basis === 'native-permission' || basis === 'explicit-escalation' || !!n.legacyCodexPermission)) return { ask: true, kind: 'permission', rule: 'native-prompt' }
  if (n.sourceEvent === 'agent-dialog') return { ask: true, kind: 'permission', rule: 'agent-dialog' }
  if (n.sourceEvent === 'agent-stopped') return { ask: false, cls: 'liveness', rule: 'agent-stopped' }
  if (n.sourceEvent === COMPONENT_FOR_HUMAN_EVENT) return { ask: true, kind: 'escalation', need: 'review', rule: 'look-at' }
  // 3: a Codex turn end (its Stop, or its notify) is never an ask, even when the last line reads as one: the card's
  // state says it is waiting. Codex's own prompts (PermissionRequest, request_user_input) carry a basis and pass above.
  if (/^codex-hook:(?:stop|notification|notify)\b/i.test(n.sourceEvent ?? '') && basis !== 'native-permission' && basis !== 'direct-user') return { ask: false, cls: 'status', rule: 'codex-turn-end' }
  if (n.kind === 'question') {
    // A question the pane is stopped on: AskUserQuestion (native hook), Codex request_user_input (direct-user).
    if (basis === 'native-permission' || basis === 'direct-user') return { ask: true, kind: 'question', rule: basis === 'direct-user' ? 'direct-user' : 'ask-user-question' }
    if (n.questionCoordinator?.stage === 'handed-to-human') return { ask: true, kind: 'question', rule: 'owner-handover' }
    // A turn that ENDED on a question to the reader (agent-question.turnWait, at the Stop route).
    if (n.turnWait?.stated && n.turnWait.asksNothing === true) return { ask: false, cls: 'status', rule: 'stated-wait' }
    if (n.turnWait) return { ask: true, kind: 'question', rule: `turn-end:${n.turnWait.kind}` }
    if (basis === 'founder-route') return { ask: true, kind: 'question', rule: 'founder-route' }
  }
  if (basis === 'explicit-escalation') return { ask: false, cls: 'status', rule: 'undeclared-escalation' }
  if (n.kind === 'permission') return n.sourceEvent ? { ask: true, kind: 'permission', rule: 'prompt' } : { ask: false, cls: 'status', rule: 'unspecified-agent-event' }
  // An agent's own toast that happens to read like a question is an outcome line (asks go through escalate or
  // AskUserQuestion), and a notice with no producer stamp never alerts.
  if (n.kind === 'question') return { ask: false, cls: 'status', rule: n.sourceEvent ? `undeclared-question:${n.sourceEvent}` : 'unspecified-agent-event' }
  return { ask: false, cls: 'status', rule: n.kind }
}

/** What reaches the founder for each class (DELIVERY.md, the replay and the tests read the same words). */
export const NON_ASK_DESTINATION: Record<NonAskClass, string> = {
  health: 'Workspace Health (a finding), never Needs you',
  liveness: "the agent's owner lead (a draft-safe line), else Workspace Health",
  routing: 'nowhere (the log only)',
  status: 'card state and the quiet history only',
}

/**
 * 4: the line a Needs-you row and its card show: the ask itself, never a routing reason. `why:` clauses (attention
 * routing's reason, appended by older producers) and bare boilerplate headlines are not the question.
 */
export function askText(detail: string | undefined, fallback?: string): string | undefined {
  const strip = (s: string | undefined) => s?.replace(/(?:^|\s*·\s*)why:[^·]*/gi, '').replace(/^\s*·\s*|\s*·\s*$/g, '').trim()
  return strip(detail) || strip(fallback) || undefined
}

/**
 * 341 (4, the agent 5 Oct 13:45: "the agent asks: Requested: mcp hormesis-workspace …"): what an approval asks, in plain
 * words, for "<agent> wants to …": `run: pgrep -fl founder-build`, `use Workspace: memory`, `use github: create issue`,
 * `edit files`. Takes the presentation's action, or a detail that starts "Requested:". Undefined when nothing is named.
 */
export function approvalAsk(action: string | undefined): string | undefined {
  const a = action?.replace(/^\s*Requested:\s*/i, '').split(' · ')[0].trim()
  if (!a) return undefined
  const mcp = /^mcp(?:__|\s+)([A-Za-z0-9_-]+?)(?:__|\s+)([A-Za-z0-9_]+)\b/.exec(a)
  if (mcp) {
    const words = (s: string) => s.replace(/_+/g, ' ').trim()
    const workspace = /^hormesis[-_]workspace$/.test(mcp[1])
    return `use ${workspace ? 'Workspace' : words(mcp[1])}: ${words(workspace ? mcp[2].replace(/^workspace_/, '') : mcp[2])}`
  }
  if (/^apply_patch\b/.test(a)) return 'edit files'
  return `run: ${a}`
}

/** The "Not a question" action (one click, on the toast card and the Needs-you row). Encoded so attention keys
 *  (JSON with colons) survive the TOAST_ACTION round trip. */
export const NOT_A_QUESTION_ACTION = 'needs-you:not-ask:'
/** 375 r5: the founder's "Mark answered" on an item whose asker could not be resumed (transferred to its lead, or with
 *  nobody to take it). Such an item is never closed by anything typed in a pane; this explicit act closes it. */
export const MARK_ANSWERED_ACTION = 'needs-you-mark-answered:'
export function markAnsweredAction(attentionKey: string): string { return MARK_ANSWERED_ACTION + encodeURIComponent(attentionKey) }
/** 438: the founder's "Dismiss" on an item that has no pane to answer in and nothing else that closes it (a notice from a
 *  source with no agent). Every Needs-you row has a working way to clear it; this is the one of last resort. */
export const NEEDS_YOU_DISMISS_ACTION = 'needs-you-dismiss:'
export function needsYouDismissAction(attentionKey: string): string { return NEEDS_YOU_DISMISS_ACTION + encodeURIComponent(attentionKey) }
/** N1 (founder, 3 Dec: "I've already done it, it should be some sort of generic discard"): the founder's "Discard" on an
 *  ask (an escalation or a question, its asker live or gone). It closes that ONE item and nothing else: nothing is typed
 *  into any pane and no rule is learned ("Not a question" mutes the agent's future asks; this does not). Secret cards
 *  (Decline), decision cards (their buttons) and permission prompts (Allow / Deny) are refused by main. */
export const NEEDS_YOU_DISCARD_ACTION = 'needs-you-discard:'
export function needsYouDiscardAction(attentionKey: string): string { return NEEDS_YOU_DISCARD_ACTION + encodeURIComponent(attentionKey) }
/** `learn: false` (489): the button is on an explicit ask, so the click closes that item and teaches nothing. */
export function notAQuestionAction(agentKey: string, kindKey: string, attentionKey?: string, opts: { learn?: boolean } = {}): string {
  return NOT_A_QUESTION_ACTION + encodeURIComponent(JSON.stringify({ a: agentKey, k: kindKey, ...(attentionKey ? { t: attentionKey } : {}), ...(opts.learn === false ? { x: 1 } : {}) }))
}
/** Kinds that are explicit asks whatever produced them: a button rendered before 489 carries no `x` and must not learn. */
const EXPLICIT_KIND = /^(?:judge|permission|escalation):/

/** 489 s2 (d): a learned rule lapses after this many of the founder's days of use since it was learned; a new click on
 *  the same agent × kind renews it, a rule doing its job never does. */
export const LEARNED_EXPIRY_ACTIVE_DAYS = 14
/** Does a rule of this kind still act? Only on inferred asks, which are all `question:` kinds; a judge, escalation or
 *  permission rule (learned before 489) is inert. */
export const learnedKindApplies = (kind: string): boolean => kind.startsWith('question:') && !EXPLICIT_KIND.test(kind)
/** The kind half of a rule in words, for its row in Settings. */
export function learnedKindLabel(kind: string): string {
  if (kind === 'question:claude-hook:stop' || kind === 'question:codex-hook:stop') return 'Questions it ends a turn on'
  if (kind === 'question:claude-hook:permission-denied') return 'Refused tool calls it ends a turn on'
  if (kind.startsWith('judge:')) return 'Decision cards'
  if (kind === 'escalation:secrets-request') return 'Secret requests'
  if (kind === 'escalation:lane-escalated') return 'Lane escalations'
  if (kind.startsWith('escalation:')) return 'Escalations'
  if (kind.startsWith('permission:')) return 'Permission prompts'
  return `Questions (${kind.replace(/^question:/, '')})`
}
/** A learned rule as Settings and `attention.*` show it (main builds it: `learnedRules`, needs-you-reroute.ts). */
export interface LearnedRuleRow {
  agent: string
  kind: string
  kindLabel: string
  /** The agent's tab name, else a short form of its key. */
  name: string
  learnedAt: number
  /** It acts on that agent's inferred asks of this kind: not inert (an explicit kind) and not expired. */
  active: boolean
  inert: boolean
  activeDaysLeft: number
  /** Items it kept off Needs you that the attention audit still holds (eight days), and the latest. */
  hidden: number
  lastHiddenAt?: number
}
/** 341 r3: the learned kind of a judge card, and its row's "Not a question" action, keyed as main keys the card's notice
 *  (judge-service). Pressing it retires that card there; since 489 it learns nothing (a card is an explicit ask). */
export const JUDGE_NOT_ASK_KIND = needsYouKindKey({ kind: 'question', sourceEvent: JUDGE_CARD_EVENT }, 'judge')
export function judgeNotAsk(c: Pick<JudgeCard, 'id' | 'provenance'>): { toastId: string; action: string } | undefined {
  const p = c.provenance
  const agent = needsYouAgentKey({ paneId: p.paneId ?? undefined, sessionId: p.sessionId ?? undefined, runId: p.runId ?? undefined, nodeId: p.nodeId ?? undefined })
  return agent ? { toastId: `judge:${c.id}`, action: notAQuestionAction(agent, JUDGE_NOT_ASK_KIND, judgeAttentionKey(c), { learn: false }) } : undefined
}
export function parseNotAQuestion(action: string): { agentKey: string; kindKey: string; attentionKey?: string; learn: boolean } | null {
  if (!action.startsWith(NOT_A_QUESTION_ACTION)) return null
  try {
    const v = JSON.parse(decodeURIComponent(action.slice(NOT_A_QUESTION_ACTION.length)))
    if (typeof v?.a !== 'string' || !v.a || typeof v?.k !== 'string' || !v.k) return null
    return { agentKey: v.a, kindKey: v.k, ...(typeof v.t === 'string' ? { attentionKey: v.t } : {}), learn: !v.x && !EXPLICIT_KIND.test(v.k) }
  } catch { return null }
}
