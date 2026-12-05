import { createHash, randomUUID } from 'node:crypto'
import { approvalAction, founderClass, FOUNDER_CLASS_LABEL, type FounderClassResult } from '../../shared/approval-class'
import { commandPhrase } from './approval-command-names'
import { matchingCalls, pendingCallIds, resultIds, transcriptOutcome } from '../../shared/approval-transcript'
import { leadAllowable, readFounderAllowRules, tmpRoots, type LeadPolicy } from './approval-allowlist'
import type { TriageDecision } from './approval-triage'
import { recordTriageReceipt } from './approval-triage-receipts'
import type { ApprovalPrefs } from './settings'
import { ALLOW_FOR_AGENT_LABEL } from '../../shared/agent-allow-rules'

/**
 * Approve from map (193): a Claude permission prompt, answered from a card.
 *
 * The CHANNEL is Claude Code's PermissionRequest hook (hook-toast.js
 * `permission`). Measured on 2.1.281 (tmp/next191/193-approve-from-map/probe):
 * the hook runs BESIDE the in-pane dialog, never in front of it — the dialog
 * shows at once, the first answer wins, a hook that prints nothing leaves the
 * dialog exactly as today. So this module can never hide or hold a prompt:
 * every failure (Workspace down, no lead, nobody decides, hook lost) ends with
 * the hook printing nothing and the prompt still in the pane.
 *
 * ROUTING (PM rulings 24 Sep):
 *   not on the lead allowlist (approval-allowlist.ts, r4), or founder-only
 *     (shared/approval-class) → the founder's card at once;
 *   else the agent's lead (the question-owner chain) for `leadWindowMin`
 *     (default 3), then the founder's card;
 *   the card answers for `cardDeadlineMin` (default 10), then closes and
 *   today's "X asks" notice is emitted — never a swallowed request.
 * A lead may ALLOW only what is on the allowlist and outside the founder-only
 * class (re-checked at the moment it allows), and only while
 * `leadMayAllow` is on; it may always deny or hand it up. Every lead decision
 * leaves a founder-visible line quoting the exact command.
 *
 * SUPERSEDES the "leads cannot answer a native permission" rule
 * (permission-coordinator.ts `coordinatorEligible`, agent-toast-routing.ts)
 * for CLAUDE prompts that reach this path. Codex is out of v1: its prompts keep
 * today's observer path untouched (agent-state-route.ts).
 *
 * SETTLEMENT without a decision: the prompted call's tool_result in the
 * transcript (answered in the pane — measured: Yes leaves the hook running,
 * No/Esc KILLS the hook; a turn that ends has every result written), the hook
 * disconnecting, the pane closing, the deadline.
 *
 * HANDED BACK (221): a prompt this path gives back to the pane — every
 * fallback, and every AskUserQuestion — stays WATCHED on the same transcript
 * tick until its tool_result lands or its pane closes, and then `promptGone`
 * retires the founder's item. Before 221 nobody watched a closed episode, and a
 * pane-wide permission item has no other resolver, so a prompt answered after
 * the 10-min deadline left "Needs approval" up for good.
 *
 * WATCH-ONLY (441): a prompt that gets no episode (the founder's own pane, Follow, approvals off, at capacity) still
 * reached him as a plain, pane-wide row, and only the end of the agent's turn retired it, so a Yes in the pane left
 * "Needs you · approve" up for the rest of a long turn. Such a prompt is now watched by its exact call, and the row
 * the routing recorded (`notePlain`) is retired when every prompt it can stand for is answered.
 * r2 (Quill's review, PM rulings): only PROOF binds. A transcript tool_use is CLAIMED exactly once (`claims`), by the
 * watch or episode that proved it its own: pinned at the hook (an unclaimed, unanswered call), or later only a call
 * that was not in the transcript when the watch opened. A Notification names no call, so the row belongs to every
 * prompt that may be its own (the pane's open watch-only prompts), or, when each of those already had its notice, to
 * the calls pending in the transcript that nothing has claimed; neither proved = the row stays (the sweep remains).
 * Recency and insertion order never decide. A late episode takes a row over only through such a call, by its id.
 *
 * ALLOW FOR THIS AGENT (441 r2, founder's pick on card d26222ec): the card's second button stores a rule for the pane
 * (shared/agent-allow-rules.ts, kept in userData by the host). A later hook from that pane that a rule matches is allowed
 * at once, with the rule handed to Claude for its session, and leaves a receipt: no card. Only when the hook comes from
 * the pane's own top-level Claude, proven for this hook (437's identity read, `ownHook`, fail closed): a nested Claude
 * the agent runs is asked as before. Only the founder's own click in the viewer makes a rule; a lead never can.
 *
 * An AskUserQuestion is the dialog itself — a QUESTION for the human, never a
 * permission: no card (there is nothing to approve), no lead; its Notification
 * is handed back at once, marked as the question it is.
 */

export type ApprovalStage = 'lead' | 'founder'
/** `updatedPermissions` (441 r2): Claude permission updates the hook hands over with an allow ("Allow for this agent"). */
export type ApprovalDecision = { behavior: 'allow' | 'deny'; message?: string; by: string; updatedPermissions?: unknown[] }
export type AwaitResult =
  | { status: 'pending' }
  | { status: 'decided'; behavior: 'allow' | 'deny'; message?: string; updatedPermissions?: unknown[] }
  | { status: 'closed'; reason: string }
/** 441 r2: what the hook prints at once for a call a standing rule allows. */
export type StandingDecision = { behavior: 'allow'; updatedPermissions?: unknown[] }

export interface ApprovalPane {
  sessionId: string
  leafId: string
  tabId: string
  /** Who: the agent's identity name (e.g. "the agent"). */
  name: string
  /** Where: the pane's own title (e.g. "Frontend 2"). */
  paneTitle: string
  projectId: string | null
  projectName: string | null
  kind: string | undefined
}
export interface ApprovalLead { paneId: string; sessionId: string; name: string }

export interface ApprovalEpisode {
  id: string
  key: string
  pane: ApprovalPane
  tool: string
  input: unknown
  action: string
  cwd: string | null
  transcriptPath: string | null
  toolUseId: string | null
  founder: FounderClassResult | null
  lead: ApprovalLead | null
  stage: ApprovalStage
  /** Why the founder has it — the card says it. */
  why: string | null
  createdAt: number
  /** The current stage ends here (lead window, then card deadline). */
  stageDeadlineAt: number
  cardId: string | null
  decision: ApprovalDecision | null
  closed: string | null
  /** 441 r2: Claude's own `permission_suggestions` for this prompt (the hook's input), for a rule's pattern. */
  suggestions?: unknown
  /** 441 r2: the card offers "Allow for this agent" (the call may have a standing allow). */
  offerRule?: boolean
}

