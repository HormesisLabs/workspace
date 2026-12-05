import {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_MAX_CONCURRENCY,
  effectiveNeeds,
  type AgentGraph,
  type GraphNode,
} from './schema'

/**
 * The agent-graph run engine — the whole policy, as a pure reducer.
 *
 *     step(graph, state, event) -> { state, actions }
 *
 * Nothing here spawns a pane, types into a pty, runs a command or touches the
 * clock. It returns ACTIONS describing what should happen; `runner.ts` performs
 * them. That split is deliberate: this file decides when an agent is sent back
 * to redo work and when the human gets woken up, and those decisions have to be
 * testable exhaustively without standing up terminals.
 *
 * Completion is OBSERVED, never awaited. Nodes are CLI panes on the human's
 * subscription, so there is no response to return — the engine learns a node
 * finished from the Stop hook and reads its output from the transcript. Hence
 * the event-in/actions-out shape rather than async calls.
 *
 * ── The verification loop ────────────────────────────────────────────────────
 * A producer finishing does not mean its work is good. If some node `verifies`
 * it, the producer parks in `awaiting-verify` and the verifier is briefed with
 * its transcript. The verifier's answer decides:
 *
 *   PASS → the producer passes, dependents unblock.
 *   FAIL → the producer goes back to `running`, re-briefed with the verifier's
 *          exact complaint, and the VERIFIER returns to `pending` so it checks
 *          the next attempt too. After `maxAttempts` the producer fails and the
 *          human is escalated to; dependents stay blocked rather than building
 *          on rejected work.
 *
 * A verifier's `gate` is the objective half. An agent can talk itself into
 * PASS; `vitest` cannot. A non-zero exit is a FAIL whatever the verdict said.
 */

/** How many times a reviewer may fail to produce a usable verdict before the
 *  run stops and asks a human. Deliberately small and separate from the
 *  producer's repair budget: a reviewer that cannot answer twice is broken, and
 *  retrying it forever silently stalls the work it was meant to judge. */
export const DEFAULT_MAX_REVIEW_ATTEMPTS = 2
/** Times a review may be re-bound, free, to work that changed while it ran. A
 *  tree that keeps moving after that is charged to the reviewer's budget, so a
 *  producer still editing cannot stall the run forever. */
export const MAX_STALE_REBINDS = 2

/** `abandoned` (269, #134): the run exceeded its time limit with work unconfirmed; the stale-run reaper finished
 *  it so its scheduled slot is free. Panes are left open. */
export type RunOutcome = 'completed' | 'failed' | 'stopped' | 'abandoned'

export type NodeState = 'pending' | 'running' | 'awaiting-verify' | 'passed' | 'failed'

