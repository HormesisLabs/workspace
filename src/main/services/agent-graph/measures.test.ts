import { describe, it, expect } from 'vitest'
import { aggregateMeasures } from './measures'
import type { RunLedger } from './run-ledger'

const DAY = 86_400_000
const MON = Date.parse('2026-09-21T00:00:00.000Z') // a Monday

function ledger(p: { at: number; total: number; approved: boolean; cards?: number; attempts?: number; rework?: number; tta?: number | null; codex?: number; people?: number | null; unpriced?: number }): RunLedger {
  return {
    version: 1, runId: `r${p.at}`, computedAt: p.at, entries: [], judge: [], tools: [], notes: [],
    totals: { claudeUsd: p.total - (p.codex ?? 0), codexApiEquivalentUsd: p.codex ?? 0, peopleUsd: p.people === undefined ? 0 : p.people, toolsUsd: 0, totalUsd: p.total, unpricedTurns: p.unpriced ?? 0 },
    measures: { approved: p.approved, attempts: p.attempts ?? 2, reworkAttempts: p.rework ?? 0, reworkShare: 0, timeToApprovalMs: p.tta ?? (p.approved ? 10 * 60_000 : null), waitingForPersonMs: 0, judgeCards: p.cards ?? 0 },
  }
}

describe('aggregateMeasures', () => {
  it('cost per approved result divides ALL spend (failed runs included) by approved results', () => {
    const m = aggregateMeasures([
      ledger({ at: MON, total: 3, approved: true }),
      ledger({ at: MON + 1, total: 1, approved: false }), // a failed run still costs
      ledger({ at: MON + 2, total: 2, approved: true }),
    ])
    expect(m.runs).toBe(3)
    expect(m.approvedResults).toBe(2)
    expect(m.totalUsd).toBe(6)
    expect(m.costPerApprovedResultUsd).toBe(3)
  })

  it('no approved result: cost per result is unknown, not infinite or zero', () => {
    expect(aggregateMeasures([ledger({ at: MON, total: 1, approved: false })]).costPerApprovedResultUsd).toBeNull()
    expect(aggregateMeasures([]).costPerApprovedResultUsd).toBeNull()
  })

  it('median time to approval over approved runs; rework rate over all attempts', () => {
    const m = aggregateMeasures([
      ledger({ at: MON, total: 1, approved: true, tta: 5, attempts: 2, rework: 1 }),
      ledger({ at: MON, total: 1, approved: true, tta: 9, attempts: 3, rework: 0 }),
      ledger({ at: MON, total: 1, approved: true, tta: 100, attempts: 5, rework: 1 }),
      ledger({ at: MON, total: 1, approved: false, attempts: 2, rework: 2 }),
    ])
    expect(m.medianTimeToApprovalMs).toBe(9)
    expect(m.reworkRate).toBeCloseTo(4 / 12, 9)
  })

  it('needs a person: runs with a judge card, and the week-by-week trend (fewer things need a person)', () => {
    const m = aggregateMeasures([
      ledger({ at: MON, total: 1, approved: true, cards: 1 }),
      ledger({ at: MON + DAY, total: 1, approved: true, cards: 0 }),
      ledger({ at: MON + 7 * DAY, total: 1, approved: true, cards: 0 }),
      ledger({ at: MON + 8 * DAY, total: 1, approved: true, cards: 0 }),
    ])
    expect(m.needsPerson).toEqual({ runs: 1, of: 4 })
    expect(m.weeks).toEqual([
      { weekStart: '2026-09-21', runs: 2, needsPersonRuns: 1 },
      { weekStart: '2026-09-28', runs: 2, needsPersonRuns: 0 },
    ])
  })

  it('says how many turns the totals leave out for want of a price', () => {
    expect(aggregateMeasures([ledger({ at: MON, total: 1, approved: true, unpriced: 3 }), ledger({ at: MON, total: 1, approved: true })]).unpricedTurns).toBe(3)
  })

  it('keeps Codex API-equivalent spend visible and flags unknown people cost', () => {
    const m = aggregateMeasures([ledger({ at: MON, total: 5, codex: 2, approved: true, people: null })])
    expect(m.codexApiEquivalentUsd).toBe(2)
    expect(m.peopleCostUnknown).toBe(true)
  })

  it('F1c: support runs (monitors) add their spend to the total but are not runs, results, rework or needs-a-person', () => {
    const m = aggregateMeasures(
      [ledger({ at: MON, total: 3, approved: true, cards: 1, attempts: 2, rework: 1 }), ledger({ at: MON + 1, total: 2, approved: true, attempts: 2 })],
      [ledger({ at: MON + 2, total: 1, approved: true, cards: 1, attempts: 4, rework: 3, codex: 0.5 })],
    )
    expect(m.runs).toBe(2)
    expect(m.approvedResults).toBe(2)
    expect(m.totalUsd).toBe(6)
    expect(m.costPerApprovedResultUsd).toBe(3)
    expect(m.codexApiEquivalentUsd).toBe(0.5)
    expect(m.reworkRate).toBe(0.25)
    expect(m.needsPerson).toEqual({ runs: 1, of: 2 })
    expect(m.weeks).toEqual([{ weekStart: '2026-09-21', runs: 2, needsPersonRuns: 1 }])
    expect(m.supportRuns).toBe(1)
    expect(m.supportUsd).toBe(1)
  })

  it('F1c: no support runs is the old behaviour, with supportRuns 0', () => {
    const m = aggregateMeasures([ledger({ at: MON, total: 2, approved: true })])
    expect(m).toMatchObject({ runs: 1, totalUsd: 2, supportRuns: 0, supportUsd: 0 })
  })
})
