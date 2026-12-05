import { coordinatorEligible, routePermissionToCoordinator } from './permission-coordinator'
import { tabStore } from './tab-store'
import { interactions } from './agent-interactions'
import { getRunStatus } from './agent-graph/runner'
import { pushToast, escalationHold, type ToastPayload } from './toast'
import { getNotificationPrefsSync } from './settings'
import { finalMessageAsksQuestion, OWNER_WAIT_RULE } from '../../shared/agent-question'
import { isCardOnlyHookNotice, notificationContext, type AgentNotice, type NotificationRun } from '../../shared/agent-notification-policy'
import { applyAttention, decideAttention, heldByNobody } from './attention-host'
import { escalationEligible, questionEligible, resolveQuestionOwner, routeQuestionToOwner } from './question-coordinator'
import { escalationHeldNote, FOUNDER_ONLY_WHY, FOUNDER_TOPIC_WHY, founderOnlyAsk, founderTopic } from '../../shared/question-routing'
import { notePaneWait, type PaneWait } from './pane-waits'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { unnamedPermissionRequest } from '../../shared/agent-notice-presentation'
import { UNNAMEABLE, lookupPendingToolCall } from './pending-tool-call'
import type { HeldNotice } from './permission-approvals'
import { suppressedReport, verdictFor, wouldBeAsk } from './needs-you-reroute'
import { ptyManager } from './pty-manager'
import { declaredFounderOnly } from '../../shared/needs-you-class'
import { getLogger } from './logger'
import { REFUSAL_FOUNDER_WHY, REFUSAL_RULE } from '../../shared/permission-refusal'

/** 380: the badge tooltip of a pane whose turn stated a wait and filed nothing ("Waiting for a go-ahead — …"). */
export { STATED_WAIT_WHY } from '../../shared/pane-wait'
import { STATED_WAIT_WHY } from '../../shared/pane-wait'

/** Upper bound on waiting for interaction history before the existing visible
 * path proceeds without it. A later completion is ignored. */
export const HISTORY_LOOKUP_TIMEOUT_MS = 2000

/** How old a history snapshot may be to name a native permission's lead. */
export const HISTORY_SNAPSHOT_MAX_AGE_MS = 60_000
let snapshot: { at: number; items: AgentInteraction[] } | undefined
let refreshStartedAt: number | undefined

function listHistory(): Promise<AgentInteraction[] | undefined> {
  try {
    return interactions().list().then(items => { snapshot = { at: Date.now(), items }; return items }, () => undefined)
  } catch { return Promise.resolve(undefined) }
}

/** Refresh the display-only snapshot without waiting. A stalled lookup blocks
 * further refreshes only for the lookup bound. */
export function primeInteractionHistory(): void {
  const now = Date.now()
  if (refreshStartedAt !== undefined && now - refreshStartedAt < HISTORY_LOOKUP_TIMEOUT_MS) return
  refreshStartedAt = now
  void listHistory().finally(() => { if (refreshStartedAt === now) refreshStartedAt = undefined })
}

function boundedHistory(): Promise<AgentInteraction[] | undefined> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(undefined), HISTORY_LOOKUP_TIMEOUT_MS)
    timer.unref?.()
    void listHistory().then(items => { clearTimeout(timer); resolve(items) })
  })
}

type Origin = NonNullable<ReturnType<typeof tabStore.findPaneBySessionId>>

/**
 * Coordinator authority outside graphs. Only main's queue-input handler
 * establishes it: a delivered `delegation` receipt whose source was resolved by
 * main from the caller's transport identity (not request JSON) to a live pane,
 * and whose target is this exact pane + PTY. The newest delegation to this PTY
 * decides; if its source pane no longer runs the recorded PTY, ownership is
 * stale and nothing older is substituted. Group labels (`Lead`/`Orchestrator`),
 * a stored `coordinator` flag, `message`/`review` kinds, names, cwd, selection
 * and rank confer nothing.
 */
