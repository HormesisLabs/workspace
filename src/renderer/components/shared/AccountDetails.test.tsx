import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountDetailsView, formatAge, type AccountDetailsProps } from './AccountDetails'
import type { AccountRow } from './AccountsSettings'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

const now = 1_800_000_000_000
const reset = Math.floor(now / 1000) + 3600
const w = (kind: 'five_hour' | 'seven_day', used: number) => ({ kind, usedPercent: used, leftPercent: 100 - used, resetsAt: reset, expired: false })
const row = (over: Partial<AccountRow> = {}): AccountRow => ({
  id: 'acct_bbbbbbbb', label: 'Claude MAX2', profileIds: ['acct_bbbbbbbb'], alsoLabels: [], hasConfigDir: true, isDefault: true, pendingDefault: false,
  identity: 'verified', canTakeWork: true, chip: null, folders: [],
  quota: { observedAt: now - 3 * 60_000, stale: false, windows: [w('five_hour', 56), w('seven_day', 92)], binding: w('seven_day', 92) },
  ...over,
})
const other = row({ id: 'acct_default_claude', label: 'Default Claude', profileIds: ['acct_default_claude'], hasConfigDir: false, isDefault: false })
const agent = (paneId: string, title: string, project: string, state: AgentPaneRow['state']): AgentPaneRow =>
  ({ sessionId: `s-${paneId}`, tabId: 't', paneId, projectId: null, projectName: project, title, state, provider: 'claude', accountProfileId: 'acct_bbbbbbbb' })

function renderView(over: Partial<AccountDetailsProps> = {}, details = { trend: [] as Array<{ at: number; fiveHourUsed: number | null; sevenDayUsed: number | null }>, moves: [] as unknown[] }) {
  ;(window as unknown as { workspace: unknown }).workspace = { accounts: { details: vi.fn(async () => details) } }
  const props: AccountDetailsProps = {
    row: row(), rows: [row(), other], fpShort: 'zt53', now,
    agents: [agent('p1', 'Orchestrator', 'HormesisWorkspace', 'working'), agent('p2', 'Reviewer', 'HormesisWorkspace', 'idle'), agent('p3', 'Reel bot', 'BirdBite', 'awaiting')],
    busy: false, onBack: vi.fn(), onRename: vi.fn(), onMakeDefault: vi.fn(), onSignIn: vi.fn(), onAcceptIdentity: vi.fn(), onMove: vi.fn(),
    ...over,
  }
  render(<AccountDetailsView {...props} />)
  return props
}
afterEach(() => { delete (window as unknown as { workspace?: unknown }).workspace })

