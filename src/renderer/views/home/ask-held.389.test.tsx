import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { workRows, type WorkObligation } from '../home-work-model'
import { HomeWorkRail, readWorkRail } from '../HomeWorkRail'
import { laneWorkRows } from './lane-rows'
import { needsYouCount } from './needs-you'
import type { LaneRecord } from '../../../shared/lanes'

/**
 * 389 r2/r3 (review): a human-blocked assignment and an escalated lane whose agent is archived or closed are held by
 * the agent's lead. Main marks the record (obligation ledger `blocker.ask` + resolver, lane `ask`); every founder
 * surface reads that record. r3 (founder ruling): a held ask is not shown to him AT ALL (no row in any group, no
 * count, no action) until its lead re-raises it. The record shapes are the ones main writes
 * (archived-asks.389.test.ts drives the real ledger and lane service into them); the rail is the production one.
 */
const now = 1_760_000_000_000
const lead = [{ paneId: 'lead', sessionId: 'lead-s', title: 'Ada Z.', group: 'Lead' } as any]
const obligation = (blocker: WorkObligation['blocker']): WorkObligation => ({ assignmentId: 'a', obligationId: 'o', state: 'active', owner: { paneId: 'gone' }, nextActor: { paneId: 'gone' },
  label: 'Worker stopped', kind: 'review', attempt: '1', awaited: 'ack', deliveryState: 'blocked', lead: { paneId: 'lead' }, blocker })
const lane = (ask: LaneRecord['ask']): LaneRecord => ({ id: '401/report', state: 'escalated', stateSince: now, title: 'Choose repair direction', round: 3, maxRounds: 3,
  owner: { paneId: 'gone', sessionId: null, name: 'Felix D.' }, reviewer: { paneId: 'rev', sessionId: null }, integrator: null, lead: { paneId: 'lead', sessionId: 'lead-s', name: 'Ada Z.' },
  project: 'p', release: null, base: '/x', baseSha: null, brief: 'b.md', artifacts: { patch: null, sha: null, report: null, review: null }, gate: '', gateResult: null,
  required: [], stalled: 'Review attempts exhausted', events: [], tokens: { owner: 0, reviewer: 0 }, createdAt: 1, updatedAt: 1, ask })
const HELD = { heldBy: { paneId: 'lead', name: 'Ada Z.' } }
const count = (o: WorkObligation[], l: LaneRecord[]) => needsYouCount({ prompts: [], judgeCards: [], obligations: o, inbox: {}, lanes: l, now })
const rows = (o: WorkObligation[], l: LaneRecord[]) => [...workRows({ runs: [], agents: lead, receipts: [], obligations: o, now }).rows, ...laneWorkRows(l, now)]
/** What the founder's Work rail renders (every group open). */
function rail(o: WorkObligation[], l: LaneRecord[]) {
  const view = render(<HomeWorkRail rows={rows(o, l)} now={now} preferences={{ ...readWorkRail(null), collapsed: false, closedGroups: [] }} update={vi.fn()} narrow={false}
    onSelect={vi.fn()} onShow={vi.fn()} canShow={() => true} onHistory={vi.fn()} onMessages={vi.fn()} onActivity={vi.fn()} />)
  return { n: view.container.querySelectorAll('[data-work-row]').length, text: view.container.textContent ?? '' }
}
afterEach(cleanup)

describe('389 r3 · an ask its lead holds is not on any founder surface until it is re-raised', () => {
  const blockedHis = obligation({ reason: 'Worker stopped', resolver: 'human', recovery: 'Reconcile it' })
  const blockedHeld = obligation({ reason: 'Worker stopped', resolver: { paneId: 'lead' }, recovery: 'Reconcile it', ask: HELD })

  it('a human-blocked assignment: one Needs-you row while it is his; held by its lead: no row in any group, not counted, nothing rendered', () => {
    expect(rows([blockedHis], []).map((r) => r.group)).toEqual(['Needs you'])
    expect(count([blockedHis], [])).toBe(1)
    expect(rail([blockedHis], []).n).toBe(1)
    cleanup()
    for (const held of [blockedHeld, obligation({ ...blockedHeld.blocker!, ask: { ...HELD, closed: true } }), { ...blockedHeld, state: 'paused' as const }]) {
      expect(rows([held], []), 'not moved to Waiting: not there').toEqual([])
      expect(count([held], [])).toBe(0)
      const r = rail([held], [])
      expect(r.n).toBe(0)
      expect(r.text).not.toContain('Ada Z.')
      cleanup()
    }
  })

  it('an escalated lane: one Needs-you row while it is his; held by its lead (also once the lead closed it): no row in any group, not counted, nothing rendered', () => {
    expect(rows([], [lane(null)]).map((r) => r.group)).toEqual(['Needs you'])
    expect(count([], [lane(null)])).toBe(1)
    expect(rail([], [lane(null)]).n).toBe(1)
    cleanup()
    for (const ask of [HELD, { ...HELD, closed: true }]) {
      expect(rows([], [lane(ask)])).toEqual([])
      expect(count([], [lane(ask)])).toBe(0)
      const r = rail([], [lane(ask)])
      expect(r.n).toBe(0)
      expect(r.text).not.toContain('Choose repair direction')
      cleanup()
    }
  })

  it('both held at once (the review\'s rendered case): the founder\'s rail has no row at all', () => {
    expect(rail([blockedHeld], [lane(HELD)]).n).toBe(0)
  })

  it('an explicit re-raise shows them to him again, in Needs you, with the lead\'s reason, and counted', () => {
    const back = obligation({ reason: 'Worker stopped', resolver: 'human', recovery: 'Reconcile it', ask: { sentUp: 're-raised by Ada Z.: only you know which reviewer' } })
    const laneBack = lane({ sentUp: 're-raised by Ada Z.: drop it or fund a fourth round' })
    expect(count([back], [laneBack])).toBe(2)
    const all = rows([back], [laneBack])
    expect(all.map((r) => r.group)).toEqual(['Needs you', 'Needs you'])
    expect(all[0].reason).toBe('Worker stopped · re-raised by Ada Z.: only you know which reviewer')
    expect(all[1]).toMatchObject({ state: 'Needs you · round 3', reason: 're-raised by Ada Z.: drop it or fund a fourth round' })
    expect(rail([back], [laneBack]).n).toBe(2)
  })

  it('a lane that is not escalated is untouched by a stale mark', () => {
    const working = { ...lane(HELD), state: 'working' as const }
    expect(laneWorkRows([working], now)[0]).toMatchObject({ group: 'Working', state: 'Working · round 3' })
  })
})