export interface ApprovalDeps {
  /** Bounded proxy; called only after native hook identity and the authority gate pass. */
  triage?(ep: ApprovalEpisode): Promise<TriageDecision>
  triageCurrent?(ep: ApprovalEpisode, decision: TriageDecision): boolean
  now(): number
  prefs(): ApprovalPrefs
  pane(sessionId: string): ApprovalPane | null
  /** 'user' / 'follow' panes are the human's own: no card, today's path. */
  relationship(leafId: string): string | null
  owner(leafId: string): Promise<ApprovalLead | null>
  /** The lead is itself stuck on a prompt: skip it. */
  blocked(sessionId: string): boolean
  /** 296: the lead's message, PUSHED through its own Claude hooks (263/277: next tool, end of turn, or a wake when
   *  idle) — never typed into its terminal, and withdrawn if the lead stage is over before a hook takes it.
   *  False when the pane cannot take one. */
  wakeLead(ep: ApprovalEpisode, text: string): boolean
  postCard(ep: ApprovalEpisode, text: { title: string; question: string; body: string }, expiresAt: number): Promise<string | null>
  withdrawCard(cardId: string, reason: string): void
  /** 713: the pane is gone: the card stays his, with nothing left to grant, until he dismisses it. */
  orphanCard?(cardId: string, reason: string): void
  /** A founder-visible line (quiet board item): lead decisions, waiting state. */
  record(ep: ApprovalEpisode, title: string, detail: string, waitingOnLead: boolean): void
  clearRecord(ep: ApprovalEpisode): void
  /** Today's notice for this prompt, when nothing was held back to re-emit. Its incident is `heldIncident(ep)`. */
  fallbackNotice(ep: ApprovalEpisode, why: string): void
  /** 221: a prompt handed back to the pane is gone (answered, dismissed, pane closed): retire its item. */
  promptGone?(ep: ApprovalEpisode, reason: string): void
  /** 441: retire the plain row `notePlain` recorded (its attention key): its prompts are gone, or an episode took it
   *  over. `ep`: the prompt that settled it last (null when a pending call it held did). */
  retirePlain?(attentionKey: string, ep: ApprovalEpisode | null, reason: string): void
  readTranscript(path: string): string[]
  log(event: string, fields: Record<string, unknown>): void
  /** 441 r2: the pane's standing "Allow for this agent" rule that allows this call, if any. */
  standingAllow?(pane: ApprovalPane, tool: string, input: unknown): { ruleId: string; decision: StandingDecision } | null
  /** 441 r2: is the Claude that ran this hook the pane's own top-level Claude, proven for THIS hook (437's identity
   *  read)? Anything unproven is false: a standing rule never answers it. */
  ownHook?(pane: ApprovalPane, caller: { sessionId?: string; claudePid?: number }): Promise<boolean>
  /** 441 r2: an auto-allow's receipt. */
  standingUsed?(ruleId: string, ep: ApprovalEpisode): void
  /** 441 r2: may this call get a standing allow at all (never founder-class)? The card offers the button only then. */
  canOfferRule?(ep: ApprovalEpisode): boolean
  /** 441 r2: the founder clicked "Allow for this agent": store the rule. Its decision for the hook, or null (none made). */
  addRule?(ep: ApprovalEpisode): StandingDecision | null
  /** What a lead may allow for this episode (r4). Default: the founder's live
   *  allow rules, writes in tmp only, the hook's cwd. */
  leadPolicy?(ep: ApprovalEpisode): LeadPolicy
}

/** The founder's reason for this call, or null when a lead may allow it:
 *  the denylist vetoes, and anything off the allowlist is the founder's. */
export function founderGate(tool: string, input: unknown, policy: LeadPolicy): FounderClassResult | null {
  const denied = founderClass(tool, input)
  if (denied) return denied
  const allowed = leadAllowable(tool, input, policy)
  return allowed.ok ? null : { cls: 'unlisted', why: allowed.why }
}

/** Grace for a permission_prompt Notification that beats its own PermissionRequest hook (both fire at dialog time). */
export const NOTICE_ABSORB_GRACE_MS = 1500
/** A hook re-polls within this; longer without an await means the hook is gone. */
export const HOOK_GONE_GRACE_MS = 4000
export const TRANSCRIPT_POLL_MS = 2000
/** A decision reached while no hook poll was attached must be collected by the
 *  hook's next poll within this; the hook re-polls at once, so this is slack. */
export const COLLECT_GRACE_MS = 8000
/** How long a finished outcome is kept for a late poll (r2: nothing is lost between polls). */
export const OUTCOME_TTL_MS = 30 * 60_000
const OUTCOME_CAPACITY = 256
/** Long-poll cap per await, under undici's 300 s header timeout (same as judge await). */
export const AWAIT_MAX_MS = 240_000
export const OPEN_APPROVAL_CAPACITY = 64
/** Tools whose "permission" prompt is a question for the human (221). */
export const QUESTION_TOOLS: ReadonlySet<string> = new Set(['AskUserQuestion'])
/** How long a prompt handed back to the pane is watched for its answer; after
 *  that the item stays up (never cleared on a guess) and ages out as today. */
export const WATCH_TTL_MS = 12 * 60 * 60_000
const WATCH_CAPACITY = 256
/** r2 (verifier E, P5): a question's own Notification can repeat; once its item is up, or for this long after the
 *  answer, a further one for the pane is that same question — swallowed, never a second, uncleared item. */
export const QUESTION_REPEAT_GRACE_MS = 5_000
/** 441 r2: tool_use ids remembered as claimed (oldest out first). */
const CLAIM_CAPACITY = 2048
const rowClaim = (sessionId: string): string => `row:${sessionId}`

/** A finished episode, kept so the next poll hears its outcome (verifier B r1:
 *  a decision between two long-polls used to vanish). */
type Outcome = { entry: Entry; out: AwaitResult; delivered: boolean; at: number; collect?: ReturnType<typeof setTimeout> }

/** How a held notice is handed back: under the prompt's own incident, so its
 *  answer can retire it, and as a question when the prompt is one (221). */
export type HeldNotice = {
  incidentId: string
  question: boolean
  /** 296: the exact command, so the founder's card names it (the held Notification only says "to use Bash"). */
  detail?: string
  /** 296: the lead it waited on first, so the card names it ("couldn't approve (lead: X)"). */
  lead?: ApprovalLead
  /** 341 (4): an AskUserQuestion's own question text (its tool input), so the card shows the question. */
  ask?: string
}

/** 341: the first question an AskUserQuestion input asks (`questions[0].question`, else `question`), trimmed. */
export function askUserQuestionText(input: unknown): string | undefined {
  const i = input as { questions?: Array<{ question?: unknown }>; question?: unknown } | null
  const q = Array.isArray(i?.questions) ? i!.questions[0]?.question : i?.question
  if (typeof q !== 'string' || !q.trim()) return undefined
  const more = Array.isArray(i?.questions) && i!.questions.length > 1 ? ` (+${i!.questions.length - 1} more)` : ''
  return `${q.trim().replace(/\s+/g, ' ').slice(0, 400)}${more}`
}
/** Distinct from the waiting record's `approval:<id>`, which closing resolves just before the hand-back. */
/** 713: why an episode closes when its pane is gone: its card is orphaned, never withdrawn. */
export const PANE_CLOSED = 'the agent\'s pane closed'
export const HELD_SUFFIX = ':in-pane'
/** 296: how much of the command a handed-back notice carries (the card shortens it further; the pane has it whole). */
export const HELD_DETAIL_MAX = 2000
export const heldIncident = (ep: ApprovalEpisode): string => `approval:${ep.id}${HELD_SUFFIX}`

type Entry = {
  ep: ApprovalEpisode
  waiters: Set<(r: AwaitResult) => void>
  /** Today's "X asks" notice, held back while the card path owns the prompt. */
  absorbed: ((held: HeldNotice) => void) | null
  stageTimer?: ReturnType<typeof setTimeout>
  goneTimer?: ReturnType<typeof setTimeout>
  awaiting: number
}

/** A prompt back in the pane's hands. `shown`: the founder has an item for it. `plain` (441): a watch-only prompt,
 *  whose item is the pane's plain row. `known` (r2): the matching calls already in the transcript when it opened (none
 *  of them is its own unless pinned then); undefined = unreadable then, so only a call first seen unanswered. `noticed`:
 *  a Notification came while it was open. */
type Watch = { ep: ApprovalEpisode; until: number; question: boolean; shown: boolean; plain?: boolean; known?: Set<string>; noticed?: boolean }
/** 441 r2: the pane's plain permission row and the prompts it can stand for: `members` (watch-only prompts) and `calls`
 *  (pending transcript calls it claimed). Retired when both are empty; `unknown` (nothing proved) is never retired here. */
