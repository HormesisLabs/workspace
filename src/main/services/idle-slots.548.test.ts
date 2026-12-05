import { describe, expect, it } from 'vitest'
import { evaluatePane, type GcLane, type GcPane, type GcSnapshot } from './agent-gc'
import { pickSuspensionCandidates, suspensionFloorMs, suspensionOrder, type SuspensionDemand, type SuspensionRow } from './agent-suspension'
import { evaluateAgentForArchive, type ArchiveRules, type ArchiveSignals } from './pane-archive'
import { terminalBudget, type HealthSnapshot } from './workspace-health/invariants'

// 548: idle agents give up their slot. The founder, 30 Oct: "Why are we again without agent spots when they are idle !?"

const NOW = 1_800_000_000_000
const MIN = 60_000
const H = 60 * MIN
const prefs = { liveAgentBudget: 3, idleSuspendMinutes: 30 }

const row = (sessionId: string, over: Partial<SuspensionRow> = {}): SuspensionRow => ({
  sessionId, kind: 'claude', visible: false, lastVisibleAt: 0, lastOutputAt: NOW - 11 * MIN, lastHumanInputAt: 0, busy: false, suspended: false, resumable: true, obligations: [], ...over,
})

// 669 (PM ruling 20 Nov, measured: 33 of 45 queued pane-minutes servable at 5 min, 12 at 10): the floor is 5 min (548: 10).
describe('548: anything queued sleeps idle agents down to the slot floor (669: 5 min)', () => {
  it.each<SuspensionDemand>(['queued', 'spawn'])('%s: idle 11 min goes, idle 4 min stays', (demand) => {
    expect(suspensionFloorMs(prefs, demand)).toBe(5 * MIN)
    const rows = [row('nine', { lastOutputAt: NOW - 4 * MIN }), row('eleven'), row('other')]
    expect(pickSuspensionCandidates(rows, prefs, NOW, 1, demand)).toEqual(['eleven'])
  })

  it.each<SuspensionDemand>(['queued', 'spawn'])('%s: typed 11 min ago goes, typed 9 min ago stays', (demand) => {
    const rows = [row('nine', { lastHumanInputAt: NOW - 9 * MIN }), row('eleven', { lastHumanInputAt: NOW - 11 * MIN }), row('other', { busy: true })]
    expect(pickSuspensionCandidates(rows, prefs, NOW, 1, demand)).toEqual(['eleven'])
  })

  it('oldest idle first, whenever the human last had it on screen', () => {
    const rows = [row('newer', { lastOutputAt: NOW - 20 * MIN, lastVisibleAt: 1 }), row('older', { lastOutputAt: NOW - 3 * H, lastVisibleAt: 9 })]
    expect(suspensionOrder(rows, 10 * MIN, NOW, 'queued', { reclaim: true }).map((r) => r.sessionId)).toEqual(['older', 'newer'])
  })

  it('never working, on screen, unresumable or owing, whoever waits', () => {
    const rows = [
      row('busy', { busy: true }), row('shown', { visible: true }), row('lost', { resumable: false }),
      row('owes', { obligations: ['unanswered-handoff: review'] }), row('unknown', { obligations: undefined }),
    ]
    expect(pickSuspensionCandidates(rows, { ...prefs, liveAgentBudget: 1 }, NOW, 1, 'queued')).toEqual([])
  })

  it('the idle timeout is housekeeping: a waiter does not widen it past what it needs', () => {
    const rows = [row('a', { lastOutputAt: NOW - 3 * H }), row('b', { lastOutputAt: NOW - 3 * H }), row('c', { lastOutputAt: NOW - 3 * H })]
    expect(pickSuspensionCandidates(rows, prefs, NOW, 1, 'queued')).toHaveLength(1)
    expect(pickSuspensionCandidates(rows, prefs, NOW)).toHaveLength(3)
  })

  it('with nothing queued the background keeps its own floor', () => {
    expect(suspensionFloorMs(prefs, 'background')).toBe(30 * MIN)
  })
})

function gcPane(over: Partial<GcPane> = {}): GcPane {
  return {
    paneId: 'p', sessionId: 's', tabId: 't', kind: 'claude', title: 'Worker', projectId: 'proj', group: null, state: 'idle', suspended: false, archived: false, visible: false, pinned: false,
    conversationId: 'conv', lastAgentOutputAt: NOW - 12 * MIN, lastHumanInputAt: 0, lastOutputAt: NOW - 12 * MIN, ...over,
  } as GcPane
}
const lane = (state: string, over: Partial<GcLane> = {}): GcLane => ({ id: 'L', state, ownerPaneId: 'p', reviewerPaneId: 'p', integratorPaneId: 'p', leadPaneId: 'p', updatedAt: NOW - H, ...over })
function gcSnap(lanes: GcLane[], dirty = false): GcSnapshot {
  return { now: NOW, panes: [gcPane()], runs: [], interactions: [], assignments: [], lanes, isResumable: () => true, hasUnstagedWork: () => dirty, unstagedWorkSharers: () => 1 }
}
const codes = (snap: GcSnapshot, action: 'suspend' | 'close' = 'suspend') =>
  evaluatePane(snap, gcPane(), { action, olderThanMs: 10 * MIN } as never).exclusions.map((e) => e.code)

