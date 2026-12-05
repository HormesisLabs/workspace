/**
 * Auto-retire policy (tmp/next154/auto-retire/BRIEF.md §1) — WHO retires and, for everyone else, WHY they stay.
 *
 * Pure: the host gathers a snapshot per pane and the clock; nothing here touches a PTY, a file or the ledger.
 * Every keep carries a code, a glyph and one plain sentence, so a false keep is visible on the pane instead of
 * silently refusing (the D48 / D52 lesson: smart archive kept all 26 finished lane agents for reasons nobody saw).
 *
 * A pane retires when ALL hold:
 *  - idle ≥ `idleMin` (no agent output, no human key press) — or ≥ `closedLaneIdleMin` when every lane it owned
 *    or reviewed has closed (passed / staged / shipped / dropped): the lane-closed fast path;
 *  - no open lane where it is owner or reviewer (lane store). Without a lane store the ledger stands in: no open
 *    delegation or review to / from it younger than `delegationHorizonMs`. A hand-off counts as answered once the
 *    other side has written back to it later (a report arriving by file does not close it — the reason says so);
 *  - not a lead, monitor or loop, perma agent (always-on / scheduled), pinned "Keep", or scheduled-graph node;
 *  - not running a node of an unfinished graph run;
 *  - no parked inbox message and no unsaved human draft in its composer; not waiting on a human prompt;
 *  - not the pane asking (a tool call never retires its caller).
 * Evidence the host could not gather is never guessed as "retire": it is listed in `unchecked`, and in live mode
 * an unchecked monitor or draft is a keep (fail closed). The read-only dry run reports it instead.
 */
import { neverReached } from './agent-interactions'

export const RETIRE_DEFAULTS = { enabled: true, idleMin: 45, closedLaneIdleMin: 10, delegationHorizonMs: 24 * 3_600_000 }
export type RetireSettings = typeof RETIRE_DEFAULTS

export const CLOSED_LANE_STATES = new Set(['passed', 'staged', 'shipped', 'dropped'])

export type RetireKeepCode =
  | 'disabled' | 'caller' | 'recently-active' | 'needs-you' | 'human-draft' | 'parked-message'
  | 'open-lane' | 'open-delegation' | 'open-graph-node' | 'lead' | 'monitor-or-loop' | 'perma-agent' | 'pinned' | 'scheduled-graph-node'
  | 'evidence-missing'

/** One glyph (home-icons id) per keep, for the pane row / card tooltip. */
export const RETIRE_KEEP_GLYPH: Record<RetireKeepCode, string> = {
  disabled: 'control', caller: 'working', 'recently-active': 'working', 'needs-you': 'needs-you', 'human-draft': 'needs-you',
  'parked-message': 'waiting', 'open-lane': 'run', 'open-delegation': 'waiting', lead: 'lead', 'monitor-or-loop': 'monitor',
  'open-graph-node': 'run', 'perma-agent': 'pin', pinned: 'pin', 'scheduled-graph-node': 'run', 'evidence-missing': 'no-updates',
}

export interface RetireKeep { code: RetireKeepCode; detail: string }

export interface RetireLaneRef { id: string; role: 'owner' | 'reviewer' | 'integrator'; state: string; updatedAt?: number }
/** A recorded hand-off touching this pane: `outgoing` = it sent, `incoming` = it received. */
export interface RetireHandoff { id: string; at: number; kind: 'message' | 'delegation' | 'review' | 'reply'; direction: 'incoming' | 'outgoing'; peer: string; peerName?: string; answeredAt?: number; status: string }

export interface RetireInput {
  paneId: string
  name: string
  group?: string | null
  role?: string | null
  /** The pane's recorded lead identity (lead group, coordinator, `lead` flag) — not a title guess. */
  lead: boolean
  state: string
  lastAgentOutputAt?: number | null
  lastHumanInputAt?: number | null
  isCaller?: boolean
  pinned?: boolean
  perma?: 'always-on' | 'on-demand' | 'scheduled' | null
  /** A node of a scheduled graph whose next fire reuses this pane (a finished run's node panes are not: each fire spawns its own). */
  scheduledGraphNode?: boolean
  /** It runs a node of a graph run that has not finished (running, pending, awaiting verify). */
  graphNode?: { run: string; node: string; state: string }
  /** Live child processes / pending self-wakeup. `undefined` = not gathered. */
  monitor?: boolean
  /** Unsent human text in the composer. `undefined` = not gathered. */
  draft?: boolean
  parkedMessages: number
  /** Lanes from the lane store; `undefined` = no lane store (use the ledger). */
  lanes?: RetireLaneRef[]
  handoffs: RetireHandoff[]
}

export interface RetireDecision {
  paneId: string
  retire: boolean
  /** Why it retires (one sentence), when it does. */
  reason?: string
  keeps: RetireKeep[]
  idleMs: number
  /** The idle floor that applied (the lane-closed fast path lowers it). */
  floorMs: number
  fastPath: boolean
  /** Evidence not gathered: 'monitor' | 'draft'. Live mode keeps on these; the dry run reports them. */
  unchecked: string[]
}

/** The groups whose panes are leads and never retire; 319's Archived tier reads the same set (pane-archive `planArchiveTier`). */
export const LEAD_GROUPS: ReadonlySet<string> = new Set(['lead', 'leads', 'orchestrator', '@leadership'])
const LIVE_PROMPT = new Set(['awaiting', 'blocked', 'needs-you'])
const ago = (ms: number) => ms >= 86_400_000 ? `${Math.round(ms / 86_400_000)} d` : ms >= 3_600_000 ? `${Math.round(ms / 3_600_000)} h` : `${Math.max(0, Math.round(ms / 60_000))} min`

