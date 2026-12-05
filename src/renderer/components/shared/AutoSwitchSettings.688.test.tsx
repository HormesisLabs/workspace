/** 688 (founder, 23 Nov: "we must make it so we only switch when they're outta tokens"): Settings says plainly when an
 *  automatic move happens, and the notice he accepts says the same. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTO_SWITCH_DEFAULTS } from '../../../shared/accounts'
import type { AccountRow } from './AccountsSettings'

const confirm = vi.hoisted(() => ({ calls: [] as Array<{ title: string; message: string }> }))
vi.mock('../../lib/confirm', () => ({ confirmDialog: vi.fn(async (input: { title: string; message: string }) => { confirm.calls.push(input); return false }) }))

import { AutoSwitchSettingsPanel } from './AutoSwitchSettings'

const row = (id: string) => ({ id, label: id.toUpperCase(), canTakeWork: true, profileIds: [id] }) as unknown as AccountRow
afterEach(() => { confirm.calls = []; delete (window as unknown as { workspace?: unknown }).workspace })

describe('688: automatic moves only at the usage limit, said in Settings', () => {
  it('the panel says an agent moves only when it hits its usage limit, and why one that can work stays', async () => {
    ;(window as unknown as { workspace: unknown }).workspace = { accounts: { autoSwitch: { get: vi.fn(async () => ({ ...AUTO_SWITCH_DEFAULTS })), set: vi.fn() } } }
    render(<AutoSwitchSettingsPanel rows={[row('a'), row('b')]} />)
    expect(await screen.findByText(/Moves an agent only when it hits its usage limit\./)).toBeTruthy()
    expect(screen.getByText(/loses its saved thinking and makes it reread the session/)).toBeTruthy()
    // The threshold no longer moves anyone: its explanation says what it still does.
    expect(screen.getByLabelText('Exhausted at used percent').closest('label')!.getAttribute('title')).toMatch(/It moves no agent by itself/)
  })
  it('the notice to turn it on says the same', async () => {
    ;(window as unknown as { workspace: unknown }).workspace = { accounts: { autoSwitch: { get: vi.fn(async () => ({ ...AUTO_SWITCH_DEFAULTS })), set: vi.fn() } } }
    render(<AutoSwitchSettingsPanel rows={[row('a'), row('b')]} />)
    fireEvent.click(await screen.findByRole('checkbox', { name: /Automatic moves/ }))
    await waitFor(() => expect(confirm.calls).toHaveLength(1))
    expect(confirm.calls[0].message).toMatch(/moves an agent only when it hits its usage limit/)
    expect(confirm.calls[0].message).not.toMatch(/moves only idle agents/)
  })
})
