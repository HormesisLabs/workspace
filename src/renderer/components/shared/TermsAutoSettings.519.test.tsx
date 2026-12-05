import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TERMS_AUTO_DEFAULTS, TERMS_AUTO_LABEL, type TermsAutoSettings } from '../../../shared/terms-accept'

// 519: Settings → Accounts, "Accept new Claude terms automatically": OFF by default, with a required choice of training
// and nothing preselected (the founder, card v3: "one should be able to choose training on or off"). It cannot be
// turned on before the choice; turning it on asks first and names the choice; off again in one click.
const confirm = vi.hoisted(() => ({ answer: false, calls: [] as Array<{ title: string; message: string }> }))
vi.mock('../../lib/confirm', () => ({
  confirmDialog: vi.fn(async (input: { title: string; message: string }) => { confirm.calls.push(input); return confirm.answer }),
}))
import { TermsAutoSettingsPanel } from './TermsAutoSettings'

function mock() {
  let settings: TermsAutoSettings = { ...TERMS_AUTO_DEFAULTS }
  const set = vi.fn(async (patch: Partial<Pick<TermsAutoSettings, 'enabled' | 'training'>>) => { settings = { ...settings, ...patch, changedAt: 1 }; return { ok: true, settings } })
  ;(window as unknown as { workspace: unknown }).workspace = { accounts: { termsAuto: { get: vi.fn(async () => settings), set } } }
  return set
}
afterEach(() => { cleanup(); confirm.calls = []; delete (window as unknown as { workspace?: unknown }).workspace })

describe('519 · Accept new Claude terms automatically (Settings → Accounts)', () => {
  it('is off, with neither On nor Off chosen, and cannot be turned on until one is', async () => {
    const set = mock()
    render(<TermsAutoSettingsPanel />)
    const box = (await screen.findByRole('checkbox', { name: TERMS_AUTO_LABEL })) as HTMLInputElement
    expect(box.checked).toBe(false)
    expect(box.disabled).toBe(true)
    const on = screen.getByRole('radio', { name: 'On' }) as HTMLInputElement
    const off = screen.getByRole('radio', { name: 'Off' }) as HTMLInputElement
    expect([on.checked, off.checked]).toEqual([false, false])
    expect(screen.getByRole('radiogroup', { name: 'Help improve our AI models' })).toBeTruthy()
    expect(screen.getByText(/^Choose On or Off first/)).toBeTruthy()
    fireEvent.click(off)
    await waitFor(() => expect(set).toHaveBeenLastCalledWith({ training: 'OFF' }))
    await waitFor(() => expect(box.disabled).toBe(false))
    expect(box.checked).toBe(false)
    expect(screen.getByText(/^Turned off: /).textContent).toBe('Turned off: each pane on that screen waits in Needs you, with “Accept, training on” and “Accept, training off”.')
  })

  it('turning it on asks first and names the choice; declining leaves it off', async () => {
    const set = mock()
    confirm.answer = false
    render(<TermsAutoSettingsPanel />)
    fireEvent.click(await screen.findByRole('radio', { name: 'On' }))
    const box = (await screen.findByRole('checkbox', { name: TERMS_AUTO_LABEL })) as HTMLInputElement
    await waitFor(() => expect(box.disabled).toBe(false))
    fireEvent.click(box)
    await waitFor(() => expect(confirm.calls).toHaveLength(1))
    expect(confirm.calls[0].message).toBe('When Claude shows "Updates to Consumer Terms and Policies" in a pane: Workspace picks "Help improve our AI models: ON", checks the screen shows ON, then accepts. A screen it does not recognise is left for you.')
    expect(set).not.toHaveBeenCalledWith({ enabled: true })
  })

  it('confirmed, it turns on; unticking turns it off without asking', async () => {
    const set = mock()
    confirm.answer = true
    render(<TermsAutoSettingsPanel />)
    fireEvent.click(await screen.findByRole('radio', { name: 'Off' }))
    const box = (await screen.findByRole('checkbox', { name: TERMS_AUTO_LABEL })) as HTMLInputElement
    await waitFor(() => expect(box.disabled).toBe(false))
    fireEvent.click(box)
    await waitFor(() => expect(set).toHaveBeenLastCalledWith({ enabled: true }))
    await waitFor(() => expect(box.checked).toBe(true))
    expect(screen.getByText(/^Turned on: /).textContent).toBe('Turned on: a pane on that screen is answered by itself, training off.')
    expect(confirm.calls[0].message).toMatch(/"Help improve our AI models: OFF", checks the screen shows OFF/)
    fireEvent.click(box)
    await waitFor(() => expect(set).toHaveBeenLastCalledWith({ enabled: false }))
    expect(confirm.calls).toHaveLength(1)
  })
})
