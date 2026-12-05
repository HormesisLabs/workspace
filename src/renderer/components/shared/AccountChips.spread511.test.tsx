import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountChips } from './AccountChips'
import type { AccountChip, AccountChipsSnapshot, PlacementStatus } from '../../../shared/accounts'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

const reset = Math.floor(Date.now() / 1000) + 3600
const quota = (left: number): AccountChip['quota'] => {
  const w = { kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset, expired: false }
  return { observedAt: Date.now(), stale: false, windows: [w], binding: w }
}
const chip = (over: Partial<AccountChip>): AccountChip => ({ id: 'acct_x', label: 'X', isDefault: false, identity: 'verified', fpShort: 'abcd', sameAs: null, quota: quota(80), workers: { live: 2, working: 1 }, ...over })
const snap: AccountChipsSnapshot = { planUsageEnabled: true, chips: [
  chip({ id: 'a', label: 'Main', isDefault: true, dirs: [{ id: 'a', label: 'default' }, { id: 'a2', label: 'MAX2' }] }),
  chip({ id: 'b', label: 'Second' }),
] }
const row = (over: Partial<AgentPaneRow> = {}): AgentPaneRow => ({ sessionId: 's1', tabId: 't', paneId: 'p', projectId: null, projectName: null, title: 'a', state: 'idle', provider: 'claude', nativeSessionId: 'c1', accountProfileId: 'a', ...over })

function mock(status: PlacementStatus | undefined) {
  ;(window as unknown as { workspace: unknown }).workspace = { accounts: { chips: vi.fn(async () => snap), ...(status ? { placement: { status: vi.fn(async () => status) } } : {}) } }
}
afterEach(() => { delete (window as unknown as { workspace?: unknown }).workspace })

const WHY = 'spread: 80 % of its 5-hour window left, 0 busy here · Main: 80 % of its 5-hour window left, 2 busy'

describe('511 S4 · the accounts chips say where the next spread worker goes', () => {
  it('spread on: the next account’s chip carries the mark, its why in the hover; the panel says "next worker → X"', async () => {
    mock({ accepted: true, mode: 'spread', on: true, next: { id: 'b', why: WHY } })
    render(<AccountChips rows={[row()]} />)
    const b = await screen.findByRole('button', { name: /^Second/ })
    await waitFor(() => expect(b.querySelector('.account-chip-next')).not.toBeNull())
    expect(b.getAttribute('title')).toContain(`spread on: the next worker starts here (${WHY})`)
    const a = screen.getByRole('button', { name: /^Main/ })
    expect(a.querySelector('.account-chip-next')).toBeNull()
    fireEvent.click(a)
    const line = await screen.findByText('Spread on · next worker → Second')
    expect(line.getAttribute('title')).toBe(WHY)
  })

  it('a pick on another folder of a grouped account marks that account’s one chip', async () => {
    mock({ accepted: true, mode: 'spread', on: true, next: { id: 'a2', why: WHY } })
    render(<AccountChips rows={[row()]} />)
    const a = await screen.findByRole('button', { name: /^Main/ })
    await waitFor(() => expect(a.querySelector('.account-chip-next')).not.toBeNull())
  })

  it('spread on with no account that qualifies: the panel says so (never silent), no chip is marked', async () => {
    mock({ accepted: true, mode: 'spread', on: true, next: null })
    render(<AccountChips rows={[row()]} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Main/ }))
    expect(await screen.findByText('Spread on · no account has room now; new workers start on the usual account')).toBeTruthy()
    expect(document.querySelector('.account-chip-next')).toBeNull()
  })

  it('spread off (or an app without the call): no mark and no line, the chips as before', async () => {
    for (const status of [{ accepted: true, mode: 'default', on: false, next: null } as PlacementStatus, undefined]) {
      mock(status)
      const { unmount } = render(<AccountChips rows={[row()]} />)
      fireEvent.click(await screen.findByRole('button', { name: /^Main/ }))
      await screen.findByRole('dialog')
      expect(screen.queryByText(/Spread on/)).toBeNull()
      expect(document.querySelector('.account-chip-next')).toBeNull()
      unmount()
    }
  })
})
