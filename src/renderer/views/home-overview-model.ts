import { openTasks } from '../../shared/delegation-close'
import { cardKey } from '../lib/pane-identity'
import { leadMembership, type LeadIdentityLike } from '../../shared/lead-membership'
import { declaredAgentPersona } from '../../shared/agent-persona'
import { neverReached, type AgentInteraction, type InteractionAgent } from '../../shared/agent-interactions'
import { outcomeLabel, runActive, runActivity, type GraphRunView } from './graph-model'

/**
 * Pure summaries behind Hormesis Home: compact run cards, who coordinates a
 * run, message traffic between agents, and requests still waiting for a reply.
 *
 * Everything here comes from RECORDED provenance: a run's launcher or parent
 * node, an interaction's own source and target. Nothing is inferred from two
 * agents sharing a project or a cwd — an unidentified sender stays unidentified.
 */

export const UNIDENTIFIED = 'external'

/** One identity per endpoint: the pane when known, else the session. */
export function endpointKey(agent: Pick<InteractionAgent, 'paneId' | 'sessionId'>): string {
  if (agent.paneId) return agent.paneId
  return agent.sessionId === UNIDENTIFIED ? UNIDENTIFIED : `session:${agent.sessionId}`
}

// ── Messages ──────────────────────────────────────────────────────────────

/** Arrow strength from the age of the latest message on a connection: full when
 *  fresh, halving every `halfLifeMs`, never below `floor` while inside the time
 *  window. History is untouched; only the arrow fades. */
export function messageOpacity(lastAt: number, now: number, halfLifeMs = 20 * 60_000, floor = 0.14): number {
  const age = Math.max(0, now - lastAt)
  return Math.max(floor, Math.pow(0.5, age / halfLifeMs))
}

export interface MessageConnection {
  key: string
  from: InteractionAgent
  to: InteractionAgent
  /** Messages on this directed connection inside the window, newest first. */
  items: AgentInteraction[]
  lastAt: number
  opacity: number
  crossProject: boolean
  /** Requests on this connection still without a delivered reply. */
  unresolved: number
}

/** Repeated traffic between the same two endpoints becomes ONE connection. */
export function messageConnections(receipts: AgentInteraction[], opts: { now: number; windowMs?: number }): MessageConnection[] {
  const open = new Set(openRequests(receipts).map((r) => r.id))
  const byKey = new Map<string, MessageConnection>()
  for (const item of receipts) {
    if (neverReached(item.status)) continue
    if (opts.windowMs !== undefined && opts.now - item.at > opts.windowMs) continue
    const key = `${endpointKey(item.source)}→${endpointKey(item.target)}`
    let c = byKey.get(key)
    if (!c) {
      c = { key, from: item.source, to: item.target, items: [], lastAt: 0, opacity: 0, crossProject: false, unresolved: 0 }
      byKey.set(key, c)
    }
    c.items.push(item)
    if (item.at > c.lastAt) { c.lastAt = item.at; c.from = item.source; c.to = item.target }
    if (open.has(item.id)) c.unresolved++
    c.crossProject ||= !!item.source.projectId && !!item.target.projectId && item.source.projectId !== item.target.projectId
  }
  return [...byKey.values()].map((c) => ({ ...c, items: c.items.sort((a, b) => b.at - a.at), opacity: messageOpacity(c.lastAt, opts.now) }))
    .sort((a, b) => b.lastAt - a.lastAt)
}

/** Delegations and review requests with no delivered reply. These stay listed
 *  after their arrows fade: delivery is not completion. */
export function openRequests(receipts: AgentInteraction[]): AgentInteraction[] {
  // 414: the ONE open set (`openTasks`, shared with main's close rules): a task with two briefs counts once.
  return openTasks(receipts).sort((a, b) => b.at - a.at)
}

/** Both directions between two endpoints, oldest first, for the inspector. */
export function conversation(receipts: AgentInteraction[], a: string, b: string): AgentInteraction[] {
  return receipts
    .filter((r) => {
      const s = endpointKey(r.source), t = endpointKey(r.target)
      return (s === a && t === b) || (s === b && t === a)
    })
    .sort((x, y) => x.at - y.at)
}

/** The request chain a message answers, nearest first. Bounded against cycles. */
export function replyChain(receipts: AgentInteraction[], message: AgentInteraction): AgentInteraction[] {
  const byId = new Map(receipts.map((r) => [r.id, r]))
  const out: AgentInteraction[] = []
  let next = message.replyTo ? byId.get(message.replyTo) : undefined
  while (next && out.length < 20 && !out.includes(next)) {
    out.push(next)
    next = next.replyTo ? byId.get(next.replyTo) : undefined
  }
  return out
}

// ── Runs ──────────────────────────────────────────────────────────────────

export type RunCardState = 'working' | 'needs-you' | 'waiting' | 'scheduling' | 'completed' | 'failed' | 'stopped' | 'interrupted'

export interface RunCard {
  state: RunCardState
  label: string
  /** Producer nodes (not reviewers) that have passed review. */
  accepted: number
  total: number
  /** The first blocker, else the current task. Recorded text only. */
  focus?: { kind: 'blocker' | 'task'; node: string; text: string }
}

const firstLine = (text?: string) => text?.split('\n').map((l) => l.trim()).find(Boolean)

