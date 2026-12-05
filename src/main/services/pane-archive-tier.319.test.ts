/** 319 · the Archived tier (founder pick 4 Oct, option B): an agent asleep past the tier window (24 h) with no open work
 *  moves to its project's Archived section, through the SAME policy as sleep (`evaluateAgentForArchive`, rules `policy`):
 *  every hard keep holds. 335: a lead is tiered like any agent, except its project's main lead. */
import { describe, expect, it } from 'vitest'
import type { GcAssignment, GcInteraction, GcPane, GcSnapshot } from './agent-gc'
import { planArchiveTier, type ArchiveSignals, type ArchiveSnapshot } from './pane-archive'

const NOW = 1_800_000_000_000, H = 3_600_000, TIER = 24 * H

/** An ASLEEP pane as agent-gc-host lists it: archived, no PTY, its archive stamp standing in for its last activity. */
const asleep = (id: string, sleptAgo: number, o: Partial<GcPane> = {}): GcPane => ({
  paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id, projectId: 'proj', group: 'Ops',
  state: 'idle', suspended: true, archived: true, visible: false, pinned: false, conversationId: `conv-${id}`,
  lastAgentOutputAt: NOW - sleptAgo, lastHumanInputAt: 0, lastOutputAt: NOW - sleptAgo, ...o,
})

function snap(panes: GcPane[], o: { signals?: Record<string, ArchiveSignals>; interactions?: GcInteraction[]; assignments?: GcAssignment[]; resumable?: (p: GcPane) => boolean } = {}): ArchiveSnapshot {
  const gc: GcSnapshot = { now: NOW, panes, runs: [], interactions: o.interactions ?? [], assignments: o.assignments ?? [], isResumable: o.resumable ?? (() => true) }
  const signals = new Map<string, ArchiveSignals>()
  for (const p of panes) signals.set(p.paneId, { monitor: { active: false, evidence: [] }, ...(o.signals?.[p.paneId] ?? {}) })
  return { gc, signals, shells: [], archived: [] }
}
const plan = (s: ArchiveSnapshot, ids = s.gc.panes.map(p => p.paneId)) => planArchiveTier(s, { olderThanMs: TIER, paneIds: new Set(ids) })
const promoted = (s: ArchiveSnapshot) => plan(s).promote.map(e => e.paneId).sort()
const keepsOf = (s: ArchiveSnapshot, id: string) => plan(s).keeping.find(e => e.paneId === id)?.keeps.map(k => k.code) ?? []

describe('319 · planArchiveTier', () => {
  it('a day asleep with nothing open is archived; under a day it stays asleep', () => {
    const s = snap([asleep('old', 25 * H), asleep('young', 3 * H)])
    expect(promoted(s)).toEqual(['old'])
    expect(keepsOf(s, 'young')).toContain('recent-activity')
  })

  it('the tier window is the setting, not a constant', () => {
    const s = snap([asleep('a', 5 * H)])
    expect(planArchiveTier(s, { olderThanMs: 4 * H, paneIds: new Set(['a']) }).promote.map(e => e.paneId)).toEqual(['a'])
    expect(planArchiveTier(s, { olderThanMs: 6 * H, paneIds: new Set(['a']) }).promote).toEqual([])
  })

  it('every hard keep of the sleep policy holds: open handoff, owed obligation, keep-alive, perma agent, recent human input, a pending wake-up', () => {
    const interactions: GcInteraction[] = [{ id: 'i1', at: NOW - 30 * H, updatedAt: NOW - 30 * H, kind: 'delegation', status: 'delivered', source: { paneId: 'lead' }, target: { paneId: 'handoff' } }]
    const assignments: GcAssignment[] = [{ id: 'as1', state: 'active', leadPaneId: 'pm', next: { id: 'o1', ownerPaneId: 'owes', kind: 'review', state: 'open', capability: 'live' } }]
    const s = snap([asleep('handoff', 30 * H), asleep('owes', 30 * H), asleep('kept', 30 * H), asleep('perma', 30 * H), asleep('typed', 30 * H), asleep('loop', 30 * H), asleep('free', 30 * H)], {
      interactions, assignments,
      signals: {
        kept: { keepAlive: { reason: 'watching prod', at: NOW - H, by: 'human' } },
        perma: { perma: { id: 'p', lifecycle: 'always-on', displayName: 'Prod' } },
        typed: { lastTypedAt: NOW - H }, // 516: the hard window is two hours; 516 A: a keystroke, not opening the tab
        loop: { monitor: { active: true, evidence: ['ScheduleWakeup pending'] } },
      },
    })
    expect(promoted(s)).toEqual(['free'])
    expect(keepsOf(s, 'handoff')).toContain('unanswered-handoff')
    expect(keepsOf(s, 'owes')).toContain('open-obligation')
    expect(keepsOf(s, 'kept')).toContain('keep-alive')
    expect(keepsOf(s, 'perma')).toContain('perma-agent')
    expect(keepsOf(s, 'typed')).toContain('recent-human-input')
    expect(keepsOf(s, 'loop')).toContain('monitor-or-loop')
  })

  it('a pane whose evidence was never gathered (no monitor signal) is kept, never archived blind', () => {
    const s = snap([asleep('a', 30 * H)])
    s.signals.set('a', {})
    expect(keepsOf(s, 'a')).toContain('monitor-or-loop')
  })

  // 335 (founder, 5 Oct) replaces 319's blanket lead keep: only the project's MAIN lead stays (pane-archive-tier.335).
  // 674: a lead role counts when the human or lead:true gave it (user-sourced); an automatic label alone no longer does
  // (pane-archive-tier.674.test.ts). The lead groups here have no creator: the human filed them.
  it('335: the leads (a lead group, a lead role, a fleet chief) are recognised and the most recently active is the main lead; 645: none is hidden', () => {
    const s = snap([asleep('g', 30 * H, { group: 'Lead' }), asleep('r', 30 * H), asleep('c', 30 * H), asleep('w', 30 * H),
      asleep('ls', 30 * H, { group: 'Leads' }), asleep('lp', 26 * H, { group: '@leadership' }), asleep('o', 30 * H, { group: 'Orchestrator' })], {
      // r2: the main lead is read from the genuine work clock (`workedAt`), never the archive stamp.
      signals: { r: { role: 'PM lead', identity: { role: 'PM lead', source: 'user' }, workedAt: NOW - 30 * H }, c: { fleetRole: 'chief', workedAt: NOW - 30 * H }, g: { workedAt: NOW - 30 * H }, ls: { workedAt: NOW - 30 * H }, o: { workedAt: NOW - 30 * H }, lp: { workedAt: NOW - 26 * H } },
    })
    // 645 (founder 24 Oct / 17 Nov): leads sleep but are never hidden; only the non-lead goes to the Archived tier.
    expect(promoted(s)).toEqual(['w'])
    expect(keepsOf(s, 'lp')).toEqual(['lead'])
    expect(plan(s).keeping.find(e => e.paneId === 'lp')!.keeps[0].detail).toBe("Kept: this project's most recently active lead")
    for (const id of ['c', 'g', 'ls', 'o', 'r']) expect(keepsOf(s, id), id).toEqual(['lead'])
  })

  it('only asleep panes the host named are considered; a live pane never is', () => {
    const live: GcPane = { ...asleep('live', 30 * H), archived: false, suspended: false }
    const s = snap([live, asleep('named', 30 * H), asleep('unnamed', 30 * H)])
    expect(plan(s, ['live', 'named']).promote.map(e => e.paneId)).toEqual(['named'])
  })
})
