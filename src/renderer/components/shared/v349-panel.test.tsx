// 349 verifier (Claude): the Accounts panel on failure and staleness, with a chip that still carries an old reading.
import { render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AccountPanel } from './AccountChips'
import type { AccountCapacity, AccountChip } from '../../../shared/accounts'

const now = 1_800_000_000_000, H = 3600_000
afterEach(() => vi.useRealTimers())
const chip: AccountChip = { id: 'a', label: 'Idle', isDefault: true, identity: 'verified', fpShort: 'safe', sameAs: null, workers: { live: 0, working: 0 },
  quota: { observedAt: now - 3 * H, stale: true, binding: null, windows: [{ kind: 'seven_day', usedPercent: 98, leftPercent: 2, resetsAt: now / 1000 + 86400, expired: false }] } } as AccountChip
const cap = (gauge: Partial<NonNullable<AccountCapacity['gauge']>>, over: Partial<AccountCapacity> = {}) => ({ weekLeftPercent: null, fiveHourLeftPercent: null, wallAt: null,
  burn: { pctPerHour60: null }, budget: { tokens: null },
  gauge: { observedAt: now - 3 * H, stale: true, weekResetsAt: now + 86400_000, fiveHourResetsAt: null, weekResetSince: null, fiveHourResetSince: null, attemptedAt: now - 60_000, error: null, ...gauge }, ...over } as AccountCapacity)

it('v349: a failed refresh keeps the last reading and labels its age', () => {
  vi.useFakeTimers(); vi.setSystemTime(now)
  render(<AccountPanel chip={chip} others={[]} capacity={cap({ error: 'Could not read usage' }, { weekLeftPercent: 2 })} onChanged={() => {}} />)
  expect(screen.getByRole('meter', { name: 'Week: 2% left' })).toBeTruthy()
  expect(screen.getByText(/2 % left/)).toBeTruthy()
  expect(screen.queryByText(/0 % left/)).toBeNull()
  expect(screen.getByText(/as of 3 h 0 m ago · out of date · couldn’t refresh/)).toBeTruthy()
})

it('v349: a stale reading says "as of … · out of date" next to its number', () => {
  vi.useFakeTimers(); vi.setSystemTime(now)
  render(<AccountPanel chip={chip} others={[]} capacity={cap({}, { weekLeftPercent: 2 })} onChanged={() => {}} />)
  expect(screen.getByText(/as of 3 h 0 m ago · out of date/)).toBeTruthy()
})
