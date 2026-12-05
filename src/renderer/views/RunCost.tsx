import { useEffect, useState } from 'react'
import type { ProjectMeasuresView, RunLedger } from '../../shared/run-cost'
import { useCountUp } from '../lib/count-up'
import './RunCost.css'

/**
 * F1 — what a run cost and what a project's approved results cost (deck
 * slide 8). Money is shown in the project's currency when `.hormesis/
 * measures.json` gives a rate, else in USD. Codex is labelled as an
 * API-equivalent estimate; unpriced turns are never guessed, and the totals
 * say how many they leave out.
 */

export function money(usd: number, currency = 'USD', usdPerUnit: number | null = 1): string {
  const amount = usdPerUnit ? usd / usdPerUnit : usd
  const code = usdPerUnit ? currency : 'USD'
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: code, maximumFractionDigits: amount < 10 ? 2 : 0 }).format(amount)
  } catch {
    return `${code} ${amount.toFixed(2)}`
  }
}

export function duration(ms: number): string {
  const m = Math.round(ms / 60_000)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

const unpricedText = (n: number) => `excludes ${n} unpriced turn${n === 1 ? '' : 's'}`

/** The selected run's cost, with its breakdown on hover. Re-reads when the run changes state. */
export function RunCostChip({ runId, refreshKey }: { runId: string; refreshKey?: string }) {
  const [ledger, setLedger] = useState<RunLedger | null>(null)
  useEffect(() => {
    let live = true
    void window.workspace.graph.ledger?.({ runId }).then((l) => { if (live) setLedger(l) }).catch(() => { if (live) setLedger(null) })
    return () => { live = false }
  }, [runId, refreshKey])
  if (!ledger) return null
  const t = ledger.totals, m = ledger.measures
  const breakdown = [
    `Claude ${money(t.claudeUsd)}`,
    `Codex ${money(t.codexApiEquivalentUsd)} (API-equivalent estimate)`,
    t.peopleUsd === null ? 'people: rate not set' : `people ${money(t.peopleUsd)}`,
    `tools ${money(t.toolsUsd)}`,
    `rework ${Math.round(m.reworkShare * 100)}% of AI cost`,
    ...(t.unpricedTurns ? [unpricedText(t.unpricedTurns)] : []),
  ].join(' · ')
  return (
    <span className="run-cost-chip" title={breakdown} aria-label={`Run cost ${money(t.totalUsd)}. ${breakdown}`}>
      <span className="run-cost-total">{money(t.totalUsd)}</span>
      <span className="run-cost-meta">
        {m.attempts} attempt{m.attempts === 1 ? '' : 's'}{m.reworkAttempts ? ` · ${m.reworkAttempts} rework` : ''}
        {m.timeToApprovalMs !== null ? ` · approved in ${duration(m.timeToApprovalMs)}` : ''}
      </span>
      {t.unpricedTurns > 0 && <span className="run-cost-unpriced">{unpricedText(t.unpricedTurns)}</span>}
    </span>
  )
}

/** Cost per approved result and friends for a project, with the baseline when the project states one. */
export function ProjectMeasuresStrip({ root, days = 28 }: { root: string; days?: number }) {
  const [m, setM] = useState<ProjectMeasuresView | null>(null)
  useEffect(() => {
    let live = true
    void window.workspace.graph.measures?.({ root, days }).then((v) => { if (live) setM(v) }).catch(() => { if (live) setM(null) })
    return () => { live = false }
  }, [root, days])
  if (!m || m.runs === 0) return null
  return <MeasuresCells m={m} days={days} label="Measures" />
}

/**
 * F1's four measures over a `ProjectMeasuresView` (one project's, or the org's):
 * each number counts into place on first show and moves when it changes (F1b).
 */
export function MeasuresCells({ m, days, label, scope }: { m: ProjectMeasuresView; days: number; label: string; scope?: string }) {
  const cost = useCountUp(m.costPerApprovedResultUsd)
  const tta = useCountUp(m.medianTimeToApprovalMs)
  const rework = useCountUp(m.reworkRate)
  const needs = useCountUp(m.needsPerson.runs)
  const fmt = (usd: number) => money(usd, m.currency, m.usdPerUnit)
  const b = m.baseline
  const lastWeek = m.weeks[m.weeks.length - 1]
  return (
    <section className="measures-strip" aria-label={label}>
      <div className="measures-cell">
        <span className="measures-label">Cost per approved result</span>
        <span className="measures-value">{cost === null ? '—' : fmt(cost)}</span>
        {b?.costPerResult !== undefined && <span className="measures-baseline">{b.label}: {money(b.costPerResult, m.currency, 1)}{b.source ? ` (${b.source})` : ''}</span>}
      </div>
      <div className="measures-cell">
        <span className="measures-label">Time to approval</span>
        <span className="measures-value">{tta === null ? '—' : duration(tta)}</span>
        {b?.minutesPerResult !== undefined && <span className="measures-baseline">{b.label}: {Math.round(b.minutesPerResult)} min</span>}
      </div>
      <div className="measures-cell">
        <span className="measures-label">Rework</span>
        <span className="measures-value">{Math.round((rework ?? 0) * 100)}%</span>
      </div>
      <div className="measures-cell">
        <span className="measures-label">Needed a person</span>
        <span className="measures-value">{Math.round(needs ?? 0)} of {m.needsPerson.of}</span>
        {b?.needsPerson && <span className="measures-baseline">{b.label}: {b.needsPerson.runs} of {b.needsPerson.of}</span>}
        {lastWeek && m.weeks.length > 1 && <span className="measures-baseline">this week {lastWeek.needsPersonRuns} of {lastWeek.runs}</span>}
      </div>
      <p className="measures-notes">
        {scope ? `${scope} · ` : ''}{m.approvedResults} approved of {m.runs} runs, last {days} days · all attempts counted
        {m.codexApiEquivalentUsd > 0 ? ` · includes Codex at API-equivalent (${fmt(m.codexApiEquivalentUsd)})` : ''}
        {m.peopleCostUnknown ? ' · people cost not counted (no rate set)' : ''}
        {m.unpricedTurns > 0 ? ` · ${unpricedText(m.unpricedTurns)}` : ''}
        {m.supportRuns > 0 ? ` · includes ${m.supportRuns} support run${m.supportRuns === 1 ? '' : 's'} (${fmt(m.supportUsd)}), not counted as a result` : ''}
      </p>
    </section>
  )
}
