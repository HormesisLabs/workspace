import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AccountChips, claudeFoldAccount } from './AccountChips'
import { AccountsFold } from './AccountsFold'
import { publishFoldAccounts, resetFoldAccounts } from './accounts-fold'
import { CapacityPanel } from './CapacityPanel'
import { chipFableText, chipTooltip } from './statusbar-v2-model'
import { fableShare, type FableShare } from '../../../shared/fable-share'
import type { AccountCapacity, AccountChip, CapacitySnapshot } from '../../../shared/accounts'

const NOW = Date.now()
const H = 3600_000
const provider = (usedPercent: number) => fableShare({ reading: { at: NOW - 60_000, usedPercent, resetsAt: NOW + 30 * H }, estimateTokens: null, budgetTokens: null, now: NOW })
const estimate = (percent: number) => fableShare({ reading: null, estimateTokens: percent * 10, budgetTokens: 1000, now: NOW })
const week = { kind: 'seven_day' as const, usedPercent: 20, leftPercent: 80, resetsAt: Math.floor(NOW / 1000) + 3600, expired: false }
const chip = (fable: FableShare | null | undefined): AccountChip => ({ id: 'a', label: 'Max', email: 'moss@example.com', isDefault: false, identity: 'verified', fpShort: 'abcd', sameAs: null, workers: { live: 0, working: 0 },
  quota: { observedAt: NOW, stale: false, windows: [week], binding: week }, capacity: { pctPerHour: null, wallAt: null, budgetTokens: null, confidence: 'none', text: '', fable } })
async function show(fable: FableShare | null | undefined) {
  ;(window as unknown as { workspace: unknown }).workspace = { accounts: { chips: vi.fn(async () => ({ planUsageEnabled: true, chips: [chip(fable)] })) } }
  render(<AccountChips rows={[]} />)
  return screen.findByRole('button', { name: /^moss@example.com/ })
}
afterEach(() => { delete (window as unknown as { workspace?: unknown }).workspace })

describe('576 the Fable share on the account chip', () => {
  it('reads like the week beside it', () => {
    expect(chipFableText(chip(provider(24)))).toBe('Fable 76% left')
    expect(chipFableText(chip(estimate(12)))).toBe('Fable ~76% left')
    expect(chipFableText(chip(null))).toBeNull()
    expect(chipFableText(chip(undefined))).toBeNull()
  })

  it('shows on the chip with its level', async () => {
    const button = await show(provider(84))
    const mark = button.querySelector('.account-chip-fable')
    expect(mark).toHaveTextContent('Fable 16% left')
    expect(mark).toHaveAttribute('data-level', 'amber')
    expect(mark?.getAttribute('title')).toContain('16 % of the Fable limit left (84 % used)')
  })

  it('draws nothing with no share: unknown is not 0 %', async () => {
    const button = await show(fableShare({ reading: null, estimateTokens: null, budgetTokens: null, now: NOW }))
    expect(button.querySelector('.account-chip-fable')).toBeNull()
  })

  it('says an estimate is one, in the hover and in the panel', async () => {
    expect(chipTooltip(chip(provider(99.9)), NOW)).toContain('Fable 0.1 % left')
    expect(chipTooltip(chip(estimate(12)), NOW)).toContain('Fable ~76 % left (estimate, low confidence)')
    fireEvent.click(await show(estimate(12)))
    await waitFor(() => expect(screen.getByTestId('account-fable-gauge')).toHaveTextContent('~76 % left · estimate, low confidence'))
    expect(screen.getByTestId('account-fable-gauge').getAttribute('title')).toMatch(/not Anthropic/i)
  })

  it('the panel bar shows what is left, empty at the 50 % line, and turns with the level', async () => {
    fireEvent.click(await show(provider(100)))
    const gauge = await screen.findByTestId('account-fable-gauge')
    expect(gauge).toHaveAttribute('data-capacity', 'tight')
    expect(gauge).toHaveTextContent('0 % left')
    expect((gauge.querySelector('.account-gauge-fill') as HTMLElement).style.width).toBe('0%')
    expect(screen.getByRole('meter', { name: 'Fable: 0% left' })).toHaveAttribute('aria-valuemax', '100')
  })

  it('only an ordinary share gives way on a tight bar; amber and red stay', () => {
    const css = readFileSync(join(process.cwd(), 'src/renderer/components/shared/AccountChips.css'), 'utf8')
    expect(css).toMatch(/\.account-chip-fable\[data-level="normal"\] \{ display: none; \}/)
    expect(css).not.toMatch(/\.account-chip-fable(\[data-level="(amber|red)"\])? \{ display: none; \}/)
  })
})