type PlainRow = { key: string; members: Set<string>; calls: Set<string>; path: string | null; unknown: boolean }

export class PermissionApprovals {
  private open = new Map<string, Entry>()
  private watching = new Map<string, Watch>()
  /** sessionId → when its last question watch ended (P5). */
  private questionEnded = new Map<string, number>()
  private outcomes = new Map<string, Outcome>()
  private absorbWaiters = new Map<string, Set<() => void>>()
  /** 441: sessionId → its plain permission row. */
  private plain = new Map<string, PlainRow>()
  /** 441 r2: tool_use id → who proved it its own (an episode or watch id, or `row:<session>` for a row's pending call). */
  private claims = new Map<string, string>()
  private poller?: ReturnType<typeof setInterval>
  constructor(private d: ApprovalDeps) {}

  list(): ApprovalEpisode[] { return [...this.open.values()].map((e) => e.ep) }
  get(id: string): ApprovalEpisode | null { return this.open.get(id)?.ep ?? null }
  /** Open requests a lead is the current decider for. */
  forLead(sessionId: string): ApprovalEpisode[] { return this.list().filter((e) => e.stage === 'lead' && e.lead?.sessionId === sessionId) }
  /** 296: is this episode still waiting on this lead? The pushed message is withdrawn the moment it is not. */
  awaitsLead(id: string, leadSessionId: string): boolean {
    const ep = this.open.get(id)?.ep
    return !!ep && !ep.closed && ep.stage === 'lead' && ep.lead?.sessionId === leadSessionId
  }

  /** The PermissionRequest hook arrived. Returns the episode, or why the card path does not take it (the hook then prints
   *  nothing), or (441 r2) the decision a standing rule gives at once. */
  async request(body: { paneId?: unknown; tool?: unknown; input?: unknown; cwd?: unknown; transcriptPath?: unknown; sessionId?: unknown; claudePid?: unknown; suggestions?: unknown }): Promise<{ ok: true; ep: ApprovalEpisode } | { ok: false; skip: string; decision?: StandingDecision }> {
    const prefs = this.d.prefs()
    if (!prefs.enabled) return this.watchOnly(body, 'disabled')
    if (typeof body.paneId !== 'string' || !body.paneId || typeof body.tool !== 'string' || !body.tool || body.tool.length > 200) return { ok: false, skip: 'malformed' }
    const pane = this.d.pane(body.paneId)
    if (!pane) return { ok: false, skip: 'unknown-pane' }
    // Codex has its own observer path, untouched in v1.
    if (pane.kind !== 'claude') return { ok: false, skip: 'not-claude' }
    const standing = await this.standing(pane, body)
    if (standing) return standing
    const rel = this.d.relationship(pane.leafId)
    if (rel === 'user' || rel === 'follow') return this.watchOnly(body, 'human-pane')
    const input = body.input && typeof body.input === 'object' ? body.input : {}
    const key = createHash('sha256').update(JSON.stringify([pane.sessionId, body.tool, input])).digest('hex')
    if (QUESTION_TOOLS.has(body.tool)) return this.question(pane, body.tool, input, key, body)
    const existing = [...this.open.values()].find((e) => e.ep.key === key)
    if (existing) return { ok: true, ep: existing.ep }
    if (this.open.size >= OPEN_APPROVAL_CAPACITY) return this.watchOnly(body, 'capacity')
    const tool = body.tool
    const ep = this.episode(pane, tool, input, key, body)
    ep.founder = this.gate(ep)
    try { ep.offerRule = !!this.d.canOfferRule?.(ep) } catch { ep.offerRule = false }
    const entry: Entry = { ep, waiters: new Set(), absorbed: null, awaiting: 0 }
    this.open.set(ep.id, entry)
    this.startPolling()
    this.adoptPlain(ep)
    // A Notification already waiting for this pane can be held back now.
    for (const fn of this.absorbWaiters.get(pane.sessionId) ?? []) fn()
    this.absorbWaiters.delete(pane.sessionId)
    let lead: ApprovalLead | null = null
    if (!ep.founder) {
      try { lead = await this.d.owner(pane.leafId) } catch { lead = null }
      if (lead && (lead.sessionId === pane.sessionId || this.d.blocked(lead.sessionId))) lead = null
    }
    if (ep.closed) return { ok: true, ep } // settled while the owner was looked up
    if (lead && this.d.triage && this.d.prefs().leadMayAllow) {
      const caller = { ...(typeof body.sessionId === 'string' ? { sessionId: body.sessionId } : {}), ...(typeof body.claudePid === 'number' && Number.isInteger(body.claudePid) ? { claudePid: body.claudePid } : {}) }
      try {
        if (await this.d.ownHook?.(pane, caller)) {
          let verdict = await this.d.triage(ep)
          const current = this.d.pane(pane.sessionId)
          const valid = !ep.closed && current?.leafId === pane.leafId && current.kind === 'claude' && !this.gate(ep) && this.d.prefs().enabled && this.d.prefs().leadMayAllow && (!this.d.triageCurrent || this.d.triageCurrent(ep, verdict))
          if (!valid) verdict = { outcome: 'escalate', tier: 3, rule: verdict.rule, reason: 'request, authority or proxy rule changed during triage' }
          this.d.log('approval-triage', { id: ep.id, ...verdict })
          recordTriageReceipt({ ...verdict, id: ep.id, paneId: pane.leafId, at: this.d.now() })
          if (valid) {
            if (verdict.outcome === 'allow' || verdict.outcome === 'deny') {
              this.d.record(ep, `Approval proxy: ${verdict.outcome}`, `Tier ${verdict.tier} · ${verdict.rule}: ${verdict.reason}`, false)
              this.decide(entry, { behavior: verdict.outcome, by: 'Workspace approval proxy', ...(verdict.outcome === 'deny' ? { message: verdict.reason } : {}) })
              return { ok: true, ep }
            }
          }
        }
      } catch { this.d.log('approval-triage-failed', { id: ep.id }) }
      if (ep.closed) return { ok: true, ep }
      ep.founder = this.gate(ep)
      if (ep.founder) lead = null
    }
    if (lead) await this.toLead(entry, lead, prefs)
    else await this.toFounder(entry, ep.founder
      ? `It is ${FOUNDER_CLASS_LABEL[ep.founder.cls]}: ${ep.founder.why}. Only you can allow that.`
      : 'This agent has no lead to decide it.')
    this.d.log('approval-open', { id: ep.id, pane: pane.leafId, tool, stage: ep.stage, lead: lead?.name ?? null, founderClass: ep.founder?.cls ?? null })
    return { ok: true, ep }
  }