export interface NodeRun {
  state: NodeState
  /** Pane hosting this node's agent, once spawned. */
  paneId?: string
  /** PTY session id, used to address queueInput. */
  sessionId?: string
  /** How many times this node has been sent back by a verifier for SUBSTANTIVE
   *  reasons. The repair budget. A reviewer malfunction must never spend it. */
  attempts: number
  /** How many times THIS node (as a reviewer) failed to deliver a usable
   *  verdict. A separate protocol budget, so a broken reviewer cannot fail the
   *  work it was asked to judge. */
  reviewAttempts: number
  /** Identity of the attempt currently in flight. Minted when the node is
   *  briefed, so a delayed or duplicate completion can be matched to the
   *  attempt that produced it rather than to the pane alone — a pane outlives
   *  many attempts. */
  attemptId?: string
  /** For a producer: what its latest finished attempt actually produced
   *  (worktree + commit + dirty-tree identity, supplied by the runner). */
  candidate?: string
  /** For a reviewer: the candidate identity it was given to review. A PASS is
   *  only binding while this still equals the target's candidate. */
  reviewedCandidate?: string
  /** Immutable record of every completed attempt on this node. Historical
   *  findings must stay visible; a later PASS does not erase an earlier FAIL. */
  history?: Array<{ attemptId?: string; kind: VerdictKind; reason: string; candidate?: string }>
  /** The most recent verifier complaint, kept for the status view. */
  contextSnapshotId?: string
  contextSnapshotIds?: string[]
  latestPrompt?: string
  promptAt?: number
  /** When this attempt's brief reached the agent. A completion from a pane that
   *  has produced no output since cannot belong to this attempt. */
  briefedAt?: number
  /** Codex turn ids already accepted as completions for this node, so a
   *  duplicate notify for the same turn cannot complete it twice. */
  completedTurnIds?: string[]
  /** A confirmed Codex turn observed while scheduling was stopped, not yet
   * applied to the engine. Correlated with the attempt, not just its pane. */
  stoppedTurn?: { turnId: string; attemptId?: string }
  /** 269 (#133): the Codex conversation this attempt runs in, pinned on strong evidence only — its pane's own hook
   *  reported it, or its rollout carries this node's brief. Completions are read from it, whatever the pane's
   *  binding says later. */
  providerSession?: { attemptId: string; id: string; source: 'hook' | 'brief' }
  /** 269: when a Codex completion for this attempt was first held (no confirmable turn); cleared on confirmation. */
  heldAt?: number
  latestReport?: string
  reportAt?: number
  lastVerdict?: string
  /** Set while a verifier is waiting on its gate, so the gate result can be
   *  combined with the verdict it already gave. */
  pendingVerdict?: Verdict
  /** Requirements revision in force when this attempt started. A verdict is
   *  only binding for the revision its review was started under. */
  requirementsRevision?: number
  /** A direction change reached this attempt while it was already in flight. */
  revising?: { revision: number; since: number }
  /** Why a reviewer is being re-armed without new work from its target. */
  rereviewReason?: string
  /** When a supervisor explicitly resumed this attempt after a restart ended its turn. */
  resumedAt?: number
  /** Reviews re-bound to a target that moved underneath them, without charging the reviewer. */
  staleRebinds?: number
  /** This attempt's brief carried the DELIVERED / NOT DELIVERED protocol. */
  deliveryProtocol?: boolean
  /** The latest turn ended without delivering; the node stays running. */
  undelivered?: { at: number; reason: string }
  /** 446 (3a): this attempt's turn ended on an API error (Claude's StopFailure, or its error banner in the transcript).
   *  `transient` is retried once when the Mac is awake (`retryDue` until then, `retried` after); `auth` fails at once. */
  /** r2: keyed by `attemptId` + the failed turn's start (`turnStartedAt`, when the transcript gave it), so one failed
   *  turn seen by both the hook and the transcript counts once; `retryAt` is when the retry was typed, and only a turn
   *  started at or after it can fail the retry. */
  turnFailure?: { at: number; kind: 'auth' | 'transient'; detail: string; retryDue?: boolean; retried?: boolean; attemptId?: string; turnStartedAt?: number; retryAt?: number }
  /** 446 (1a): the transcript turn (its final message's time) the backstop already applied, so it applies once. */
  backstopTurnAt?: number
  /** 446 r2 (1): the Claude conversation this attempt was briefed in; the backstop reads only that conversation. */
  briefConversationId?: string
  /** 446 r2 (2): this node was still running when its run failed, and its turn has since ended (its Stop, the transcript,
   *  its pane going away, or the reaper). Observed, not judged: its state stays as it was. */
  endedAfterRunAt?: number
}

/**
 * An explicit direction change from the user or a coordinator, applied to a
 * run. `id` refers to the durable record of the decision (a memory `decision`
 * record); the run keeps its own ordered copy so briefs, verdicts and history
 * can cite the revision they were made under.
 */
export interface Decision {
  id: string
  /** The run's requirements revision this decision created. */
  revision: number
  summary: string
  /** Who decided, as recorded by the caller (attribution, not authentication). */
  source: string
  at: number
  /** Nodes whose work or review criteria it affects. */
  nodes: string[] | 'all'
}

export interface RunState {
  runId: string
  graphName: string
  /** Sidebar group every pane in this run is filed under. */
  group: string
  nodes: Record<string, NodeRun>
  /** Set once no node can make further progress. */
  /** `reason` separates outcomes that `ok: false` alone conflated (WS-002): a
   *  run a human STOPPED is not a run that FAILED, and its agents may still be
   *  working. Absent on snapshots written before this existed. */
  finished?: { ok: boolean; at: number; reason?: RunOutcome }
  /** Direction changes applied to this run, oldest first. Absent = revision 0. */
  requirements?: { revision: number; decisions: Decision[] }
}

