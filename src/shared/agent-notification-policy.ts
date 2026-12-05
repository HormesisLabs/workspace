/** Notification authority comes exclusively from recorded graph provenance. */
export type AgentNotificationMode = 'auto' | 'follow' | 'quiet'
export interface NotificationRun {
  runId: string
  parentRunId?: string
  parentNodeId?: string
  interrupted?: boolean
  finished?: boolean
  launchedBy?: { sessionId: string }
  nodes: Record<string, { paneId?: string; sessionId?: string; liveSessionId?: string }>
}
/**
 * Why a request is the human's. `founder-route` (297): attention routing itself sent this ask to the founder (a lead's
 * own question, `lead-question`; a money/customer/taste ask, `founder-topic`). Without it such an ask had no human
 * basis and no lead, read as `unknown`, and the renderer recorded it silently: the 2 Oct BigLead go-aheads.
 */
export type HumanRequestBasis = 'explicit-escalation' | 'native-permission' | 'direct-user' | 'founder-route'
export type IntendedResponder =
  | { kind: 'human'; basis: HumanRequestBasis; reason: string }
  | { kind: 'lead'; sessionId: string }
  | { kind: 'unknown' }
export interface AgentNotice {
  limitStop?: import('./limit-stop').LimitStop
  permissionCoordinator?: { sessionId: string; paneId: string; stage: 'waiting' | 'escalated'; name: string }
  /**
   * Question routing: a question whose pane HAS an owner is that owner's
   * obligation, not a founder interrupt. `waiting` is the asking pane's card
   * while the owner holds it; `handed-to-human` is how an owned question
   * reaches the founder: the owner hands it over, or the owner has not
   * answered within `OWNER_ANSWER_WINDOW_MS` (192).
   */
  /** `handedBy` (389): `owner` = its owner sent it up itself (questions.toHuman); `workspace` = nobody decided (the owner's
   *  window lapsed, the asker's pane closed first, or the owner went away). */
  questionCoordinator?: { sessionId: string; paneId: string; stage: 'waiting' | 'handed-to-human'; name: string; via?: string; handedBy?: 'owner' | 'workspace' }
  /** 375 r2: Open found the asker cannot be resumed. `lead`: that pane takes the answer (the ask was transferred to
   *  it); `none`: nobody can, the human decides it himself. Absent while the asker can still be opened or resumed. */
  askerRecovery?: { state: 'lead'; paneId: string; name: string } | { state: 'none' }
  /** 438, main-owned (monitors/delivery.ts): this item is a failing MONITOR, not an agent's ask. It has no asker and no
   *  pane: it is titled by the monitor and cleared by its recovery or the founder's Pause / Snooze / Dismiss. */
  monitor?: import('./monitor-incident').MonitorIncidentNotice
  /** Main-owned (the Stop route): what a parked turn waits for, from `agent-question.turnWait`. */
  turnWait?: import('./agent-question').TurnWait
  /** Main-owned native observer marker; never accepted from authored JSON. */
  legacyCodexPermission?: boolean
  /** Main-owned producer metadata; authored request JSON cannot claim replay. */
  sourceEvent?: string
  delivery?: 'live' | 'snapshot' | 'replay'

  /** Main-owned evidence; never accepted from authored request JSON. */
  recordedDelegation?: { kind: 'graph' | 'interaction'; id: string; coordinatorSessionId?: string }

  scope?: 'agent' | 'graph'
  /** Producer evidence, never inferred from attention state, rank or selection. */
  /** `context`: 279 r3, the rest of what the asker wrote (an escalation's description), classified with `reason`. */
  /** 713: `contextTruncated`: the description was cut at intake, so what is kept never decides whose ask it is. */
  humanRequest?: { basis: HumanRequestBasis; reason: string; context?: string; contextTruncated?: true }

  paneId?: string
  sessionId?: string
  /** 282, main-owned: the provider's conversation id (a hook's `session_id`); names an agent whose pane is unknown. */
  conversationId?: string
  runId?: string
  nodeId?: string
  kind: 'routine' | 'question' | 'permission' | 'failure'
  /** Origin-local logical incident ID; sharing a string does not prove forwarding. */
  incidentId?: string
  /** 341, main-owned: the producer's declaration of what this is (an ask of a kind, or a non-ask class);
   *  `shared/needs-you-class.ts` classifies everything else. */
  needsYou?: import('./needs-you-class').NeedsYouDeclaration
  /** 671, main-owned (agent-toast-routing.ts, on the founder path only): the asking agent's own OSC 7501 report, present
   *  only when its current run has reported. An ask Workspace inferred from its words while it says it is not blocked is
   *  calm (`reportCalms`, shared/needs-you-class.ts): in Needs you, never a card, a sound or a banner. */
  agentReport?: import('./needs-you-class').AgentReport
}
/**
 * 294: Claude's own idle-input Notification (~60 s after a turn ends) and its per-turn Stop are agent CARD state
 * (`setAgentHookState`), never a founder notification: on 2 Oct ten panes sent 30 of them in ten minutes after a
 * restart, unnamed. Only a routine raw hook qualifies; a permission prompt, a question (AskUserQuestion, or a turn
 * that ended on one), a failure and any human request keep their paths. Codex hooks are not covered here.
 */