  /** 441 r2: a standing rule allows this call, and the hook is the pane's own Claude (proven): the decision, now. */
  private async standing(pane: ApprovalPane, body: { tool?: unknown; input?: unknown; cwd?: unknown; transcriptPath?: unknown; sessionId?: unknown; claudePid?: unknown; suggestions?: unknown }): Promise<{ ok: false; skip: string; decision: StandingDecision } | null> {
    const tool = body.tool as string
    const input = body.input && typeof body.input === 'object' ? body.input : {}
    let rule: ReturnType<NonNullable<ApprovalDeps['standingAllow']>> = null
    try { rule = this.d.standingAllow?.(pane, tool, input) ?? null } catch { rule = null }
    if (!rule) return null
    const caller = { ...(typeof body.sessionId === 'string' ? { sessionId: body.sessionId } : {}), ...(typeof body.claudePid === 'number' && Number.isInteger(body.claudePid) ? { claudePid: body.claudePid } : {}) }
    let own = false
    try { own = this.d.ownHook ? await this.d.ownHook(pane, caller) : false } catch { own = false }
    if (!own) { this.d.log('approval-standing-refused', { pane: pane.leafId, tool, rule: rule.ruleId, why: 'not the pane\'s own Claude (unproven or nested)' }); return null }
    // r3: the identity read was awaited, so decide only on what stands NOW: the same pane, and its current rule (a Remove,
    // a prune or a deleted pane while the read ran means no allow: the call asks).
    const was = rule.ruleId
    const cur = this.d.pane(pane.sessionId)
    rule = null
    if (cur && cur.leafId === pane.leafId && cur.kind === 'claude') { try { rule = this.d.standingAllow?.(cur, tool, input) ?? null } catch { rule = null } }
    if (!rule) { this.d.log('approval-standing-refused', { pane: pane.leafId, tool, rule: was, why: 'the rule or the pane went while its identity was read' }); return null }
    const ep = this.episode(pane, tool, input, '', body)
    ep.closed = 'allowed for this agent'
    ep.decision = { behavior: 'allow', by: 'the founder (allowed for this agent)', ...(rule.decision.updatedPermissions ? { updatedPermissions: rule.decision.updatedPermissions } : {}) }
    try { this.d.standingUsed?.(rule.ruleId, ep) } catch { /* the allow stands; the receipt is advisory */ }
    this.d.log('approval-standing-allowed', { id: ep.id, pane: pane.leafId, tool, rule: rule.ruleId })
    // r3: a Notification names no call, so none is ever taken for this prompt's echo. The allowed call is watched by its
    // exact call instead (as a watch-only prompt): a row its Notification may leave stands for it, and its own
    // tool_result (it runs at once) retires that row.
    this.plainWatch(pane, tool, input, body, 'allowed for this agent')
    return { ok: false, skip: 'allowed-for-agent', decision: rule.decision }
  }

  private episode(pane: ApprovalPane, tool: string, input: unknown, key: string, body: { cwd?: unknown; transcriptPath?: unknown; suggestions?: unknown }): ApprovalEpisode {
    const transcriptPath = typeof body.transcriptPath === 'string' && body.transcriptPath.startsWith('/') && body.transcriptPath.endsWith('.jsonl') ? body.transcriptPath : null
    const now = this.d.now()
    return {
      // 226-r2: whole. Each surface that shows less says so (shownAction); none cuts silently.
      id: randomUUID(), key, pane, tool, input, action: approvalAction(tool, input),
      cwd: typeof body.cwd === 'string' ? body.cwd.slice(0, 1024) : null, transcriptPath, toolUseId: null,
      founder: null, lead: null, stage: 'founder', why: null,
      createdAt: now, stageDeadlineAt: now, cardId: null, decision: null, closed: null,
      ...(body.suggestions !== undefined ? { suggestions: body.suggestions } : {}),
    }
  }

  /** 441: a prompt that gets no episode: the hook prints nothing (the dialog is untouched), and the prompt is watched by
   *  its exact call so its own answer retires the pane's plain row. A body that names no Claude pane is not watched. */
  private watchOnly(body: { paneId?: unknown; tool?: unknown; input?: unknown; cwd?: unknown; transcriptPath?: unknown }, skip: string): { ok: false; skip: string } {
    if (typeof body.paneId !== 'string' || !body.paneId || typeof body.tool !== 'string' || !body.tool || body.tool.length > 200) return { ok: false, skip }
    // A question has its own path (221); with no episode it keeps today's.
    if (QUESTION_TOOLS.has(body.tool)) return { ok: false, skip }
    const pane = this.d.pane(body.paneId)
    if (!pane || pane.kind !== 'claude') return { ok: false, skip }
    const input = body.input && typeof body.input === 'object' ? body.input : {}
    this.plainWatch(pane, body.tool, input, body, skip)
    return { ok: false, skip }
  }

  /** Watch one prompt with no episode by its exact call (see watchOnly); `skip`: why it has none. */
  private plainWatch(pane: ApprovalPane, tool: string, input: unknown, body: { cwd?: unknown; transcriptPath?: unknown }, skip: string): void {
    const key = createHash('sha256').update(JSON.stringify([pane.sessionId, tool, input])).digest('hex')
    const ep = this.episode(pane, tool, input, key, body)
    ep.closed = `watch only: ${skip}`
    // Pinned now when it can be proved: the oldest matching call with no result that nothing has claimed (193: the call
    // is in the transcript when its hook runs, unless the transcript lags). Every matching call already there is
    // `known`: a later tick claims only a newer one, so an older identical call is never this prompt's.
    let known: Set<string> | undefined
    if (ep.transcriptPath) {
      try {
        const calls = matchingCalls(this.d.readTranscript(ep.transcriptPath), ep.tool, ep.input)
        known = new Set(calls.map((c) => c.id))
        const mine = calls.find((c) => !c.answered && this.claimable(c.id, pane.sessionId))
        if (mine) ep.toolUseId = mine.id
      } catch { known = undefined /* unreadable now: only a call first seen unanswered can be proved later */ }
    }
    this.watch(ep, { question: false, shown: false, plain: true, ...(known ? { known } : {}) })
    if (ep.toolUseId) this.claim(ep.toolUseId, ep)
    this.d.log('approval-watch-only', { id: ep.id, pane: pane.leafId, tool: ep.tool, skip, pinned: !!ep.toolUseId })
  }

  private claimable(id: string, sessionId: string): boolean {
    const c = this.claims.get(id)
    return c === undefined || c === rowClaim(sessionId)
  }

  /** `ep` proved the call its own. A call the pane's row held moves to that prompt (a watch joins the row's members). */
  private claim(id: string, ep: ApprovalEpisode): void {
    const row = this.plain.get(ep.pane.sessionId)
    const fromRow = !!row?.calls.delete(id)
    const watch = !!this.watching.get(ep.id)?.plain
    if (fromRow && watch) row!.members.add(ep.id)
    this.claims.delete(id)
    this.claims.set(id, ep.id)
    while (this.claims.size > CLAIM_CAPACITY) this.claims.delete(this.claims.keys().next().value!)
    // An episode proved the row's call its own: its card (or lead line) is that prompt's one item.
    if (fromRow && !watch) this.settleRow(ep.pane.sessionId, ep, 'taken over by its approval episode')
  }

  /** 441: the routing pushed a Claude prompt's notice as a plain row (nothing absorbed it). A Notification names no call,
   *  so the row stands for every prompt that may be its own: the pane's open watch-only prompts, and, when each of those
   *  already had its notice (this one's hook has not come), the transcript's pending calls that nothing has claimed.
   *  Neither: unknown, and only the sweep retires it. `transcriptPath`: the pane's conversation, when known. */
  notePlain(sessionId: string, attentionKey: string, transcriptPath?: string | null): void {
    this.dropRow(sessionId)
    const open = [...this.watching.values()].filter((w) => w.plain && w.ep.pane.sessionId === sessionId)
    const fresh = open.some((w) => !w.noticed)
    for (const w of open) w.noticed = true
    const row: PlainRow = { key: attentionKey, members: new Set(open.map((w) => w.ep.id)), calls: new Set(), path: transcriptPath ?? open.find((w) => w.ep.transcriptPath)?.ep.transcriptPath ?? null, unknown: false }
    if (!fresh) {
      let pending: string[] = []
      if (row.path) { try { pending = pendingCallIds(this.d.readTranscript(row.path)).filter((id) => !this.claims.has(id)) } catch { pending = [] } }
      for (const id of pending) { row.calls.add(id); this.claims.set(id, rowClaim(sessionId)) }
      row.unknown = !pending.length
    }
    this.plain.set(sessionId, row)
    while (this.plain.size > WATCH_CAPACITY) this.dropRow(this.plain.keys().next().value!)
    this.startPolling()
    this.d.log('approval-plain-row', { sessionId, members: row.members.size, calls: row.calls.size, unknown: row.unknown })
  }

