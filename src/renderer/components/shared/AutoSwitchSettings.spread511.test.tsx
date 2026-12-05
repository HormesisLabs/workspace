import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTO_SWITCH_DEFAULTS, AUTO_SWITCH_POLICY_TEXT, type AutoSwitchSettings, type PlacementStatus } from '../../../shared/accounts'
import type { AccountRow } from './AccountsSettings'

const confirm = vi.hoisted(() => ({ answer: false, calls: [] as Array<{ title: string; message: string }> }))
vi.mock('../../lib/confirm', () => ({
  confirmDialog: vi.fn(async (input: { title: string; message: string }) => { confirm.calls.push(input); return confirm.answer }),
}))

import { AutoSwitchSettingsPanel } from './AutoSwitchSettings'

const row = (id: string, canTakeWork = true) => ({ id, label: id.toUpperCase(), canTakeWork, profileIds: [id] }) as unknown as AccountRow

/** Main's rules in small: 'spread' needs the accepted notice; status() names the next pick only while spread is on. */
function mock(start: Partial<AutoSwitchSettings> = {}) {
  let settings: AutoSwitchSettings = { ...AUTO_SWITCH_DEFAULTS, ...start }
  const set = vi.fn(async (patch: Record<string, unknown>) => {
    const next = { ...settings, ...(patch.acceptPolicy ? { policyAcceptedAt: 1 } : {}), ...Object.fromEntries(Object.entries(patch).filter(([k]) => k !== 'acceptPolicy')) } as AutoSwitchSettings
    if (next.placement === 'spread' && !next.policyAcceptedAt) return { ok: false, error: 'accept the usage-terms notice before spreading agents across accounts', settings }
    settings = next
    return { ok: true, settings }
  })
  const status = vi.fn(async (): Promise<PlacementStatus> => {
    const on = !!settings.policyAcceptedAt && settings.placement === 'spread'
    return { accepted: !!settings.policyAcceptedAt, mode: settings.placement ?? 'default', on, next: on ? { id: 'b', why: 'spread: 80 % of its 5-hour window left, 0 busy here' } : null }
  })
  ;(window as unknown as { workspace: unknown }).workspace = { accounts: { autoSwitch: { get: vi.fn(async () => settings), set }, placement: { status } } }
  return { set, status }
}
afterEach(() => { confirm.calls = []; delete (window as unknown as { workspace?: unknown }).workspace })

const spreadBox = async () => (await screen.findByRole('checkbox', { name: /Spread new workers across accounts/ })) as HTMLInputElement

describe('511 S4 · Spread new workers across accounts (Settings → Accounts)', () => {
  it('is off by default; turning it on asks for the usage-terms notice, and declining leaves it off', async () => {
    const { set } = mock()
    confirm.answer = false
    render(<AutoSwitchSettingsPanel rows={[row('a'), row('b')]} />)
    const box = await spreadBox()
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    await waitFor(() => expect(confirm.calls).toHaveLength(1))
    expect(confirm.calls[0].message).toContain(AUTO_SWITCH_POLICY_TEXT)
    expect(confirm.calls[0].message).toMatch(/Leads, resumed agents and the agents you start stay where they are/)
    expect(set).not.toHaveBeenCalled()
    expect(screen.queryByText(/Next worker/)).toBeNull()
  })

  it('accepting turns it on with the notice accepted, then names where the next worker goes; off again asks nothing', async () => {
    const { set } = mock()
    confirm.answer = true
    render(<AutoSwitchSettingsPanel rows={[row('a'), row('b')]} />)
    fireEvent.click(await spreadBox())
    await waitFor(() => expect(set).toHaveBeenCalledWith({ placement: 'spread', acceptPolicy: true }))
    await waitFor(() => expect(screen.getByText('Next worker → B')).toBeTruthy())
    expect(screen.getByText('Next worker → B').getAttribute('title')).toMatch(/^spread: 80 %/)
    fireEvent.click(await spreadBox())
    await waitFor(() => expect(set).toHaveBeenLastCalledWith({ placement: 'default' }))
    await waitFor(() => expect(screen.queryByText(/Next worker/)).toBeNull())
    expect(confirm.calls).toHaveLength(1)
  })

  it('a notice accepted before (for automatic moves) is not asked again', async () => {
    const { set } = mock({ policyAcceptedAt: 5 })
    render(<AutoSwitchSettingsPanel rows={[row('a'), row('b')]} />)
    fireEvent.click(await spreadBox())
    await waitFor(() => expect(set).toHaveBeenCalledWith({ placement: 'spread' }))
    expect(confirm.calls).toHaveLength(0)
  })

  it('needs two signed-in accounts to turn on, but can always be turned off', async () => {
    mock()
    const { unmount } = render(<AutoSwitchSettingsPanel rows={[row('a'), row('b', false)]} />)
    expect((await spreadBox()).disabled).toBe(true)
    unmount()
    mock({ policyAcceptedAt: 5, placement: 'spread' })
    render(<AutoSwitchSettingsPanel rows={[row('a'), row('b', false)]} />)
    expect((await spreadBox()).disabled).toBe(false)
  })
})