function currentDelegation(receipts: AgentInteraction[], origin: Origin, sessionId: string): { receipt: AgentInteraction; lead: Origin } | undefined {
  const newest = receipts.filter(r => r.status === 'delivered' && r.kind === 'delegation' &&
    r.target.paneId === origin.leaf.id && r.target.sessionId === sessionId)
    .sort((a, b) => b.at - a.at)[0]
  if (!newest?.source.paneId || newest.source.paneId === origin.leaf.id || !newest.source.sessionId) return undefined
  const lead = tabStore.findPaneById(newest.source.paneId)
  return lead && lead.leaf.sessionId === newest.source.sessionId ? { receipt: newest, lead } : undefined
}

/** 221: a held native notice comes back under the prompt's own incident, so the
 *  answer in the pane retires it. An AskUserQuestion comes back as the question
 *  it is: nothing to approve, and no command to quote (api-server's shape for a
 *  Notification that names the tool). */
function handedBack(held: Parameters<typeof pushToast>[0], back: HeldNotice): Parameters<typeof pushToast>[0] {
  const notice: AgentNotice = { ...held.agentNotice!, incidentId: back.incidentId }
  // 296: a permission handed back names its command and the lead it waited on — the held Notification says only "to use Bash".
  if (!back.question) return { ...held, ...(back.detail ? { detail: back.detail } : {}), agentNotice: back.lead
    ? { ...notice, permissionCoordinator: { sessionId: back.lead.sessionId, paneId: back.lead.paneId, stage: 'escalated', name: back.lead.name } }
    : notice }
  // 341 (4): the question itself (AskUserQuestion's input), so the card never falls back to a routing reason.
  return { ...held, detail: back.ask, agentNotice: { ...notice, kind: 'question',
    humanRequest: { basis: 'native-permission', reason: 'The agent asked you a question' } } }
}

/**
 * 297: routing decided this ask is the founder's (a lead's own question, or his by subject), so it is addressed to
 * him. Before, it carried no human basis and its pane no lead, `intendedResponder` read `unknown`, and the renderer
 * recorded it without showing it: on 2 Oct both BirdBite BigLead go-aheads routed to the founder and reached nobody.
 * Producer evidence (an escalation, a native prompt, a direct-user pane) is never overwritten.
 */
function founderRouted(notice: AgentNotice, why: string): AgentNotice {
  if (notice.kind !== 'question' || notice.humanRequest) return notice
  return { ...notice, humanRequest: { basis: 'founder-route', reason: why } }
}

/**
 * 671 (founder, 20 Nov; PM ruling D1): the asking agent's own OSC 7501 report, read when its ask takes the founder path and
 * never before, so a worker's question to its lead is routed exactly as it was. Only a run that has reported is stamped; a
 * pane that never did (the flag off, a missed handshake) keeps Workspace's reading. The classifier makes an inferred ask
 * from an agent that says it is not blocked calm (`reportCalms`): in Needs you with its text, never a card or a sound.
 */
function withAgentReport(notice: AgentNotice, sessionId: string): AgentNotice {
  let fact: { state: NonNullable<AgentNotice['agentReport']>['state']; kind?: NonNullable<AgentNotice['agentReport']>['kind'] } | undefined
  try { fact = ptyManager?.programStatusOf?.(sessionId) } catch { return notice }
  return fact ? { ...notice, agentReport: { state: fact.state, ...(fact.kind ? { kind: fact.kind } : {}) } } : notice
}

/** Historical attribution only; never current ownership of an unresolved request. */
function historicalDelegation(receipts: AgentInteraction[], origin: Origin, notice: AgentNotice): AgentNotice['recordedDelegation'] {
  const assignments = receipts.filter(r => r.status === 'delivered' && (r.kind === 'delegation' || r.kind === 'review') &&
    r.target.paneId === origin.leaf.id && !!r.source.paneId && r.source.paneId !== origin.leaf.id)
    .sort((a, b) => b.at - a.at)
  // A delegation outranks incidental reviews for historical attribution only.
  const receipt = assignments.find(r => r.kind === 'delegation') ?? (!notice.recordedDelegation ? assignments[0] : undefined)
  if (!receipt) return undefined
  const lead = tabStore.findPaneById(receipt.source.paneId!)
  return { kind: 'interaction', id: receipt.id, coordinatorSessionId: lead?.leaf.sessionId }
}