  /** A late episode (its hook missed the absorb grace) takes over the plain row only through a call the row holds: the
   *  oldest unanswered matching call, by its id. Then, when the row stands for nothing else, it is retired (one item). */
  private adoptPlain(ep: ApprovalEpisode): void {
    const row = this.plain.get(ep.pane.sessionId)
    if (!row?.calls.size || !ep.transcriptPath) return
    let mine: string | undefined
    try { mine = matchingCalls(this.d.readTranscript(ep.transcriptPath), ep.tool, ep.input).find((c) => !c.answered && row.calls.has(c.id))?.id } catch { return }
    if (!mine) return
    ep.toolUseId = mine
    this.claim(mine, ep)
  }

  /** Forget the pane's row (a newer notice replaces it): its pending-call claims go with it. */
  private dropRow(sessionId: string): void {
    const row = this.plain.get(sessionId)
    if (!row) return
    for (const id of row.calls) if (this.claims.get(id) === rowClaim(sessionId)) this.claims.delete(id)
    this.plain.delete(sessionId)
  }

  /** Retire the row when every prompt it stands for is answered (never one that proved nothing). */
  private settleRow(sessionId: string, ep: ApprovalEpisode | null, reason: string, force = false): void {
    const row = this.plain.get(sessionId)
    if (!row || (!force && (row.unknown || row.members.size || row.calls.size))) return
    this.dropRow(sessionId)
    this.d.log('approval-plain-retired', { id: ep?.id ?? null, sessionId, reason })
    try { this.d.retirePlain?.(row.key, ep, reason) } catch { /* the sweep still retires it */ }
  }

  /** One tick for a row's pending calls: each whose own tool_result is written stops holding it. r3: only its result;
   *  a call missing from the (bounded) transcript keeps the row, and the sweep stays the backstop. */
  private checkRow(sessionId: string, row: PlainRow): void {
    if (!row.calls.size || !row.path) return
    let answered: Set<string>
    try { answered = resultIds(this.d.readTranscript(row.path), row.calls) } catch { return }
    for (const id of [...row.calls]) if (answered.has(id) && this.claims.get(id) === rowClaim(sessionId)) { row.calls.delete(id); this.claims.delete(id) }
    this.settleRow(sessionId, null, 'answered in the pane')
  }

  /** An AskUserQuestion: nothing to decide, so no card and no lead — the hook
   *  prints nothing and the dialog stays. Its Notification is handed back as a
   *  question, and the answer in the pane retires it (221). */
  private question(pane: ApprovalPane, tool: string, input: unknown, key: string, body: { cwd?: unknown; transcriptPath?: unknown }): { ok: false; skip: string } {
    if (![...this.watching.values()].some((w) => w.ep.key === key)) {
      const ep = this.episode(pane, tool, input, key, body)
      ep.closed = 'a question: answered in the pane'
      this.watch(ep, { question: true, shown: false })
      this.d.log('approval-question', { id: ep.id, pane: pane.leafId, tool })
    }
    // A Notification already waiting for this pane is handed back now.
    for (const fn of this.absorbWaiters.get(pane.sessionId) ?? []) fn()
    this.absorbWaiters.delete(pane.sessionId)
    return { ok: false, skip: 'question' }
  }

  /** Unknown or failing policy → the founder's (fail closed). */
  private gate(ep: ApprovalEpisode): FounderClassResult | null {
    let policy: LeadPolicy
    try { policy = this.d.leadPolicy ? this.d.leadPolicy(ep) : ((rules) => ({ rules, roots: tmpRoots(rules), cwd: ep.cwd }))(readFounderAllowRules()) }
    catch { return { cls: 'unlisted', why: 'the lead allowlist could not be read' } }
    try { return founderGate(ep.tool, ep.input, policy) } catch { return { cls: 'unlisted', why: 'the command could not be checked' } }
  }

  private async toLead(entry: Entry, lead: ApprovalLead, prefs: ApprovalPrefs): Promise<void> {
    const ep = entry.ep
    ep.lead = lead
    ep.stage = 'lead'
    ep.stageDeadlineAt = this.d.now() + prefs.leadWindowMin * 60_000
    let woken = false
    try { woken = this.d.wakeLead(ep, leadLine(ep, prefs)) } catch { woken = false }
    if (!woken) { await this.toFounder(entry, `${lead.name} (its lead) could not be reached.`); return }
    this.arm(entry)
    this.d.record(ep, `${ep.pane.name} is waiting on ${lead.name} to approve`, ep.action, true)
  }

  private async toFounder(entry: Entry, why: string): Promise<void> {
    const ep = entry.ep
    ep.stage = 'founder'
    ep.why = why
    ep.stageDeadlineAt = this.d.now() + this.d.prefs().cardDeadlineMin * 60_000
    this.arm(entry)
    if (ep.lead) this.d.clearRecord(ep)
    let cardId: string | null = null
    try { cardId = await this.d.postCard(ep, cardText(ep), ep.stageDeadlineAt) } catch { cardId = null }
    if (ep.closed) { if (cardId) this.retireCard(cardId, ep.closed); return }
    if (!cardId) {
      // No card: today's notice, now. The hook stays silent, the prompt stays in the pane.
      this.close(entry, 'the approval card could not be posted', { fallback: true })
      return
    }
    ep.cardId = cardId
  }

  /** 713: a prompt that died with its pane leaves the founder's card in place; any other end withdraws it. */
  private retireCard(cardId: string, reason: string): void {
    if (reason === PANE_CLOSED && this.d.orphanCard) this.d.orphanCard(cardId, reason)
    else this.d.withdrawCard(cardId, reason)
  }

  private arm(entry: Entry): void {
    clearTimeout(entry.stageTimer)
    entry.stageTimer = setTimeout(() => { void this.stageExpired(entry) }, Math.max(0, entry.ep.stageDeadlineAt - this.d.now()))
    entry.stageTimer.unref?.()
  }

  private async stageExpired(entry: Entry): Promise<void> {
    if (this.open.get(entry.ep.id) !== entry) return
    const ep = entry.ep
    if (ep.stage === 'lead') {
      const mins = this.d.prefs().leadWindowMin
      await this.toFounder(entry, `${ep.lead!.name} did not answer in ${mins} min.`)
      return
    }
    if (this.checkTranscript(entry) === null) return // answered in the pane just now
    if (!this.d.pane(ep.pane.sessionId)) { this.close(entry, PANE_CLOSED, { fallback: false }); return }
    this.close(entry, `not answered in ${this.d.prefs().cardDeadlineMin} min — answer it in the agent's pane`, { fallback: true })
  }

