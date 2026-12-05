import { describe, expect, it } from 'vitest'
import { buildUsageReport, type UsageEvent } from './usage-report'
import type { LaneRecord } from '../lanes/schema'

const event = (at: number, paneId = 'worker'): UsageEvent => ({
  at, paneId, projectId: 'project', role: 'worker', accountId: null, model: 'unknown',
  tokens: { freshIn: 10, cacheWrite: 2, cacheRead: 20, out: 3, turns: 1 }, usd: null,
  activeMs: 0, wake: false, context: null, noTool: null,
})
const lane = (id = 'lane'): LaneRecord => ({ id, project: 'project', createdAt: 100, updatedAt: 400,
  state: 'dropped', round: 2, owner: { paneId: 'worker' }, reviewer: { paneId: 'reviewer' },
  lead: { paneId: 'lead' }, events: [{ at: 200, kind: 'delivered', round: 1 }, { at: 300, kind: 'failed', round: 1 }, { at: 400, kind: 'dropped', round: 2 }],
} as LaneRecord)

describe('600 usage report', () => {
  it('windows usage, excludes cache writes from double counting and leaves unknown prices unknown', () => {
    const r = buildUsageReport([event(99), event(150), event(401)], [lane()], 'lane', 100, 500)
    expect(r.rows.find(x => x.key === 'lane')?.tokens.freshIn).toBe(10)
    expect(r.lanes[0].tokens.owner).toBe(33)
    expect(r.lanes[0].usd).toBeNull()
    expect(r.lanes[0].sunkCost).toBe(true)
    expect(r.totals.unpricedTurns).toBe(2)
  })
  it('never charges shared work twice or invents the lead share', () => {
    const r = buildUsageReport([event(150), event(250, 'lead')], [lane(), lane('second')], 'lane', 100, 500)
    expect(r.lanes.every(x => x.tokens.owner === 0)).toBe(true)
    expect(r.rows.find(x => x.key === '(unattributed)')?.tokens.turns).toBe(2)
    expect(r.totals.tokens.turns).toBe(2)
  })
  it('groups by UTC day and counts wake signals independently from token events', () => {
    const e = { ...event(150), wake: true, context: 150_000, noTool: true }
    const r = buildUsageReport([e], [], 'day', 100, 500)
    expect(r.rows[0].key).toBe('1970-01-01')
    expect(r.totals.wakes).toBe(1)
    expect(r.totals.noToolWakes).toBe(1)
    expect(r.totals.largeContextWakes).toBe(1)
  })
  it('shows equal-share lead allocation separately and never allocates owner work twice', () => {
    const r = buildUsageReport([{ ...event(250, 'lead'), usd: 4 }], [lane(), lane('second')], 'lane', 100, 500)
    expect(r.lanes.map(l => l.estimatedLeadShareUsd)).toEqual([2, 2])
    expect(r.lanes.every(l => l.leadShareUsd === null && l.usd === null)).toBe(true)
    const own = { ...lane(), owner: { paneId: 'lead', sessionId: null } }
    const r2 = buildUsageReport([{ ...event(250, 'lead'), usd: 4 }], [own], 'lane', 100, 500)
    expect(r2.lanes[0].usd).toBe(4)
    expect(r2.lanes[0].estimatedLeadShareUsd).toBeNull()
  })

  it('separates repeated numeric rounds by delivery sequence', () => {
    const l = lane()
    l.events = [{ at: 100, kind: 'delivered', round: 4 }, { at: 200, kind: 'passed', round: 4 }, { at: 300, kind: 'delivered', round: 4 }]
    const r = buildUsageReport([event(150, 'reviewer'), event(350, 'reviewer')], [l], 'lane', 0, 500)
    expect(r.lanes[0].rounds.map(x => x.delivery)).toEqual([1, 2])
    expect(r.lanes[0].reviewRounds).toBe(2)
  })

  it('includes the additional reviewer only during a review interval', () => {
    const l = { ...lane(), additionalReviewer: { paneId: 'cross-model', sessionId: null } }
    const r = buildUsageReport([event(150, 'cross-model'), event(250, 'cross-model'), event(350, 'cross-model')], [l], 'role', 100, 500)
    expect(r.lanes[0].tokens.reviewer).toBe(33)
    expect(r.rows.find(x => x.key === 'reviewer')?.tokens.turns).toBe(1)
  })

})