export const CARD_ONLY_HOOK_EVENTS: readonly string[] = ['claude-hook:stop', 'claude-hook:notification']
export function isCardOnlyHookNotice(notice: Pick<AgentNotice, 'kind' | 'sourceEvent' | 'humanRequest' | 'turnWait'> | undefined): boolean {
  return !!notice && notice.kind === 'routine' && !notice.humanRequest && !notice.turnWait
    && CARD_ONLY_HOOK_EVENTS.includes(notice.sourceEvent ?? '')
}
/** Live graph ownership is distinct from retained delegation history. Every edge
 * must still be active and its recorded lead session resolvable by main. This is
 * routing eligibility, not proof of delivery, acknowledgement or a lead wake. */
function currentGraphLead(run: NotificationRun | undefined, runs: NotificationRun[], isLiveSession: (sessionId: string) => boolean, graphScope: boolean): string | undefined {
  let cursor = run
  let nearest: string | undefined
  const visited = new Set<string>()
  while (cursor) {
    // A graph outcome may be stamped finished before emission; validate its
    // parent chain. Worker notices must also have an active origin run.
    if (((cursor !== run || !graphScope) && (cursor.finished || cursor.interrupted)) || visited.has(cursor.runId)) return undefined
    visited.add(cursor.runId)
    let parent: NotificationRun | undefined
    let sessionId: string | undefined
    if (cursor.parentRunId) {
      parent = runs.find(r => r.runId === cursor!.parentRunId)
      if (!parent) return undefined
      const node = cursor.parentNodeId ? parent.nodes[cursor.parentNodeId] : Object.values(parent.nodes).find(n => !!cursor!.launchedBy?.sessionId && (n.liveSessionId ?? n.sessionId) === cursor!.launchedBy!.sessionId)
      sessionId = node?.liveSessionId ?? node?.sessionId
      if (!sessionId) return undefined
    } else if (cursor.launchedBy?.sessionId) {
      sessionId = cursor.launchedBy.sessionId
      const matches = runs.filter(r => Object.values(r.nodes).some(n => (n.liveSessionId ?? n.sessionId) === sessionId))
      parent = matches.find(r => !r.finished && !r.interrupted) ?? matches[0]
    } else return nearest
    try { if (!isLiveSession(sessionId)) return undefined } catch { return undefined }
    nearest ??= sessionId
    cursor = parent
  }
  return nearest
}
/**
 * Ownership beyond graph runs (attention-routing s0 r2, founder.166): a worker
 * spawned with openClaudePane / a fleet member has no run chain, so its lead
 * comes from the spawn/fleet chain or the project's Lead-group pane. Main
 * supplies the resolver; the pure policy only asks "who leads this pane?".
 */
export interface PaneOwnership {
  /** The lead pane's live session for a worker pane, or undefined when it has none (or is itself a lead). */
  leadOf(paneId: string): { sessionId: string; paneId: string; via: 'spawn-chain' | 'fleet-chief' | 'project-lead' } | undefined
}