export function runCard(run: GraphRunView, now = Date.now()): RunCard {
  const producers = Object.keys(run.nodes).filter((id) => !run.verifies[id])
  const accepted = producers.filter((id) => run.nodes[id].state === 'passed').length
  const activity = runActivity(run, now)
  // Only a native permission prompt is human-directed by itself. A node sitting at
  // its prompt is awaiting an answer from its recorded coordinator, else from
  // someone not recorded — never presumed to be you.
  const needs = activity.waiting.find(([, n]) => n.liveAgentState === 'blocked')
  const awaiting = activity.waiting.find(([, n]) => n.liveAgentState === 'awaiting')
  const failed = Object.entries(run.nodes).find(([, n]) => n.state === 'failed')
  const stopped = run.finished?.reason === 'stopped'
  const state: RunCardState = run.interrupted ? 'interrupted'
    : run.finished ? (stopped ? 'stopped' : run.finished.ok ? 'completed' : 'failed')
    : needs ? 'needs-you' : awaiting ? 'waiting' : activity.working.length ? 'working' : 'scheduling'
  const label = run.interrupted ? 'Interrupted after restart'
    : run.finished ? (stopped && activity.working.length ? `Scheduling stopped · ${activity.working.length} still working` : outcomeLabel(run.finished))
    : needs ? 'Needs permission' : awaiting ? 'Awaiting answer' : activity.working.length ? `${activity.working.length} working` : 'Scheduling'
  let focus: RunCard['focus']
  const coordinator = awaiting && !needs ? runCoordinator(run, [run]) : undefined
  if (needs) focus = { kind: 'blocker', node: needs[0], text: `${needs[0].replace(/_/g, ' ')} needs your permission` }
  else if (awaiting) focus = { kind: 'blocker', node: awaiting[0], text: `${awaiting[0].replace(/_/g, ' ')} ${coordinator ? `waiting for lead · ${coordinator.title}` : run.parentRunId ? `waiting for lead · ${(run.parentNodeId ?? 'parent node').replace(/_/g, ' ')}` : 'awaiting clarification (responder not recorded)'}` }
  else if (failed) focus = { kind: 'blocker', node: failed[0], text: `${failed[0].replace(/_/g, ' ')} failed · ${firstLine(failed[1].lastVerdict) ?? 'no verdict recorded'}` }
  else if (runActive(run)) {
    const current = Object.entries(run.nodes).find(([, n]) => n.state === 'running' || n.state === 'awaiting-verify')
    if (current) focus = { kind: 'task', node: current[0], text: `${current[0].replace(/_/g, ' ')} · ${current[1].state === 'awaiting-verify' ? 'in review' : taskLabel(current[1].latestReport) ?? taskLabel(current[1].latestPrompt) ?? taskLabel(current[1].brief) ?? 'working'}` }
  }
  if (!focus && run.finished) focus = { kind: 'task', node: '', text: `${accepted === producers.length ? 'All accepted' : `${producers.length - accepted} not accepted`} · finished ${new Date(run.finished.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` }
  return { state, label, accepted, total: producers.length, focus }
}

/** Who coordinates a run, from recorded provenance only: the supervising node of
 *  a parent run, else the pane that launched it. Undefined means not recorded. */
export function runCoordinator(run: GraphRunView, runs: GraphRunView[]): { paneId?: string; title: string; via: 'parent-node' | 'launcher' } | undefined {
  if (run.parentRunId && run.parentNodeId) {
    const parent = runs.find((r) => r.runId === run.parentRunId)
    const node = parent?.nodes[run.parentNodeId]
    if (node) return { paneId: node.paneId, title: `${run.parentNodeId.replace(/_/g, ' ')} · ${parent!.graph}`, via: 'parent-node' }
  }
  if (run.launchedBy) return { paneId: run.launchedBy.paneId, title: run.launchedBy.title ?? 'Launching agent', via: 'launcher' }
  return undefined
}

// ── Agent groups ──────────────────────────────────────────────────────────

export interface AgentGroupSummary<A> { name: string; agents: A[]; working: number; needs: number; unknown: number }

/** Sidebar groups within one project, in a STABLE order: named groups
 *  alphabetically, ungrouped last; agents by first-seen order, not activity. */
export function groupAgents<A extends { group?: string | null; state: string; paneId?: string; sessionId: string }>(agents: A[], order: Record<string, number> = {}): AgentGroupSummary<A>[] {
  const byName = new Map<string, A[]>()
  for (const a of agents) {
    const name = a.group?.trim() || 'Ungrouped'
    byName.set(name, [...(byName.get(name) ?? []), a])
  }
  const rank = (a: A) => order[cardKey(a)] ?? Number.MAX_SAFE_INTEGER
  return [...byName.entries()]
    .sort(([x], [y]) => (x === 'Ungrouped' ? 1 : y === 'Ungrouped' ? -1 : x.localeCompare(y)))
    .map(([name, list]) => ({
      name,
      agents: [...list].sort((a, b) => rank(a) - rank(b)),
      working: list.filter((a) => a.state === 'working').length,
      needs: list.filter((a) => a.state === 'awaiting' || a.state === 'blocked').length,
      unknown: list.filter((a) => (a.state === 'starting' || a.state === 'unknown' || a.state === 'gone') && (a as { availability?: string }).availability !== 'suspended').length,
    }))
}

// ── Operations console ────────────────────────────────────────────────────

/** Distinct work states the map draws as shapes. Each maps from a RECORDED
 *  graph node state or a FRESH live agent observation — never from delivery. */
export type WorkState = 'pending' | 'working' | 'monitoring' | 'review' | 'accepted' | 'needs-you' | 'waiting' | 'failed' | 'idle' | 'unknown'