  /** The lead's answer. Only the recorded lead's own session may give it. */
  async leadDecide(id: string, callerSessionId: string | null, decision: unknown, reason: unknown): Promise<{ ok: true; stage: ApprovalStage | 'decided' } | { ok: false; status: number; error: string }> {
    const entry = this.open.get(id)
    if (!entry) return { ok: false, status: 404, error: `no open approval ${id} (answered, closed or never opened)` }
    const ep = entry.ep
    if (ep.stage !== 'lead' || !ep.lead) return { ok: false, status: 409, error: 'this approval is with the founder now' }
    if (!callerSessionId || callerSessionId !== ep.lead.sessionId) return { ok: false, status: 403, error: `only ${ep.lead.name} (the recorded lead) can decide this` }
    const why = typeof reason === 'string' ? reason.trim().slice(0, 1000) : ''
    if (decision === 'to-human') {
      if (!why) return { ok: false, status: 400, error: 'reason required: say why this one is the founder\'s' }
      this.d.log('approval-handed-up', { id, lead: ep.lead.name, reason: why })
      await this.toFounder(entry, `${ep.lead.name} handed it up: ${why}`)
      return { ok: true, stage: 'founder' }
    }
    if (decision === 'allow') {
      // Re-checked now: the founder's rules may have changed since it opened.
      const founder = ep.founder ?? this.gate(ep)
      if (founder) return { ok: false, status: 403, error: `a lead cannot allow this: it is ${FOUNDER_CLASS_LABEL[founder.cls]} (${founder.why}). Deny it or hand it up.` }
      if (!this.d.prefs().leadMayAllow) return { ok: false, status: 403, error: 'leads may not allow prompts (approvals.leadMayAllow is off). Deny it or hand it up.' }
      // 226-r2: never allowed on a line that showed only the start.
      if (ep.action.length > LEAD_ACTION_MAX) return { ok: false, status: 403, error: `a lead cannot allow this: your line showed the first ${LEAD_ACTION_MAX.toLocaleString('en-US')} of ${ep.action.length.toLocaleString('en-US')} characters, not the whole command. Deny it or hand it up.` }
      this.d.record(ep, `${ep.lead.name} allowed ${ep.pane.name}`, `${ep.action}${why ? ` — ${why}` : ''}`, false)
      this.decide(entry, { behavior: 'allow', by: ep.lead.name })
      return { ok: true, stage: 'decided' }
    }
    if (decision === 'deny') {
      if (!why) return { ok: false, status: 400, error: 'reason required: the agent reads it as the denial' }
      this.d.record(ep, `${ep.lead.name} denied ${ep.pane.name}`, `${ep.action} — ${why}`, false)
      this.decide(entry, { behavior: 'deny', message: `Denied by ${ep.lead.name} (your lead) from Workspace: ${why}`, by: ep.lead.name })
      return { ok: true, stage: 'decided' }
    }
    return { ok: false, status: 400, error: "decision must be 'allow', 'deny' or 'to-human'" }
  }

  /** The founder decided the card (judge service). `how` (441 r2): the pick and where the decision came from; only the
   *  founder's own click in the viewer ('viewer') makes a standing rule, never an API caller (a lead). */
  cardDecided(cardId: string, state: string, comment: string | undefined, how: { pick?: string | null; source?: string } = {}): void {
    const entry = [...this.open.values()].find((e) => e.ep.cardId === cardId)
    if (!entry) return
    if (state === 'approved') this.decide(entry, { behavior: 'allow', by: 'the founder' })
    else if (state === 'picked' && how.pick === ALLOW_FOR_AGENT_LABEL) {
      let made: StandingDecision | null = null
      if (how.source === 'viewer' && entry.ep.offerRule) { try { made = this.d.addRule?.(entry.ep) ?? null } catch { made = null } }
      this.d.log('approval-rule', { id: entry.ep.id, made: !!made, source: how.source ?? null })
      // No rule made (refused, or not the founder's click): this call is still allowed, once.
      this.decide(entry, { behavior: 'allow', by: made ? 'the founder (for this agent)' : 'the founder', ...(made?.updatedPermissions ? { updatedPermissions: made.updatedPermissions } : {}) })
    }
    else if (state === 'rejected') this.decide(entry, { behavior: 'deny', message: `Denied by the founder from Workspace${comment ? `: ${comment}` : '.'}`, by: 'the founder' })
    // 343: a text answer is not an allow; the command does not run and the agent reads the founder's words.
    else if (state === 'answered') this.decide(entry, { behavior: 'deny', message: `Not run: the founder answered in text from Workspace: ${comment ?? ''}`, by: 'the founder' })
    // expired / superseded: our own deadline or withdrawal closes it.
  }

  private decide(entry: Entry, decision: ApprovalDecision): void {
    entry.ep.decision = decision
    this.d.log('approval-decided', { id: entry.ep.id, behavior: decision.behavior, by: decision.by })
    const out: AwaitResult = { status: 'decided', behavior: decision.behavior, message: decision.message, ...(decision.updatedPermissions ? { updatedPermissions: decision.updatedPermissions } : {}) }
    this.finish(entry, `decided: ${decision.behavior} by ${decision.by}`, out)
  }

  /** Close without a decision. `fallback`: the prompt is still open in the pane and today's notice must reach the founder. */
  private close(entry: Entry, reason: string, opts: { fallback: boolean }): void {
    this.d.log('approval-closed', { id: entry.ep.id, reason, fallback: opts.fallback })
    const absorbed = entry.absorbed
    this.finish(entry, reason, { status: 'closed', reason })
    if (!opts.fallback) return
    this.handBack(entry.ep, absorbed, reason)
  }

  /** Today's notice for a prompt the pane must answer, under its own incident, and watched until it is gone. */
  private handBack(ep: ApprovalEpisode, absorbed: Entry['absorbed'], why: string): void {
    if (this.watching.has(ep.id)) return // already handed back: never a second item for one prompt
    this.watch(ep, { question: false, shown: true })
    if (absorbed) absorbed({ incidentId: heldIncident(ep), question: false, detail: ep.action.slice(0, HELD_DETAIL_MAX), ...(ep.lead ? { lead: ep.lead } : {}) })
    else this.d.fallbackNotice(ep, why)
  }

  private watch(ep: ApprovalEpisode, how: { question: boolean; shown: boolean; plain?: boolean; known?: Set<string> }): void {
    this.watching.set(ep.id, { ep, until: this.d.now() + WATCH_TTL_MS, ...how })
    // Oldest first out; its item stays up and ages out as today.
    while (this.watching.size > WATCH_CAPACITY) this.watching.delete(this.watching.keys().next().value!)
    this.startPolling()
  }

  /** One tick for a handed-back prompt: gone when its result is written or its pane closed. */
  private checkWatch(w: Watch): void {
    const ep = w.ep
    if (this.d.now() > w.until) { this.watching.delete(ep.id); return }
    let gone: string | null = null
    if (!this.d.pane(ep.pane.sessionId)) gone = PANE_CLOSED
    else if (ep.transcriptPath) {
      try {
        const lines = this.d.readTranscript(ep.transcriptPath)
        if (w.plain) {
          // 441 r2: an unpinned prompt proves a call its own only when nothing has claimed it and it is newer than the
          // watch (not `known` at its open), or, with no reading then, first seen with no result.
          if (!ep.toolUseId) {
            const mine = matchingCalls(lines, ep.tool, ep.input).find((c) => this.claimable(c.id, ep.pane.sessionId) && (w.known ? !w.known.has(c.id) : !c.answered))
            if (mine) { ep.toolUseId = mine.id; this.claim(mine.id, ep) }
          }
          if (ep.toolUseId) {
            const o = transcriptOutcome(lines, ep.tool, ep.input, ep.toolUseId)
            if (o.answered) gone = o.rejected ? 'dismissed in the pane' : 'answered in the pane'
          }
        } else {
          const o = transcriptOutcome(lines, ep.tool, ep.input, ep.toolUseId)
          if (o.toolUseId) ep.toolUseId = o.toolUseId
          if (o.answered) gone = o.rejected ? 'dismissed in the pane' : 'answered in the pane'
        }
      } catch { /* unreadable this tick: try the next */ }
    }
    if (!gone) return
    this.watching.delete(ep.id)
    if (w.question) {
      this.questionEnded.set(ep.pane.sessionId, this.d.now())
      if (this.questionEnded.size > WATCH_CAPACITY) this.questionEnded.delete(this.questionEnded.keys().next().value!)
    }
    this.d.log('approval-prompt-gone', { id: ep.id, reason: gone, shown: w.shown })
    if (w.shown || w.question) this.d.promptGone?.(ep, gone)
    if (w.plain) {
      const row = this.plain.get(ep.pane.sessionId)
      if (row?.members.delete(ep.id)) this.settleRow(ep.pane.sessionId, ep, gone, !this.d.pane(ep.pane.sessionId))
    }
  }