export function notificationContext(notice: AgentNotice, runs: NotificationRun[], isLiveSession: (sessionId: string) => boolean = () => false, ownership?: PaneOwnership) {
  const run = notice.runId ? runs.find(r => r.runId === notice.runId) : runs.find(r =>
    !r.finished && !r.interrupted && Object.values(r.nodes).some(n => (n.liveSessionId ?? n.sessionId) === notice.sessionId && !!notice.sessionId))
  const node = run && (notice.nodeId ? run.nodes[notice.nodeId] : Object.values(run.nodes).find(n => (n.liveSessionId ?? n.sessionId) === notice.sessionId))
  const stablePaneId = node?.paneId ?? notice.paneId
  // 282 r2 (F2): a hook with no pane (claude started outside Workspace) is keyed by its conversation, so two such agents in
  // one project never share a key (the tab / project fallbacks after this would merge them into one pending item).
  const agentKey = stablePaneId ? `pane:${stablePaneId}` : notice.sessionId ? `session:${notice.sessionId}` : notice.runId ? `run:${notice.runId}`
    : notice.conversationId ? `conversation:${notice.conversationId}` : undefined
  let cursor = notice.recordedDelegation?.kind === 'interaction' ? undefined : run
  let delegated = !!notice.recordedDelegation
  let coordinatorSessionId: string | undefined = notice.recordedDelegation?.coordinatorSessionId
  let responsibleLeadSessionId: string | undefined = notice.recordedDelegation?.coordinatorSessionId
  const visited = new Set<string>()
  while (cursor && !visited.has(cursor.runId)) {
    visited.add(cursor.runId)
    if (cursor.launchedBy?.sessionId) { delegated = true; coordinatorSessionId = cursor.launchedBy.sessionId; responsibleLeadSessionId ??= cursor.launchedBy.sessionId }
    if (!cursor.parentRunId) {
      const launcher = cursor.launchedBy?.sessionId
      cursor = launcher ? runs.find(r => !visited.has(r.runId) && !r.finished && !r.interrupted && Object.values(r.nodes).some(n => (n.liveSessionId ?? n.sessionId) === launcher)) : undefined
      continue
    }
    const parent = runs.find(r => r.runId === cursor!.parentRunId)
    // Broken / stale edges cannot justify suppressing an otherwise direct agent.
    if (!parent || parent.interrupted || parent.finished || (cursor.parentNodeId && !parent.nodes[cursor.parentNodeId])) break
    delegated = true
    const lead = cursor.parentNodeId ? parent.nodes[cursor.parentNodeId] : undefined
    coordinatorSessionId = lead?.liveSessionId ?? lead?.sessionId ?? coordinatorSessionId
    responsibleLeadSessionId ??= lead?.liveSessionId ?? lead?.sessionId
    cursor = parent
  }
  let currentLeadSessionId = currentGraphLead(run, runs, isLiveSession, notice.scope === 'graph')
  let leadVia: 'graph' | 'spawn-chain' | 'fleet-chief' | 'project-lead' | undefined = currentLeadSessionId ? 'graph' : undefined
  // No verified graph chain: the spawn/fleet chain, then the project's lead pane. Actionable notices only —
  // routine work stays visible unless a recorded delegation quiets it (`delegated` is not set here).
  if (!currentLeadSessionId && notice.kind !== 'routine' && ownership && stablePaneId) {
    try {
      const lead = ownership.leadOf(stablePaneId)
      if (lead && isLiveSession(lead.sessionId)) { currentLeadSessionId = lead.sessionId; leadVia = lead.via }
    } catch { /* ownership unavailable: unknown, never a human claim */ }
  }
  return { agentKey, delegated, coordinatorSessionId, responsibleLeadSessionId, currentLeadSessionId, leadVia, runId: run?.runId }
}
export function quietAgentNotice(notice: AgentNotice, context: ReturnType<typeof notificationContext>, modes: Record<string, AgentNotificationMode> = {}): boolean {
  const mode = context.agentKey ? modes[context.agentKey] : undefined
  // Only verified live graph ownership can quiet an actionable request.
  if (notice.kind !== 'routine') return mode !== 'follow' && intendedResponder(notice, context).kind === 'lead'
  if (notice.scope === 'graph' || context.delegated) return true
  // Inspection and unknown ownership never subscribe the human to routine work.
  return mode === 'quiet' || (mode !== 'follow' && notice.humanRequest?.basis !== 'direct-user')
}
/** Attention is not recipient intent. Unknown blockers stay visible without a human claim. */
export function intendedResponder(notice: AgentNotice, context: ReturnType<typeof notificationContext>): IntendedResponder {
  if (notice.permissionCoordinator?.stage === 'waiting') return { kind: 'lead', sessionId: notice.permissionCoordinator.sessionId }
  // An owned question is its owner's while they hold it; a handover is producer evidence and falls through to `humanRequest` below.
  if (notice.questionCoordinator?.stage === 'waiting') return { kind: 'lead', sessionId: notice.questionCoordinator.sessionId }
  const request = notice.humanRequest
  if (request?.reason.trim() && (request.basis === 'explicit-escalation' || request.basis === 'native-permission' || request.basis === 'direct-user' || request.basis === 'founder-route')) {
    return { kind: 'human', ...request }
  }
  const lead = notice.kind === 'routine' ? context.responsibleLeadSessionId : context.currentLeadSessionId
  return lead
    ? { kind: 'lead', sessionId: lead }
    : { kind: 'unknown' }
}
/** Bounded dedup; never merges distinct workers/issues merely because they share a lead. */
export class AgentNoticeDedup {
  private seen = new Map<string, number>()
  duplicate(key: string, now = Date.now(), retentionMs = 20_000): boolean {
    for (const [id, at] of this.seen) if (now >= at) this.seen.delete(id)
    if (this.seen.has(key)) return true
    this.seen.set(key, now + retentionMs)
    if (this.seen.size > 1000) this.seen.delete(this.seen.keys().next().value!)
    return false
  }
}
