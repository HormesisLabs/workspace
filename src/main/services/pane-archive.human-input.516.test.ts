// 516 item 1: human input is evidence, not a 24 h wall (founder 27 Oct: 49 of 60 panes held by "you typed here", 14 by it
// alone, some on lanes long accepted). Hard keep for HUMAN_INPUT_HARD_MS, then a keep-score weight that decays; a pane
// whose lanes are all done and that nobody waits on loses the keep altogether. A draft is never touched.
import { describe, expect, it } from 'vitest'
import { lanesDoneFor, type GcLane, type GcPane, type GcSnapshot } from './agent-gc'
import { evaluateAgentForArchive, HUMAN_INPUT_HARD_MS, type ArchiveSignals, type ArchiveSnapshot } from './pane-archive'

const NOW = 1_800_000_000_000
const H = 3_600_000

function pane(id: string, o: Partial<GcPane> = {}): GcPane {
  return {
    paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id, projectId: 'proj', group: null,
    state: 'idle', suspended: false, visible: false, pinned: false, conversationId: `conv-${id}`,
    lastAgentOutputAt: NOW - 10 * H, lastHumanInputAt: 0, lastOutputAt: NOW - 10 * H, ...o,
  }
}

function snap(panes: GcPane[], signals: Record<string, ArchiveSignals> = {}, gc: Partial<GcSnapshot> = {}): ArchiveSnapshot {
  const map = new Map<string, ArchiveSignals>()
  for (const p of panes) map.set(p.paneId, { monitor: { active: false, evidence: [] }, ...(signals[p.paneId] ?? {}) })
  return { gc: { now: NOW, panes, runs: [], interactions: [], assignments: [], isResumable: () => true, ...gc }, signals: map, shells: [], archived: [] }
}

const evalOf = (s: ArchiveSnapshot, id: string) => evaluateAgentForArchive(s, s.gc.panes.find((p) => p.paneId === id)!, { olderThanMs: 45 * 60_000 })
const codes = (s: ArchiveSnapshot, id: string) => evalOf(s, id).keeps.map((k) => k.code)

describe('516: the human keep is hard for two hours only', () => {
  it('the window is two hours', () => {
    expect(HUMAN_INPUT_HARD_MS).toBe(2 * H)
  })

  it('typed in 10 h ago, idle since: eligible (it was kept by the 24 h wall)', () => {
    const p = pane('a', { lastHumanInputAt: NOW - 10 * H })
    expect(codes(snap([p]), 'a')).toEqual([])
  })

  it('a keystroke in its tab 1 h ago: still kept (516 A: opening the tab no longer counts)', () => {
    expect(codes(snap([pane('a')], { a: { lastTypedAt: NOW - H } }), 'a')).toContain('recent-human-input')
  })

  it('typed in 1 h ago but every lane it worked on is done: eligible', () => {
    expect(codes(snap([pane('a')], { a: { lastTypedAt: NOW - H, lanesDone: true } }), 'a')).toEqual([])
  })

  it('a done lane does not lift the keep while someone waits on the pane', () => {
    const s = snap([pane('a'), pane('w', { state: 'idle' })], { a: { lastTypedAt: NOW - H, lanesDone: true } }, {
      interactions: [{ id: 'i1', kind: 'delegation', status: 'delivered', at: NOW - 2 * H, updatedAt: NOW - 2 * H,
        source: { paneId: 'w', sessionId: 's-w' }, target: { paneId: 'a', sessionId: 's-a' } }],
    })
    expect(codes(s, 'a')).toEqual(expect.arrayContaining(['unanswered-handoff', 'recent-human-input']))
  })

  it('a draft holds whatever the lanes say', () => {
    const p = pane('a', { draft: true })
    expect(codes(snap([p], { a: { lanesDone: true } }), 'a')).toContain('human-input')
  })

  it('past the hard window, input still scores: typed 3 h ago outranks typed 20 h ago', () => {
    // Both answered 2.5 h ago, so both are equally idle and neither holds a draft.
    const answered = { lastAgentOutputAt: NOW - 2.5 * H, lastOutputAt: NOW - 2.5 * H }
    const recent = pane('r', { lastHumanInputAt: NOW - 3 * H, ...answered })
    const old = pane('o', { lastHumanInputAt: NOW - 20 * H, ...answered })
    const s = snap([recent, old])
    const r = evalOf(s, 'r'), o = evalOf(s, 'o')
    expect(r.keeps).toEqual([])
    expect(o.keeps).toEqual([])
    expect(r.keepScore!).toBeGreaterThan(o.keepScore!)
    expect(r.reasons.join(' ')).toContain('you typed here 3h ago')
  })
})

describe('516: lanesDoneFor', () => {
  const lane = (o: Partial<GcLane>): GcLane => ({ id: 'L', state: 'shipped', ownerPaneId: 'own', reviewerPaneId: 'rev', integratorPaneId: null, leadPaneId: 'lead', ...o })
  const gc = (lanes: GcLane[], doneLanes: GcLane[] = [], o: Partial<GcSnapshot> = {}) =>
    ({ now: NOW, panes: [], runs: [], interactions: [], assignments: [], isResumable: () => true, lanes, doneLanes, ...o }) as GcSnapshot

  it('owner and reviewer of a shipped or dropped lane are done', () => {
    const s = gc([], [lane({}), lane({ id: 'L2', state: 'dropped', ownerPaneId: 'own2' })])
    expect(lanesDoneFor(s, 'own')).toBe(true)
    expect(lanesDoneFor(s, 'rev')).toBe(true)
    expect(lanesDoneFor(s, 'own2')).toBe(true)
  })

  it('a passed lane is done for its owner; a named integrator still owes the merge', () => {
    const s = gc([lane({ state: 'passed', integratorPaneId: 'int' })])
    expect(lanesDoneFor(s, 'own')).toBe(true)
    expect(lanesDoneFor(s, 'int')).toBe(false)
  })

  it('any open lane it is named on keeps it not done (a reviewer awaiting delivery included)', () => {
    const s = gc([lane({ id: 'L3', state: 'working', reviewerPaneId: 'own' })], [lane({})])
    expect(lanesDoneFor(s, 'own')).toBe(false)
  })

  it('no lane at all, a lead, or an unreadable lane store: not done', () => {
    expect(lanesDoneFor(gc([], [lane({})]), 'nobody')).toBe(false)
    expect(lanesDoneFor(gc([], [lane({})]), 'lead')).toBe(false)
    expect(lanesDoneFor(gc([], [lane({})], { lanesUnavailable: true }), 'own')).toBe(false)
  })
})