export type GraphEvent =
  | { kind: 'start' }
  /** A direction change. Idempotent by `id`. */
  | { kind: 'decision'; id: string; summary: string; source: string; at: number; nodes: string[] | 'all' }
  /** A pane was created for a node (paneId/sessionId now known). */
  | { kind: 'spawned'; node: string; paneId: string; sessionId: string }
  /** The Stop hook fired for a pane: its agent finished a turn. */
  /** `candidate` identifies WHAT the attempt produced: worktree + commit +
   *  dirty-tree identity for code work, supplied by the runner. A commit alone
   *  cannot identify uncommitted changes, so the runner hashes the dirty tree
   *  too. Absent for agents/workflows with no artifact identity. */
  | {
      kind: 'agent-finished'
      paneId: string
      lastMessage?: string
      candidate?: string
      /** The attempt this completion belongs to, when the runner knows it. A
       *  pane outlives many attempts, so pane identity alone cannot reject a
       *  delayed or duplicated Stop hook from a previous one. */
      attemptId?: string
      /** When a REVIEWER finishes, the target's candidate re-read at that
       *  moment. Someone may have edited the tree while the review ran. */
      targetCandidate?: string
    }
  /** A verifier's gate command exited. */
  /** `attemptId` is the attempt the gate was issued FOR. A gate is async; by
   *  the time it exits the node may be on a later attempt, and applying a stale
   *  result would judge new work with an old command's exit code. */
  | {
      kind: 'gate-result'
      node: string
      ok: boolean
      output?: string
      attemptId?: string
      /** The TARGET's candidate re-read now, at gate exit. The tree can change
       *  while a gate runs; comparing against the value captured when the
       *  reviewer started would miss exactly that window. */
      targetCandidate?: string
    }

export type GraphAction =
  | { type: 'spawn'; node: string; agent: GraphNode['agent']; group: string; cwd?: string }
  /** Tell an agent already working on a node about a direction change. The
   *  runner delivers it without typing into the pane (see runner). */
  | { type: 'notify'; node: string; paneId: string; sessionId: string; decision: Decision; text: string }
  | { type: 'brief'; node: string; paneId: string; sessionId: string; text: string }
  | { type: 'run-gate'; node: string; command: string; cwd?: string; attemptId?: string }
  | { type: 'escalate'; node: string; reason: string }
  | { type: 'finished'; ok: boolean }

export interface StepResult {
  state: RunState
  actions: GraphAction[]
}

export function initialRunState(graph: AgentGraph, runId: string, group?: string): RunState {
  const nodes: Record<string, NodeRun> = Object.create(null)
  for (const id of Object.keys(graph.nodes)) nodes[id] = { state: 'pending', attempts: 0, reviewAttempts: 0 }
  return { runId, graphName: graph.name, group: group ?? `▦ ${graph.name}`, nodes }
}

/**
 * Read a verdict out of a verifier's closing message.
 *
 * THREE outcomes, not two. Absence of a verdict still never accepts work — but
 * it is not the same event as a rejection, and conflating them charged the
 * PRODUCER for the REVIEWER's malfunction:
 *
 *   pass       the reviewer judged the work and approved it
 *   reject     the reviewer judged the work and found it wanting  (substantive)
 *   incomplete the reviewer did not deliver a usable judgement     (protocol)
 *
 * `incomplete` covers an empty closing message and a last line that is not a
 * VERDICT line. Previously both returned `pass: false`, so applyVerdict sent
 * the producer back with "verifier gave no VERDICT: line" as its complaint —
 * text the producer cannot act on — and burned one of its repair attempts for
 * a failure it did not cause. The reviewer now retries on its own budget.
 */
export type VerdictKind = 'pass' | 'reject' | 'incomplete'

export interface Verdict {
  kind: VerdictKind
  reason: string
}

export function parseVerdict(message: string | undefined): Verdict {
  const text = (message ?? '').trim()
  if (!text) return { kind: 'incomplete', reason: 'reviewer produced no closing message' }
  const m = text.split(/\r?\n/).at(-1)!.match(/^VERDICT:[ \t]*(PASS|FAIL)\b[ \t]*[-—:]?[ \t]*(.*)$/i)
  if (!m) return { kind: 'incomplete', reason: 'reviewer gave no VERDICT: line' }
  const pass = m[1].toUpperCase() === 'PASS'
  const reason = m[2].trim()
  return {
    kind: pass ? 'pass' : 'reject',
    reason: reason || (pass ? 'approved' : 'rejected without a reason'),
  }
}

