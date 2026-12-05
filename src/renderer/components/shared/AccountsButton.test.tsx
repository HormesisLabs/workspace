import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AccountsButton } from './AccountsButton'
import { OPEN_ACCOUNTS_SETTINGS_EVENT } from './accountsEvents'
import { openClaudePlanUsageSetting } from './claudePlanUsageEvents'

describe('one Accounts surface', () => {
  it('the status bar "Accounts…" opens Settings → Accounts (no second editor)', () => {
    const opened = vi.fn()
    window.addEventListener(OPEN_ACCOUNTS_SETTINGS_EVENT, opened)
    render(<AccountsButton />)
    fireEvent.click(screen.getByRole('button', { name: 'Accounts…' }))
    expect(opened).toHaveBeenCalledTimes(1)
    expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ focus: undefined })
    // "Enable usage" goes to the same surface, focused on the plan-usage toggle.
    openClaudePlanUsageSetting()
    expect((opened.mock.calls[1][0] as CustomEvent).detail).toEqual({ focus: 'plan-usage' })
    window.removeEventListener(OPEN_ACCOUNTS_SETTINGS_EVENT, opened)
    expect(document.querySelector('.throughput-profile-editor')).toBeNull()
  })
})

describe('status bar accounts chip', () => {
  it('shows the active default and ⟳ when automatic moves are on', async () => {
    const { waitFor } = await import('@testing-library/react')
    ;(window as unknown as { workspace: unknown }).workspace = { accounts: {
      list: async () => ({ ok: true, snapshot: { defaultId: 'acct_b', profiles: [{ id: 'acct_a', label: 'Personal' }, { id: 'acct_b', label: 'Client Max' }] } }),
      autoSwitch: { get: async () => ({ enabled: true }) },
      onChanged: () => () => undefined,
    } }
    render(<AccountsButton />)
    const button = screen.getByRole('button', { name: 'Accounts…' })
    await waitFor(() => expect(button.textContent).toContain('Client Max'))
    expect(button.textContent).toContain('⟳')
    delete (window as unknown as { workspace?: unknown }).workspace
  })
})
