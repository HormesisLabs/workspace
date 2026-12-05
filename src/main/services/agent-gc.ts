/**
 * Agent garbage collection (D15) and the derived "Waiting on others" state.
 *
 * 184 live agent panes, 32 of 34 in one group idle for 2h+, many from finished
 * or archived runs — and nothing proposed pruning them. This module decides,
 * purely, WHICH panes are safe to suspend or close and WHY every other pane is
 * not. The caller supplies a snapshot of the stores (panes, graph runs,
 * interactions, obligations); nothing here touches a PTY, a file or the clock.
 *
 * The same snapshot answers "what is this pane waiting on?". A lead that
 * coordinates an active run, sent a delegation/review nobody has answered, or
 * leads an obligation whose next actor is someone else is not idle and never
 * garbage. When everyone it waited on is gone or finished it needs attention.
 *
 * Execution (`executePrune`) goes through an injected host so the recheck-then-
 * act protocol is testable: panes are claimed from their dry-run plan before
 * any await, and each is re-evaluated against live state read synchronously
 * immediately before it is suspended or closed, with no await in between. Nothing is deleted: suspend keeps the
 * conversation resumable in place, close writes a restorable record first.
 */
import { randomUUID } from 'crypto'
import type { AgentPaneState } from '../../shared/agent-busy'
import { neverReached } from '../../shared/agent-interactions'
import { OPEN_INTERACTION_HORIZON_MS, answersHandoff } from '../../shared/handoff-owed'
import { screenLast } from './agent-suspension'

// ── Snapshot ───────────────────────────────────────────────────────────────

export interface GcPane {
  paneId: string
  /** Current PTY session id (changes whenever the pane respawns). */
  sessionId: string
  tabId: string
  kind: 'claude' | 'codex'
  title: string
  projectId: string | null
  group: string | null
  /** The status bar's answer (`agentStateOf`). Suspended panes read idle. */
  state: AgentPaneState
  suspended: boolean
  /** Archived (founder.139): no PTY. Archived panes are suspended too. */
  archived?: boolean
  /** 437 r2: restored asleep with NO terminal (tab-store `restoringAsleep`): nothing to free, never an archive candidate. */
  asleep?: boolean
  /** On screen right now. */
  visible: boolean
  pinned: boolean
  /** Bound to a perma-agent definition (P1): never closed by a prune, whatever
   *  its lifecycle — the definition file is the human's decision to keep it. */
  perma?: { id: string; displayName: string }
  /** Provider conversation id; a pane without one cannot be restored. */
  conversationId: string | null
  lastAgentOutputAt: number
  lastHumanInputAt: number
  lastOutputAt: number
  /** 618: the live session's idle clock (pty-manager `activityAt`, `shared/work-activity.agentActivityAt`): its hooks and
   *  the human's keys for a Claude run with hooks, its output otherwise. Absent (archived, no session, a test double):
   *  `idleSince` reads the output clocks as before. */
  activityAt?: number
  /** 480: the composer holds the human's unsent text (`true`), or is known untouched since it was last clean (`false`)
   *  (pty-manager `composerDraft`). Absent: unknown or not read, and the keystroke clocks decide as before. */
  draft?: boolean
}

export interface GcRunNode {
  nodeId: string
  state: 'pending' | 'running' | 'awaiting-verify' | 'passed' | 'failed'
  paneId?: string
  sessionId?: string
  undelivered: boolean
  /** The node this one reviews, when it is a verifier. */
  verifies?: string
}

export interface GcEndpoint {
  paneId?: string
  sessionId?: string
}

export interface GcRun {
  runId: string
  graph: string
  /** Still scheduling: not finished and not interrupted. */
  active: boolean
  outcome?: string
  launchedBy?: GcEndpoint
  supervisorPaneId?: string
  parentRunId?: string
  parentNodeId?: string
  nodes: GcRunNode[]
}

export interface GcInteraction {
  id: string
  at: number
  updatedAt: number
  kind: 'message' | 'delegation' | 'review' | 'reply'
  status: 'pending' | 'delivered' | 'failed' | 'uncertain' | 'withdrawn'
  source: GcEndpoint & { title?: string }
  target: GcEndpoint & { title?: string }
  replyTo?: string
  /** 213 B: the hand-off was closed (pane closed, DELIVERED/DONE, or marked done): nobody waits on it. */
  closed?: boolean
  /** 724c: a reply whose text says the work goes on (`workGoesOn`: an ACK, a NOT DELIVERED in flight): no answer. */
  goesOn?: true
}

export interface GcAssignment {
  id: string
  state: 'active' | 'paused' | 'completed' | 'cancelled'
  leadPaneId: string
  /** The assignment's current obligation. */
  next?: { id: string; ownerPaneId: string; kind: string; state: string; capability: string }
}

/**
 * A lane, flattened to the only question GC asks of it: whose move is it?
 *
 * A lane is one unit of delegated work with a fixed cast (owner builds,
 * reviewer judges, integrator stages). Its state says which of them the rest
 * of the fleet is waiting on — and that agent is not idle, whatever its
 * keystrokes say. On 21 Sep a reviewer was retired on an idle cap while owing
 * three rulings, and the lane behind her sat blocked 2 h 15 m.
 */
export interface GcLane {
  id: string
  state: string
  ownerPaneId: string
  reviewerPaneId: string
  /** 645: the lane's cross-model reviewer, when it has one (tier keep only; never a debt here). */
  additionalReviewerPaneId?: string | null
  integratorPaneId: string | null
  leadPaneId: string | null
  /** 548: last change. Absent = unknown, which holds like a fresh lane. */
  updatedAt?: number
  /** 571: an automatic lane nobody took up (assigned, nothing delivered): a route to main for work that may never come. */
  emptyAuto?: boolean
}

/**
 * Whose move it is on an open lane — the pane that owes the fleet something.
 *
 * Deliberately NOT "everyone named on an open lane": a reviewer waiting for a
 * delivery owes nobody anything and is the textbook suspend candidate, and
 * suspension is resumable — queued input wakes it, and role addressing reaches
 * it whatever its session id has become. Only the agent the lane is WAITING ON
 * is held open.
 */