describe('AccountDetailsView', () => {
  it('shows identity + fingerprint, both windows as % left + reset, and the reading age', () => {
    renderView()
    expect(screen.getByLabelText('Signed in').textContent).toBe('✓')
    expect(screen.getByText('#zt53')).toBeTruthy()
    const windows = screen.getByLabelText('Plan windows')
    expect(within(windows).getByText('44%')).toBeTruthy()
    expect(within(windows).getByText('8%')).toBeTruthy()
    expect(within(windows).getAllByText(/^↻/)).toHaveLength(2)
    expect(within(windows).getByText('◷ 3m')).toBeTruthy()
    expect(windows.querySelectorAll('[data-level="critical"]')).toHaveLength(1)
  })

  it('r2: a stale (old) reading is muted with a hatched meter and says how old it is — never ok/low/critical', () => {
    const fiveDays = 5 * 24 * 3600_000
    renderView({ row: row({ quota: { observedAt: now - fiveDays, stale: true, windows: [w('five_hour', 5), w('seven_day', 10)], binding: w('seven_day', 10) } }) })
    const windows = screen.getByLabelText('Plan windows')
    const rows = [...windows.querySelectorAll('.account-details-window')]
    expect(rows.map((r) => r.getAttribute('data-level'))).toEqual(['stale', 'stale'])
    expect(windows.querySelector('[data-level="ok"], [data-level="low"], [data-level="critical"]')).toBeNull()
    expect(rows[0].getAttribute('title')).toMatch(/95% left.* · last reading 120h ago$/)
    // A fresh reading still gets its level.
    cleanup()
    renderView()
    expect([...screen.getByLabelText('Plan windows').querySelectorAll('.account-details-window')].map((r) => r.getAttribute('data-level'))).toEqual(['ok', 'critical'])
  })

  it('draws today\'s trend once there are readings, a dash before', async () => {
    renderView({}, { trend: [{ at: now - 7200_000, fiveHourUsed: 20, sevenDayUsed: 88 }, { at: now, fiveHourUsed: 56, sevenDayUsed: 92 }], moves: [] })
    await waitFor(() => expect(document.querySelector('.account-details-trend-five')?.getAttribute('d')).toMatch(/^M.*L/))
  })

  it('lists agents grouped by project with state dots, each with Move', () => {
    const props = renderView()
    const agents = screen.getByLabelText('Agents on Claude MAX2')
    expect(within(agents).getByText('⚙3')).toBeTruthy()
    expect([...agents.querySelectorAll('.account-details-project-name')].map((n) => n.textContent)).toEqual(['HormesisWorkspace', 'BirdBite'])
    expect(within(agents).getAllByRole('img').map((d) => d.getAttribute('aria-label'))).toEqual(['working', 'idle', 'asked you a question'])
    fireEvent.click(within(agents).getAllByRole('button', { name: /Default Claude/ })[2])
    expect(props.onMove).toHaveBeenCalledWith('p3', expect.objectContaining({ id: 'acct_default_claude' }))
  })

  it('shows recent moves in and out with direction icons', async () => {
    renderView({}, { trend: [], moves: [
      { at: now - 60_000, paneId: 'p1', title: 'Orchestrator', fromId: 'acct_default_claude', toId: 'acct_bbbbbbbb' },
      { at: now - 120_000, paneId: 'p9', title: 'Old worker', fromId: 'acct_bbbbbbbb', toId: 'acct_default_claude' },
    ] })
    const moves = screen.getByLabelText('Recent moves')
    await waitFor(() => expect(moves.querySelectorAll('.account-details-move')).toHaveLength(2))
    expect([...moves.querySelectorAll('.account-details-move-dir')].map((n) => n.textContent)).toEqual(['→', '←'])
  })

  it('marks automatic moves ⟳ and offers ↶ to move an agent still here back', async () => {
    const props = renderView({}, { trend: [], moves: [
      { at: now - 60_000, paneId: 'p2', title: 'Reviewer', fromId: 'acct_default_claude', toId: 'acct_bbbbbbbb', reason: 'auto-threshold' },
      { at: now - 90_000, paneId: 'p1', title: 'Orchestrator', fromId: 'acct_default_claude', toId: 'acct_bbbbbbbb', reason: 'manual' },
    ] })
    const moves = screen.getByLabelText('Recent moves')
    await waitFor(() => expect(moves.querySelectorAll('.account-details-move')).toHaveLength(2))
    expect(moves.querySelectorAll('.account-details-move-auto')).toHaveLength(1)
    fireEvent.click(within(moves).getByRole('button', { name: 'Undo: move Reviewer back to Default Claude' }))
    expect(props.onMove).toHaveBeenCalledWith('p2', expect.objectContaining({ id: 'acct_default_claude' }))
    expect(within(moves).getAllByRole('button')).toHaveLength(1)
  })

  it('default, rename, sign in again, and accept for a changed sign-in', () => {
    const props = renderView({ row: row({ isDefault: false, identity: 'changed' }) })
    fireEvent.click(screen.getByRole('button', { name: '● Default' }))
    fireEvent.click(screen.getByRole('button', { name: '⎋ Sign in' }))
    fireEvent.click(screen.getByRole('button', { name: '⚠ Accept' }))
    fireEvent.click(screen.getByRole('button', { name: 'Rename Claude MAX2' }))
    const input = screen.getByRole('textbox', { name: 'New name for Claude MAX2' })
    fireEvent.change(input, { target: { value: 'MAX 2' } })
    fireEvent.submit(input.closest('form')!)
    expect(props.onMakeDefault).toHaveBeenCalled()
    expect(props.onSignIn).toHaveBeenCalled()
    expect(props.onAcceptIdentity).toHaveBeenCalled()
    expect(props.onRename).toHaveBeenCalledWith('MAX 2')
    fireEvent.click(screen.getByRole('button', { name: 'Back to accounts' }))
    expect(props.onBack).toHaveBeenCalled()
  })

  it('formats ages compactly', () => {
    expect([formatAge(5000), formatAge(180_000), formatAge(7_200_000)]).toEqual(['5s', '3m', '2h'])
  })
})
