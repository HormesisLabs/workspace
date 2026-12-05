/**
 * Project measures from run ledgers (F1; deck slide 8 "What we measure").
 *
 *   cost per approved result = everything spent (failed and stopped runs
 *   included — "including the attempts that didn't work") ÷ approved results
 *
 * plus the median time to approval, the rework rate (attempts beyond each
 * node's first ÷ all attempts), and how many runs needed a person, week by
 * week — the "fewer things need a person each week" trend. Pure.
 *
 * Support runs (F1c: a project's `supportGraphs`, e.g. monitors) are spend
 * without a result of their own: their cost is in the total, so cost per
 * approved result stays "everything spent", but they are not counted as runs,
 * results, rework or runs that needed a person.
 */

import type { RunLedger } from './run-ledger'
import type { ProjectMeasures } from '../../../shared/run-cost'

export type { ProjectMeasures }

function weekStart(ms: number): string {
  const d = new Date(ms)
  const day = (d.getUTCDay() + 6) % 7 // Monday = 0
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10)
}

function median(xs: number[]): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

export function aggregateMeasures(ledgers: RunLedger[], support: RunLedger[] = []): ProjectMeasures {
  const supportUsd = support.reduce((s, l) => s + l.totals.totalUsd, 0)
  const approved = ledgers.filter((l) => l.measures.approved)
  const totalUsd = ledgers.reduce((s, l) => s + l.totals.totalUsd, 0) + supportUsd
  const attempts = ledgers.reduce((s, l) => s + l.measures.attempts, 0)
  const rework = ledgers.reduce((s, l) => s + l.measures.reworkAttempts, 0)
  const weeks = new Map<string, { runs: number; needsPersonRuns: number }>()
  for (const l of ledgers) {
    const w = weekStart(l.computedAt)
    const cur = weeks.get(w) ?? { runs: 0, needsPersonRuns: 0 }
    cur.runs += 1
    if (l.measures.judgeCards > 0) cur.needsPersonRuns += 1
    weeks.set(w, cur)
  }
  return {
    runs: ledgers.length,
    approvedResults: approved.length,
    totalUsd,
    codexApiEquivalentUsd: [...ledgers, ...support].reduce((s, l) => s + l.totals.codexApiEquivalentUsd, 0),
    costPerApprovedResultUsd: approved.length ? totalUsd / approved.length : null,
    medianTimeToApprovalMs: median(approved.map((l) => l.measures.timeToApprovalMs).filter((x): x is number => x !== null)),
    reworkRate: attempts ? rework / attempts : 0,
    needsPerson: { runs: ledgers.filter((l) => l.measures.judgeCards > 0).length, of: ledgers.length },
    weeks: [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([weekStart, v]) => ({ weekStart, ...v })),
    peopleCostUnknown: [...ledgers, ...support].some((l) => l.totals.peopleUsd === null),
    unpricedTurns: [...ledgers, ...support].reduce((n, l) => n + (l.totals.unpricedTurns ?? 0), 0),
    supportRuns: support.length,
    supportUsd,
  }
}