export function laneDebtOf(lane: GcLane): { paneId: string; role: string } | null {
  switch (lane.state) {
    // Nothing has been built yet, or a review sent it back: the owner's move.
    case 'assigned': if (lane.emptyAuto) return null
    // falls through
    case 'working': case 'failed': return { paneId: lane.ownerPaneId, role: 'owner' }
    // Delivered (gate running or done) and under review: the reviewer's move.
    case 'delivered': case 'reviewing': return { paneId: lane.reviewerPaneId, role: 'reviewer' }
    // Passed and staged: the integrator's, if the lane named one.
    case 'passed': case 'staged': return lane.integratorPaneId ? { paneId: lane.integratorPaneId, role: 'integrator' } : null
    // Out of rounds: a decision only the lead can make.
    case 'escalated': return lane.leadPaneId ? { paneId: lane.leadPaneId, role: 'lead' } : null
    default: return null
  }
}

/** 548: what a lane pins a pane to its SLOT with. A sleeping pane loses nothing (its work is in its tree, and a brief through
 *  queueInput wakes it), so only a lane someone is on right now holds one. A move only a lead or integrator can make
 *  (escalated, passed, staged) holds it too (548 r1); one that was asleep before the move is woken by LeadBus (`mustWake`).
 *  640: within the same 24 h as every other state, no longer at any age. A `passed` lane whose head another integrator
 *  already merged (measured 14 Nov: BirdBite acc-11, head in rc/20261114a-v1-c27, still `passed` on its own target) or a
 *  `staged` one no ship proof closes pinned its integrator for good. Asleep it still owes the move: the lane's 12 h nudge
 *  and every lead event wake it, and the close-time `open-lane` keep is unchanged. */
const SLOT_LANE_STATES: ReadonlySet<string> = new Set(['assigned', 'working', 'reviewing'])
export const LANE_SLOT_HOLD_MS = 24 * 3_600_000

export function laneHoldsSlot(lane: GcLane, paneId: string, now: number): boolean {
  const fresh = lane.updatedAt === undefined || now - lane.updatedAt < LANE_SLOT_HOLD_MS
  const debt = laneDebtOf(lane)
  if (debt?.paneId === paneId && (debt.role === 'lead' || debt.role === 'integrator')) return fresh
  return SLOT_LANE_STATES.has(lane.state) && fresh
}

/** 548: the pane worked on lanes and none of them holds a slot, so dirt in its tree does not either. A pane on no lane has
 *  only its dirt to say it is mid-work, and an unreadable lane store proves nothing. */
export function lanesReleaseDirt(snap: GcSnapshot, paneId: string): boolean {
  if (snap.lanesUnavailable || !snap.lanes) return false
  const named = [...snap.lanes, ...(snap.doneLanes ?? [])]
    .filter((l) => l.ownerPaneId === paneId || l.reviewerPaneId === paneId || l.integratorPaneId === paneId)
  return named.length > 0 && !named.some((l) => laneHoldsSlot(l, paneId, snap.now))
}

/** 516: a lane in one of these states is over for its owner and reviewer (an integrator may still owe `passed`/`staged`). */
const DONE_LANE_STATES: ReadonlySet<string> = new Set(['passed', 'staged', 'shipped', 'dropped'])

/**
 * 516: every lane the pane worked on (as owner, reviewer or integrator) is done, and it owes none of them a move. A
 * pane on no lane, a lead (named on lanes it does not work on) or an unreadable lane store is NOT done.
 */
export function lanesDoneFor(snap: GcSnapshot, paneId: string): boolean {
  if (snap.lanesUnavailable || !snap.lanes) return false
  const named = [...snap.lanes, ...(snap.doneLanes ?? [])]
    .filter((l) => l.ownerPaneId === paneId || l.reviewerPaneId === paneId || l.integratorPaneId === paneId)
  return named.length > 0 && named.every((l) => DONE_LANE_STATES.has(l.state) && laneDebtOf(l)?.paneId !== paneId)
}

export interface GcSnapshot {
  now: number
  panes: GcPane[]
  runs: GcRun[]
  interactions: GcInteraction[]
  assignments: GcAssignment[]
  /** Open lanes. Absent = lanes were not gathered (an older caller), which is
   *  NOT the same as "there are none" — see `lanesUnavailable`. */
  lanes?: GcLane[]
  /** 516: closed lanes (shipped, dropped), for `lanesDoneFor` only. Never a debt. */
  doneLanes?: GcLane[]
  /** The lane store could not be read: every pane may owe a lane move. */
  lanesUnavailable?: boolean
  /** Obligations could not be read: every pane is treated as possibly owing one. */
  obligationsUnavailable?: boolean
  /** Interaction history could not be read: every pane may be waited on. */
  interactionsUnavailable?: boolean
  /** The interaction history is complete only from this time on (0 = all of
   *  it). Later than the open-handoff horizon means a handoff inside the
   *  horizon may be missing, which is treated as unreadable. */
  interactionsCompleteFrom?: number
  /** Disk-touching check, asked only for panes nothing else excludes. */
  isResumable(pane: GcPane): boolean
  /**
   * Uncommitted work in the pane's cwd — disk-touching, so asked only for
   * panes nothing cheaper already excludes, exactly like `isResumable`.
   * Optional: a caller that cannot answer omits it and nothing is excluded on
   * this ground (the other exclusions are unaffected).
   */
  hasUnstagedWork?(pane: GcPane): boolean
  /** True when the pane's agent process is gone and it never owned a
   *  conversation: a bare shell holding nothing to resume (192: a codex that
   *  self-updated and exited before its first turn; 193: a claude id that was
   *  pre-assigned at spawn and never written anywhere). Absent = unknown. */
  neverStarted?(pane: GcPane): boolean
  /** 571: `neverStarted`, or up with no conversation (`stuck`). For an archive asked for by name only: an automatic pass
   *  must not take a pane sitting on a trust or sign-in screen the human is being asked about. */
  noConversation?(pane: GcPane): boolean
  /** Repository scope is not evidence that this pane authored the edits. */
  unstagedWorkDetail?(pane: GcPane): string
  /** How many agent panes work in the same tree. Absent = 1 (sole owner). */
  unstagedWorkSharers?(pane: GcPane): number
}