const nodeIdForPane = (state: RunState, paneId: string): string | undefined =>
  Object.keys(state.nodes).find((id) => state.nodes[id].paneId === paneId)

/** The node (if any) whose job is to check `target`. */
const verifierOf = (graph: AgentGraph, target: string): string | undefined =>
  Object.keys(graph.nodes).find((id) => graph.nodes[id].verifies === target)

const isRunning = (n: NodeRun): boolean => n.state === 'running'
export const requirementsRevision = (state: RunState): number => state.requirements?.revision ?? 0

/** Decisions that apply to a node, oldest first. A node is in scope when it is
 *  named, or when it reviews a named node (its acceptance criteria changed). */
export function decisionsFor(graph: AgentGraph, state: RunState, nodeId: string): Decision[] {
  const verifies = graph.nodes[nodeId]?.verifies
  return (state.requirements?.decisions ?? []).filter(d =>
    d.nodes === 'all' || d.nodes.includes(nodeId) || (!!verifies && d.nodes.includes(verifies)))
}

/** The current direction for a node, for inclusion in any brief it receives. */
export function directionText(graph: AgentGraph, state: RunState, nodeId: string): string {
  const list = decisionsFor(graph, state, nodeId)
  if (!list.length) return ''
  return `Current direction (requirements revision ${requirementsRevision(state)}). These decisions override anything earlier in this brief that conflicts with them:\n` +
    list.map(d => `- r${d.revision} · ${d.source}: ${d.summary}`).join('\n')
}

/** Nodes whose dependencies have all passed and which are not started yet. */
function readyNodes(graph: AgentGraph, state: RunState): string[] {
  return Object.keys(graph.nodes).filter((id) => {
    if (state.nodes[id].state !== 'pending') return false
    const node = graph.nodes[id]
    // A verifier needs completed work from its target, and passed work from
    // its other dependencies. Its target cannot pass until this review does.
    if (node.verifies) {
      return state.nodes[node.verifies]?.state === 'awaiting-verify' &&
        (node.needs ?? []).filter(dep => dep !== node.verifies).every(dep => state.nodes[dep]?.state === 'passed')
    }
    return effectiveNeeds(node).every((dep) => state.nodes[dep]?.state === 'passed')
  })
}

/** Each brief belongs to the current repair/review and requirements revision.
 * A verifier also changes attempts when its producer is repaired. */
function attemptIdFor(graph: AgentGraph, state: RunState, id: string): string {
  const node = state.nodes[id]
  const target = graph.nodes[id].verifies
  const repair = target ? state.nodes[target]?.attempts ?? 0 : 0
  const revision = requirementsRevision(state)
  // A free re-bind (WS-019) changes neither counter, so it must still mint a new
  // id: otherwise a late completion of the stale review matches the new attempt.
  const rebinds = node.staleRebinds ?? 0
  return `${id}#${node.attempts ?? 0}.${node.reviewAttempts ?? 0}${repair ? `.p${repair}` : ''}${revision ? `.r${revision}` : ''}${rebinds ? `.s${rebinds}` : ''}`
}

/** Spawn as many ready nodes as the concurrency cap allows. */
function scheduleReady(
  graph: AgentGraph,
  state: RunState,
  maxConcurrency: number,
): GraphAction[] {
  const running = Object.values(state.nodes).filter(isRunning).length
  let slots = Math.max(0, maxConcurrency - running)
  const actions: GraphAction[] = []
  for (const id of readyNodes(graph, state)) {
    if (slots <= 0) break
    const node = graph.nodes[id]
    const prev = state.nodes[id]
    state.nodes[id] = {
      ...prev,
      state: 'running',
      // Deterministic, so the engine stays pure and a replayed event stream
      // reproduces the same identities. Unique per attempt because one of the
      // two counters advances on every retry.
      attemptId: attemptIdFor(graph, state, id),
      requirementsRevision: requirementsRevision(state),
      revising: undefined,
      rereviewReason: undefined,
      // A reviewer is bound, at the moment it starts, to the exact candidate it
      // is being asked to judge. Its PASS is only binding while the target
      // still holds that candidate — see applyVerdict.
      ...(node.verifies ? { reviewedCandidate: state.nodes[node.verifies]?.candidate } : {}),
    }
    const run = state.nodes[id]
    if (run.paneId && run.sessionId) {
      actions.push({ type: 'brief', node: id, paneId: run.paneId, sessionId: run.sessionId,
        text: prev.rereviewReason
          ? `Review "${node.verifies}" again: ${prev.rereviewReason}. Your earlier verdict is kept as history but no longer accepts the work.\n\n${node.brief}`
          : `The node you rejected has been reworked. Check it again.\n\n${node.brief}` })
    } else {
      actions.push({ type: 'spawn', node: id, agent: node.agent, group: node.group ?? state.group, cwd: node.cwd })
    }
    slots--
  }
  return actions
}

