import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RunCostChip, ProjectMeasuresStrip, money } from './RunCost'
import type { ProjectMeasuresView, RunLedger } from '../../shared/run-cost'

/** F1 on screen: cost per run and per approved result, never a guessed price. */

// The strip's numbers count into place (F1b); these tests read the settled figures, so motion is reduced
// except in the count-up test, which turns it back on.
const reduceMotion = (reduce: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }))
beforeEach(() => reduceMotion(true))
afterEach(() => vi.unstubAllGlobals())

const ledger: RunLedger = {
  version: 1, runId: 'r1', computedAt: 0, entries: [], judge: [], tools: [], notes: [],
  totals: { claudeUsd: 0.28, codexApiEquivalentUsd: 0.56, peopleUsd: null, toolsUsd: 0.25, totalUsd: 1.09, unpricedTurns: 2 },
  measures: { approved: true, attempts: 3, reworkAttempts: 1, reworkShare: 0.17, timeToApprovalMs: 30 * 60_000, waitingForPersonMs: 0, judgeCards: 1 },
}

it('the run chip shows the total, attempts and rework, and says what it excludes', async () => {
  Object.assign(window.workspace, { graph: { ...(window.workspace as any).graph, ledger: vi.fn(async () => ledger) } })
  render(<RunCostChip runId="r1" />)
  expect(await screen.findByText('$1.09')).toBeTruthy()
  expect(screen.getByText(/3 attempts · 1 rework · approved in 30 min/)).toBeTruthy()
  expect(screen.getByText('excludes 2 unpriced turns')).toBeTruthy()
  const chip = screen.getByLabelText(/Run cost \$1\.09/)
  expect(chip.getAttribute('title')).toMatch(/Codex \$0\.56 \(API-equivalent estimate\)/)
  expect(chip.getAttribute('title')).toMatch(/people: rate not set/)
})

it('the measures strip shows cost per approved result in the project currency, against the stated baseline', async () => {
  const m: ProjectMeasuresView = {
    runs: 4, approvedResults: 3, totalUsd: 33, codexApiEquivalentUsd: 9, costPerApprovedResultUsd: 11, medianTimeToApprovalMs: 12 * 60_000,
    reworkRate: 0.25, needsPerson: { runs: 1, of: 4 }, weeks: [{ weekStart: '2026-09-14', runs: 2, needsPersonRuns: 1 }, { weekStart: '2026-09-21', runs: 2, needsPersonRuns: 0 }],
    peopleCostUnknown: false, unpricedTurns: 0, supportRuns: 0, supportUsd: 0, currency: 'EUR', usdPerUnit: 1.1,
    baseline: { label: 'today', costPerResult: 18, minutesPerResult: 42, source: 'demo figures' },
  }
  Object.assign(window.workspace, { graph: { ...(window.workspace as any).graph, measures: vi.fn(async () => m) } })
  render(<ProjectMeasuresStrip root="/p" />)
  expect(await screen.findByText(money(11, 'EUR', 1.1))).toBeTruthy()
  expect(screen.getByText(/today: €18 \(demo figures\)/)).toBeTruthy()
  expect(screen.getByText('12 min')).toBeTruthy()
  expect(screen.getByText('1 of 4')).toBeTruthy()
  expect(screen.getByText('this week 0 of 2')).toBeTruthy()
  expect(screen.getByText(/includes Codex at API-equivalent/)).toBeTruthy()
})

it('a project without an exchange rate shows USD rather than a wrong currency', () => {
  expect(money(10, 'EUR', null)).toBe('$10')
})

it('F1c: the strip shows the needs-a-person baseline and the support runs it costed but did not count', async () => {
  const m: ProjectMeasuresView = {
    runs: 7, approvedResults: 7, totalUsd: 14, codexApiEquivalentUsd: 0, costPerApprovedResultUsd: 2, medianTimeToApprovalMs: 9 * 60_000,
    reworkRate: 0.2, needsPerson: { runs: 1, of: 7 }, weeks: [{ weekStart: '2026-09-21', runs: 7, needsPersonRuns: 1 }],
    peopleCostUnknown: false, unpricedTurns: 0, currency: 'USD', usdPerUnit: 1, supportRuns: 1, supportUsd: 0.9,
    baseline: { label: 'today', costPerResult: 18, needsPerson: { runs: 6, of: 6 }, source: 'demo figures' },
  }
  Object.assign(window.workspace, { graph: { ...(window.workspace as any).graph, measures: vi.fn(async () => m) } })
  render(<ProjectMeasuresStrip root="/p2" />)
  expect(await screen.findByText('1 of 7')).toBeTruthy()
  expect(screen.getByText('today: 6 of 6')).toBeTruthy()
  expect(screen.getByText(/includes 1 support run \(\$0\.90\), not counted as a result/)).toBeTruthy()
})


it('F1b: the per-project strip counts up from 0 on first show and lands on the measured figures', async () => {
  reduceMotion(false)
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
  const m: ProjectMeasuresView = {
    runs: 7, approvedResults: 7, totalUsd: 70, codexApiEquivalentUsd: 0, costPerApprovedResultUsd: 10, medianTimeToApprovalMs: 40 * 60_000,
    reworkRate: 0.5, needsPerson: { runs: 6, of: 7 }, weeks: [], peopleCostUnknown: false, unpricedTurns: 0, supportRuns: 0, supportUsd: 0,
    currency: 'USD', usdPerUnit: 1, baseline: null,
  }
  Object.assign(window.workspace, { graph: { ...(window.workspace as any).graph, measures: vi.fn(async () => m) } })
  render(<ProjectMeasuresStrip root="/count" />)
  await act(async () => {})
  expect(screen.getByText('0 of 7')).toBeTruthy()
  expect(screen.getByText('$0.00')).toBeTruthy()
  expect(screen.getByText('0%')).toBeTruthy()
  await act(async () => { vi.advanceTimersByTime(400) })
  const mid = Number(screen.getByText(/ of 7$/).textContent!.split(' ')[0])
  expect(mid).toBeGreaterThan(0)
  expect(mid).toBeLessThan(6)
  await act(async () => { vi.advanceTimersByTime(1000) })
  expect(screen.getByText('6 of 7')).toBeTruthy()
  expect(screen.getByText('$10')).toBeTruthy()
  expect(screen.getByText('40 min')).toBeTruthy()
  expect(screen.getByText('50%')).toBeTruthy()
})

it('F1b: with reduced motion the strip shows the figures at once', async () => {
  const m: ProjectMeasuresView = {
    runs: 7, approvedResults: 7, totalUsd: 70, codexApiEquivalentUsd: 0, costPerApprovedResultUsd: 10, medianTimeToApprovalMs: 40 * 60_000,
    reworkRate: 0.5, needsPerson: { runs: 6, of: 7 }, weeks: [], peopleCostUnknown: false, unpricedTurns: 0, supportRuns: 0, supportUsd: 0,
    currency: 'USD', usdPerUnit: 1, baseline: null,
  }
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
  Object.assign(window.workspace, { graph: { ...(window.workspace as any).graph, measures: vi.fn(async () => m) } })
  render(<ProjectMeasuresStrip root="/reduced" />)
  await act(async () => {})
  expect(screen.getByText('6 of 7')).toBeTruthy()
  expect(screen.getByText('$10')).toBeTruthy()
})