/**
 * How long a DIRTY tree SHARED by several panes keeps one of them from being
 * SUSPENDED, measured from that pane's last activity. Past it the dirt is not
 * evidence against this pane: 244 panes shared the founder's repo, it was dirty
 * for days, and every one of them was held by the same `git status` (191 —
 * 13 of the 15 live panes idle over an hour, the budget sweep found 0
 * candidates). A pane that is mid-edit was active recently; one idle for hours
 * is not holding a half-made edit, and suspension deletes no file anyway.
 * Close (a successor inherits the tree) keeps the unbounded rule, and so does a
 * pane alone on its tree, whose dirt is its own.
 */
export const UNSTAGED_SHARED_SUSPEND_HOLD_MS = 2 * 3_600_000

// ── Waiting on others ──────────────────────────────────────────────────────

/** A delegation/review older than this, unanswered, is history rather than an
 *  open wait — without it one forgotten handoff would pin a lead forever. 733: defined with the one reading of an owed
 *  hand-off (`shared/handoff-owed.ts`), which Home, the sidebar and the lead's card read too. */
export { OPEN_INTERACTION_HORIZON_MS }

export type WaitStatus = 'working' | 'finished' | 'gone'

export interface WaitTarget {
  via: 'run' | 'interaction' | 'obligation'
  /** Waited-on pane, when the wait is on a pane (a run may have none yet). */
  paneId?: string
  name: string
  status: WaitStatus
  runId?: string
  interactionId?: string
  obligationId?: string
  detail: string
}

export interface WaitingOn {
  paneId: string
  /** Derived display state. Only set while the pane itself is idle — a working
   *  or blocked pane keeps its own state. */
  state: 'waiting-on-others' | 'needs-attention' | null
  label: string | null
  on: WaitTarget[]
}

const refersTo = (pane: GcPane, e: GcEndpoint | undefined): boolean =>
  !!e && (e.paneId ? e.paneId === pane.paneId : !!e.sessionId && e.sessionId === pane.sessionId)

const findPane = (snap: GcSnapshot, e: GcEndpoint | undefined): GcPane | undefined =>
  e ? snap.panes.find((p) => refersTo(p, e)) : undefined

/** Interaction history is unreadable or does not reach back over the horizon. */
export function interactionsIncomplete(snap: GcSnapshot): string | undefined {
  if (snap.interactionsUnavailable) return 'interaction history unreadable; cannot prove no handoff is open'
  if ((snap.interactionsCompleteFrom ?? 0) > snap.now - OPEN_INTERACTION_HORIZON_MS) return 'interaction history is truncated inside the open-handoff horizon; cannot prove no handoff is open'
  return undefined
}

// `monitoring` (D30): its own background work will act again — not garbage.
// `unknown` (D30): a starting pane that never proved ready — we can't tell,
// and this module fails closed.
// 579: `hung` is live here though it is not busy to the quit guard: a human decides it (Restart or Dismiss in Health). Once one
// has, agent-gc-host reads the pane as idle.
const BUSY: ReadonlySet<AgentPaneState> = new Set(['working', 'blocked', 'awaiting', 'starting', 'monitoring', 'unknown', 'hung'])

/** At its prompt, turn over: `idle`, or `monitoring` (D30) — an agent that
 *  finished its turn and waits on its own background loop. */
const atPrompt = (state: AgentPaneState): boolean => state === 'idle' || state === 'monitoring'

/** An interaction is answered by a reply from its target, or — when the target
 *  already finished its turn — by the sender taking a turn after that. */
function openInteractionWait(snap: GcSnapshot, i: GcInteraction): WaitTarget | undefined {
  if (i.kind !== 'delegation' && i.kind !== 'review') return
  if (neverReached(i.status)) return
  if (snap.now - i.at > OPEN_INTERACTION_HORIZON_MS) return
  const replied = snap.interactions.some((r) => r.replyTo === i.id)
  if (replied || i.closed) return
  const target = findPane(snap, i.target)
  const sender = findPane(snap, i.source)
  const name = target?.title ?? i.target.title ?? 'an agent'
  if (!target) return { via: 'interaction', paneId: i.target.paneId, name, status: 'gone', interactionId: i.id, detail: `${i.kind} target pane is gone` }
  // A suspended target was idle long enough to be suspended: not working. Its
  // agent stamps reset on respawn, so the suspension (the shell's first output)
  // stands in for when it finished — never earlier than the real finish.
  const finished = atPrompt(target.state) && (target.suspended || target.lastAgentOutputAt > i.updatedAt)
  const finishedAt = target.suspended ? target.lastOutputAt : target.lastAgentOutputAt
  if (finished && sender && sender.lastAgentOutputAt > Math.max(finishedAt, i.updatedAt)) return
  return {
    via: 'interaction', paneId: target.paneId, name, interactionId: i.id,
    status: finished ? 'finished' : 'working',
    detail: finished ? `${i.kind} target finished its turn; no reply read yet` : `${i.kind} sent, no reply`,
  }
}

function nodePaneStatus(snap: GcSnapshot, n: GcRunNode): { pane?: GcPane; status: WaitStatus } {
  const pane = findPane(snap, { paneId: n.paneId, sessionId: n.sessionId })
  if (!pane) return { status: 'gone' }
  if (n.state === 'passed' || n.state === 'failed') return { pane, status: 'finished' }
  return { pane, status: 'working' }
}

/** 724b r3: a hand-off `pane` sent that still makes it a coordinator, and why: its target is live on it (`live`: awake
 *  with its agent up, or queued for a slot), or no answer has reached `pane` yet (`owed`), wherever the target is now
 *  (asleep, archived, its agent exited, gone). */
export interface HandoffInFlight { interactionId: string; name: string; status: 'live' | 'owed'; target?: GcPane }

/** 724b r3 (Codex review, required fix 1; r3 review: a progress reply leaves the hand-off open): the first delegation or
 *  review `pane` sent that was reached, is inside the horizon and not closed, and either has a live target (awake and
 *  not `gone`, or `queued` for a slot; any reply so far, at any prompt state, ends nothing: only the close does) or has
 *  no DELIVERED reply (a failed or withdrawn one never reached `pane`). Stricter than `openInteractionWait`: the
 *  sender's own later output answers nothing here, so a lead that went on talking still has a sleeping worker owing it.
 *  724c (release354 scenario U): a delivered reply that only says the work goes on (`goesOn`: "ACK w1, waiting.", a NOT
 *  DELIVERED in flight) is no answer either: the worker acknowledged, then slept, and still owes it. */