/**
 * Has the run stopped being able to progress? True when nothing is running or
 * awaiting a verifier and nothing further can become ready.
 */
function terminalCheck(graph: AgentGraph, state: RunState): GraphAction[] {
  if (state.finished) return []
  const busy = Object.values(state.nodes).some(
    (n) => n.state === 'running',
  )
  if (busy) return []
  if (readyNodes(graph, state).length > 0) return []
  const ok = Object.values(state.nodes).every((n) => n.state === 'passed')
  state.finished = { ok, at: 0, reason: ok ? 'completed' : 'failed' }
  return [{ type: 'finished', ok }]
}

const clone = (s: RunState): RunState => ({
  ...s,
  nodes: Object.fromEntries(Object.entries(s.nodes).map(([k, v]) => [k, { ...v }])),
})

export function step(
  graph: AgentGraph,
  prev: RunState,
  event: GraphEvent,
  opts: { maxConcurrency?: number } = {},
): StepResult {
  if (prev.finished) return { state: prev, actions: [] }
  const state = clone(prev)
  const maxConcurrency = opts.maxConcurrency ?? graph.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY
  const actions: GraphAction[] = []

  switch (event.kind) {
    case 'start': {
      actions.push(...scheduleReady(graph, state, maxConcurrency))
      break
    }

    case 'decision': {
      // Idempotent: the same decision delivered twice changes nothing.
      if (state.requirements?.decisions.some(d => d.id === event.id)) break
      const revision = requirementsRevision(state) + 1
      const named = event.nodes === 'all' ? Object.keys(graph.nodes) : event.nodes.filter(n => graph.nodes[n])
      const decision: Decision = { id: event.id, revision, summary: event.summary, source: event.source, at: event.at, nodes: event.nodes === 'all' ? 'all' : named }
      state.requirements = { revision, decisions: [...(state.requirements?.decisions ?? []), decision] }
      // In scope: named nodes and the reviewers of named nodes.
      const affected = new Set(named)
      for (const n of named) { const v = verifierOf(graph, n); if (v) affected.add(v) }
      const remember = (n: NodeRun, reason: string): NodeRun => ({ ...n, history: [...(n.history ?? []), { attemptId: n.attemptId, kind: 'incomplete', reason, candidate: n.candidate }] })
      const note = `Direction changed (requirements r${revision}, from ${event.source}): ${event.summary}`
      for (const id of affected) {
        const run = state.nodes[id]
        const node = graph.nodes[id]
        if (!run || !node) continue
        if (run.state === 'running' || run.state === 'awaiting-verify') {
          // Work in flight keeps going; the agent is told now, not at its final report.
          state.nodes[id] = { ...run, revising: { revision, since: event.at } }
          if (run.paneId && run.sessionId) {
            actions.push({ type: 'notify', node: id, paneId: run.paneId, sessionId: run.sessionId, decision,
              text: `${note}\n\nThis applies to your current work on "${id}". Continue from where you are and follow it; say so in your final report.` })
          }
          continue
        }
        if (run.state !== 'passed') continue // pending picks it up in its brief; failed stays failed
        const verifier = node.verifies ? undefined : verifierOf(graph, id)
        const target = node.verifies
        if (verifier || target) {
          // Stale acceptance: the accepted work goes back to awaiting review and
          // its reviewer is re-armed. Dependents that have not started stay blocked.
          const producer = target ?? id, reviewer = verifier ?? id
          const p = state.nodes[producer], r = state.nodes[reviewer]
          if (p?.state === 'passed') state.nodes[producer] = remember({ ...p, state: 'awaiting-verify' }, `accepted under requirements r${(r?.requirementsRevision ?? 0)}; direction changed to r${revision}: ${event.summary}`)
          if (r && r.state !== 'running') state.nodes[reviewer] = { ...r, state: 'pending', rereviewReason: note }
          // Work already building on the reopened node keeps going, but knows.
          for (const [depId, dep] of Object.entries(graph.nodes)) {
            const d = state.nodes[depId]
            if (affected.has(depId) || !effectiveNeeds(dep).includes(producer) || d?.state !== 'running' || !d.paneId || !d.sessionId) continue
            state.nodes[depId] = { ...d, revising: { revision, since: event.at } }
            actions.push({ type: 'notify', node: depId, paneId: d.paneId, sessionId: d.sessionId, decision,
              text: `${note}\n\n"${producer}", which your work on "${depId}" builds on, was accepted under the earlier direction and is being re-reviewed. Keep going, but check whether this changes your assumptions and say so in your final report.` })
          }
        } else {
          // Nothing reviews this node: it goes back to its own agent to revise.
          state.nodes[id] = remember({ ...run, state: 'running', requirementsRevision: revision, revising: { revision, since: event.at } }, `accepted under an earlier direction; revising for r${revision}`)
          if (run.paneId && run.sessionId) actions.push({ type: 'notify', node: id, paneId: run.paneId, sessionId: run.sessionId, decision,
            text: `${note}\n\nYour completed work on "${id}" was accepted under the earlier direction. Revise it to follow this, then say when you are done.` })
        }
      }
      actions.push(...scheduleReady(graph, state, maxConcurrency))
      break
    }

    case 'spawned': {
      const run = state.nodes[event.node]
      if (!run) break
      state.nodes[event.node] = { ...run, paneId: event.paneId, sessionId: event.sessionId }
      const node = graph.nodes[event.node]
      const attempt = run.attempts
      actions.push({
        type: 'brief',
        node: event.node,
        paneId: event.paneId,
        sessionId: event.sessionId,
        // The runner appends the transcript for a verifier; the brief itself
        // is the node's own text plus, on a retry, what it must fix.
        text:
          attempt > 0 && run.lastVerdict
            ? `${node.brief}\n\nA verifier REJECTED your previous attempt:\n${run.lastVerdict}\n\nAddress that specifically.`
            : node.brief,
      })
      break
    }

    case 'agent-finished': {
      const id = nodeIdForPane(state, event.paneId)
      if (!id) break // a pane outside this run
      const run = state.nodes[id]
      const node = graph.nodes[id]
      if (!run || !node || run.state !== 'running' || run.pendingVerdict) break
      // A completion carrying a different attempt id belongs to a previous
      // attempt in the same pane: a late Stop hook, or a duplicate. Applying it
      // would judge the attempt now in flight using output it never produced.
      if (event.attemptId && run.attemptId && event.attemptId !== run.attemptId) break

      if (node.verifies) {
        // A verifier just answered. Its gate, if any, decides alongside it.
        const verdict = parseVerdict(event.lastMessage)
        // An UNUSABLE review is not evidence about the work, so the gate must
        // not run at all. Running it would let a failing gate convert "the
        // reviewer never answered" into a substantive rejection charged to the
        // producer — the exact confusion this change exists to remove.
        // Refresh what the target currently IS before judging it. Without
        // this the comparison in applyVerdict is against the value captured
        // when the reviewer started, so an edit made during the review is
        // invisible and a stale PASS is accepted.
        if (event.targetCandidate !== undefined) {
          const t = state.nodes[node.verifies]
          if (t) state.nodes[node.verifies] = { ...t, candidate: event.targetCandidate }
        }
        if (node.gate && verdict.kind !== 'incomplete') {
          state.nodes[id] = { ...run, pendingVerdict: verdict }
          actions.push({ type: 'run-gate', node: id, command: node.gate, cwd: node.cwd, attemptId: run.attemptId })
          break
        }
        actions.push(...applyVerdict(graph, state, id, verdict, maxConcurrency))
        break
      }

      // A producer finished. If something verifies it, park until it reports.
      const verifier = verifierOf(graph, id)
      if (verifier) {
        state.nodes[id] = { ...run, state: 'awaiting-verify', candidate: event.candidate ?? run.candidate }
        actions.push(...scheduleReady(graph, state, maxConcurrency))
        break
      }

      state.nodes[id] = { ...run, state: 'passed', candidate: event.candidate ?? run.candidate }
      actions.push(...scheduleReady(graph, state, maxConcurrency))
      actions.push(...terminalCheck(graph, state))
      break
    }

    case 'gate-result': {
      const run = state.nodes[event.node]
      if (!run || !run.pendingVerdict) break
      // Stale gate: issued for an earlier attempt, exited after the node moved
      // on. Its exit code describes code that is no longer the candidate.
      if (event.attemptId && run.attemptId && event.attemptId !== run.attemptId) break
      // Same refresh at gate exit: the gate is the longest window in which the
      // tree can move underneath a pending PASS.
      const verifies = graph.nodes[event.node]?.verifies
      if (event.targetCandidate !== undefined && verifies) {
        const t = state.nodes[verifies]
        if (t) state.nodes[verifies] = { ...t, candidate: event.targetCandidate }
      }
      const verdict = run.pendingVerdict
      state.nodes[event.node] = { ...run, pendingVerdict: undefined }
      // The gate can only ever REJECT. A green suite does not overrule a
      // verifier that found something the suite does not cover.
      const combined = event.ok
        ? verdict
        : {
            // Objective evidence against the work itself: a real rejection the
            // producer can act on, not a reviewer malfunction.
            kind: 'reject' as const,
            reason: `gate failed: ${(event.output ?? '').trim().slice(-400) || 'non-zero exit'}`,
          }
      actions.push(...applyVerdict(graph, state, event.node, combined, maxConcurrency))
      break
    }
  }

  return { state, actions }
}