describe('700 Fable shows what is left, like Week', () => {
  it('left is 100 minus the provider limit used, and (cap - share) / cap for an estimate', () => {
    expect(chipFableText(chip(provider(12)))).toBe('Fable 88% left')
    expect(chipFableText(chip(provider(100)))).toBe('Fable 0% left')
    expect(chipFableText(chip(provider(0)))).toBe('Fable 100% left')
    expect(chipFableText(chip(provider(97)))).toBe('Fable 3% left')
    expect(chipFableText(chip(provider(99.5)))).toBe('Fable 0.5% left')
    expect(chipFableText(chip(provider(99.9)))).toBe('Fable 0.1% left')
  })
  it('the bar fills with what is left and reads like the Week meter', async () => {
    fireEvent.click(await show(provider(12)))
    const gauge = await screen.findByTestId('account-fable-gauge')
    expect((gauge.querySelector('.account-gauge-fill') as HTMLElement).style.width).toBe('88%')
    expect(screen.getByRole('meter', { name: 'Fable: 88% left' })).toHaveAttribute('aria-valuenow', '88')
    expect(gauge).toHaveTextContent('88 % left')
    expect(gauge).not.toHaveTextContent(/of 50/)
  })
  it('marks an estimate in the label and keeps the dash for stale-less unknown', async () => {
    fireEvent.click(await show(estimate(12)))
    expect(await screen.findByRole('meter', { name: 'Fable: ~76% left (estimate)' })).toBeInTheDocument()
  })
})

describe('576 the Fable share when the bar folds the chips', () => {
  afterEach(() => resetFoldAccounts())

  it('rides on the folded account with its level, and is absent with no share', () => {
    expect(claudeFoldAccount(chip(provider(84)), [], [])).toMatchObject({ fable: 'Fable 16% left', fableLevel: 'amber' })
    expect(claudeFoldAccount(chip(null), [], [])).not.toHaveProperty('fable')
  })

  it('shows in the popover row', async () => {
    render(<AccountsFold />)
    act(() => publishFoldAccounts('claude', [claudeFoldAccount(chip(provider(100)), [], []), claudeFoldAccount({ ...chip(null), id: 'b', label: 'Other', email: 'other@example.com' }, [], [])]))
    fireEvent.click(screen.getByRole('button', { name: /^Accounts · 2/ }))
    const mark = (await screen.findByRole('dialog')).querySelector('.accounts-fold-fable')
    expect(mark).toHaveTextContent('Fable 0% left')
    expect(mark).toHaveAttribute('data-level', 'red')
  })
})

describe('576 the Fable share in the capacity panel', () => {
  const acct = (fable?: FableShare): AccountCapacity => ({ id: 'a', label: 'Max', fpShort: 'abcd', profileIds: ['a'], weekLeftPercent: 57, fiveHourLeftPercent: 80, samples: 1,
    budget: { tokens: null, low: null, high: null, intervals: 0, r2: null, confidence: 'none' }, burn: { pctPerHour15: null, pctPerHour60: null, tokensPerMinute15: null, tokensPerMinute60: null },
    wallAt: null, fiveHourFillsAt: null, tokensLeft: null, budget5h: { tokens: null, low: null, high: null, intervals: 0, confidence: 'none' }, checks: [], text: '', ...(fable ? { fable } : {}) })
  const panel = (a: AccountCapacity) => render(<CapacityPanel now={NOW} snapshot={{ at: NOW, accounts: [a], line: 'x', pressure: { level: 'ok', soonestWallAt: null, reason: '' } } satisfies CapacitySnapshot} />)

  it('has its own column', () => {
    panel(acct(provider(100)))
    expect(screen.getByRole('columnheader', { name: 'Fable left' })).toBeInTheDocument()
    expect(screen.getByTestId('capacity-fable-a')).toHaveTextContent('0 %')
    expect(screen.getByTestId('capacity-fable-a')).toHaveAttribute('data-level', 'red')
  })

  it('labels an estimate and shows a dash for a row with none', () => {
    const { unmount } = panel(acct(estimate(12)))
    expect(screen.getByTestId('capacity-fable-a')).toHaveTextContent('~76 % estimate, low confidence')
    unmount()
    panel(acct())
    expect(screen.getByTestId('capacity-fable-a')).toHaveTextContent('—')
  })
})
