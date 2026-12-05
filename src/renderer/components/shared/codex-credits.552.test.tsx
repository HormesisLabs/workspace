import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { codexChipView } from './codex-usage-model'
import { creditsText, capacityHasCredits } from '../../../shared/codex-credits'
import type { AccountCapacity } from '../../../shared/accounts'
import { CodexUsageChips } from './CodexUsageChip'
import { HealthPanel } from './HealthPill'
import type { CodexUsageHome } from '../../../shared/codex-usage'
const now = Date.now()
const account = { id: 'codex', provider: 'codex', label: 'Codex', weekLeftPercent: 0, fiveHourLeftPercent: 80, credits: { hasCredits: true, unlimited: false, balance: 48999 }, gauge: { observedAt: now, stale: false, weekResetsAt: now + 3600000, fiveHourResetsAt: now + 3600000, weekResetSince: null, fiveHourResetSince: null, attemptedAt: now, error: null } }
vi.mock('../../stores/capacityStore', () => ({ useCapacitySnapshot: () => ({ accounts: [account] }) }))
const home = (stale = false, credits = account.credits): CodexUsageHome => ({ label: 'codex', dir: '~/.codex', reading: { ok: true, source: 'codex-rollout-undocumented', observedAt: now, stale, planType: 'pro', limitId: 'codex', credits, windows: [{ windowMinutes: 10080, usedPercent: 100, resetsAt: now / 1000 + 3600, expired: false }] } })
it('credit-backed exhausted allowance remains visible and usable; stale or empty credit readings do not', () => {
  const view = codexChipView(home(), now)
  expect(view.leftPercent).toBe(0)
  expect(view.level).toBe('normal')
  expect(view.title).toContain('Credits: 48,999')
  expect(view.text).toContain('running on credits')
  expect(codexChipView(home(true), now).text).not.toContain('running on credits')
  expect(codexChipView(home(false, { hasCredits: false, unlimited: false, balance: 0 }), now).level).toBe('tight')
})
it('Health shows the allowance beside credit balance and usable state', () => {
  render(<HealthPanel anchor={null} onClose={() => {}} />)
  expect(screen.getByRole('dialog', { name: 'Workspace health' })).toHaveTextContent('Codex · week 0 % left · Credits: 48,999 · running on credits')
})

it('credits use source flags and source freshness, without inventing money or expiry', () => {
  expect(creditsText({ hasCredits: true, unlimited: true, balance: null })).toBe('Credits: unlimited')
  expect(creditsText({ hasCredits: true, unlimited: false, balance: null })).toBe('Credits available')
  expect(creditsText(undefined)).toBeNull()
  const a = account as AccountCapacity
  expect(capacityHasCredits(a, now)).toBe(true)
  expect(capacityHasCredits(a, now + 11 * 60_000)).toBe(false)
  expect(capacityHasCredits(a, now - 1)).toBe(false)
  expect(capacityHasCredits({ ...a, provider: 'claude' }, now)).toBe(false)
  const unlimited = codexChipView(home(false, { hasCredits: false, unlimited: true, balance: 0 }), now)
  expect(unlimited.level).toBe('normal')
})

it('the account popover shows credits alongside the zero-allowance gauges', async () => {
  window.workspace = { codexUsage: async () => ({ homes: [home()] }) } as unknown as typeof window.workspace
  render(<CodexUsageChips rows={[]} />)
  fireEvent.click(await screen.findByRole('button', { name: /Credits: 48,999/ }))
  const panel = screen.getByRole('dialog', { name: 'codex usage' })
  expect(panel).toHaveTextContent('Credits: 48,999')
  expect(panel).toHaveTextContent('running on credits')
  expect(panel).toHaveTextContent('0% left')
})

// Opus review probe: a KNOWN balance of 0 is no credits left, whatever has_credits says (the field is undocumented).
it('opus: has_credits true with a known 0 balance is not "running on credits"', () => {
  const zero = { hasCredits: true, unlimited: false, balance: 0 }
  expect(capacityHasCredits({ ...(account as AccountCapacity), credits: zero }, now)).toBe(false)
  const view = codexChipView(home(false, zero), now)
  expect(view.text).not.toContain('running on credits')
  expect(view.level).toBe('tight')
  expect(view.title).toContain('Credits: 0')
})
