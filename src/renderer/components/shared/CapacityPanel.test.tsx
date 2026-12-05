import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { budgetText, CapacityPanel, eta } from './CapacityPanel'
import { capacityGaugeLine } from '../../stores/capacityStore'
import type { AccountCapacity, CapacitySnapshot } from '../../../shared/accounts'

/** The Capacity panel (R5a): per account the estimate with its band and confidence, burn, wall, tokens left, and the brief line. */
const H = 3600_000
const now = 1_800_000_000_000
const acct = (over: Partial<AccountCapacity> = {}): AccountCapacity => ({
  id: 'acct_max2', label: 'Claude MAX2', fpShort: 'ldc3', profileIds: ['acct_max2', 'acct_default_claude'], weekLeftPercent: 57, fiveHourLeftPercent: 80, samples: 231,
  budget: { tokens: 982_700_000, low: 850_500_000, high: 1_200_000_000, intervals: 36, r2: 0.64, confidence: 'high' },
  burn: { pctPerHour15: 4.1, pctPerHour60: 4.3, tokensPerMinute15: 600_000, tokensPerMinute60: 662_000 },
  wallAt: now + 13 * H + 15 * 60_000, fiveHourFillsAt: null, tokensLeft: 560_000_000,
  budget5h: { tokens: 61_000_000, low: 52_000_000, high: 74_000_000, intervals: 30, confidence: 'high' },
  checks: [{ window: 'fiveHour', resetAt: now - 3 * H, at: now - 10 * 60_000, tokens: 14_000_000, predictedPercent: 23.4, actualPercent: 26, error: -2.6 }],
  text: '~982.7M weighted tokens per week (850.5M–1.2B) · high confidence · burn 4.3 %/h · wall in 13 h 15 m', ...over,
})