  private finish(entry: Entry, reason: string, out: AwaitResult): void {
    if (this.open.get(entry.ep.id) !== entry) return
    this.open.delete(entry.ep.id)
    entry.ep.closed = reason
    clearTimeout(entry.stageTimer); clearTimeout(entry.goneTimer)
    if (entry.ep.cardId && out.status !== 'decided') this.retireCard(entry.ep.cardId, reason)
    this.d.clearRecord(entry.ep)
    const attached = entry.waiters.size > 0
    for (const w of entry.waiters) w(out)
    entry.waiters.clear()
    this.keep(entry, out, attached)
    if (!this.open.size && !this.watching.size) this.stopPolling()
  }

  private keep(entry: Entry, out: AwaitResult, delivered: boolean): void {
    const now = this.d.now()
    for (const [id, o] of this.outcomes) {
      if (now - o.at <= OUTCOME_TTL_MS && this.outcomes.size < OUTCOME_CAPACITY) continue
      clearTimeout(o.collect)
      this.outcomes.delete(id)
      if (!o.delivered) this.uncollected(o) // evicted undelivered: fall back now, never silently
    }
    const o: Outcome = { entry, out, delivered: out.status !== 'decided' || delivered, at: now }
    this.outcomes.set(entry.ep.id, o)
    if (!o.delivered) this.armCollect(o)
  }

  /** A decision nobody has collected: if the hook does not take it soon, the
   *  prompt is still in the pane undecided — today's notice, never silence. */
  private armCollect(o: Outcome): void {
    clearTimeout(o.collect)
    o.collect = setTimeout(() => { if (!o.delivered && this.outcomes.get(o.entry.ep.id) === o) this.uncollected(o) }, COLLECT_GRACE_MS)
    o.collect.unref?.()
  }

