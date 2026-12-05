import { describe, expect, it } from 'vitest'
import { evaluatePane, type GcLane, type GcPane, type GcSnapshot } from './agent-gc'
import { offerFloorMs, pickSuspensionCandidates, suspensionFloorMs, URGENT_IDLE_FLOOR_MS, type SuspensionRow } from './agent-suspension'
import { evaluateAgentForArchive, type ArchiveSignals } from './pane-archive'

/**
 * Q2 (358), PM ruling 4 Dec (T-NGNM32), on the founder's "set priority for an existing agent if they're outta agents for
 * an emergency": an URGENT waiter may sleep an idle agent whatever its idle time, longest idle first; every keep still
 * holds; normal and background keep the 5 min floor (548/669). The brief's test, corrected: a normal wake does not sleep
 * an agent idle under 5 minutes (since 548 a normal wake DOES sleep one idle 5 min or more).
 */
const NOW = 1_800_000_000_000
const MIN = 60_000
const row = (sessionId: string, over: Partial<SuspensionRow> = {}): SuspensionRow => ({
  sessionId, kind: 'claude', visible: false, lastVisibleAt: 0, lastOutputAt: NOW - 3 * MIN, lastHumanInputAt: 0, busy: false, suspended: false, resumable: true, obligations: [], ...over,
})
/** A full budget whose only idle agents have been idle under 5 minutes, beside every kind of kept agent. */
const kept = [
  row('working', { busy: true, lastOutputAt: NOW - 2_000 }),
  row('open-lane', { lastOutputAt: NOW - 4.5 * MIN, obligations: ['open-lane: 358/privacy'] }),
  row('pending-message', { lastOutputAt: NOW - 4.5 * MIN, obligations: ['pending-messages: 1'] }),
  row('on-screen', { visible: true, lastOutputAt: NOW - 4.5 * MIN }),
  row('typed-6m-ago', { lastOutputAt: NOW - 4.5 * MIN, lastHumanInputAt: NOW - 6 * MIN }),
  row('unread', { lastOutputAt: NOW - 4.5 * MIN, obligations: undefined }),
  row('cannot-resume', { lastOutputAt: NOW - 4.5 * MIN, resumable: false }),
]
const fleet = [row('idle-1m', { lastOutputAt: NOW - MIN }), row('idle-4m', { lastOutputAt: NOW - 4 * MIN }), ...kept]
const full = { liveAgentBudget: fleet.length, idleSuspendMinutes: 0 }

describe('Q2: an urgent waiter drops the 5 min idle floor, and nothing else', () => {
  it('the brief\'s test: a normal wake (or spawn) does not sleep an agent idle under 5 minutes; an urgent one gets a slot in one sweep', () => {
    expect(pickSuspensionCandidates(fleet, full, NOW, 1, 'queued')).toEqual([])
    expect(pickSuspensionCandidates(fleet, full, NOW, 1, 'spawn')).toEqual([])
    expect(pickSuspensionCandidates(fleet, full, NOW, 1, 'spawn', { urgent: 1 })).toEqual(['idle-4m'])
  })

  it('longest idle first, one per urgent waiter; a kept agent is never chosen', () => {
    expect(pickSuspensionCandidates(fleet, full, NOW, 2, 'spawn', { urgent: 2 })).toEqual(['idle-4m', 'idle-1m'])
    expect(pickSuspensionCandidates(fleet, full, NOW, 5, 'spawn', { urgent: 5 })).toEqual(['idle-4m', 'idle-1m'])
    expect(pickSuspensionCandidates(kept, { ...full, liveAgentBudget: kept.length }, NOW, 1, 'spawn', { urgent: 1 })).toEqual([])
  })

  it('only the urgent waiters reach below the floor: two normal spawns beside one urgent wake free one slot, for it', () => {
    expect(pickSuspensionCandidates(fleet, full, NOW, 3, 'spawn', { urgent: 1 })).toEqual(['idle-4m'])
    // One agent past the floor: the floor serves first and the urgent wake (ranked first) takes that slot; nobody else
    // reaches below it.
    const withOld = [row('idle-8m', { lastOutputAt: NOW - 8 * MIN }), ...fleet]
    expect(pickSuspensionCandidates(withOld, { ...full, liveAgentBudget: withOld.length }, NOW, 3, 'spawn', { urgent: 1 })).toEqual(['idle-8m'])
  })

  it('the urgent floor is a slot pass\'s only: the background and the idle timer keep theirs', () => {
    expect(URGENT_IDLE_FLOOR_MS).toBe(0)
    expect(offerFloorMs(full, 'spawn', { urgent: 1 })).toBe(0)
    expect(offerFloorMs(full, 'spawn')).toBe(suspensionFloorMs(full, 'spawn'))
    expect(offerFloorMs(full, 'background', { urgent: 1 })).toBe(suspensionFloorMs(full, 'background'))
    expect(pickSuspensionCandidates(fleet, full, NOW, 1, 'background', { urgent: 1 })).toEqual([])
  })
})