export const WORK_STATE_LABEL: Record<WorkState, string> = {
  pending: 'Not started', working: 'Working', monitoring: 'Monitoring', review: 'In review', accepted: 'Done',
  'needs-you': 'Needs you', waiting: 'Waiting', failed: 'Failed', idle: 'Idle', unknown: 'No updates yet',
}

type NodeLike = { state: string; liveAgentState?: string; attempts?: number; reviewAttempts?: number }

/** Recorded terminal states win; a running node shows what its agent is doing now. */
export function nodeWorkState(node: NodeLike, fresh: boolean): WorkState {
  if (node.state === 'passed') return 'accepted'
  if (node.state === 'failed') return 'failed'
  const live = fresh ? node.liveAgentState : undefined
  if (live === 'blocked') return 'needs-you'
  if (live === 'awaiting') return 'waiting'
  if (node.state === 'awaiting-verify') return 'review'
  if (node.state === 'pending') return 'pending'
  if (live === 'working') return 'working'
  // 416 (founder's pick, card fc90687e): monitoring is its own state everywhere, never working.
  if (live === 'monitoring') return 'monitoring'
  if (live === 'idle') return 'idle'
  return 'unknown'
}

/** A pane agent's live state as a work state (panes outside runs). An agent at
 *  its prompt needs YOU only when its responder is human (see `responderFor`). 434 B: an idle one whose hand-off to
 *  another agent is still out (`handoffWait`) is waiting, as in `displayStateOf`. */
export function agentWorkState(state: string, responder: Responder = { kind: 'human' }, handoffWait?: unknown): WorkState {
  if (state === 'working') return 'working'
  if (state === 'blocked') return 'needs-you'
  if (state === 'awaiting') return responder.kind === 'human' ? 'needs-you' : 'waiting'
  // Live background work (D30) is never idle; 416 (founder's pick, card fc90687e): nor working. "Monitoring" everywhere.
  if (state === 'monitoring') return 'monitoring'
  if (state === 'idle' && handoffWait) return 'waiting'
  if (state === 'idle' || state === 'asleep' || state === 'no-agent') return 'idle'
  return 'unknown'
}

export interface StageGate { id: string; state: WorkState; /** Reviewer runs that produced no usable verdict. */ incomplete: number }
export interface Stage {
  id: string; state: WorkState
  /** Times a reviewer sent this stage back (recorded repair attempts). */
  sentBack: number
  gate?: StageGate
}
export interface RunProgress {
  stages: Stage[]
  counts: Record<WorkState, number>
  /** Stages accepted by their gate (or finished, for ungated stages). */
  accepted: number
  retries: number
  subgraphs: Array<{ runId: string; graph: string; state: 'active' | 'completed' | 'failed' | 'stopped' | 'interrupted' }>
}

/** Dependency rank, bounded against cycles. */
export function stageOrder(run: Pick<GraphRunView, 'nodes' | 'edges' | 'verifies'>): string[] {
  const memo = new Map<string, number>()
  const rank = (id: string, seen: Set<string>): number => {
    if (memo.has(id)) return memo.get(id)!
    if (seen.has(id)) return 0
    seen.add(id)
    const deps = (run.edges[id] ?? []).filter((d) => run.nodes[d] && run.verifies[id] !== d)
    const value = deps.length ? 1 + Math.max(...deps.map((d) => rank(d, seen))) : 0
    seen.delete(id)
    memo.set(id, value)
    return value
  }
  const ids = Object.keys(run.nodes)
  return ids.map((id, i) => ({ id, r: rank(id, new Set()), i })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.id)
}

/** Stage-by-stage progress: each producer is one stage, its verifier is the gate
 *  after it. Counts only — never a percentage or a time estimate. */
export function runProgress(run: GraphRunView, runs: GraphRunView[] = [], now = Date.now()): RunProgress {
  const fresh = runActivity(run, now).fresh
  const gateOf = new Map(Object.entries(run.verifies).map(([verifier, target]) => [target, verifier]))
  const counts: Record<WorkState, number> = { pending: 0, working: 0, monitoring: 0, review: 0, accepted: 0, 'needs-you': 0, waiting: 0, failed: 0, idle: 0, unknown: 0 }
  const stages: Stage[] = []
  let retries = 0
  for (const id of stageOrder(run)) {
    if (run.verifies[id]) continue
    const node = run.nodes[id] as NodeLike
    const verifier = gateOf.get(id)
    const reviewer = verifier ? run.nodes[verifier] as NodeLike : undefined
    let state = nodeWorkState(node, fresh)
    // A producer awaiting review whose reviewer is live shows the reviewer's attention need.
    if (state === 'review' && reviewer && ['needs-you', 'waiting'].includes(nodeWorkState(reviewer, fresh))) state = nodeWorkState(reviewer, fresh)
    const sentBack = node.attempts ?? 0
    retries += sentBack + (reviewer?.reviewAttempts ?? 0)
    stages.push({ id, state, sentBack, gate: verifier && reviewer ? { id: verifier, state: nodeWorkState(reviewer, fresh), incomplete: reviewer.reviewAttempts ?? 0 } : undefined })
    counts[state]++
  }
  const subgraphs = runs.filter((r) => r.parentRunId === run.runId).map((r) => ({ runId: r.runId, graph: r.graph,
    state: r.interrupted ? 'interrupted' as const : r.finished ? (r.finished.reason === 'stopped' ? 'stopped' as const : r.finished.ok ? 'completed' as const : 'failed' as const) : 'active' as const }))
  for (const child of run.children ?? []) if (!subgraphs.some((s) => s.runId === child.runId)) subgraphs.push({ runId: child.runId, graph: child.graph,
    state: child.interrupted ? 'interrupted' : child.finished ? (child.finished.reason === 'stopped' ? 'stopped' : child.finished.ok ? 'completed' : 'failed') : 'active' })
  return { stages, counts, accepted: counts.accepted, retries, subgraphs }
}