describe('548: a lane pins a pane only while it is active', () => {
  it.each(['assigned', 'working', 'reviewing'])('%s holds', (state) => {
    expect(codes(gcSnap([lane(state)]))).toContain('open-lane')
  })
  it.each(['delivered', 'failed'])('%s does not pin a pane to a slot: its brief wakes the pane through queueInput', (state) => {
    expect(codes(gcSnap([lane(state)]))).not.toContain('open-lane')
  })
  // Opus R1: LeadBus holds a sleeping lead's lines in the digest, so nothing would wake it for these moves (548 then added
  // `mustWake`). 640: within 24 h of the lane's last change, as every other state; past it the integrator's slot is stale
  // (a head another integrator merged, a staged lane no ship proof closes) and the close keep alone remains.
  it.each(['escalated', 'passed', 'staged'])('%s keeps the lead or integrator awake for 24 h', (state) => {
    expect(codes(gcSnap([lane(state)]))).toContain('open-lane')
  })
  it.each(['escalated', 'passed', 'staged'])('640: %s past 24 h no longer pins the lead or integrator to a slot; closing it still waits', (state) => {
    expect(codes(gcSnap([lane(state, { updatedAt: NOW - 25 * H })]))).not.toContain('open-lane')
    expect(codes(gcSnap([lane(state, { updatedAt: NOW - 25 * H })]), 'close')).toContain('open-lane')
  })
  it('a passed lane with no integrator pins nobody; one with another integrator pins only that pane', () => {
    expect(codes(gcSnap([lane('passed', { integratorPaneId: null })]))).not.toContain('open-lane')
    expect(codes(gcSnap([lane('passed', { integratorPaneId: 'other' })]))).not.toContain('open-lane')
    expect(codes(gcSnap([lane('passed', { integratorPaneId: 'other' })], true))).not.toContain('unstaged-work')
  })
  it('an active lane idle over 24 h does not pin it', () => {
    expect(codes(gcSnap([lane('working', { updatedAt: NOW - 25 * H })]))).not.toContain('open-lane')
  })
  it('a lane with no update time holds (unknown fails closed)', () => {
    expect(codes(gcSnap([lane('working', { updatedAt: undefined })]))).toContain('open-lane')
  })
  it('dirt holds a pane on an active lane, or on no lane; not one whose lanes are over', () => {
    expect(codes(gcSnap([lane('delivered')], true))).not.toContain('unstaged-work')
    expect(codes({ ...gcSnap([], true), doneLanes: [lane('dropped')] })).not.toContain('unstaged-work')
    expect(codes(gcSnap([], true))).toContain('unstaged-work')
    expect(codes(gcSnap([lane('working')], true))).not.toContain('not-resumable')
    expect(codes(gcSnap([lane('working')], true))).toContain('open-lane')
  })
  it('closing a pane keeps the old rule', () => {
    expect(codes(gcSnap([lane('passed')]), 'close')).toContain('open-lane')
    expect(codes(gcSnap([lane('passed')], true), 'close')).toContain('open-lane')
  })
})

describe('548: slot rules at the archiver', () => {
  const keeps = (sig: ArchiveSignals, over: Partial<GcPane> = {}, rules: ArchiveRules = 'slot') => {
    const pane = gcPane(over)
    const gc = { ...gcSnap([]), panes: [pane] }
    return evaluateAgentForArchive({ gc, signals: new Map([['p', sig]]), shells: [], archived: [] }, pane, { olderThanMs: 10 * MIN, rules }).keeps.map((k) => k.code)
  }
  const clear: ArchiveSignals = { monitor: { active: false, evidence: [] } }

  it('typed 11 min ago sleeps, 9 min ago stays; the 2 h window still holds under the budget rules', () => {
    expect(keeps({ ...clear, lastTypedAt: NOW - 11 * MIN })).toEqual([])
    expect(keeps({ ...clear, lastTypedAt: NOW - 9 * MIN })).toContain('recent-human-input')
    expect(keeps({ ...clear, lastTypedAt: NOW - 11 * MIN }, {}, 'suspend')).toContain('recent-human-input')
  })
  it('the last-used tab of a project yields', () => {
    expect(keeps({ ...clear, lastUsedInProject: true })).toEqual([])
  })
  it('monitors, keep-alives, perma agents, drafts, live turns and undelivered messages all hold', () => {
    expect(keeps({ monitor: { active: true, evidence: ['tail -f'] } })).toContain('monitor-or-loop')
    expect(keeps({ ...clear, keepAlive: { reason: 'r', at: NOW, by: 'human' } })).toContain('keep-alive')
    expect(keeps({ ...clear, perma: { id: 'x', lifecycle: 'always-on', displayName: 'X' } })).toContain('perma-agent')
    expect(keeps(clear, { draft: true })).toContain('human-input')
    expect(keeps(clear, { state: 'working' })).toContain('live-state')
    expect(keeps({ ...clear, pendingMessages: 1 })).toContain('pending-messages')
  })
})

describe('548: the Health row', () => {
  const snap = (slots: HealthSnapshot['slots']) => ({ terminals: null, now: NOW, slots }) as unknown as HealthSnapshot
  it('says how many wait and why idle agents cannot sleep', () => {
    const [f] = terminalBudget(snap({ queued: 3, idleKept: 5, reasons: { 'open-lane': 3, 'keep-alive': 2 } }))
    expect(f.title).toBe("3 agents queued for a slot · 5 idle agents can't sleep: open-lane 3, keep-alive 2")
  })
  it('one agent, nothing held', () => {
    const [f] = terminalBudget(snap({ queued: 1, idleKept: 0, reasons: {} }))
    expect(f.title).toBe('1 agent queued for a slot')
  })
  it('nothing queued, no row', () => {
    expect(terminalBudget(snap({ queued: 0, idleKept: 4, reasons: { 'keep-alive': 4 } }))).toEqual([])
  })
})
