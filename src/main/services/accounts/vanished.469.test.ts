import { expect, it } from 'vitest'
import { buildAccountChips, type ChipInputs } from './chips'
import { loginCard, LOGIN_CHOICE_KEEP, LOGIN_CHOICE_NEW_PROFILE, type LoginTile } from './login-events'

it('469: failed usage stays on the signed-in chip and clears after a newer reading', () => {
  const input: ChipInputs = {
    profiles: [{ id: 'max2', label: 'MAX2', provider: 'claude', configDir: '/fixture/max2', createdAt: 1 }],
    defaultId: 'max2', identity: () => ({ state: 'signed-in', fp: 'max2', orgFp: null }), observe: () => 'verified',
    panes: [], quotaFor: () => null, planUsageEnabled: true, failedAfter: () => 100,
  }
  expect(buildAccountChips(input).chips).toMatchObject([{ label: 'MAX2', identity: 'verified', quota: null, usageError: true }])
  const fresh = { observedAt: 101, stale: false, windows: [{ kind: 'seven_day' as const, usedPercent: 10, windowMinutes: 10080, resetsAt: null, expired: false }] }
  expect(buildAccountChips({ ...input, quotaForProfile: () => fresh }).chips[0].usageError).toBeFalsy()
  expect(buildAccountChips({ ...input, planUsageEnabled: false }).chips[0].usageError).toBeFalsy()
})

it('469: Keep both explains that agents remain on the new account and does not recommend unavailable old quota', () => {
  const tile: LoginTile = { id: 'max2', label: 'MAX2', email: null, plan: null, weekLeftPercent: 91, resetsAt: null, stale: false, agents: 0, signedInJustNow: false, signedInNowhere: true }
  const card = loginCard({ from: tile, to: { ...tile, id: 'new', label: 'New', weekLeftPercent: null, signedInNowhere: false }, panes: [], hasReturn: false })
  const both = card.choices.find((c) => c.kind === LOGIN_CHOICE_NEW_PROFILE)!
  expect(both.label).toContain('agents stay on the new account')
  expect(card.defaultPick).toBe(card.choices.find((c) => c.kind === LOGIN_CHOICE_KEEP)!.label)
})