export function handoffInFlight(snap: GcSnapshot, pane: GcPane, queued: (target: GcPane) => boolean = () => false): HandoffInFlight | null {
  for (const i of snap.interactions) {
    if ((i.kind !== 'delegation' && i.kind !== 'review') || !refersTo(pane, i.source)) continue
    if (neverReached(i.status) || i.closed || snap.now - i.at > OPEN_INTERACTION_HORIZON_MS) continue
    const target = findPane(snap, i.target)
    const name = target?.title ?? i.target.title ?? 'an agent'
    const awake = !!target && !target.archived && !target.asleep
    if (awake && (queued(target) || (!target.suspended && target.state !== 'gone'))) return { interactionId: i.id, name, status: 'live', target }
    // 733: the shared reading (`answersHandoff`): what keeps this lead awake keeps the worker on Home and in the sidebar.
    if (!snap.interactions.some((r) => r.replyTo === i.id && answersHandoff(r))) return { interactionId: i.id, name, status: 'owed', ...(target ? { target } : {}) }
  }
  return null
}

/** 516: `caller` handed `pane` a delegation (open or answered). */
export function delegatedBy(snap: GcSnapshot, pane: GcPane, caller: GcPane): boolean {
  return snap.interactions.some((i) => i.kind === 'delegation' && refersTo(pane, i.target) && refersTo(caller, i.source))
}

/** 516: someone other than `caller` still waits on `pane`: an open hand-off addressed to it, or a run or hand-off wait. */
export function awaitedByOthers(snap: GcSnapshot, pane: GcPane, caller: GcPane, waits = computeWaits(snap)): boolean {
  if (snap.interactions.some((i) => refersTo(pane, i.target) && !refersTo(caller, i.source) && openInteractionWait(snap, i))) return true
  for (const [waiter, targets] of waits) {
    if (waiter === caller.paneId || waiter === pane.paneId) continue
    if (targets.some((t) => t.paneId === pane.paneId && t.status === 'working')) return true
  }
  return false
}

/** Every open wait of every pane, keyed by paneId. One pass per source. */
export function computeWaits(snap: GcSnapshot): Map<string, WaitTarget[]> {
  const out = new Map<string, WaitTarget[]>()
  const add = (paneId: string, t: WaitTarget) => {
    const list = out.get(paneId) ?? []
    list.push(t)
    out.set(paneId, list)
  }
  const runsById = new Map(snap.runs.map((r) => [r.runId, r]))

  for (const run of snap.runs) {
    if (!run.active) continue
    const coordinators = new Set<string>()
    const launcher = findPane(snap, run.launchedBy)
    if (launcher) coordinators.add(launcher.paneId)
    if (run.supervisorPaneId) coordinators.add(run.supervisorPaneId)
    if (run.parentRunId && run.parentNodeId) {
      const parentNode = runsById.get(run.parentRunId)?.nodes.find((n) => n.nodeId === run.parentNodeId)
      const parentPane = parentNode && findPane(snap, { paneId: parentNode.paneId, sessionId: parentNode.sessionId })
      if (parentPane) coordinators.add(parentPane.paneId)
    }
    if (!coordinators.size) continue
    const targets: WaitTarget[] = []
    for (const n of run.nodes) {
      if (!n.paneId && !n.sessionId) continue
      const { pane, status } = nodePaneStatus(snap, n)
      if (pane && coordinators.has(pane.paneId)) continue
      targets.push({ via: 'run', runId: run.runId, paneId: pane?.paneId ?? n.paneId, name: pane?.title ?? n.nodeId, status, detail: `node ${n.nodeId} (${n.state}) of run ${run.runId}` })
    }
    // An active run with no spawned node yet is still work in flight.
    if (!targets.length) targets.push({ via: 'run', runId: run.runId, name: `run ${run.graph}`, status: 'working', detail: `run ${run.runId} is scheduling` })
    for (const c of coordinators) for (const t of targets) add(c, t)
  }

  for (const i of snap.interactions) {
    const sender = findPane(snap, i.source)
    if (!sender) continue
    const wait = openInteractionWait(snap, i)
    if (wait) add(sender.paneId, wait)
  }

  for (const a of snap.assignments) {
    if (a.state !== 'active' || !a.next || a.next.ownerPaneId === a.leadPaneId) continue
    const owner = snap.panes.find((p) => p.paneId === a.next!.ownerPaneId)
    const gone = !owner || a.next.capability === 'dead'
    add(a.leadPaneId, { via: 'obligation', paneId: a.next.ownerPaneId, obligationId: a.next.id, name: owner?.title ?? 'an agent', status: gone ? 'gone' : 'working', detail: `${a.next.kind} obligation (${a.next.state})` })
  }
  return out
}

function names(targets: WaitTarget[]): string {
  const unique = [...new Set(targets.map((t) => t.name))]
  return unique.length > 3 ? `${unique.slice(0, 3).join(', ')} +${unique.length - 3}` : unique.join(', ')
}

export function waitingOnFrom(snap: GcSnapshot, paneId: string, waits = computeWaits(snap)): WaitingOn {
  const pane = snap.panes.find((p) => p.paneId === paneId)
  const on = waits.get(paneId) ?? []
  if (!pane || !on.length || !atPrompt(pane.state)) return { paneId, state: null, label: null, on }
  const pending = on.filter((t) => t.status === 'working')
  if (pending.length) return { paneId, state: 'waiting-on-others', label: `Waiting on ${names(pending)}`, on }
  const done = on.filter((t) => t.status === 'finished')
  const gone = on.filter((t) => t.status === 'gone')
  const parts = [done.length ? `${names(done)} finished` : '', gone.length ? `${names(gone)} gone` : ''].filter(Boolean)
  return { paneId, state: 'needs-attention', label: `Needs attention: ${parts.join('; ')}`, on }
}

// ── Candidate selection ────────────────────────────────────────────────────

export const DEFAULT_PRUNE_OLDER_THAN_MS = 2 * 3_600_000
/** A plan older than this must be re-proposed: the fleet has moved on. */
export const PRUNE_PLAN_TTL_MS = 15 * 60_000
export const PRUNE_MAX_PANES = 64

export type PruneAction = 'suspend' | 'close'

