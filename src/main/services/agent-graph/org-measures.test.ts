import { describe, it, expect } from 'vitest'
import { aggregateOrg, type OrgPart } from './org-measures'
import type { RunLedger } from './run-ledger'
import type { MeasuresBaseline } from '../../../shared/run-cost'

/** F1b: the org's measures are one aggregate over every project's runs, never a sum of per-project figures. */

const MON = Date.parse('2026-09-21T00:00:00.000Z')
let n = 0
function ledger(p: { total: number; approved: boolean; cards?: number; tta?: number; attempts?: number; rework?: number }): RunLedger {
  return {
    version: 1, runId: `r${n++}`, computedAt: MON, entries: [], judge: [], tools: [], notes: [],
    totals: { claudeUsd: p.total, codexApiEquivalentUsd: 0, peopleUsd: 0, toolsUsd: 0, totalUsd: p.total, unpricedTurns: 0 },
    measures: { approved: p.approved, attempts: p.attempts ?? 1, reworkAttempts: p.rework ?? 0, reworkShare: 0, timeToApprovalMs: p.approved ? p.tta ?? 60_000 : null, waitingForPersonMs: 0, judgeCards: p.cards ?? 0 },
  }
}
const part = (name: string, o: Partial<OrgPart> = {}): OrgPart =>
  ({ domainId: name, name, root: `/org/${name}`, ledgers: [], support: [], currency: 'USD', usdPerUnit: 1, baseline: null, ...o })
const today = (b: Omit<MeasuresBaseline, 'label'>): MeasuresBaseline => ({ label: 'today', source: 'demo figures', ...b })

describe('aggregateOrg', () => {
  it('sums every project: all spend over all approved results, a median over every approved run, needs a person over all runs', () => {
    const v = aggregateOrg([
      part('risk', { ledgers: [ledger({ total: 4, approved: true, cards: 1, tta: 1 }), ledger({ total: 2, approved: false, attempts: 2, rework: 1 })] }),
      part('sales', { ledgers: [ledger({ total: 3, approved: true, tta: 2 }), ledger({ total: 3, approved: true, tta: 100 })] }),
    ])
    expect(v.org).toMatchObject({ runs: 4, approvedResults: 3, totalUsd: 12, costPerApprovedResultUsd: 4, needsPerson: { runs: 1, of: 4 }, projects: 2 })
    // median of {1, 2, 100} = 2; the median of the project medians (1, 51) would be 26
    expect(v.org.medianTimeToApprovalMs).toBe(2)
    expect(v.org.reworkRate).toBeCloseTo(1 / 5, 9)
    expect(v.projects.map((p) => [p.name, p.measures.runs, p.measures.costPerApprovedResultUsd])).toEqual([['risk', 2, 6], ['sales', 2, 3]])
  })

  it('F1c per project: a support run is in the org spend but never in Y of "needs a person"', () => {
    const v = aggregateOrg([
      part('risk', { ledgers: [ledger({ total: 2, approved: true, cards: 1 })] }),
      part('oversight', { support: [ledger({ total: 1, approved: true, cards: 1 })] }),
    ])
    expect(v.org).toMatchObject({ runs: 1, needsPerson: { runs: 1, of: 1 }, supportRuns: 1, supportUsd: 1, totalUsd: 3, costPerApprovedResultUsd: 3 })
    // the support-only project is listed (it spent) but has no runs of its own
    expect(v.projects.map((p) => [p.name, p.measures.runs, p.measures.supportRuns])).toEqual([['risk', 1, 0], ['oversight', 0, 1]])
    expect(v.org.projects).toBe(2)
  })

  it('a project with no runs in the window is left out', () => {
    const v = aggregateOrg([part('risk', { ledgers: [ledger({ total: 1, approved: true })] }), part('idle')])
    expect(v.projects.map((p) => p.name)).toEqual(['risk'])
  })

  it('shows the shared project currency, else USD: currencies are never mixed', () => {
    const eur = { currency: 'EUR', usdPerUnit: 1.1 }
    const r = [ledger({ total: 1, approved: true })]
    expect(aggregateOrg([part('a', { ...eur, ledgers: r }), part('b', { ...eur, ledgers: r })]).org).toMatchObject({ currency: 'EUR', usdPerUnit: 1.1 })
    expect(aggregateOrg([part('a', { ...eur, ledgers: r }), part('b', { ledgers: r })]).org).toMatchObject({ currency: 'USD', usdPerUnit: 1 })
    expect(aggregateOrg([part('a', { currency: 'EUR', usdPerUnit: null, ledgers: r })]).org).toMatchObject({ currency: 'USD', usdPerUnit: 1 })
  })
})

describe('the org baseline', () => {
  const r = (k: number) => Array.from({ length: k }, () => ledger({ total: 1, approved: true }))

  it('needs a person: the sum of the projects\' "runs of of"', () => {
    const v = aggregateOrg([
      part('a', { ledgers: r(1), baseline: today({ needsPerson: { runs: 3, of: 3 } }) }),
      part('b', { ledgers: r(1), baseline: today({ needsPerson: { runs: 4, of: 4 } }) }),
    ])
    expect(v.org.baseline).toEqual({ label: 'today', source: 'demo figures', needsPerson: { runs: 7, of: 7 } })
  })

  it('cost and minutes per result: weighted by each project\'s approved results, cost converted through USD', () => {
    const v = aggregateOrg([
      part('a', { ledgers: r(3), currency: 'EUR', usdPerUnit: 2, baseline: today({ costPerResult: 10, minutesPerResult: 40 }) }), // $20 a result
      part('b', { ledgers: r(1), baseline: today({ costPerResult: 40, minutesPerResult: 80 }) }), // $40
    ])
    expect(v.org.currency).toBe('USD')
    expect(v.org.baseline?.costPerResult).toBeCloseTo((3 * 20 + 40) / 4, 9)
    expect(v.org.baseline?.minutesPerResult).toBeCloseTo((3 * 40 + 80) / 4, 9)
  })

  it('is omitted, not guessed, when a project with runs states none or another label', () => {
    const np = today({ needsPerson: { runs: 1, of: 1 } })
    expect(aggregateOrg([part('a', { ledgers: r(1), baseline: np }), part('b', { ledgers: r(1) })]).org.baseline).toBeNull()
    expect(aggregateOrg([part('a', { ledgers: r(1), baseline: np }), part('b', { ledgers: r(1), baseline: { ...np, label: 'last year' } })]).org.baseline).toBeNull()
  })

  it('drops a figure one project does not state, keeps the others', () => {
    const v = aggregateOrg([
      part('a', { ledgers: r(1), baseline: today({ needsPerson: { runs: 1, of: 1 }, costPerResult: 5 }) }),
      part('b', { ledgers: r(1), baseline: today({ needsPerson: { runs: 1, of: 1 } }) }),
    ])
    expect(v.org.baseline).toEqual({ label: 'today', source: 'demo figures', needsPerson: { runs: 2, of: 2 } })
  })

  it('a support-only project needs no baseline', () => {
    const v = aggregateOrg([
      part('a', { ledgers: r(1), baseline: today({ needsPerson: { runs: 1, of: 1 } }) }),
      part('oversight', { support: r(1) }),
    ])
    expect(v.org.baseline?.needsPerson).toEqual({ runs: 1, of: 1 })
  })
})