/** Only exact, current agent-pane attribution enters this path. Generic/system
 * messages with just a display source (including cwd-derived labels) do not.
 * `onHeld` hears when a worker's escalation went to its owner instead of the
 * founder (279), so the escalating agent can be told who has it, or (489) that
 * it was kept off Needs you (`suppressed`), never a false "surfaced". */
export async function pushAttributedAgentToast(
  payload: Omit<ToastPayload, 'id' | 'createdAt'>,
  sessionId?: string,
  notificationKind?: 'routine' | 'question' | 'permission' | 'failure',
  incidentId?: string,
  isCurrent?: () => boolean,
  onHeld?: (held: { heldBy: string; note: string } | { suppressed: ReturnType<typeof suppressedReport> }) => void,
): Promise<void> {
  await routeAttributedAgentToast(payload, sessionId, notificationKind, incidentId, isCurrent, onHeld)
  // 489 s2: an escalation the founder's attention policy put on the boards, in a digest or on mute did not reach
  // Needs you either; its poster hears the channel it went to (`toast.ts` notes it as the policy decides).
  const ref = onHeld && payload.agentNotice?.humanRequest?.basis === 'explicit-escalation' ? payload.agentNotice.incidentId : undefined
  let hold: ReturnType<typeof escalationHold>
  try { hold = ref ? escalationHold(ref) : undefined } catch { /* a suite's toast mock without it: nothing to report */ }
  if (hold) onHeld?.({ suppressed: hold })
}