  private uncollected(o: Outcome): void {
    const ep = o.entry.ep
    if (this.answeredInPane(ep) || !this.d.pane(ep.pane.sessionId)) return
    const why = `${ep.decision ? `${ep.decision.by} decided (${ep.decision.behavior}), but the agent's hook did not collect it` : 'the decision was not delivered'} — answer it in the agent's pane`
    this.d.log('approval-undelivered', { id: ep.id })
    this.handBack(ep, o.entry.absorbed, why)
  }

  /** The route could not hand a decision to the hook (connection gone before the reply was written). */
  undelivered(id: string): void {
    const o = this.outcomes.get(id)
    if (!o || o.out.status !== 'decided') return
    o.delivered = false
    this.armCollect(o)
  }

  /** The hook's long-poll. `onGone` is wired by the route to the request closing. */
  wait(id: string, maxMs: number): { result: Promise<AwaitResult>; gone: () => void } {
    const entry = this.open.get(id)
    if (!entry) {
      const o = this.outcomes.get(id)
      if (!o) return { result: Promise.resolve({ status: 'closed', reason: 'not open' }), gone: () => {} }
      // The outcome was reached between polls: this poll collects it.
      o.delivered = true
      clearTimeout(o.collect)
      return { result: Promise.resolve(o.out), gone: () => {} }
    }
    entry.awaiting++
    clearTimeout(entry.goneTimer)
    let settled = false
    let resolveFn!: (r: AwaitResult) => void
    const result = new Promise<AwaitResult>((resolve) => { resolveFn = resolve })
    const done = (r: AwaitResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      entry.waiters.delete(done)
      entry.awaiting--
      resolveFn(r)
    }
    const timer = setTimeout(() => done({ status: 'pending' }), Math.max(0, Math.min(maxMs, AWAIT_MAX_MS)))
    timer.unref?.()
    entry.waiters.add(done)
    const gone = () => {
      if (settled) return
      done({ status: 'pending' })
      if (entry.awaiting > 0 || this.open.get(id) !== entry) return
      // No re-poll soon: the hook is gone. Claude kills it on an in-pane No/Esc.
      entry.goneTimer = setTimeout(() => this.hookGone(entry), HOOK_GONE_GRACE_MS)
      entry.goneTimer.unref?.()
    }
    return { result, gone }
  }

  private hookGone(entry: Entry): void {
    if (this.open.get(entry.ep.id) !== entry || entry.awaiting > 0) return
    const answered = this.checkTranscript(entry)
    if (answered === null) return // settled by the check itself
    // The pane itself is gone (closed, killed): so is its prompt.
    if (!this.d.pane(entry.ep.pane.sessionId)) { this.close(entry, PANE_CLOSED, { fallback: false }); return }
    this.close(entry, 'the approval hook stopped — answer it in the agent\'s pane', { fallback: true })
  }

  private answeredInPane(ep: ApprovalEpisode): boolean {
    if (!ep.transcriptPath) return false
    try { return transcriptOutcome(this.d.readTranscript(ep.transcriptPath), ep.tool, ep.input, ep.toolUseId).answered } catch { return false }
  }

  /** Reads the transcript; settles the entry when the prompt was answered in the pane. Returns null when it settled. */
  private checkTranscript(entry: Entry): boolean | null {
    const ep = entry.ep
    if (!ep.transcriptPath) return false
    let lines: string[]
    try { lines = this.d.readTranscript(ep.transcriptPath) } catch { return false }
    const o = transcriptOutcome(lines, ep.tool, ep.input, ep.toolUseId)
    if (o.toolUseId && o.toolUseId !== ep.toolUseId) { ep.toolUseId = o.toolUseId; this.claim(o.toolUseId, ep) }
    if (!o.answered) return false
    this.close(entry, o.rejected ? 'answered in the pane (declined there)' : 'answered in the pane', { fallback: false })
    return null
  }

  pollTranscripts(): void {
    for (const entry of [...this.open.values()]) this.checkTranscript(entry)
    for (const w of [...this.watching.values()]) this.checkWatch(w)
    for (const [sessionId, row] of [...this.plain]) this.checkRow(sessionId, row)
    if (!this.open.size && !this.watching.size && ![...this.plain.values()].some((r) => r.calls.size)) this.stopPolling()
  }

  private startPolling(): void {
    if (this.poller) return
    this.poller = setInterval(() => this.pollTranscripts(), TRANSCRIPT_POLL_MS)
    this.poller.unref?.()
  }
  private stopPolling(): void { clearInterval(this.poller); this.poller = undefined }

  /**
   * A `permission_prompt` Notification for this pane. While the card path owns
   * the prompt, today's notice is held back (it is emitted if the path closes
   * without a decision). An AskUserQuestion's is handed back AT ONCE, as a
   * question under its own incident (221). Returns false — deliver as today —
   * when no episode opens for the pane within the grace.
   */
  absorbNotice(sessionId: string, deliver: (held: HeldNotice) => void): Promise<boolean> {
    const newest = <T extends { ep: ApprovalEpisode }>(xs: Iterable<T>): T | undefined =>
      [...xs].filter((x) => x.ep.pane.sessionId === sessionId).sort((a, b) => b.ep.createdAt - a.ep.createdAt)[0]
    const take = (): boolean => {
      const entry = newest(this.open.values())
      if (entry) { entry.absorbed = deliver; return true }
      const q = newest([...this.watching.values()].filter((w) => w.question && !w.shown))
      if (q) {
        q.shown = true
        const ask = askUserQuestionText(q.ep.input)
        deliver({ incidentId: heldIncident(q.ep), question: true, ...(ask ? { ask } : {}) })
        return true
      }
      // P5: the same question again (its item is up, or it was answered moments ago): nothing new to show.
      const ended = this.questionEnded.get(sessionId)
      if (newest([...this.watching.values()].filter((w) => w.question)) || (ended !== undefined && this.d.now() - ended <= QUESTION_REPEAT_GRACE_MS)) {
        this.d.log('approval-question-repeat', { sessionId })
        return true
      }
      return false
    }
    if (take()) return Promise.resolve(true)
    if (!this.d.prefs().enabled) return Promise.resolve(false)
    const pane = this.d.pane(sessionId)
    const rel = pane ? this.d.relationship(pane.leafId) : null
    if (!pane || pane.kind !== 'claude' || rel === 'user' || rel === 'follow') return Promise.resolve(false)
    return new Promise((resolve) => {
      const set = this.absorbWaiters.get(sessionId) ?? new Set()
      const onOpen = () => { clearTimeout(timer); resolve(take()) }
      const timer = setTimeout(() => { set.delete(onOpen); resolve(false) }, NOTICE_ABSORB_GRACE_MS)
      timer.unref?.()
      set.add(onOpen)
      this.absorbWaiters.set(sessionId, set)
    })
  }
}

const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 5)

function where(ep: ApprovalEpisode): string {
  return `pane "${ep.pane.paneTitle}"${ep.pane.projectName ? ` · ${ep.pane.projectName}` : ''}`
}

/** 226-r2: the most of a command the lead's inbox line and the card's details carry. Past it they show the start and
 *  say so; the card's command artifact holds it whole up to JUDGE_LIMITS.commandChars. */
export const LEAD_ACTION_MAX = 4000
const BODY_ACTION_MAX = 12_000 // the details must fit an inline markdown artifact (JUDGE_LIMITS.inlineChars)
/** The action, or its start and a plain note that it is cut. */
export function shownAction(action: string, max: number): string {
  return action.length <= max ? action : `${action.slice(0, max)}\n[cut: this shows the first ${max.toLocaleString('en-US')} of ${action.length.toLocaleString('en-US')} characters — the whole command is in the agent's pane]`
}

/** The lead's message: who (the worker), the exact command, how to answer, and the time left before it leaves the lead.
 *  296: pushed through the lead's hooks, so it may arrive a while after it was written: the deadline is a clock time. */
export function leadLine(ep: ApprovalEpisode, prefs: ApprovalPrefs): string {
  const cut = ep.action.length > LEAD_ACTION_MAX
  return [
    `[approval] Your worker ${ep.pane.name} (${where(ep)}) is stopped on a Claude permission prompt and waits for you. The exact command:`,
    `  ${shownAction(ep.action, LEAD_ACTION_MAX)}`,
    `You are its lead. Decide with workspace.approvals.decide({id: "${ep.id}", decision: "allow" | "deny" | "to-human", reason: "…"}).`,
    `${cut ? 'You were not shown the whole command, so you cannot allow it: deny it or hand it up. ' : prefs.leadMayAllow ? 'Allow only if it is within the work you gave it. ' : 'Leads may not allow prompts here: deny or hand it up. '}Deny with a reason it can act on. Hand it up if it is the founder's call.`,
    `Time left: until ${clock(ep.stageDeadlineAt)} (a ${prefs.leadWindowMin}-min window from ${clock(ep.stageDeadlineAt - prefs.leadWindowMin * 60_000)}). Then it goes to the founder, naming you, ${ep.pane.name} and the command.`,
  ].join('\n')
}

export { commandNames, commandWord } from './approval-command-names'

/** 238 (QA-28): the card's headline — one short, human question. It used to be a log line ("the agent — Agent · pane
 *  "QA233 approval" · QA Beta — `curl -s -o /dev/null…` — allow it?"): the pane title (jargon), the project (the footer
 *  has it), markdown shown literally, and the command (the block right below shows it whole).
 *  238-r2/r3 (PM rulings): it never hides a stage — a pipeline or chain names every distinct command, up to three, with
 *  elevation ("rm as root") and payloads (find -exec, xargs, bash -c, ssh, eval, env -S) as stages; anything that can't
 *  be named with confidence makes the whole question "a command" (approval-command-names.ts). */
export function approvalQuestion(ep: Pick<ApprovalEpisode, 'tool' | 'action' | 'pane'>): string {
  const person = ep.pane.name.split(' — ')[0].replace(/\s+/g, ' ').trim()
  // r3: the headline shows up to 140 characters of the question. When it would run longer, shorten the names in it
  // (never the count: "and 2 more" must stay on screen), then the person's name.
  const shortPerson = person.length > 24 ? `${person.slice(0, 24)}…` : person
  for (const [short, who] of [[Infinity, person], [16, person], [16, shortPerson]] as const) {
    const q = approvalQuestionWith(ep, `Allow ${who} to`, short)
    if (q.length <= 140) return q
  }
  return approvalQuestionWith(ep, `Allow ${shortPerson} to`, 16)
}

function approvalQuestionWith(ep: Pick<ApprovalEpisode, 'tool' | 'action' | 'pane'>, who: string, short: number): string {
  const action = ep.action.trim()
  // approvalAction writes "<Tool> <target>"; an empty target leaves just the tool's name.
  const rest = ep.action.startsWith(`${ep.tool} `) ? ep.action.slice(ep.tool.length + 1).trim() : action === ep.tool ? '' : action
  const whole = rest.split(/[\\/]/).filter(Boolean).pop()?.replace(/\s+/g, ' ')
  const file = whole && whole.length > short * 2 ? `${whole.slice(0, short * 2)}…` : whole
  if (ep.tool === 'Bash' || ep.tool === 'PowerShell') {
    const phrase = action && action !== ep.tool ? commandPhrase(action, short) : null // a shell action IS the command
    return `${who} run ${phrase ?? 'a command'}?`
  }
  if (ep.tool === 'Write') return `${who} write ${file || 'a file'}?`
  if (ep.tool === 'Edit' || ep.tool === 'MultiEdit' || ep.tool === 'NotebookEdit') return `${who} edit ${file || 'a file'}?`
  if (ep.tool === 'WebFetch') {
    let host = ''
    try { host = new URL(rest).host } catch { /* not a URL */ }
    return `${who} fetch ${host || 'a web page'}?`
  }
  if (ep.tool.startsWith('mcp__')) {
    const [, server, ...name] = ep.tool.split('__')
    if (server && name.join('')) return `${who} use ${server}.${name.join('__')}?`
  }
  return `${who} use ${ep.tool.replace(/\s+/g, ' ')}?`
}

export function cardText(ep: ApprovalEpisode): { title: string; question: string; body: string } {
  const body = [
    `# ${ep.pane.name} is waiting on a permission prompt`,
    '',
    `- **Agent:** ${ep.pane.name}`,
    ...(ep.lead ? [`- **Lead:** ${ep.lead.name} (asked first)`] : []),
    `- **Pane:** ${ep.pane.paneTitle}`,
    `- **Project:** ${ep.pane.projectName ?? 'none'}`,
    `- **Tool:** ${ep.tool}${ep.cwd ? ` in \`${ep.cwd}\`` : ''}`,
    '',
    '```',
    shownAction(ep.action, BODY_ACTION_MAX),
    '```',
    '',
    `**Why it is yours:** ${ep.why ?? ''}`,
    '',
    `Allow (this time) runs it now, once: the same command asks again next time.${ep.offerRule ? ` ${ALLOW_FOR_AGENT_LABEL} also lets ${ep.pane.name} run it again without asking, in this pane only; remove that in the pane's menu.` : ''} Reject tells the agent no; your comment is the reason it reads. Nobody answers by ${clock(ep.stageDeadlineAt)}: the card closes and the prompt stays in the agent's pane, as it is today.`,
    '',
    '_Claude agents only in v1 — Codex prompts still reach you the usual way._',
  ].join('\n')
  const question = approvalQuestion(ep)
  return {
    // The title is the same question, so the card has no second line saying it again (the body, the command block and
    // the footer carry the agent, pane, project and the whole command).
    title: question,
    question,
    body,
  }
}
