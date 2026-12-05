import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AccountPanel } from './AccountChips'
import type { AccountCapacity, AccountChip } from '../../../shared/accounts'

afterEach(() => vi.useRealTimers())
it('349: an already open idle account panel crosses both reset and stale boundaries without an agent update', async () => {
  vi.useFakeTimers()
  const now = 1_800_000_000_000
  vi.setSystemTime(now)
  const chip: AccountChip = { id: 'a', label: 'Idle', isDefault: true, identity: 'verified', fpShort: 'safe', sameAs: null, quota: null, workers: { live: 0, working: 0 } }
  const capacity = { weekLeftPercent: 2, fiveHourLeftPercent: 30, wallAt: null,
    burn: { pctPerHour60: null }, budget: { tokens: null },
    gauge: { observedAt: now - 3600_000 + 1000, stale: false, weekResetsAt: now + 1000, fiveHourResetsAt: now + 1000,
      weekResetSince: null, fiveHourResetSince: null, attemptedAt: null, error: null },
  } as AccountCapacity
  render(<AccountPanel chip={chip} others={[]} capacity={capacity} onChanged={() => {}} />)
  expect(screen.getByRole('meter', { name: 'Week: 2% left' })).toBeTruthy()
  expect(screen.queryByText(/stale/)).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(1001) })
  expect(screen.getByRole('meter', { name: 'Week: 100% left' })).toBeTruthy()
  expect(screen.getByRole('meter', { name: '5-hour: 100% left' })).toBeTruthy()
  expect(screen.getByText(/as of 1 h 0 m ago · out of date/)).toBeTruthy()
  expect(screen.getAllByText(/reset since/)).toHaveLength(2)
})
