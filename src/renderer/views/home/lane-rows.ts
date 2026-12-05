import { laneNoticeAudience } from '../../../shared/lanes'
import type { LaneRecord, LaneState } from '../../../shared/lanes'
import type { WorkGroup, WorkRow } from '../home-work-model'
import type { HomeAgent } from '../home-map-model'
import { groupKeyOf, projectKeyOf, type AgentWait } from './human-actions'
import { laneDebtor, type LaneDebtor, type PartyLookup } from './lane-debtor'

/**
 * Lanes on Home (docs/PLAN-LANES.md; BRIEF scope 4). Pure:
 *  - `laneWorkRows`: one WORK row per lane, grouped by where it waits —
 *    escalated → Needs you; delivered / reviewing → In review; assigned /
 *    working / failed → Working; passed / staged → Waiting; shipped /
 *    dropped today → Done today. The row reads owner → reviewer.
 *    E1 (357): given what its parties are doing (`facts`, home/lane-debtor.ts), a lane says "running" only while the
 *    party that owes its next move works: a held lane, or one whose debtor has no process, waits (Waiting), and the row
 *    carries `debtor`, the words that say why. Without `facts` (the Needs-you count, Pulse) a row is as before.
 *  - `laneWaits`: the hourglass — the waiting side of each open lane
 *    (owner waits on the reviewer while delivered / reviewing, the reviewer
 *    waits on the owner after a FAIL, the lead waits on the integrator after
 *    a PASS). Where a project has lanes, these replace the ledger heuristic
 *    for that project.
 */

export const LANE_GLYPH: Record<LaneState, WorkRow['glyph']> = {
  assigned: 'pending', working: 'working', delivered: 'review', reviewing: 'review', passed: 'accepted', failed: 'working',
  staged: 'accepted', shipped: 'accepted', escalated: 'needs-you', dropped: 'idle',
}

const GROUP: Record<LaneState, WorkGroup | null> = {
  assigned: 'Working', working: 'Working', failed: 'Working', delivered: 'In review', reviewing: 'In review',
  passed: 'Waiting', staged: 'Waiting', escalated: 'Needs you', shipped: 'Done today', dropped: 'Done today',
}

export const LANE_STATE_WORD: Record<LaneState, string> = {
  assigned: 'Assigned', working: 'Working', delivered: 'Delivered', reviewing: 'In review', passed: 'Passed', failed: 'Fixing',
  staged: 'Staged', shipped: 'Shipped', escalated: 'Needs you', dropped: 'Dropped',
}

const startOfDay = (now: number) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime() }
const party = (p: { paneId: string; sessionId: string | null; name?: string } | null) => (p ? { paneId: p.paneId, sessionId: p.sessionId ?? '', title: p.name ?? p.paneId } : undefined)

/** 275 r3: an escalated lane waits on the human — the lane source's Needs-you rule (views/home/needs-you.ts). */
/** 389 r2: an escalated lane whose ask its lead holds (its owner is archived or closed) waits on that lead, not on the human. */
export const laneNeedsYou = (l: Pick<LaneRecord, 'state' | 'ask'> & Partial<Pick<LaneRecord, 'auto' | 'target' | 'artifacts'>>): boolean => laneNoticeAudience(l) === 'human' && GROUP[l.state] === 'Needs you' && !l.ask?.heldBy
/** 733 (Codex RC355 review, required 2): the pane the lane's Needs-you row names as its owner (`laneWorkRows` below: an
 *  escalated lane's row is owned by the lane's owner), while that row exists. The fold keeps it however stale the lane. */
export const laneNeedsYouOwner = (l: Pick<LaneRecord, 'state' | 'ask' | 'owner'> & Partial<Pick<LaneRecord, 'auto' | 'target' | 'artifacts'>>): string | undefined =>
  laneNeedsYou(l) && l.owner?.paneId && !l.owner.paneId.startsWith('pending:') ? l.owner.paneId : undefined

/** E1: a lane whose debtor stalled waits, whatever its state's group was; Needs you and Done today never move. */
const STALL_MOVES = new Set<WorkGroup>(['Working', 'In review', 'Waiting'])
/** E1: the row's glyph says what its debtor does, never work nobody does. */
const DEBTOR_GLYPH: Partial<Record<LaneDebtor['kind'], WorkRow['glyph']>> = { idle: 'idle', monitoring: 'monitoring', starting: 'pending', unknown: 'unknown', 'needs-you': 'needs-you' }