export function retireDecision(p: RetireInput, now: number, settings: RetireSettings = RETIRE_DEFAULTS, mode: 'live' | 'dry-run' = 'live'): RetireDecision {
  const keeps: RetireKeep[] = [], unchecked: string[] = []
  const last = Math.max(p.lastAgentOutputAt ?? 0, p.lastHumanInputAt ?? 0)
  // No recorded output or key press (e.g. nothing since the app started) is unknown, never "idle forever".
  const idleMs = last > 0 ? Math.max(0, now - last) : Number.NaN
  const lanes = p.lanes ?? []
  const mine = lanes.filter(l => l.role === 'owner' || l.role === 'reviewer')
  const open = mine.filter(l => !CLOSED_LANE_STATES.has(l.state))
  const fastPath = mine.length > 0 && open.length === 0
  const floorMs = (fastPath ? settings.closedLaneIdleMin : settings.idleMin) * 60_000

  if (!settings.enabled) keeps.push({ code: 'disabled', detail: 'Auto-retire is off for this project' })
  if (p.isCaller) keeps.push({ code: 'caller', detail: 'It is the agent asking' })
  if (p.lead || LEAD_GROUPS.has((p.group ?? '').trim().toLowerCase())) keeps.push({ code: 'lead', detail: 'Leads stay' })
  if (p.perma === 'always-on' || p.perma === 'scheduled') keeps.push({ code: 'perma-agent', detail: `A ${p.perma} perma agent` })
  if (p.pinned) keeps.push({ code: 'pinned', detail: 'Pinned with Keep' })
  if (p.scheduledGraphNode) keeps.push({ code: 'scheduled-graph-node', detail: 'Runs a step of a scheduled graph' })
  if (p.graphNode) keeps.push({ code: 'open-graph-node', detail: `Node ${p.graphNode.node} of ${p.graphNode.run} is ${p.graphNode.state}` })
  if (LIVE_PROMPT.has(p.state)) keeps.push({ code: 'needs-you', detail: 'Waiting for you to answer' })
  if (p.parkedMessages > 0) keeps.push({ code: 'parked-message', detail: `${p.parkedMessages} message${p.parkedMessages === 1 ? '' : 's'} parked for it` })
  if (p.monitor === true) keeps.push({ code: 'monitor-or-loop', detail: 'Runs a monitor or loop' })
  else if (p.monitor === undefined) unchecked.push('monitor')
  if (p.draft === true) keeps.push({ code: 'human-draft', detail: 'You have an unsent draft in it' })
  else if (p.draft === undefined) unchecked.push('draft')
  if (open.length) keeps.push({ code: 'open-lane', detail: open.map(l => `${l.role} of ${l.id} (${l.state})`).slice(0, 3).join(' · ') })
  if (p.lanes === undefined) {
    const horizon = now - settings.delegationHorizonMs
    const pending = p.handoffs.filter(h => (h.kind === 'delegation' || h.kind === 'review') && !neverReached(h.status) && h.at >= horizon && !(h.answeredAt && h.answeredAt > h.at))
    if (pending.length) {
      const newest = pending.reduce((a, b) => (b.at > a.at ? b : a))
      keeps.push({ code: 'open-delegation', detail: `${pending.length} unanswered hand-off${pending.length === 1 ? '' : 's'} in 24 h (newest ${newest.direction === 'incoming' ? 'from' : 'to'} ${newest.peerName ?? newest.peer}, ${ago(now - newest.at)} ago; a report by file does not close it)` })
    }
  }
  if (Number.isNaN(idleMs)) unchecked.push('activity')
  else if (idleMs < floorMs) keeps.push({ code: 'recently-active', detail: `Active ${ago(idleMs)} ago (retires after ${ago(floorMs)} idle${fastPath ? ', its lanes are closed' : ''})` })
  if (mode === 'live' && unchecked.length) keeps.push({ code: 'evidence-missing', detail: `Could not check: ${unchecked.join(', ')}` })

  const retire = keeps.length === 0 && !Number.isNaN(idleMs)
  const reason = retire ? (fastPath ? `Its lanes closed and it has been idle ${ago(idleMs)}` : `Idle ${ago(idleMs)} with no open work`) : undefined
  return { paneId: p.paneId, retire, reason, keeps, idleMs, floorMs, fastPath, unchecked }
}

/** Ledger → hand-offs for one pane, each marked answered when the peer later wrote back to it. */
export function handoffsFor(paneId: string, ledger: Array<{ id: string; at: number; kind: RetireHandoff['kind']; status: string; source: { paneId?: string; title?: string }; target: { paneId?: string; title?: string } }>): RetireHandoff[] {
  const touching = ledger.filter(r => r.source.paneId === paneId || r.target.paneId === paneId)
  return touching.map(r => {
    const outgoing = r.source.paneId === paneId, peer = (outgoing ? r.target.paneId : r.source.paneId) ?? '?'
    const answer = touching.filter(x => x.at > r.at && x.source.paneId === peer && x.target.paneId === paneId).reduce<number | undefined>((m, x) => (m === undefined || x.at < m ? x.at : m), undefined)
    const answeredAt = outgoing ? answer : touching.filter(x => x.at > r.at && x.source.paneId === paneId && x.target.paneId === peer).reduce<number | undefined>((m, x) => (m === undefined || x.at < m ? x.at : m), undefined)
    return { id: r.id, at: r.at, kind: r.kind, status: r.status, direction: outgoing ? 'outgoing' : 'incoming', peer, peerName: (outgoing ? r.target.title : r.source.title) ?? undefined, answeredAt }
  })
}