/**
 * Resolve a verifier's answer about its target: pass it, or send it back with
 * the complaint and re-arm the verifier for the next attempt.
 */
function applyVerdict(
  graph: AgentGraph,
  state: RunState,
  verifierId: string,
  incoming: Verdict,
  maxConcurrency: number,
): GraphAction[] {
  const actions: GraphAction[] = []
  const targetId = graph.nodes[verifierId].verifies!
  const target = state.nodes[targetId]
  const reviewer = state.nodes[verifierId]

  const remember = (n: NodeRun, kind: VerdictKind, reason: string, candidate?: string): NodeRun => ({
    ...n,
    history: [...(n.history ?? []), { attemptId: n.attemptId, kind, reason, candidate }],
  })

  // A PASS binds to the candidate the reviewer was actually given. If the work
  // moved on since, the approval describes something that no longer exists, so
  // it cannot accept the current candidate. Treated as an incomplete review
  // rather than a rejection: the producer did nothing wrong.
  const stale =
    incoming.kind === 'pass' &&
    !!reviewer.reviewedCandidate &&
    !!target.candidate &&
    reviewer.reviewedCandidate !== target.candidate
  // A verdict — PASS or FAIL — also binds to the requirements its review was
  // started under. Criteria changed since, so it judges the wrong target.
  const reviewedRevision = reviewer.requirementsRevision ?? 0
  const staleRequirements = reviewedRevision < requirementsRevision(state) && decisionsFor(graph, state, verifierId).some(d => d.revision > reviewedRevision)
  const verdict: Verdict = stale
    ? {
        kind: 'incomplete',
        reason: `review covered ${reviewer.reviewedCandidate}, but the work is now ${target.candidate}`,
      }
    : staleRequirements
      ? { kind: 'incomplete', reason: `review was started under requirements r${reviewedRevision}; the direction is now r${requirementsRevision(state)} (verdict kept as history: ${incoming.kind === 'pass' ? 'PASS' : 'FAIL'} — ${incoming.reason})` }
      : incoming

  // ── The reviewer failed to deliver a judgement ──────────────────────────
  // Its own budget, spent here. The producer's repair budget is untouched and
  // its state is left at awaiting-verify: work that was never judged must not
  // be recorded as rejected, and must not be accepted either.
  if (verdict.kind === 'incomplete') {
    // A review overtaken by a direction change, or by the work itself moving
    // while it ran, is not a reviewer malfunction. The moved case used to retry
    // bound to the OLD candidate, so every retry was stale again until the
    // budget ran out and the run failed with the review actually covering the
    // current work (WS-019). The retry is now bound to the current candidate.
    const staleRebinds = reviewer.staleRebinds ?? 0
    const rebind = stale && !!target.candidate && staleRebinds < MAX_STALE_REBINDS
    const reviewAttempts = (reviewer.reviewAttempts ?? 0) + ((staleRequirements && !stale) || rebind ? 0 : 1)
    state.nodes[verifierId] = remember(
      { ...reviewer, reviewAttempts, lastVerdict: verdict.reason },
      'incomplete',
      verdict.reason,
      reviewer.reviewedCandidate,
    )
    if (reviewAttempts >= DEFAULT_MAX_REVIEW_ATTEMPTS) {
      state.nodes[verifierId] = { ...state.nodes[verifierId], state: 'failed' }
      actions.push({
        type: 'escalate',
        node: verifierId,
        // Named as a REVIEW blocker. The work is not rejected; nobody could
        // say whether it is good, and that is a different thing to report.
        reason: `review of "${targetId}" could not be completed after ${reviewAttempts} attempts — last: ${verdict.reason}. "${targetId}" is unreviewed, not rejected.`,
      })
      actions.push(...scheduleReady(graph, state, maxConcurrency))
      actions.push(...terminalCheck(graph, state))
      return actions
    }
    // Retry the REVIEWER, with the protocol it missed spelled out.
    // Update the binding FIRST so the new attempt id reflects the re-bind.
    state.nodes[verifierId] = { ...state.nodes[verifierId], state: 'running', requirementsRevision: requirementsRevision(state), revising: undefined,
      ...(stale && target.candidate ? { reviewedCandidate: target.candidate, staleRebinds: rebind ? staleRebinds + 1 : staleRebinds } : {}) }
    state.nodes[verifierId] = { ...state.nodes[verifierId], attemptId: attemptIdFor(graph, state, verifierId) }
    if (reviewer.paneId && reviewer.sessionId) {
      actions.push({
        type: 'brief',
        node: verifierId,
        paneId: reviewer.paneId,
        sessionId: reviewer.sessionId,
        text: stale && target.candidate
          ? `The work changed while you were reviewing it: your review was bound to ${reviewer.reviewedCandidate}, and the work is now ${target.candidate}. ` +
            `Your earlier verdict is kept as history. Review the CURRENT work (${target.candidate}) and end your reply with exactly one line:\n` +
            `VERDICT: PASS  or  VERDICT: FAIL — <what is wrong>`
          : `Your review could not be used: ${verdict.reason}.\n\n` +
          `Review the work again and end your reply with exactly one line:\n` +
          `VERDICT: PASS  or  VERDICT: FAIL — <what is wrong>`,
      })
    }
    return actions
  }

  // ── A real judgement ────────────────────────────────────────────────────
  state.nodes[verifierId] = remember(
    { ...reviewer, state: verdict.kind === 'pass' ? 'passed' : 'failed', lastVerdict: verdict.reason },
    verdict.kind,
    verdict.reason,
    reviewer.reviewedCandidate,
  )

  if (verdict.kind === 'pass') {
    state.nodes[targetId] = remember(
      { ...target, state: 'passed' },
      'pass',
      verdict.reason,
      target.candidate,
    )
    actions.push(...scheduleReady(graph, state, maxConcurrency))
    actions.push(...terminalCheck(graph, state))
    return actions
  }

  const attempts = target.attempts + 1
  const limit = graph.nodes[verifierId].maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  if (attempts >= limit) {
    state.nodes[targetId] = remember(
      { ...target, state: 'failed', attempts, lastVerdict: verdict.reason },
      'reject',
      verdict.reason,
      target.candidate,
    )
    actions.push({
      type: 'escalate',
      node: targetId,
      reason: `"${targetId}" failed verification ${attempts}× — last: ${verdict.reason}`,
    })
    actions.push(...scheduleReady(graph, state, maxConcurrency))
    actions.push(...terminalCheck(graph, state))
    return actions
  }

  // Send the producer back with the complaint, and re-arm the verifier so it
  // checks the next attempt rather than staying failed on reworked work.
  state.nodes[targetId] = remember(
    { ...target, state: 'running', attempts, lastVerdict: verdict.reason, requirementsRevision: requirementsRevision(state), revising: undefined },
    'reject',
    verdict.reason,
    target.candidate,
  )
  // Preserve the rejected attempt in history before minting the repair identity.
  state.nodes[targetId].attemptId = attemptIdFor(graph, state, targetId)
  state.nodes[verifierId] = { ...state.nodes[verifierId], state: 'pending' }
  const paneId = target.paneId
  const sessionId = target.sessionId
  if (paneId && sessionId) {
    actions.push({
      type: 'brief',
      node: targetId,
      paneId,
      sessionId,
      text: `A verifier REJECTED your work:\n${verdict.reason}\n\nAddress that specifically, then say when you are done.`,
    })
  }
  return actions
}