export function laneWorkRows(lanes: readonly LaneRecord[], now: number, facts?: PartyLookup): WorkRow[] {
  const rows: WorkRow[] = []
  for (const l of lanes) {
    // 389 r3 (founder ruling): an escalated lane's ask its lead holds is not the founder's: no row at all (not under
    // another group) until that lead re-raises it. The lead has it in workspace.questions.list and on its board.
    if (l.state === 'escalated' && !laneNeedsYou(l)) continue
    const stateGroup = GROUP[l.state]
    if (!stateGroup) continue
    const debtor = laneDebtor(l, now, facts, l.state === 'escalated')
    const group: WorkGroup = debtor?.stalled && STALL_MOVES.has(stateGroup) ? 'Waiting' : stateGroup
    if (group === 'Done today' && l.stateSince < startOfDay(now)) continue
    const review = l.state === 'delivered' || l.state === 'reviewing'
    // The row's owner is the side the lane waits on; the sender is who handed it over.
    const owner = review ? party(l.reviewer) : l.state === 'passed' || l.state === 'staged' ? party(l.integrator) ?? party(l.owner) : party(l.owner)
    const sender = review ? party(l.owner) : l.state === 'failed' ? party(l.reviewer) : l.state === 'passed' || l.state === 'staged' ? party(l.reviewer) : party(l.lead) ?? undefined
    rows.push({
      id: `lane:${l.id}`, source: 'lane', task: l.title, group,
      // E1: an escalated lane keeps its Needs-you row as it was (its words are the Needs-you row's own); every other debtor
      // read says its sentence (the tooltip), and a lane that was working or in review takes the debtor's glyph (a passed
      // or staged lane keeps its own: the work passed; r2: unless it is the founder's turn, which shows as such).
      state: `${debtor && l.state !== 'escalated' ? debtor.text : LANE_STATE_WORD[l.state]}${l.round > 1 ? ` · round ${l.round}` : ''}`,
      glyph: debtor && (stateGroup === 'Working' || stateGroup === 'In review' || debtor.kind === 'needs-you') ? DEBTOR_GLYPH[debtor.kind] ?? 'waiting' : LANE_GLYPH[l.state],
      ...(debtor ? { debtor } : {}),
      owner, sender: sender && sender.paneId !== owner?.paneId ? sender : undefined, projectId: l.project,
      reason: (l.state === 'escalated' && l.ask?.sentUp ? l.ask.sentUp : undefined) ?? l.stalled ?? (l.state === 'failed' && l.required[0] ? l.required[0] : undefined),
      at: l.stateSince, laneId: l.id, laneState: l.state,
      details: [l.artifacts.patch && `Patch: ${l.artifacts.patch}`, l.artifacts.report && `Report: ${l.artifacts.report}`, l.artifacts.review && `Review: ${l.artifacts.review}`, `Brief: ${l.brief}`].filter(Boolean).join('\n'),
    })
  }
  return rows
}

export function projectsWithOpenLanes(lanes: readonly LaneRecord[]): Set<string> {
  const out = new Set<string>()
  for (const l of lanes) if (l.project && !['shipped', 'dropped'].includes(l.state)) out.add(l.project)
  return out
}

export function laneWaits(lanes: readonly LaneRecord[], agents: HomeAgent[]): AgentWait[] {
  const byPane = new Map(agents.filter((a) => a.paneId).map((a) => [a.paneId!, a]))
  const place = (paneId: string) => { const a = byPane.get(paneId); return { projectKey: projectKeyOf(a), groupKey: a ? groupKeyOf(a) : undefined } }
  const out: AgentWait[] = []
  for (const l of lanes) {
    let waiter: LaneRecord['owner'] | null = null, other: LaneRecord['owner'] | null = null, what = ''
    if (l.state === 'delivered' || l.state === 'reviewing') { waiter = l.owner; other = l.reviewer; what = l.state === 'delivered' && l.gate && !l.gateResult ? 'gate, then review' : 'review' }
    else if (l.state === 'failed') { waiter = l.reviewer; other = l.owner; what = `round ${l.round + 1}` }
    else if (l.state === 'passed' && l.integrator) { waiter = l.lead ?? l.owner; other = l.integrator; what = 'staging' }
    if (!waiter || !other || waiter.paneId === other.paneId) continue
    out.push({ id: `lane:${l.id}:${l.state}`, kind: 'lane', paneId: waiter.paneId, otherPaneId: other.paneId, otherName: other.name ?? other.paneId,
      text: `Waiting for ${other.name ?? other.paneId}: ${what} of ${l.title}`, at: l.stateSince, ...place(waiter.paneId) })
  }
  return out
}