async function routeAttributedAgentToast(
  payload: Omit<ToastPayload, 'id' | 'createdAt'>,
  sessionId?: string,
  notificationKind?: 'routine' | 'question' | 'permission' | 'failure',
  incidentId?: string,
  isCurrent?: () => boolean,
  onHeld?: (held: { heldBy: string; note: string } | { suppressed: ReturnType<typeof suppressedReport> }) => void,
): Promise<void> {
  if (isCurrent && !isCurrent()) return
  // 294: Claude's idle-input notice and a plain turn-done Stop are the agent card's state (set by the hook route
  // before this), never a founder notification. Nothing below (owner lookup, history wait) runs for them.
  if (isCardOnlyHookNotice(payload.agentNotice)) return
  const origin = sessionId ? tabStore.findPaneBySessionId(sessionId) : undefined
  if (!origin || !sessionId || !['claude', 'codex'].includes(origin.leaf.paneKind ?? '')) {
    pushToast(payload)
    // 489 review r1 (the agent (2)): pushToast classes this item too; a caller with no live agent pane (none, a stale
    // session, a shell) hears that it was kept off Needs you, never a false "surfaced".
    const kept = onHeld ? verdictFor(payload.agentNotice, payload) : null
    if (kept && kept.ask === false && wouldBeAsk(payload.agentNotice)) onHeld?.({ suppressed: suppressedReport(kept) })
    return
  }
  const kind = notificationKind ?? (payload.severity === 'error' || payload.severity === 'warn'
    ? 'failure'
    : (finalMessageAsksQuestion(payload.detail) || finalMessageAsksQuestion(payload.title)) ? 'question' : 'routine')
  // 341: a caller that names the kind (`notificationKind: question | permission`) declares an ask; a kind inferred
  // from how the text reads never does.
  const declared = !payload.agentNotice?.needsYou && (notificationKind === 'question' || notificationKind === 'permission') ? { needsYou: { ask: notificationKind } } : {}
  let notice: AgentNotice = { ...payload.agentNotice, ...declared, sourceEvent: payload.agentNotice?.sourceEvent ?? 'authored-toast', sessionId, paneId: origin.leaf.id, incidentId: payload.agentNotice?.incidentId ?? (typeof incidentId === 'string' && incidentId ? incidentId.slice(0,200) : undefined), kind: payload.agentNotice?.kind ?? kind }
  // 341: an item that is not a declared ask is never routed as one (no owner relay, no question episode, no pane
  // wait): pushToast classes it and sends it where its class goes.
  const verdict = verdictFor(notice, payload)
  // Stated waits still need the pane badge below; they must not create a toast or an owner question.
  if (wouldBeAsk(notice) && verdict?.ask === false && verdict.rule !== 'stated-wait') { pushToast({ ...payload, agentNotice: notice }); onHeld?.({ suppressed: suppressedReport(verdict) }); return }
  // 196: a permission whose hook named no command gets the pane's pending tool
  // call from its transcript, so the card says what is being approved.
  // A pane with no recorded conversation has no transcript to read, and is not held up at all.
  const conversation = origin.leaf.paneKind === 'codex' ? origin.leaf.codexSessionId : origin.leaf.claudeSessionId
  const unnamed = notice.kind === 'permission' && conversation ? unnamedPermissionRequest(payload.title, payload.detail) : undefined
  if (unnamed) {
    // Codex's hook carries the exact call id (notice incidentId `<session>:<id>`); an observation id is not one.
    const callId = origin.leaf.paneKind === 'codex' && notice.incidentId?.startsWith(`${sessionId}:`) && !notice.incidentId.includes(':observation:')
      ? notice.incidentId.slice(sessionId.length + 1) : undefined
    const pending = await lookupPendingToolCall(origin.leaf, { tool: unnamed.tool, callId }).catch(() => undefined)
    // None in this turn, or several: the card names nothing, not even the hook's "…to use <tool>" (PM, r2/r3).
    if (pending === UNNAMEABLE) payload = { ...payload, detail: undefined }
    else if (pending) payload = { ...payload, detail: pending }
    if (isCurrent && !isCurrent()) return
  }
  // A resumed worker retains its stable leaf identity even when its graph has
  // stopped scheduling. Exact live session + leaf membership, never old cwd/name.
  let runs: NotificationRun[] = []
  try {
    runs = getRunStatus() as NotificationRun[]
    const matches = runs.filter(r => Object.values(r.nodes).some(n => n.paneId === origin.leaf.id && (n.liveSessionId ?? n.sessionId) === sessionId))
    const run = matches.find(r => !r.finished && !r.interrupted) ?? matches[0]
    if (run) notice = { ...notice, runId: run.runId, recordedDelegation: { kind: 'graph', id: run.runId } }
  } catch { /* provenance unavailable: critical requests continue to fail open */ }

  // Producer-confirmed human requests (a native permission in any approval
  // mode, explicit escalation) and requests from a direct-user pane reach the policy/emission
  // path before any history IO. Leads cannot answer native permissions, so those
  // never enter coordinator routing, whatever the delegation depth. Their lead is
  // named in the details only from an already-available snapshot, validated
  // against the exact live PTYs; nothing is added after emission (a no-ID
  // attention key is pane-wide, so an in-place update could rewrite a sibling card).
  // SUPERSEDED for Claude prompts by 193 (permission-approvals.ts): a lead answers them through the PermissionRequest hook. Still true for Codex.
  // Attention routing (standalone slice): a question or escalation is routed BEFORE emission — to the founder,
  // to the project's lead (relayed, founder sees a quiet board item), or to the board. Permissions pass untouched.
  // Question routing: a question from a pane that HAS an owner (a delivered
  // delegation in the ledger, else the spawn / fleet-chief / project-lead
  // chain) becomes that owner's obligation — the owner gets an answerable item,
  // the asking pane's card says who it is waiting on, and the founder sees a
  // quiet board row he is not asked to act on. A pane with NO owner falls
  // through to everything below, unchanged. Any failure inside also falls
  // through: this lane may lose an owner, never a question.
  // What a parked pane's badge says: set on every route below, so no wait is silent.
  const waitOn = (on: string, who: PaneWait['who'], why?: string, onPaneId?: string) => {
    if (notice.kind === 'question') notePaneWait(sessionId, { kind: notice.turnWait?.kind ?? 'question', on, onPaneId, who, since: Date.now(), why, denial: notice.turnWait?.denial })
  }
  // Money, customers, taste: the founder's by subject, whoever owns the pane
  // (192). Narrow and measured (tmp/next191/192-stalled/PRECISION.md); a lead
  // is skipped only here, never on a guess about who "should" know.
  // 421: a permission refusal's text is built by Workspace from fixed lists, so its subject is decided by the refused
  // action, never by reading that text. An action only the founder can authorise skips the lead; any other goes to
  // the pane's owner first like every ask, and to him when there is no owner.
  const refusal = notice.kind === 'question' && notice.turnWait?.rule === REFUSAL_RULE
  if (refusal && notice.turnWait?.founderOnly) {
    waitOn('you', 'founder', REFUSAL_FOUNDER_WHY)
    pushToast({ ...payload, attention: { to: 'founder', rule: 'refusal:founder-only', why: REFUSAL_FOUNDER_WHY }, agentNotice: founderRouted(notice, REFUSAL_FOUNDER_WHY) })
    return
  }
  // 434 r2 (the agent, P1): an ask Workspace INFERRED from an answer line that waits on the pane's owner ("DELIVERED …;
  // waiting on BIG LEAD's results") goes to that owner and nowhere else: never a founder-topic card (the words are the
  // lead's results, not a request to the founder), never the founder path when the pane has no owner. Before 434 these
  // completion lines asked nobody; a pane with no owner keeps exactly that (its badge says it waits; nothing is filed).
  if (notice.kind === 'question' && notice.turnWait?.rule === OWNER_WAIT_RULE) {
    try {
      const owner = questionEligible({ ...notice, paneId: origin.leaf.id }) ? await resolveQuestionOwner(origin.leaf.id) : null
      if (owner && await routeQuestionToOwner(payload, owner, notice, isCurrent)) return
      if (owner) { waitOn(owner.name, 'owner', undefined, owner.paneId); getLogger('question-coordinator').info(`owner wait from ${origin.leaf.id.slice(0, 8)} not routed to ${owner.name}: kept on the pane`); return }
    } catch (err) { void err }
    getLogger('question-coordinator').info(`owner wait from ${origin.leaf.id.slice(0, 8)} has no owner: not filed [${OWNER_WAIT_RULE}]`)
    return
  }
  const topic = notice.kind === 'question' && !notice.humanRequest && !refusal ? founderTopic(notice.turnWait?.ask ?? payload.detail ?? '') : null
  if (topic) {
    const why = FOUNDER_TOPIC_WHY[topic]
    waitOn('you', 'founder', why)
    pushToast({ ...payload, attention: { to: 'founder', rule: `founder-topic:${topic}`, why }, agentNotice: withAgentReport(founderRouted(notice, why), sessionId) })
    return
  }
  // 380: a turn that only STATES its wait ("I'm holding until you relay X", "Hand-off note written; I'm waiting on the
  // founder's pick") asks its lead nothing. Filed as a question it made the lead answer, and the worker's next closing
  // line was the same wait: a loop, many times an hour on 9 Oct. It is recorded on the pane (the badge says on whom it
  // waits) and goes to nobody: no inbox record, no relay, no clock, no founder card. r2: the same for a LEAD's stated
  // wait on the founder (below, where the attention route is known). A direct-user pane, and a pane the attention
  // routing does not decide for, keep the founder path.
  // r4 (the agent's review of r3, P1): quiet ONLY when the whole final message asks nothing (`turnWait.asksNothing`), for a
  // worker as for a lead. "Should I run the migration on the staging copy?" above a long status closer, or "Please
  // review the gate log… I am waiting for your decision", is a real ask and is filed with the lead as on the base.
  const stated = notice.kind === 'question' && notice.turnWait?.stated === true && notice.turnWait.asksNothing === true && !notice.humanRequest
  const notFiled = (on: string, who: PaneWait['who'], onPaneId?: string) => {
    waitOn(on, who, STATED_WAIT_WHY, onPaneId)
    getLogger('question-coordinator').info(`stated wait from ${origin.leaf.id.slice(0, 8)} not filed with ${on} [${notice.turnWait?.rule}]: ${(notice.turnWait?.summary ?? '').slice(0, 160)}`)
  }
  if (questionEligible({ ...notice, paneId: origin.leaf.id })) {
    try {
      const owner = await resolveQuestionOwner(origin.leaf.id)
      if (owner && stated) { notFiled(owner.name, 'owner', owner.paneId); return }
      if (owner && await routeQuestionToOwner(payload, owner, notice, isCurrent)) return
    } catch (err) { void err }
  }
  // 279: a WORKER's explicit escalation (workspace.tasks.escalate) reaches its
  // owner first, exactly like its questions: on 1 Oct every worker ask that
  // reached the founder directly was one. A lead has no owner (resolve returns
  // null), an ask that is his by subject skips the owner, and a pane with no
  // owner — or any failure here — falls through to today's founder path.
  // r2 (the agent): an ask only the founder can act on (secrets, money, legal or
  // accounts, real-world actions, publishing sign-off) is not held either; its
  // card says why it skipped the lead — the same shape as the founder-topic card
  // above, and never the generic "use Send to route it there" to the lead.
  if (escalationEligible(notice)) {
    // 341 r2 (verdict P1, backlog 299): the declared need decides first. A declared founder-only need (secret, payment,
    // legal, real-world, publish) skips the lead whatever the text says. Prose (`founderOnlyAsk`, `founderTopic`) is the
    // fallback only: for an undeclared ask, and for a declared decision or review (lanes declare `decision` by default,
    // so a lane's "paste the Stripe key" still reaches the founder).
    let onlyFounder: ReturnType<typeof founderOnlyAsk> = declaredFounderOnly(notice)
    try {
      const owner = onlyFounder ? null : await resolveQuestionOwner(origin.leaf.id)
      // r3 (verdict F3): the whole ask — its title and its description — not one field.
      const ask = [payload.detail ?? payload.title, notice.humanRequest?.context].filter(Boolean).join('. \n')
      onlyFounder ??= owner ? founderOnlyAsk(ask) : null
      if (!onlyFounder && owner && !founderTopic(ask) && await routeQuestionToOwner(payload, owner, notice, isCurrent, { escalation: true })) {
        onHeld?.({ heldBy: owner.name, note: escalationHeldNote(owner) })
        return
      }
    } catch (err) { void err }
    if (onlyFounder) {
      const why = FOUNDER_ONLY_WHY[onlyFounder]
      waitOn('you', 'founder', why)
      pushToast({ ...payload, attention: { to: 'founder', rule: `founder-only:${onlyFounder}`, why }, agentNotice: notice })
      return
    }
  }
  if (notice.kind === 'question' || notice.humanRequest?.basis === 'explicit-escalation') {
    try {
      const d = decideAttention(notice, origin.leaf.id, { title: payload.title, detail: payload.detail })
      // 416: a question held by nobody (a worker with no lead) takes the founder path below, as his ask.
      if (d && d.route.to !== 'founder' && !heldByNobody(d.route)) {
        const lead = d.route.to === 'lead' ? d.route.lead : undefined
        // 380: the same for the attention path's relay to a project lead. A board row pings nobody and stays.
        if (stated && lead) { notFiled(lead.name, 'lead', lead.paneId); return }
        waitOn(lead ? lead.name : 'you', d.route.to === 'lead' ? 'lead' : 'board', d.route.why, lead?.paneId)
        pushToast({ ...(await applyAttention(d, payload)), agentNotice: notice }); return
      }
      // 380 r2 (founder's pick on judge card 380-lead-waits, 9 Oct: "Quiet: a badge on the lead's card only; real asks
      // still reach me"): a LEAD's stated wait on the founder ("Still waiting on you: the hero zoom and the cleanup
      // approval") restates asks he already has: 106 Needs-you cards in four days. The lead's card keeps "waiting on
      // you · 3m" (the pane wait); no card, no count, no ping. This narrows 297, which sent every lead turn-wait to the
      // founder: a lead's question or direct request still does.
      // r3 (PM ruling on the 297 R24 probe): only when the WHOLE message asks nothing (`turnWait.asksNothing`): an
      // instruction or a question three paragraphs above a "Waiting for you." closer is a real ask and keeps its card.
      if (stated && notice.turnWait?.asksNothing === true && (d?.route.to === 'founder' || (d && heldByNobody(d.route)))) { notFiled('you', 'founder'); return }
      if (d) payload = await applyAttention(d, payload)
      if (d && (d.route.to === 'founder' || heldByNobody(d.route))) notice = founderRouted(notice, d.route.why)
    } catch (err) { /* routing is advisory: a failure here must never lose a human's ask */ void err }
  }
  waitOn('you', 'founder')
  if (notice.kind === 'question') notice = withAgentReport(notice, sessionId)
  const native = notice.humanRequest?.basis === 'native-permission'
  let directUser = false
  try { directUser = notice.kind !== 'routine' && getNotificationPrefsSync().agentRelationships?.[`pane:${origin.leaf.id}`] === 'user' } catch { /* policy path re-reads prefs */ }
  if (notice.humanRequest || directUser) {
    // 193: a Claude permission prompt answered from a card (lead first, then the
    // founder) is held back while that path owns it; the path re-emits exactly
    // this notice if it closes without a decision. Codex, questions and any
    // failure here keep today's path.
    const claudePrompt = native && notice.kind === 'permission' && origin.leaf.paneKind === 'claude' && notice.sourceEvent !== 'approval-fallback'
    if (claudePrompt) {
      const held = { ...payload, agentNotice: notice }
      try {
        const { approvals } = await import('./permission-approvals-host')
        if (await approvals().absorbNotice(sessionId, (back) => pushToast(handedBack(held, back)))) return
      } catch { /* approvals unavailable: today's notice */ }
    }
    if (native) {
      const cached = snapshot && Date.now() - snapshot.at <= HISTORY_SNAPSHOT_MAX_AGE_MS ? snapshot.items : undefined
      primeInteractionHistory()
      if (cached && !notice.recordedDelegation) {
        try {
          const current = currentDelegation(cached, origin, sessionId)
          if (current) notice = { ...notice, recordedDelegation: { kind: 'interaction', id: current.receipt.id, coordinatorSessionId: current.lead.leaf.sessionId } }
        } catch { /* display attribution only */ }
      }
    }
    const plainKey = pushToast({ ...payload, agentNotice: notice })
    // 441: nothing absorbed this Claude prompt, so it is a plain, pane-wide row; approvals retires it when that call's
    // own result lands (permission-approvals.ts `notePlain`), not at the end of the turn.
    if (claudePrompt && plainKey) {
      try {
        // r2: the pane's conversation, so a notice that beats its hook can be proved by the call pending in it.
        let transcriptPath: string | null = null
        if (origin.leaf.claudeSessionId) {
          const { resolveConversationPath } = await import('./conversation-tail')
          transcriptPath = await resolveConversationPath({ sessionId: origin.leaf.claudeSessionId, cwd: origin.leaf.cwd, ownPane: true }).catch(() => null)
        }
        const { approvals } = await import('./permission-approvals-host')
        approvals().notePlain(sessionId, plainKey, transcriptPath)
      } catch { /* approvals unavailable: the sweep retires it */ }
    }
    return
  }

  const eligible = notice.kind === 'permission' && coordinatorEligible(notice)
  if (eligible) {
    try {
      // Live graph ownership: recorded by the graph runner, validated edge by edge.
      const leadId = notificationContext(notice, runs, id=>!!tabStore.findPaneBySessionId(id)).currentLeadSessionId
      const lead = leadId ? tabStore.findPaneBySessionId(leadId) : undefined
      if (lead && leadId && await routePermissionToCoordinator({ ...payload, agentNotice: notice }, { paneId:lead.leaf.id, sessionId:leadId, name:lead.leaf.userTitle ?? lead.leaf.agentIdentity?.name ?? tabStore.getTabDisplayName(lead.tabId) ?? 'Recorded coordinator' }, isCurrent)) return
    } catch { /* provenance unavailable: critical requests continue to fail open */ }
  }
  const receipts = await boundedHistory()
  if (receipts) {
    try {
      const current = eligible ? currentDelegation(receipts, origin, sessionId) : undefined
      if (current) {
        const { receipt, lead } = current
        const leadName = lead.leaf.userTitle ?? lead.leaf.agentIdentity?.name ?? tabStore.getTabDisplayName(lead.tabId) ?? receipt.source.title
        notice = { ...notice, recordedDelegation: { kind:'interaction', id:receipt.id, coordinatorSessionId:lead.leaf.sessionId } }
        if (await routePermissionToCoordinator({ ...payload, agentNotice:notice }, { paneId:lead.leaf.id, sessionId:lead.leaf.sessionId!, name:leadName }, isCurrent)) return
      }
      const recordedDelegation = historicalDelegation(receipts, origin, notice)
      if (recordedDelegation) notice = { ...notice, recordedDelegation }
    } catch { /* preserve graph evidence; never convert an unknown blocker to quiet */ }
  }
  // Matching completion may arrive during asynchronous provenance lookup.
  if (!isCurrent || isCurrent()) pushToast({ ...payload, agentNotice: notice })
}
