import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AUTO_SWITCH_DEFAULTS, type AccountChip } from '../../../shared/accounts'
import { chipLabel, chipPercentText } from './statusbar-v2-model'
import { isLiveAccount } from './AccountChips'
import { AutoSwitchSettingsPanel } from './AutoSwitchSettings'
import type { AccountRow } from './AccountsSettings'

afterEach(() => { delete (window as unknown as { workspace?: unknown }).workspace })

const chip: AccountChip = { id: 'gmail', label: 'Personal', isDefault: true, identity: 'verified', fpShort: 'xxxx', sameAs: null, quota: null, workers: { live: 0, working: 0 }, dirs: [{ id: 'gmail', label: 'Personal' }, { id: 'max2', label: 'Claude MAX2' }] }

it('469: a login that groups MAX2 into another account retains both names without a second quota', () => {
  expect(chipLabel(chip)).toBe('Personal / Claude MAX2')
  expect(isLiveAccount({ ...chip, usageError: true })).toBe(true)
  expect(chipPercentText({ ...chip, usageError: true })).toBe("can't read usage — sign in again")
  expect(chipPercentText(chip)).toBe('—')
})

it('469: automatic moves shows and clears a selected noncanonical profile', async () => {
  const settings = { ...AUTO_SWITCH_DEFAULTS, profileIds: ['max2', 'other'] }
  const set = vi.fn(async (patch) => ({ ok: true, settings: { ...settings, ...patch } }))
  ;(window as unknown as { workspace: unknown }).workspace = { accounts: { autoSwitch: { get: async () => settings, set } } }
  const row = { id: 'gmail', label: 'Personal', profileIds: ['gmail', 'max2'], alsoLabels: ['Claude MAX2'], canTakeWork: true, chip } as AccountRow
  render(<AutoSwitchSettingsPanel rows={[row]} />)
  const choice = await screen.findByRole('checkbox', { name: 'Personal / Claude MAX2' })
  expect((choice as HTMLInputElement).checked).toBe(true)
  fireEvent.click(choice)
  await waitFor(() => expect(set).toHaveBeenCalledWith({ profileIds: ['other'] }))
})
