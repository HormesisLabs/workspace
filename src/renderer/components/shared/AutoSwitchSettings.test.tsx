import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTO_SWITCH_DEFAULTS, AUTO_SWITCH_POLICY_TEXT } from '../../../shared/accounts'
import type { AccountRow } from './AccountsSettings'

const confirm = vi.hoisted(() => ({ answer: false, calls: [] as Array<{ title: string; message: string }> }))
vi.mock('../../lib/confirm', () => ({
  confirmDialog: vi.fn(async (input: { title: string; message: string }) => { confirm.calls.push(input); return confirm.answer }),
}))

import { AutoSwitchSettingsPanel } from './AutoSwitchSettings'

const row = (id: string, canTakeWork = true) => ({ id, label: id.toUpperCase(), canTakeWork, profileIds: [id] }) as unknown as AccountRow

function mock() {
  let settings = { ...AUTO_SWITCH_DEFAULTS }
  const set = vi.fn(async (patch: Record<string, unknown>) => {
    settings = { ...settings, ...(patch.acceptPolicy ? { policyAcceptedAt: 1 } : {}), ...Object.fromEntries(Object.entries(patch).filter(([k]) => k !== 'acceptPolicy')) } as typeof settings
    return { ok: true, settings }
  })
  ;(window as unknown as { workspace: unknown }).workspace = { accounts: { autoSwitch: { get: vi.fn(async () => settings), set } } }
  return set
}
afterEach(() => { confirm.calls = []; delete (window as unknown as { workspace?: unknown }).workspace })

describe('Automatic moves (Settings → Accounts)', () => {
  it('is off by default; declining the usage-terms notice leaves it off', async () => {
    const set = mock()
    confirm.answer = false
    render(<AutoSwitchSettingsPanel rows={[row('a'), row('b'), row('c', false)]} />)
    const toggle = await screen.findByRole('checkbox', { name: /Automatic moves/ })
    expect((toggle as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText(AUTO_SWITCH_POLICY_TEXT)).toBeTruthy()
    fireEvent.click(toggle)
    await waitFor(() => expect(confirm.calls).toHaveLength(1))
    expect(confirm.calls[0].message).toContain(AUTO_SWITCH_POLICY_TEXT)
    expect(set).not.toHaveBeenCalled()
    // Only signed-in accounts can join the group.
    expect(screen.queryByRole('checkbox', { name: 'C' })).toBeNull()
  })

  it('accepting the notice enables it with the policy accepted and the signed-in accounts as the group', async () => {
    const set = mock()
    confirm.answer = true
    render(<AutoSwitchSettingsPanel rows={[row('a'), row('b')]} />)
    fireEvent.click(await screen.findByRole('checkbox', { name: /Automatic moves/ }))
    await waitFor(() => expect(set).toHaveBeenCalledWith({ enabled: true, acceptPolicy: true, profileIds: ['a', 'b'] }))
    await waitFor(() => expect((screen.getByRole('checkbox', { name: /Automatic moves/ }) as HTMLInputElement).checked).toBe(true))
    fireEvent.click(screen.getByRole('checkbox', { name: /Automatic moves/ }))
    await waitFor(() => expect(set).toHaveBeenLastCalledWith({ enabled: false }))
    expect(confirm.calls).toHaveLength(1)
  })

  it('cannot be turned on with fewer than two signed-in accounts', async () => {
    mock()
    render(<AutoSwitchSettingsPanel rows={[row('a'), row('b', false)]} />)
    expect((await screen.findByRole('checkbox', { name: /Automatic moves/ }) as HTMLInputElement).disabled).toBe(true)
  })
})