export type ExclusionCode =
  | 'caller' | 'pinned' | 'visible' | 'live-state' | 'human-input' | 'recent-activity'
  | 'already-suspended' | 'not-resumable' | 'open-obligation' | 'obligations-unavailable'
  | 'graph-node-open' | 'unanswered-handoff' | 'interactions-unavailable'
  | 'coordinator' | 'waiting-on-others' | 'needs-attention' | 'perma-agent'
  | 'open-lane' | 'lanes-unavailable' | 'unstaged-work' | 'archive-keep'

export interface Exclusion { code: ExclusionCode; detail: string }

export interface PruneScope { projectId?: string; group?: string; runId?: string }

export interface PruneOptions {
  action: PruneAction
  olderThanMs: number
  scope?: PruneScope
  callerSessionId?: string | null
  /** 653: a SUSPEND at critical memory (critical pressure or 642's recovery window): being on screen excludes nothing
   *  here; the archive's `memory` rules decide (leads, pending cards and keys in the last 2 min still hold). */
  memoryCritical?: boolean
}

export interface PaneEvaluation {
  paneId: string
  sessionId: string
  tabId: string
  title: string
  projectId: string | null
  group: string | null
  state: AgentPaneState
  suspended: boolean
  idleMs: number
  conversationId: string | null
  category: 'finished-run' | 'no-run' | null
  /** Why it is a candidate (empty when excluded). */
  reasons: string[]
  exclusions: Exclusion[]
}