export type RunEstimate =
  /** Remaining time: the spread of comparable completed runs minus time elapsed. */
  | { kind: 'range'; low: number; high: number; samples: number; retriesBeyondHistory: boolean; waitingOnYou: boolean }
  /** Already longer than every comparable run: no estimate is defensible. */
  | { kind: 'exceeded'; samples: number; longest: number }
  | { kind: 'insufficient'; samples: number; needed: number }
  /** Nothing has been briefed yet; elapsed time is queueing, not work. */
  | { kind: 'queued' }

const stageKey = (r: Pick<GraphRunView, 'nodes' | 'verifies'>) => `${Object.keys(r.nodes).sort().join('|')}#${Object.entries(r.verifies).map((e) => e.join('>')).sort().join('|')}`
const retriesOf = (r: GraphRunView) => Object.values(r.nodes).reduce((n, node) => n + ((node as NodeLike).attempts ?? 0) + ((node as NodeLike).reviewAttempts ?? 0), 0)

/** Comparable history: completed (not stopped or failed) runs of the SAME graph
 *  file, version and project with the same stages and gates. Other projects,
 *  other graphs and edited graph versions never mix in. */
export function comparableRuns(run: GraphRunView, runs: GraphRunView[]): GraphRunView[] {
  const key = stageKey(run)
  return runs.filter((r) => r.runId !== run.runId && !!r.finished?.ok && r.finished.reason !== 'stopped' && !!r.startedAt && r.finished.at > r.startedAt &&
    !!run.graphId && r.graphId === run.graphId && r.version === run.version && (r.domainId ?? null) === (run.domainId ?? null) && stageKey(r) === key)
}

/** A remaining-time RANGE only from at least `minSamples` comparable runs. Never
 *  derived from elapsed time alone; without enough history it is unavailable. */
export function runEstimate(run: GraphRunView, runs: GraphRunView[], now = Date.now(), minSamples = 3): RunEstimate | undefined {
  if (run.finished || run.interrupted || !run.startedAt) return undefined
  const history = comparableRuns(run, runs)
  if (history.length < minSamples) return { kind: 'insufficient', samples: history.length, needed: minSamples }
  const briefed = Object.values(run.nodes).some((n) => n.state !== 'pending' || !!(n as { briefedAt?: number }).briefedAt)
  if (!briefed) return { kind: 'queued' }
  const durations = history.map((r) => r.finished!.at - r.startedAt!).sort((a, b) => a - b)
  const elapsed = Math.max(0, now - run.startedAt)
  const longest = durations[durations.length - 1]
  if (elapsed >= longest) return { kind: 'exceeded', samples: durations.length, longest }
  return { kind: 'range', low: Math.max(0, durations[0] - elapsed), high: longest - elapsed, samples: durations.length,
    retriesBeyondHistory: retriesOf(run) > Math.max(...history.map(retriesOf)), waitingOnYou: runProgress(run, runs, now).counts['needs-you'] > 0 }
}

export function estimateLabel(e: RunEstimate | undefined): string | undefined {
  if (!e) return undefined
  if (e.kind === 'insufficient') return 'ETA · not enough history'
  if (e.kind === 'queued') return 'Queued · not started'
  if (e.kind === 'exceeded') return `Longer than all ${e.samples} comparable runs`
  const range = e.low === e.high ? durationLabel(e.high) : `${durationLabel(e.low)}–${durationLabel(e.high)}`
  return `ETA ${range} · ${e.samples} comparable runs${e.waitingOnYou ? ' · paused on you' : ''}${e.retriesBeyondHistory ? ' · more retries than history' : ''}`
}

/** A human task label from an assignment: the declared role, else the first
 *  sentence that is not path/boilerplate. Undefined when nothing meaningful. */