describe('Q2: at the urgent floor the archiver still keeps every kept agent', () => {
  const gcPane = (over: Partial<GcPane> = {}): GcPane => ({
    paneId: 'p', sessionId: 's', tabId: 't', kind: 'claude', title: 'Worker', projectId: 'proj', group: null, state: 'idle', suspended: false, archived: false, visible: false, pinned: false,
    conversationId: 'conv', lastAgentOutputAt: NOW - MIN, lastHumanInputAt: 0, lastOutputAt: NOW - MIN, ...over,
  } as GcPane)
  const gcSnap = (lanes: GcLane[] = []): GcSnapshot => ({ now: NOW, panes: [gcPane()], runs: [], interactions: [], assignments: [], lanes, isResumable: () => true, hasUnstagedWork: () => false, unstagedWorkSharers: () => 1 })
  const keeps = (sig: ArchiveSignals, over: Partial<GcPane> = {}, olderThanMs = URGENT_IDLE_FLOOR_MS) => {
    const pane = gcPane(over)
    return evaluateAgentForArchive({ gc: { ...gcSnap(), panes: [pane] }, signals: new Map([['p', sig]]), shells: [], archived: [] }, pane, { olderThanMs, rules: 'slot' }).keeps.map((k) => k.code)
  }
  const clear: ArchiveSignals = { monitor: { active: false, evidence: [] } }

  it('an agent idle 1 min sleeps for an urgent waiter, not for a normal one', () => {
    expect(keeps(clear)).toEqual([])
    expect(keeps(clear, {}, 5 * MIN)).toContain('recent-activity')
  })
  it('monitors, keep-alives, perma agents, drafts, live turns, undelivered messages and the human\'s keys still hold', () => {
    expect(keeps({ monitor: { active: true, evidence: ['tail -f'] } })).toContain('monitor-or-loop')
    expect(keeps({ ...clear, keepAlive: { reason: 'r', at: NOW, by: 'human' } })).toContain('keep-alive')
    expect(keeps({ ...clear, perma: { id: 'x', lifecycle: 'always-on', displayName: 'X' } })).toContain('perma-agent')
    expect(keeps(clear, { draft: true })).toContain('human-input')
    expect(keeps(clear, { state: 'working' })).toContain('live-state')
    expect(keeps({ ...clear, pendingMessages: 1 })).toContain('pending-messages')
    expect(keeps({ ...clear, lastTypedAt: NOW - 9 * MIN })).toContain('recent-human-input')
  })
  it('an open lane still holds', () => {
    const lane: GcLane = { id: 'L', state: 'working', ownerPaneId: 'p', reviewerPaneId: 'p', integratorPaneId: 'p', leadPaneId: 'p', updatedAt: NOW - MIN }
    expect(evaluatePane(gcSnap([lane]), gcPane(), { action: 'suspend', olderThanMs: URGENT_IDLE_FLOOR_MS } as never).exclusions.map((e) => e.code)).toContain('open-lane')
  })
})