const fmtAge = (ms: number): string => {
  const m = Math.floor(ms / 60_000)
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`
}

/** `not-resumable` protects a conversation. A pane that never had one, and
 *  whose agent is gone, has none to protect. */
export function resumableOrNothingToLose(snap: GcSnapshot, pane: GcPane): boolean {
  if (pane.conversationId && snap.isResumable(pane)) return true
  return snap.neverStarted?.(pane) === true
}

export function idleSince(p: GcPane): number {
  // 618: a Claude footer repaint at rest is output, not use: the activity clock when the session gave one.
  if (p.activityAt !== undefined) return Math.max(p.activityAt, p.lastHumanInputAt)
  return Math.max(p.lastAgentOutputAt, p.lastHumanInputAt, p.lastOutputAt)
}

function inScope(snap: GcSnapshot, p: GcPane, scope: PruneScope | undefined): boolean {
  if (!scope) return true
  if (scope.projectId && p.projectId !== scope.projectId) return false
  if (scope.group && (p.group ?? '').toLowerCase() !== scope.group.toLowerCase()) return false
  if (scope.runId) {
    const run = snap.runs.find((r) => r.runId === scope.runId)
    if (!run?.nodes.some((n) => refersTo(p, { paneId: n.paneId, sessionId: n.sessionId }))) return false
  }
  return true
}

/**
 * The pane OWES or AWAITS work: obligations, lane debts, open graph nodes,
 * unanswered hand-offs addressed to it, and its own waits on others. The one
 * definition of "not idle, whatever it typed last" — pruning (evaluatePane),
 * and context caps (191: a lane waiting on its reviewer is never a boundary).
 * Unreadable evidence is itself an exclusion (fail closed).
 */
export function openWorkOf(snap: GcSnapshot, pane: GcPane, waits = computeWaits(snap), forSleep = false): { exclusions: Exclusion[]; category: PaneEvaluation['category']; runNotes: string[] } {
  const ex: Exclusion[] = []
  if (snap.obligationsUnavailable) ex.push({ code: 'obligations-unavailable', detail: 'obligation ledger unreadable; cannot prove none is open' })
  for (const a of snap.assignments) {
    if ((a.state === 'active' || a.state === 'paused') && a.next?.ownerPaneId === pane.paneId) {
      ex.push({ code: 'open-obligation', detail: `owes ${a.next.kind} on assignment ${a.id} (${a.state})` })
    }
  }

  // Lanes: the pane the lane is WAITING ON is not idle, whatever it typed last.
  if (snap.lanesUnavailable) ex.push({ code: 'lanes-unavailable', detail: 'lane store unreadable; cannot prove no lane move is owed' })
  for (const lane of snap.lanes ?? []) {
    const debt = laneDebtOf(lane)
    if (debt?.paneId === pane.paneId && (!forSleep || laneHoldsSlot(lane, pane.paneId, snap.now))) {
      ex.push({ code: 'open-lane', detail: `owes the next move on lane ${lane.id} as ${debt.role} (${lane.state})` })
    }
  }

  let category: PaneEvaluation['category'] = 'no-run'
  const runNotes: string[] = []
  for (const run of snap.runs) {
    for (const n of run.nodes) {
      if (!refersTo(pane, { paneId: n.paneId, sessionId: n.sessionId })) continue
      const target = n.verifies ? run.nodes.find((t) => t.nodeId === n.verifies) : undefined
      // 310: a node holds its pane only while its run is LIVE (active). An abandoned, failed, stopped or orphaned run
      // whose node still reads running / awaiting-verify / undelivered no longer does: before, every such run kept
      // its panes live for good (measured 3 Oct: 17 abandoned + 10 orphaned + 10 failed runs, every one holding panes).
      if (run.active && (n.state === 'awaiting-verify' || n.undelivered || n.state === 'running' || n.state === 'pending')) {
        ex.push({ code: 'graph-node-open', detail: `node ${n.nodeId} of run ${run.runId} is ${n.undelivered ? 'undelivered' : n.state}` })
      } else if (run.active && n.state === 'failed' && target?.state === 'awaiting-verify') {
        ex.push({ code: 'graph-node-open', detail: `reviewer ${n.nodeId} of run ${run.runId} can still re-review ${target.nodeId}` })
      } else if (run.active) {
        // A finished node of a run still scheduling can be re-armed by review.
        ex.push({ code: 'graph-node-open', detail: `node ${n.nodeId} belongs to active run ${run.runId}` })
      } else {
        category = 'finished-run'
        runNotes.push(`node ${n.nodeId} of ${run.runId} (${run.outcome ?? 'stopped'})`)
      }
    }
  }

  const incomplete = interactionsIncomplete(snap)
  if (incomplete) ex.push({ code: 'interactions-unavailable', detail: incomplete })
  for (const i of snap.interactions) {
    if (!refersTo(pane, i.target)) continue
    const wait = openInteractionWait(snap, i)
    if (wait) ex.push({ code: 'unanswered-handoff', detail: `${i.kind} ${i.id} from ${i.source.title ?? 'an agent'} is still open` })
  }

  const own = waitingOnFrom(snap, pane.paneId, waits)
  if (own.on.length) {
    if (own.on.some((t) => t.via === 'run')) ex.push({ code: 'coordinator', detail: 'coordinates an unfinished graph run' })
    const pending = own.on.filter((t) => t.status === 'working')
    if (pending.length) ex.push({ code: 'waiting-on-others', detail: `Waiting on ${names(pending)}` })
    else ex.push({ code: 'needs-attention', detail: own.label ?? 'everyone it waited on finished or is gone' })
  }

  return { exclusions: ex, category, runNotes }
}

export function evaluatePane(snap: GcSnapshot, pane: GcPane, opts: PruneOptions, waits = computeWaits(snap)): PaneEvaluation {
  const ex: Exclusion[] = []
  const idleMs = Math.max(0, snap.now - idleSince(pane))

  if (opts.callerSessionId && pane.sessionId === opts.callerSessionId) ex.push({ code: 'caller', detail: 'the pane asking for the prune' })
  if (pane.pinned) ex.push({ code: 'pinned', detail: 'pinned by the human' })
  if (pane.perma) ex.push({ code: 'perma-agent', detail: `${pane.perma.displayName} is a permanent agent (.hormesis/agents/${pane.perma.id}.json)` })
  if (pane.visible && !(opts.memoryCritical && opts.action === 'suspend')) ex.push({ code: 'visible', detail: 'on screen right now' })
  if (BUSY.has(pane.state)) ex.push({ code: 'live-state', detail: `agent is ${pane.state}` })
  // 480: a draft is the composer's latch when it was read. `lastHumanInputAt` is every write to the terminal, xterm's own
  // focus and query replies included, so "later than the agent's last output" kept Norah A. (2), idle 18 h with an
  // empty composer, as "may be an unsent draft".
  if (pane.draft ?? pane.lastHumanInputAt > pane.lastAgentOutputAt) ex.push({ code: 'human-input', detail: pane.draft ? 'an unsent draft is in its composer' : 'someone typed since the agent last spoke; may be an unsent draft' })
  if (idleMs < opts.olderThanMs) ex.push({ code: 'recent-activity', detail: `idle ${fmtAge(idleMs)}, under ${fmtAge(opts.olderThanMs)}` })
  if (opts.action === 'suspend' && pane.suspended) ex.push({ code: 'already-suspended', detail: pane.archived ? 'already archived' : 'already suspended' })

  const work = openWorkOf(snap, pane, waits, opts.action === 'suspend')
  ex.push(...work.exclusions)
  const category = work.category
  const runNotes = work.runNotes

  // Disk-touching, so only when nothing cheaper already excludes the pane.
  const sharedDirtExpired = opts.action === 'suspend' && idleMs >= UNSTAGED_SHARED_SUSPEND_HOLD_MS && (snap.unstagedWorkSharers?.(pane) ?? 1) > 1
  const dirtReleased = opts.action === 'suspend' && lanesReleaseDirt(snap, pane.paneId)
  if (!ex.length && !sharedDirtExpired && !dirtReleased && snap.hasUnstagedWork?.(pane)) {
    // Suspension does not delete a file — but it stops the agent holding the
    // edit half-made, and a successor inherits a dirty tree it was never told
    // about. The work is finished or handed over before the pane turns over.
    ex.push({ code: 'unstaged-work', detail: snap.unstagedWorkDetail?.(pane) ?? 'uncommitted changes in its working tree' })
  }
  if (!ex.length && !resumableOrNothingToLose(snap, pane)) {
    ex.push({ code: 'not-resumable', detail: 'no resumable conversation; pruning would lose it' })
  }

  const reasons = ex.length ? [] : [
    `idle ${fmtAge(idleMs)}`,
    ...(runNotes.length ? runNotes : ['no graph run']),
    pane.suspended ? 'already suspended' : 'no open work, handoff or obligation',
    ...(!pane.conversationId || snap.neverStarted?.(pane) ? ['never started a conversation; its agent is gone'] : []),
  ]
  return {
    paneId: pane.paneId, sessionId: pane.sessionId, tabId: pane.tabId, title: pane.title,
    projectId: pane.projectId, group: pane.group, state: pane.state, suspended: pane.suspended,
    idleMs, conversationId: pane.conversationId, category: ex.length ? null : category, reasons, exclusions: ex,
  }
}

export interface PruneProposal {
  action: PruneAction
  olderThanMs: number
  candidates: PaneEvaluation[]
  excluded: PaneEvaluation[]
  summary: string
}

export function selectPruneCandidates(snap: GcSnapshot, opts: PruneOptions): PruneProposal {
  const waits = computeWaits(snap)
  const candidates: PaneEvaluation[] = []
  const excluded: PaneEvaluation[] = []
  for (const pane of snap.panes) {
    if (!inScope(snap, pane, opts.scope)) continue
    const e = evaluatePane(snap, pane, opts, waits)
    ;(e.exclusions.length ? excluded : candidates).push(e)
  }
  candidates.sort((a, b) => b.idleMs - a.idleMs)
  return { action: opts.action, olderThanMs: opts.olderThanMs, candidates, excluded, summary: pruneSummary(opts.action, candidates, excluded) }
}

export function pruneSummary(action: PruneAction, candidates: PaneEvaluation[], excluded: PaneEvaluation[]): string {
  const fromRuns = candidates.filter((c) => c.category === 'finished-run').length
  const verb = action === 'suspend' ? 'Suspend' : 'Close'
  const summary = candidates.length
    ? `${verb} ${candidates.length} idle agent${candidates.length === 1 ? '' : 's'}: ${fromRuns} from finished runs, ${candidates.length - fromRuns} with no graph run (${excluded.length} excluded)`
    : `Nothing to ${action} (${excluded.length} excluded)`
  return summary
}

// ── Plans and execution ────────────────────────────────────────────────────

export interface PrunePlan {
  planId: string
  createdAt: number
  action: PruneAction
  olderThanMs: number
  scope?: PruneScope
  /** paneId → the identity it had when proposed. Unclaimed panes only. */
  panes: Map<string, { sessionId: string; conversationId: string | null }>
  /** Panes a real run has taken; never acted on again under this plan. */
  claimed: Set<string>
}

const plans = new Map<string, PrunePlan>()

export function recordPlan(proposal: PruneProposal, scope: PruneScope | undefined, now: number): PrunePlan {
  for (const [id, p] of plans) if (now - p.createdAt > PRUNE_PLAN_TTL_MS) plans.delete(id)
  const plan: PrunePlan = {
    planId: `gc_${randomUUID()}`, createdAt: now, action: proposal.action, olderThanMs: proposal.olderThanMs, scope,
    panes: new Map(proposal.candidates.map((c) => [c.paneId, { sessionId: c.sessionId, conversationId: c.conversationId }])),
    claimed: new Set(),
  }
  plans.set(plan.planId, plan)
  return plan
}

export function __resetPlans(): void {
  plans.clear()
}

export interface ClosedAgentRecord {
  paneId: string
  tabId: string
  kind: 'claude' | 'codex'
  title: string
  projectId: string | null
  group: string | null
  cwd?: string
  /** Null when the pane never started one (closed as a bare shell). */
  conversationId: string | null
  resumeCommand: string
  transcriptPath?: string | null
  /** 375 r2: the Claude account the conversation lives on (null for codex). Absent on records written before it. */
  accountProfileId?: string | null
  closedAt: number
  planId: string
  reasons: string[]
}

/** Slow, async reads — interaction history, run-history restore. Nothing in
 *  here is trusted about a pane's live state: that is re-read synchronously. */
export interface GcGathered {
  /** 488: passive, account-scoped resume evidence; rechecked at the synchronous act. */
  resumability?: ReadonlyMap<string, { identity: string; path: string }>
  interactions: GcInteraction[]
  interactionsUnavailable?: boolean
  interactionsCompleteFrom?: number
  /** 265: per pane, its OWN uncommitted edits (pane-own-edits.ts). Absent for a pane → the per-cwd check. */
  ownEdits?: ReadonlyMap<string, import('./pane-own-edits').OwnEdits>
}

/** 558: which panes a gather reads per-pane evidence for (transcript path, resumable path, git dirt). Absent = every
 *  agent pane, archived ones too. `sessionIds`: live panes on those PTY sessions (the budget sweep); `paneIds`: those
 *  panes, archived or not (a pane named to the archive or prune API). Only a pane read may be judged from the result. */
export interface GcGatherScope { sessionIds?: ReadonlySet<string>; paneIds?: ReadonlySet<string> }

export interface GcHost {
  /** Read the same archive hard keeps used by suspend, without mutating panes. 653: `memoryCritical`: under the
   *  archive's `memory` rules (an idle pane on screen may sleep). */
  previewSuspend?(paneIds: string[], olderThanMs: number, opts?: { memoryCritical?: boolean }): Promise<Map<string, Exclusion[]>>
  /** 653: memory is critical NOW (critical pressure or 642's recovery window): the words; null otherwise. Read live at
   *  the dry run and again at each pane's act. Absent: never critical. */
  memoryCritical?(): string | null
  /** 653 r2: where a pane is now: on screen (the renderer's word, 647) and whether it is the pane the human is focused on.
   *  A suspend at critical memory acts in that order (off screen, on screen, focused last), whatever order it was given. */
  screenOf?(paneId: string): { visible: boolean; focused: boolean }
  gather(scope?: GcGatherScope): Promise<GcGathered>
  /** SYNCHRONOUS. Re-reads pty, tab, run and obligation state at the moment of
   *  the call and joins it with `gathered`. Must not defer any read. */
  snapshotNow(gathered: GcGathered): GcSnapshot
  /** Async preparation for a close (transcript path). Advisory only. */
  prepareClose(paneId: string): Promise<{ cwd?: string; transcriptPath: string | null; accountProfileId?: string | null }>
  /** SYNCHRONOUS durable write; throws when the record cannot be written. */
  commitClosed(record: ClosedAgentRecord): void
  /** Async evidence a suspend needs (founder.139: suspend archives, so it must
   *  pass the archive hard keeps — monitors, loops, keep-alive…). */
  prepareSuspend?(paneId: string): Promise<unknown>
  /** SYNCHRONOUS. `true` when suspended; a refusal carries why. */
  suspend(sessionId: string, ctx?: { prepared?: unknown; olderThanMs: number; memoryCritical?: string }): boolean | { ok: false; detail: string }
  close(tabId: string, paneId: string): void
}

export async function snapshotOf(host: GcHost): Promise<GcSnapshot> {
  return host.snapshotNow(await host.gather())
}

export interface PruneOutcome {
  paneId: string
  title?: string
  outcome: 'suspended' | 'closed' | 'skipped' | 'failed'
  detail: string
  exclusions?: Exclusion[]
  record?: ClosedAgentRecord
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err))

/**
 * Act on panes a dry run proposed. The protocol:
 *  1. Synchronously, before any await, CLAIM every listed pane from the plan —
 *     a concurrent call with the same plan finds them claimed and is refused.
 *     A claimed pane is spent whatever happens; a retry needs a new dry run.
 *  2. Per pane, do all async work first (history reads, transcript path).
 *  3. Then, in ONE synchronous block with no await: re-read live pane state,
 *     re-evaluate every exclusion and, only if still safe, write the record
 *     (close) and suspend/close. Nothing can type into the pane between the
 *     final check and the act.
 */
export async function executePrune(
  host: GcHost,
  req: { planId: string; paneIds: string[]; action?: PruneAction; callerSessionId?: string | null },
  now: () => number = Date.now,
): Promise<{ ok: boolean; error?: string; action?: PruneAction; results: PruneOutcome[] }> {
  const plan = plans.get(req.planId)
  if (!plan) return { ok: false, error: 'unknown or expired planId; run a dry run first', results: [] }
  if (now() - plan.createdAt > PRUNE_PLAN_TTL_MS) {
    plans.delete(plan.planId)
    return { ok: false, error: 'plan expired; run a new dry run', results: [] }
  }
  if (req.action && req.action !== plan.action) return { ok: false, error: `plan ${plan.planId} proposed '${plan.action}', not '${req.action}'`, results: [] }
  const ids = [...new Set(req.paneIds)]
  if (!ids.length) return { ok: false, error: 'paneIds required: an explicit list taken from the dry run', results: [] }
  if (ids.length > PRUNE_MAX_PANES) return { ok: false, error: `at most ${PRUNE_MAX_PANES} panes per call`, results: [] }
  const claimed = ids.filter((id) => plan.claimed.has(id))
  if (claimed.length) return { ok: false, error: `already claimed by another prune call on plan ${plan.planId}: ${claimed.join(', ')}`, results: [] }
  const foreign = ids.filter((id) => !plan.panes.has(id))
  if (foreign.length) return { ok: false, error: `not proposed by plan ${plan.planId}: ${foreign.join(', ')}`, results: [] }

  // (1) Claim, synchronously, before the first await.
  const proposals = new Map(ids.map((id) => [id, plan.panes.get(id)!]))
  for (const id of ids) {
    plan.panes.delete(id)
    plan.claimed.add(id)
  }
  // 653 r2 (review): at critical memory a suspend acts on the panes off screen first, then those on screen, and the pane
  // the human is focused on last, whatever order the caller listed them in (the budget's critical pass does the same).
  const critical = plan.action === 'suspend' && host.screenOf ? host.memoryCritical?.() ?? null : null
  const order = critical ? screenLast(ids.map((id) => ({ id, ...host.screenOf!(id) }))).map((x) => x.id) : ids

  const results: PruneOutcome[] = []
  for (const paneId of order) {
    const proposed = proposals.get(paneId)!
    // (2) Async work.
    let gathered: GcGathered
    let prepared: { cwd?: string; transcriptPath: string | null; accountProfileId?: string | null } | undefined
    let preparedSuspend: unknown
    try {
      // 558: the re-check judges this pane alone; its evidence is all the gather reads (every pane was read per pane).
      gathered = await host.gather({ paneIds: new Set([paneId]) })
      if (plan.action === 'close') prepared = await host.prepareClose(paneId)
      if (plan.action === 'suspend' && host.prepareSuspend) preparedSuspend = await host.prepareSuspend(paneId)
    } catch (err) {
      results.push({ paneId, outcome: 'failed', detail: `could not re-check: ${errText(err)}` })
      continue
    }
    // (3) Final check and act: synchronous from here to the end of the block.
    results.push(checkAndAct(host, plan, paneId, proposed, gathered, prepared, req.callerSessionId, preparedSuspend))
  }
  return { ok: true, action: plan.action, results }
}

function checkAndAct(
  host: GcHost,
  plan: PrunePlan,
  paneId: string,
  proposed: { sessionId: string; conversationId: string | null },
  gathered: GcGathered,
  prepared: { cwd?: string; transcriptPath: string | null; accountProfileId?: string | null } | undefined,
  callerSessionId: string | null | undefined,
  preparedSuspend?: unknown,
): PruneOutcome {
  let snap: GcSnapshot
  try {
    snap = host.snapshotNow(gathered)
  } catch (err) {
    return { paneId, outcome: 'failed', detail: `could not re-check: ${errText(err)}` }
  }
  const pane = snap.panes.find((p) => p.paneId === paneId)
  if (!pane) return { paneId, outcome: 'skipped', detail: 'pane is gone' }
  if (pane.conversationId !== proposed.conversationId) {
    return { paneId, title: pane.title, outcome: 'skipped', detail: 'pane now holds a different conversation than the dry run saw' }
  }
  // 653: critical memory is re-read here, at the act: a plan made in the window does not outlive it.
  const critical = plan.action === 'suspend' ? host.memoryCritical?.() ?? null : null
  const e = evaluatePane(snap, pane, { action: plan.action, olderThanMs: plan.olderThanMs, callerSessionId, ...(critical ? { memoryCritical: true } : {}) })
  if (e.exclusions.length) return { paneId, title: pane.title, outcome: 'skipped', detail: 'no longer safe', exclusions: e.exclusions }
  try {
    if (plan.action === 'suspend') {
      const res = host.suspend(pane.sessionId, { prepared: preparedSuspend, olderThanMs: plan.olderThanMs, ...(critical ? { memoryCritical: critical } : {}) })
      if (res === true) return { paneId, title: pane.title, outcome: 'suspended', detail: e.reasons.join('; ') }
      if (res && typeof res === 'object') return { paneId, title: pane.title, outcome: 'skipped', detail: res.detail }
      return { paneId, title: pane.title, outcome: 'failed', detail: 'suspend refused (not resumable or respawn failed)' }
    }
    const neverStarted = !pane.conversationId || snap.neverStarted?.(pane) === true
    const record: ClosedAgentRecord = {
      paneId: pane.paneId, tabId: pane.tabId, kind: pane.kind, title: pane.title,
      projectId: pane.projectId, group: pane.group, cwd: prepared?.cwd,
      conversationId: neverStarted ? null : pane.conversationId ?? null,
      // No conversation (never started): reopening means a fresh agent.
      resumeCommand: neverStarted ? pane.kind
        : pane.kind === 'claude' ? `claude --resume ${pane.conversationId}` : `codex resume ${pane.conversationId}`,
      transcriptPath: prepared?.transcriptPath ?? null, ...(prepared && prepared.accountProfileId !== undefined ? { accountProfileId: prepared.accountProfileId } : {}), closedAt: snap.now, planId: plan.planId, reasons: e.reasons,
    }
    // Durable before the close; a failed write leaves the pane open.
    host.commitClosed(record)
    host.close(pane.tabId, pane.paneId)
    return { paneId, title: pane.title, outcome: 'closed', detail: e.reasons.join('; '), record }
  } catch (err) {
    return { paneId, title: pane.title, outcome: 'failed', detail: errText(err) }
  }
}

/** `2h`, `90m`, `45s`, `1d` or milliseconds. Undefined → the default. */
export function parseOlderThan(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return DEFAULT_PRUNE_OLDER_THAN_MS
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : undefined
  if (typeof v !== 'string') return undefined
  const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?\s*$/i.exec(v)
  if (!m) return undefined
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[(m[2] ?? 'ms').toLowerCase() as 'ms']
  return Number(m[1]) * unit
}

// ── Live accessor ──────────────────────────────────────────────────────────

let liveSnapshot: (() => Promise<GcSnapshot>) | undefined

/** Installed by the API server with the live stores (agent-gc-host.ts). */
export function setGcSnapshotSource(source: (() => Promise<GcSnapshot>) | undefined): void {
  liveSnapshot = source
}

/** What this pane is waiting on, from the live stores. */
export async function waitingOn(paneId: string): Promise<WaitingOn> {
  if (!liveSnapshot) throw new Error('agent GC snapshot source not installed')
  return waitingOnFrom(await liveSnapshot(), paneId)
}