describe('CapacityPanel', () => {
  it('349: labels old gauges and reset inferences with their actual age', () => {
    const snap: CapacitySnapshot = { at: now, accounts: [acct({ weekLeftPercent: 100, fiveHourLeftPercent: 30,
      gauge: { observedAt: now - 2 * H, stale: true, weekResetsAt: now - H, fiveHourResetsAt: now + H,
        weekResetSince: now - H, fiveHourResetSince: null, attemptedAt: null, error: null } })],
      line: 'capacity: reset since 1 h ago', pressure: { level: 'unknown', soonestWallAt: null, reason: 'stale' } }
    render(<CapacityPanel snapshot={snap} now={now} />)
    const row = screen.getByTestId('capacity-acct_max2')
    expect(row).toHaveTextContent('100 %')
    expect(row).toHaveTextContent('as of 2 h 0 m ago · out of date')
    expect(row).toHaveTextContent('week reset since 1 h 0 m ago')
  })
  it('one row per account: week left, the budget with its band and confidence, burn, wall, tokens left; the brief line at the bottom', () => {
    const snap: CapacitySnapshot = { at: now, accounts: [acct(), acct({ id: 'acct_team', label: 'Hormesis Team', fpShort: 'k2p8', profileIds: ['acct_team'], weekLeftPercent: 88, budget: { tokens: null, low: null, high: null, intervals: 2, r2: null, confidence: 'none' }, budget5h: { tokens: null, low: null, high: null, intervals: 3, confidence: 'none' }, checks: [], burn: { pctPerHour15: null, pctPerHour60: 0.4, tokensPerMinute15: null, tokensPerMinute60: 40_000 }, wallAt: null, tokensLeft: null, text: '' })], line: 'capacity: 72 % of the week left across 2 accounts, ~13 h 15 m until the first wall at current burn', pressure: { level: 'tight', soonestWallAt: now + 13 * H, reason: 'an account hits its wall in 13 h 15 m' } }
    render(<CapacityPanel snapshot={snap} now={now} />)
    const row = screen.getByTestId('capacity-acct_max2')
    expect(row).toHaveTextContent('Claude MAX2 · 2 directories')
    expect(row).toHaveTextContent('57 %'); expect(row).toHaveTextContent('5 h: 80 %')
    expect(row).toHaveTextContent('~982.7M (850.5M–1.2B) · high confidence · fit 64 %')
    expect(row).toHaveTextContent('4.3 %/h'); expect(row).toHaveTextContent('662k tok/min')
    expect(row).toHaveTextContent('13 h 15 m'); expect(row).toHaveTextContent('~560.0M')
    expect(screen.getByTestId('capacity5h-acct_max2')).toHaveTextContent('~61.0M (52.0M–74.0M)')
    expect(screen.getByTestId('capacity-check-acct_max2')).toHaveTextContent(/5-hour reset .*: predicted 23 %, gauge 26 % \(-3 pt\)/)
    expect(screen.getByTestId('capacity5h-acct_team')).toHaveTextContent('3 intervals')
    expect(screen.getByTestId('capacity-check-acct_team')).toHaveTextContent('—')
    const team = screen.getByTestId('capacity-acct_team')
    expect(team).toHaveTextContent('not enough samples yet (2 of 6 intervals)')
    expect(team).toHaveTextContent('resets first')
    expect(screen.getByTestId('capacity-line')).toHaveTextContent('capacity: 72 % of the week left across 2 accounts')
  })
  it('551: two profiles on one login say so by name', () => {
    const snap: CapacitySnapshot = { at: now, accounts: [acct({ sameLoginAs: ['fixture-inbox'] })], line: '', pressure: { level: 'ok', soonestWallAt: null, reason: '' } }
    render(<CapacityPanel snapshot={snap} now={now} />)
    expect(screen.getByTestId('capacity-acct_max2')).toHaveTextContent('Claude MAX2 · same login as fixture-inbox')
  })
  it('496: Codex row reports its gauge, credits and hourly burn without predicting credit exhaustion', () => {
    const codex = acct({ id: 'codex', provider: 'codex', label: 'Codex', profileIds: [], weekLeftPercent: 24,
      credits: { hasCredits: true, unlimited: false, balance: 4.25 },
      budget: { tokens: null, low: null, high: null, intervals: 0, r2: null, confidence: 'none' },
      burn: { pctPerHour15: null, pctPerHour60: 12, tokensPerMinute15: null, tokensPerMinute60: null }, wallAt: now + 2 * H,
      gauge: { observedAt: now, stale: false, weekResetsAt: now + 24 * H, fiveHourResetsAt: now + 4 * H, weekResetSince: null, fiveHourResetSince: null, attemptedAt: now, error: null },
    })
    render(<CapacityPanel snapshot={{ at: now, accounts: [codex], line: '', pressure: { level: 'tight', soonestWallAt: codex.wallAt, reason: '' } }} now={now} />)
    const row = screen.getByTestId('capacity-codex')
    expect(row).toHaveTextContent('24 %')
    expect(row).toHaveTextContent('12.0 %/h')
    expect(row).toHaveTextContent('last hour')
    expect(row).toHaveTextContent('credits available')
    expect(row).toHaveTextContent('Credits: 4.25')
    expect(row).toHaveTextContent('Week resets')
    expect(row).not.toHaveTextContent('not enough samples')
  })
  it('helpers: budget text, eta, the gauge line', () => {
    expect(budgetText(acct({ budget: { tokens: 500_000, low: 400_000, high: null, intervals: 8, r2: 0.3, confidence: 'low' } }))).toBe('~500k (≥ 400k) · low confidence · fit 30 %')
    expect(eta(now + 2 * H + 10 * 60_000, now)).toMatch(/^2 h 10 m · /)
    expect(eta(null, now)).toBe('—')
    expect(capacityGaugeLine(acct(), now)).toBe('burn 4.3 %/h · wall in 13 h · budget ~983M (high)')
    expect(capacityGaugeLine(acct({ wallAt: null, budget: { tokens: 1_400_000_000, low: null, high: null, intervals: 30, r2: 0.7, confidence: 'high' } }), now)).toBe('burn 4.3 %/h · resets before the wall · budget ~1.4B (high)')
    expect(capacityGaugeLine(null, now)).toBeNull()
  })
})

it('552: zero allowance with credits is usable in Capacity', () => {
  const codex = acct({ id: 'codex', provider: 'codex', label: 'Codex', profileIds: [], weekLeftPercent: 0,
    credits: { hasCredits: true, unlimited: false, balance: 48999 },
    gauge: { observedAt: now, stale: false, weekResetsAt: now + H, fiveHourResetsAt: now + H, weekResetSince: null, fiveHourResetSince: null, attemptedAt: now, error: null } })
  render(<CapacityPanel snapshot={{ at: now, accounts: [codex], line: '', pressure: { level: 'ok', soonestWallAt: null, reason: '' } }} now={now} />)
  expect(screen.getByTestId('capacity-codex')).toHaveTextContent('Credits: 48,999')
  expect(screen.getByTestId('capacity-codex')).toHaveTextContent('running on credits')
})