export function taskLabel(text?: string): string | undefined {
  if (!text) return undefined
  const flat = text.replace(/\s+/g, ' ').trim()
  const persona = declaredAgentPersona(text)
  if (persona) return persona.role
  const boiler = /^(work in|read (the )?(repository|repo|project)|shared dirty tree|preserve|do not|don't|workspace graph identity|you own|end only|write progress)/i
  for (const sentence of flat.split(/(?<=[.!?])\s+/)) {
    // A sentence built around local paths is instructions about files, not a task name.
    if (/(?:^|[\s(])(?:~|\/Users|\/private|\/var|\/tmp|\.\.?)\/\S/.test(sentence)) continue
    const s = sentence.trim()
    if (s.length < 8 || boiler.test(s) || /^[^A-Za-z]*$/.test(s)) continue
    return s.length > 80 ? `${s.slice(0, 79).trimEnd()}…` : s
  }
  return undefined
}

export function durationLabel(ms: number): string {
  const m = Math.round(ms / 60_000)
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`
}

export interface LeadRole { kind: 'lead-group' | 'coordinator' | 'assigner'; text: string }
export interface LeadWorkplate {
  paneId: string
  roles: LeadRole[]
  /** Runs whose recorded coordinator is this pane. */
  runs: Array<{ runId: string; graph: string; via: 'parent-node' | 'launcher'; progress: RunProgress; active: boolean }>
  /** Delegations/reviews this pane sent that have no delivered reply. Delivered is not done. */
  awaitingReplies: AgentInteraction[]
  /** Active coordinated runs this lead is waiting on. */
  waitingOnRuns: number
  /** Stages in coordinated active runs, by state. */
  downstream: Pick<Record<WorkState, number>, 'working' | 'review' | 'needs-you' | 'failed' | 'pending'>
}


/** Leads from recorded evidence only: the user's sidebar Lead group, a run's
 *  recorded coordinator, or the sender of a delegation/review. Plain message
 *  traffic never makes anyone a lead. */
export function leadWorkplates(agents: Array<Pick<InteractionAgent, 'paneId'> & { group?: string | null; agentIdentity?: LeadIdentityLike | null; spawnedBy?: string | null }>, runs: GraphRunView[], receipts: AgentInteraction[], now = Date.now()): Map<string, LeadWorkplate> {
  const plates = new Map<string, LeadWorkplate>()
  const plate = (paneId: string) => {
    let p = plates.get(paneId)
    if (!p) { p = { paneId, roles: [], runs: [], awaitingReplies: [], waitingOnRuns: 0, downstream: { working: 0, review: 0, 'needs-you': 0, failed: 0, pending: 0 } }; plates.set(paneId, p) }
    return p
  }
  // #107: a user-sourced 'Lead' identity (promoteLead, openClaudePane lead:true)
  // is Leadership evidence too, so a promoted lead stays a lead if its tab is
  // regrouped. Same role kind: every Leadership consumer keys on 'lead-group'.
  for (const a of agents) {
    if (!a.paneId) continue
    // 674: the creator decides whether a Lead-group pane is the human's lead or an agent's helper filed there.
    const via = leadMembership({ group: a.group, agentIdentity: a.agentIdentity, spawnedBy: a.spawnedBy })
    if (via === 'lead-group') plate(a.paneId).roles.push({ kind: 'lead-group', text: 'Lead group' })
    else if (via === 'lead-identity') plate(a.paneId).roles.push({ kind: 'lead-group', text: 'Promoted lead' })
  }
  for (const run of runs) {
    const c = runCoordinator(run, runs)
    if (!c?.paneId) continue
    const p = plate(c.paneId)
    const progress = runProgress(run, runs, now)
    const active = runActive(run)
    p.runs.push({ runId: run.runId, graph: run.graph, via: c.via, progress, active })
    if (active) {
      p.waitingOnRuns++
      for (const k of ['working', 'review', 'needs-you', 'failed', 'pending'] as const) p.downstream[k] += progress.counts[k]
    }
  }
  for (const r of openRequests(receipts)) if (r.source.paneId && r.source.paneId !== r.target.paneId) plate(r.source.paneId).awaitingReplies.push(r)
  const assigned = new Map<string, number>()
  for (const r of receipts) if ((r.kind === 'delegation' || r.kind === 'review') && !neverReached(r.status) && r.source.paneId) assigned.set(r.source.paneId, (assigned.get(r.source.paneId) ?? 0) + 1)
  for (const [paneId, p] of plates) {
    const active = p.runs.filter((r) => r.active).length
    if (p.runs.length) p.roles.push({ kind: 'coordinator', text: `Coordinates ${p.runs.length} run${p.runs.length === 1 ? '' : 's'}${active !== p.runs.length ? ` (${active} active)` : ''}` })
    const n = assigned.get(paneId)
    if (n) p.roles.push({ kind: 'assigner', text: `Assigned ${n} handoff${n === 1 ? '' : 's'}` })
  }
  for (const [paneId, n] of assigned) if (!plates.has(paneId)) plates.set(paneId, { ...plate(paneId), roles: [{ kind: 'assigner', text: `Assigned ${n} handoff${n === 1 ? '' : 's'}` }] })
  return plates
}

export interface RunOutcome {
  goal: string
  /** Dependency tier holding the earliest unaccepted stage, e.g. 1 of 3. Undefined when all accepted. */
  phase?: { index: number; of: number; stages: string[] }
  /** At most three next steps, from recorded dependencies and subgraphs only. */
  next: string[]
  blocker?: string
}

/** A lead-level summary of a run from its recorded structure: never from prose,
 *  never listing work that is not a recorded node or subgraph. */
export function runOutcome(run: GraphRunView, runs: GraphRunView[], now = Date.now()): RunOutcome {
  const human = (id: string) => id.replace(/_/g, ' ')
  const progress = runProgress(run, runs, now)
  const card = runCard(run, now)
  const tier = new Map<string, number>()
  const rank = (id: string, seen = new Set<string>()): number => {
    if (tier.has(id)) return tier.get(id)!
    if (seen.has(id)) return 0
    seen.add(id)
    const deps = (run.edges[id] ?? []).filter((d) => run.nodes[d] && !run.verifies[d] && run.verifies[id] !== d)
    const value = deps.length ? 1 + Math.max(...deps.map((d) => rank(d, seen))) : 0
    tier.set(id, value)
    return value
  }
  const producers = progress.stages.map((s) => s.id)
  for (const id of producers) rank(id)
  const tiers = [...new Set(producers.map((id) => tier.get(id)!))].sort((a, b) => a - b)
  const open = progress.stages.filter((s) => s.state !== 'accepted')
  const earliest = open.length ? Math.min(...open.map((s) => tier.get(s.id)!)) : undefined
  const phase = earliest === undefined ? undefined : { index: tiers.indexOf(earliest) + 1, of: tiers.length, stages: open.filter((s) => tier.get(s.id) === earliest).map((s) => human(s.id)) }
  const activeSubs = runs.filter((r) => r.parentRunId === run.runId && runActive(r))
  const next: string[] = []
  for (const s of [...open].sort((a, b) => tier.get(a.id)! - tier.get(b.id)!)) {
    if (next.length === 3) break
    const waitingSubs = activeSubs.filter((r) => r.parentNodeId === s.id).length
    const deps = (run.edges[s.id] ?? []).filter((d) => run.nodes[d] && run.nodes[d].state !== 'passed' && run.verifies[s.id] !== d)
    next.push(`${human(s.id)} · ${s.state === 'pending' ? (waitingSubs ? `waits on ${waitingSubs} subgraph${waitingSubs === 1 ? '' : 's'}` : deps.length ? `after ${deps.slice(0, 2).map(human).join(', ')}` : 'ready') : WORK_STATE_LABEL[s.state].toLowerCase()}${waitingSubs && s.state !== 'pending' ? ` · ${waitingSubs} subgraph${waitingSubs === 1 ? '' : 's'} active` : ''}`)
  }
  const failedSub = runs.find((r) => r.parentRunId === run.runId && r.finished && !r.finished.ok && r.finished.reason !== 'stopped')
  const blocker = card.focus?.kind === 'blocker' ? card.focus.text : failedSub ? `Subgraph ${failedSub.graph} failed` : undefined
  return { goal: run.graph, phase, next, blocker }
}

export type Responder = { kind: 'human' } | { kind: 'lead'; title: string; paneId?: string } | { kind: 'clarification' }

/** Who an agent sitting at its prompt is waiting for, from recorded provenance:
 *  a graph node waits for its run's coordinator; a pane whose latest assignment
 *  came from an identified agent (after your own last interaction) waits for that
 *  agent; an unidentified sender means clarification; otherwise it is your pane. */
export function responderFor(paneId: string | undefined, receipts: AgentInteraction[], runs: GraphRunView[], humanAt?: number): Responder {
  if (!paneId) return { kind: 'clarification' }
  const run = runs.find((r) => Object.values(r.nodes).some((n) => n.paneId === paneId))
  if (run) {
    const c = runCoordinator(run, runs)
    return c ? { kind: 'lead', title: c.title, paneId: c.paneId } : { kind: 'clarification' }
  }
  const inbound = receipts.filter((r) => r.target.paneId === paneId && r.source.paneId !== paneId && !neverReached(r.status)).sort((a, b) => b.at - a.at)[0]
  if (!inbound || (humanAt !== undefined && humanAt > inbound.at)) return { kind: 'human' }
  return endpointKey(inbound.source) === UNIDENTIFIED ? { kind: 'clarification' } : { kind: 'lead', title: inbound.source.title, paneId: inbound.source.paneId }
}

export function responderLabel(r: Responder): string {
  return r.kind === 'human' ? 'Needs your answer' : r.kind === 'lead' ? `Waiting for lead · ${r.title}` : 'Awaiting clarification (responder not recorded)'
}

// ── Never-empty overview and honest group counts ──────────────────────────
//
// Pure descriptors for Home when no work is active: every non-trashed project
// from the registry, its sidebar groups collapsed to counts, the recorded panes
// you engaged with recently, and the day's finished work. Nothing is synthesized:
// no project, agent or launch exists here unless the registry or a pane records it.

export type AgentActivity = 'active' | 'idle' | 'unknown'

/** Active is recorded work or a prompt (working, awaiting, blocked); idle is a
 *  retained pane that reported idle. Anything else is not confirmed either way. */
export function agentActivity(state: string): AgentActivity {
  // `monitoring` (D30): its own background work runs — active, not idle.
  if (state === 'working' || state === 'awaiting' || state === 'blocked' || state === 'monitoring') return 'active'
  // 211: an asleep (archived) agent is retained and does nothing: idle, never "no updates".
  return state === 'idle' || state === 'asleep' || state === 'no-agent' ? 'idle' : 'unknown'
}

export interface ActivityCounts { total: number; active: number; idle: number; unknown: number; waiting?: number; monitoring?: number; starting?: number
  /** 416 (Reviewer r1 P2-2): members with an open Needs-you item; counted here and in no live-state bucket. */
  needs?: number }

export type ActivityBucket = 'needs' | 'waiting' | 'monitoring' | 'starting' | 'active' | 'idle' | 'unknown'
/** 416: the one bucket a member counts in, for the group header's counts AND its click-to-select (Reviewer r1 P2-2). A
 *  pending item he can answer outranks the live state (lib/display-state.ts, hasRow first); monitoring (founder's pick,
 *  card fc90687e) and starting are their own, never "working". A Leads header read "● 2 working" while the bar said 0. */
export function activityBucket(a: { state: string; needs?: boolean; handoffWait?: unknown }): ActivityBucket {
  if (a.needs) return 'needs'
  if (a.state === 'blocked' || a.state === 'awaiting') return 'waiting'
  // 434 B: an idle member whose hand-off is still out waits; it is not idle.
  if (a.state === 'idle' && a.handoffWait) return 'waiting'
  if (a.state === 'monitoring' || a.state === 'starting') return a.state
  return agentActivity(a.state)
}

export function activityCounts(agents: Iterable<{ state: string; needs?: boolean; handoffWait?: unknown }>): ActivityCounts {
  const c: ActivityCounts = { total: 0, active: 0, idle: 0, unknown: 0 }
  for (const a of agents) {
    c.total++
    const b = activityBucket(a)
    if (b === 'active' || b === 'idle' || b === 'unknown') c[b]++
    else c[b] = (c[b] ?? 0) + 1
  }
  return c
}

export const ACTIVITY_COUNT_HINT = 'Working counts confirmed running agents; waiting counts input obligations; idle panes are retained.'

/** `2 active · 32 idle`. A state is named only when a member records it, so an
 *  unconfirmed pane is never counted as idle and zero is never claimed. */
export function activityCountLabel(c: ActivityCounts): string {
  if (!c.total) return 'No agents'
  return [c.needs ? `${c.needs} need you` : '', c.active ? `${c.active} working` : '', c.monitoring ? `${c.monitoring} monitoring` : '', c.starting ? `${c.starting} starting` : '', c.waiting ? `${c.waiting} waiting` : '', c.idle ? `${c.idle} idle` : '', c.unknown ? `${c.unknown} with no updates yet` : ''].filter(Boolean).join(' · ')
}

export interface GroupReveal {
  hidden: number
  /** The hidden members' shared state, or `more` when they differ. */
  noun: 'active' | 'idle' | 'unconfirmed' | 'more'
  label: string; ariaLabel: string
}

/** The explicit control that exposes every counted member not currently shown. */
export function groupReveal(title: string, hidden: ActivityCounts): GroupReveal | undefined {
  if (!hidden.total) return undefined
  const noun = hidden.idle === hidden.total ? 'idle' : hidden.active === hidden.total ? 'active' : hidden.unknown === hidden.total ? 'unconfirmed' : 'more'
  return { hidden: hidden.total, noun, label: `Show ${hidden.total} ${noun}`, ariaLabel: `Show ${hidden.total} ${noun} agent${hidden.total === 1 ? '' : 's'} in ${title}` }
}

export interface OverviewAgentInput extends InteractionAgent {
  state: string; group?: string | null; displayName?: string | null; projectName?: string | null
}
export interface OverviewProjectInput {
  id: string; name: string; trashedAt?: string | null; isActive?: boolean; pinOrder?: number; createdAt?: string
  icon?: string | null; iconDataUrl?: string | null; colorId?: string | null
}
export interface OverviewDoneInput { id: string; task: string; at?: number; projectId?: string | null }

/** Explicit disclosure only: groups start collapsed, hidden members stay hidden
 *  until revealed, Done today stays closed. Selection and polling never change it. */
export interface OverviewDisclosure { expandedGroups: string[]; revealedGroups: string[]; doneTodayOpen: boolean }
export const OVERVIEW_DISCLOSURE_KEY = 'hw.home.overview.v1'
export const DEFAULT_OVERVIEW_DISCLOSURE: OverviewDisclosure = { expandedGroups: [], revealedGroups: [], doneTodayOpen: false }

export function readOverviewDisclosure(raw: string | null): OverviewDisclosure {
  try {
    if (!raw || raw.length > 64_000) return DEFAULT_OVERVIEW_DISCLOSURE
    const data = JSON.parse(raw)
    if (data?.version !== 1) return DEFAULT_OVERVIEW_DISCLOSURE
    const keys = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length <= 512))].slice(0, 500) : [])
    return { expandedGroups: keys(data.expandedGroups), revealedGroups: keys(data.revealedGroups), doneTodayOpen: data.doneTodayOpen === true }
  } catch { return DEFAULT_OVERVIEW_DISCLOSURE }
}
export const writeOverviewDisclosure = (d: OverviewDisclosure) => JSON.stringify({ version: 1, ...d })

export interface OverviewAgent {
  /** The pane when recorded, else the session: the same identity the map uses. */
  key: string; agent: OverviewAgentInput; title: string; activity: AgentActivity; lastInteractionAt?: number
}
export interface OverviewGroup {
  /** `${projectKey}::${name}`, the key the map uses for the same group. */
  key: string; name: string; title: string
  counts: ActivityCounts; summary: string
  expanded: boolean; revealed: boolean
  /** Every counted member, in stable first-seen order. */
  members: OverviewAgent[]
  /** Members shown while expanded: active, recently engaged or selected; all once revealed. */
  shown: OverviewAgent[]
  reveal?: GroupReveal
  /** After an explicit reveal, the one action allowed to move the camera. */
  showOnMap?: { label: string; ariaLabel: string; target: string }
}
export interface OverviewProject {
  key: string
  /** Registry id; null for panes whose project is not in the registry. */
  id: string | null; name: string; archived: boolean
  identity: { name: string; icon: string | null; iconDataUrl: string | null; colorId: string | null }
  counts: ActivityCounts; summary: string; groups: OverviewGroup[]
}
export interface OverviewAction { id: 'add-project' | 'start-agent'; label: string; detail: string }
export interface HomeOverview {
  kind: 'projects' | 'no-projects'
  /** Recorded current work. The host shows the map for it; the overview never hides it. */
  activeWork: { agents: number; runs: number }
  projects: OverviewProject[]
  /** Panes whose project is not in the registry, grouped the same way. Never a synthesized project. */
  unassigned?: OverviewProject
  recent: OverviewAgent[]
  doneToday: { count: number; open: boolean; items: OverviewDoneInput[] }
  /** Only with zero projects: routes to existing host flows, never a launch by itself. */
  actions: OverviewAction[]
}

export const OVERVIEW_ACTIONS: readonly OverviewAction[] = [
  { id: 'add-project', label: 'Add a project', detail: 'Pick a folder or scan your workspace' },
  { id: 'start-agent', label: 'Start an agent', detail: 'Choose a folder; it becomes a project so the agent stays visible' },
]

const RECENT_WINDOW_MS = 86_400_000
const agentTitle = (a: OverviewAgentInput) => a.displayName?.trim() || a.title

/** Projects in a stable order that activity never changes: pinned first, then
 *  by when they were added, archived last. A new project is appended. */
export function overviewProjectOrder<P extends OverviewProjectInput>(projects: P[]): P[] {
  return projects.filter((p) => !p.trashedAt)
    .map((p, i) => ({ p, i }))
    .sort((a, b) => Number(a.p.isActive === false) - Number(b.p.isActive === false) || (b.p.pinOrder ?? 0) - (a.p.pinOrder ?? 0) || (a.p.createdAt ?? '').localeCompare(b.p.createdAt ?? '') || a.i - b.i)
    .map(({ p }) => p)
}

export function homeOverview(input: {
  projects: OverviewProjectInput[]; agents: OverviewAgentInput[]
  runs?: GraphRunView[]
  /** Last human interaction per tab id (recentAgentTabs). */
  recent?: Record<string, number>
  doneToday?: OverviewDoneInput[]
  disclosure?: OverviewDisclosure
  now: number
  /** First-seen order of agents, so members do not churn with activity. */
  order?: Record<string, number>
  selectedPaneId?: string
  recentLimit?: number
}): HomeOverview {
  const disclosure = input.disclosure ?? DEFAULT_OVERVIEW_DISCLOSURE
  const expanded = new Set(disclosure.expandedGroups), revealed = new Set(disclosure.revealedGroups)
  const projects = overviewProjectOrder(input.projects)
  const known = new Set(projects.map((p) => p.id))
  const agents = input.agents.filter((a) => cardKey(a) !== UNIDENTIFIED)
  const seen = (a: OverviewAgentInput) => cardKey(a)
  const lastAt = (a: OverviewAgentInput) => { const at = a.tabId ? input.recent?.[a.tabId] : undefined; return at !== undefined && at <= input.now ? at : undefined }
  const view = (a: OverviewAgentInput): OverviewAgent => ({ key: seen(a), agent: a, title: agentTitle(a), activity: agentActivity(a.state), lastInteractionAt: lastAt(a) })
  const order = { ...input.order }
  agents.forEach((a, i) => { if (order[seen(a)] === undefined) order[seen(a)] = Number.MAX_SAFE_INTEGER / 2 + i })

  const project = (key: string, source: OverviewProjectInput | undefined, name: string, members: OverviewAgentInput[]): OverviewProject => {
    const groups = groupAgents(members, order).map((g): OverviewGroup => {
      const groupKey = `${key}::${g.name}`
      const all = g.agents.map(view)
      const isRevealed = revealed.has(groupKey)
      const shown = isRevealed ? all : all.filter((m) => m.activity === 'active' || (m.lastInteractionAt !== undefined && input.now - m.lastInteractionAt < RECENT_WINDOW_MS) || (!!input.selectedPaneId && m.agent.paneId === input.selectedPaneId))
      const counts = activityCounts(g.agents)
      const hidden = activityCounts(all.filter((m) => !shown.includes(m)).map((m) => m.agent))
      const idleTarget = all.find((m) => m.activity === 'idle')
      return {
        key: groupKey, name: g.name, title: g.name, counts, summary: activityCountLabel(counts),
        expanded: expanded.has(groupKey), revealed: isRevealed, members: all, shown,
        reveal: groupReveal(g.name, hidden),
        showOnMap: isRevealed && idleTarget ? { label: 'Show idle on map', ariaLabel: `Show idle agents in ${g.name} on map`, target: idleTarget.key } : undefined,
      }
    })
    const counts = activityCounts(members)
    return { key, id: source?.id ?? null, name, archived: source?.isActive === false, counts, summary: activityCountLabel(counts), groups,
      identity: { name, icon: source?.icon ?? null, iconDataUrl: source?.iconDataUrl ?? null, colorId: source?.colorId ?? null } }
  }

  const cards = projects.map((p) => project(p.id, p, p.name, agents.filter((a) => a.projectId === p.id)))
  const orphans = agents.filter((a) => !a.projectId || !known.has(a.projectId))
  const recent = agents.map(view).filter((m) => m.lastInteractionAt !== undefined)
    .sort((a, b) => b.lastInteractionAt! - a.lastInteractionAt! || (order[a.key] ?? 0) - (order[b.key] ?? 0))
    .slice(0, input.recentLimit ?? 5)
  const done = [...(input.doneToday ?? [])].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  return {
    kind: projects.length ? 'projects' : 'no-projects',
    activeWork: { agents: agents.filter((a) => a.state === 'working' || a.state === 'monitoring').length, runs: new Set((input.runs ?? []).filter((r) => runActive(r) && !(r as { archivedAt?: number }).archivedAt && !(r as { archived?: boolean }).archived).map((r) => r.runId)).size },
    projects: cards,
    unassigned: orphans.length ? project('Unassigned', undefined, 'No project', orphans) : undefined,
    recent,
    doneToday: { count: done.length, open: disclosure.doneTodayOpen, items: done },
    actions: projects.length ? [] : [...OVERVIEW_ACTIONS],
  }
}

/** The host contract behind a project's Start an agent button (lib/spawn-request).
 *  Built only on an explicit click; the overview never launches anything itself. */
export function overviewSpawnRequest(projectId: string): { domainId: string; paneKind: 'claude' } {
  return { domainId: projectId, paneKind: 'claude' }
}
