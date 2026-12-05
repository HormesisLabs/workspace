import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AccountChips, quotaLeft, quotaLevel } from './AccountChips'
import type { AccountChip, AccountChipsSnapshot } from '../../../shared/accounts'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

const reset = Math.floor(Date.now() / 1000) + 3600
function chip(over: Partial<AccountChip>): AccountChip {
  return { id: 'acct_x', label: 'X', isDefault: false, identity: 'verified', fpShort: 'abcd', sameAs: null, quota: null, workers: { live: 0, working: 0 }, ...over }
}
const withQuota = (left: number, stale = false): AccountChip['quota'] => {
  const w = { kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset, expired: false }
  return { observedAt: Date.now(), stale, windows: [w], binding: w }
}

function mockChips(snap: AccountChipsSnapshot) {
  const chips = vi.fn(async () => snap)
  ;(window as unknown as { workspace: unknown }).workspace = { accounts: { chips } }
  return chips
}
afterEach(() => { delete (window as unknown as { workspace?: unknown }).workspace })

const row = (over: Partial<AgentPaneRow> = {}): AgentPaneRow => ({ sessionId: 's1', tabId: 't', paneId: 'p', projectId: null, projectName: null, title: 'a', state: 'idle', provider: 'claude', nativeSessionId: 'c1', accountProfileId: 'acct_a', ...over })

describe('AccountChips (statusbar-v2: one chip per account, by email, week bar by level)', () => {
  it('one account is still one chip; a never-signed-in profile with nothing on it is not', async () => {
    // 444: a Workspace-made label, so the chip names the email (a founder's own label would lead: "Claude MAX2" below).
    const chips = mockChips({ planUsageEnabled: true, chips: [chip({ id: 'a', label: 'Default Claude', email: 'moss@example.com', quota: withQuota(91), workers: { live: 12, working: 3 } }), chip({ id: 'b', label: 'Team', identity: 'signed-out' })] })
    render(<AccountChips rows={[row()]} />)
    await waitFor(() => expect(chips).toHaveBeenCalled())
    const only = await screen.findByRole('button', { name: /^moss@example.com/ })
    // 201: the whole email (founder: "display mail for the different provider accounts"), no longer its local part.
    expect(only.querySelector('.account-chip-name')?.textContent).toBe('moss') // 264: the local part; the email leads the hover
    expect(screen.queryByRole('button', { name: /Team/ })).toBeNull()
  })

  it('reads name · week bar (colour = level) · "18% · 2 d left" at watch+ (percentage only at normal) · agent glyph count; no gear, no bare ⚠', async () => {
    mockChips({ planUsageEnabled: true, chips: [
      chip({ id: 'a', label: 'Default Claude (previous account)', email: 'alexmo@example.com', plan: 'Claude Max', isDefault: true, quota: withQuota(18), workers: { live: 45, working: 6 }, capacityLevel: { level: 'tight', why: '120 % projected', rotated: 3, paused: false, laneHold: true }, dirs: [{ id: 'a', label: 'default' }, { id: 'a2', label: 'MAX2' }] }),
      chip({ id: 'b', label: 'Claude MAX2', email: 'moss@example.com', quota: withQuota(57), workers: { live: 28, working: 2 } }),
      chip({ id: 'c', label: 'Nothing yet', email: null, quota: null, workers: { live: 1, working: 0 } }),
    ] })
    render(<AccountChips rows={[row()]} />)
    const a = await screen.findByRole('button', { name: /^alexmo@example.com/ })
    expect(a.querySelector('.account-chip-name')?.textContent).toBe('alexmo / default / MAX2') // 469: grouped profile names remain discoverable
    expect(a.textContent).toMatch(/18% left · ↻ \d+ (d|h|m).* · ↻ \S+45$/) // 264: long + short reset; CSS shows one
    expect(a.getAttribute('data-capacity')).toBe('watch') // 264: 18 % left is low (amber) by the shared thresholds; red is < 10 %
    expect(a.getAttribute('title')).toMatch(/week: 18% left/)
    expect(a.querySelector('.account-chip-default')).not.toBeNull()
    expect(a.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe('18')
    expect(a.getAttribute('title')).toMatch(/Claude Max · default for new agents · 2 profile folders/)
    expect(a.getAttribute('title')).toMatch(/tight — no new lane starts on it/)
    expect(a.getAttribute('title')).toMatch(/45 agents, 6 working · click: capacity/)
    const b = screen.getByRole('button', { name: /^moss@example.com/ })
    // 444 ruling 3 (founder: "moss" told him nothing): the founder's own label, the email in the hover.
    expect(b.textContent).toBe('Claude MAX257% left28'); expect(b.getAttribute('data-capacity')).toBe('normal')
    const c = screen.getByRole('button', { name: /^Nothing yet/ })
    expect(c.textContent).toBe('Nothing yet1') // 485 A6: no reading → no bar and no "—"; why is in the chip's hover
    expect(c.getAttribute('title')).toMatch(/week: no plan reading yet/)
    expect(document.body.textContent).not.toMatch(/⚙|⚠/)
  })

  it('click → the account panel: gauges with resets, burn/wall, Move all agents to… (other accounts), Set as default', async () => {
    const setDefault = vi.fn(async () => ({ ok: true, snapshot: { defaultId: 'b', profiles: [] } }))
    const moveAllWhenIdle = vi.fn(async () => ({ ok: true, queued: 44, moved: 1, failed: [] }))
    const snap: AccountChipsSnapshot = { planUsageEnabled: true, chips: [
      chip({ id: 'a', label: 'A', email: 'alexmo@example.com', isDefault: true, quota: withQuota(18), workers: { live: 45, working: 6 }, capacity: { pctPerHour: 4.3, wallAt: Date.now() + 18 * 3600_000, budgetTokens: 983_000_000, confidence: 'high', text: '' } }),
      chip({ id: 'b', label: 'B', email: 'moss@example.com', quota: withQuota(57), workers: { live: 28, working: 2 } }),
    ] }
    ;(window as unknown as { workspace: unknown }).workspace = { accounts: { chips: async () => snap, capacity: async () => null, setDefault, moveAllWhenIdle } }
    render(<AccountChips rows={[row()]} />)
    fireEvent.click(await screen.findByRole('button', { name: /^alexmo@example.com/ }))
    const panel = await screen.findByRole('dialog', { name: 'alexmo capacity' })
    expect(within(panel).getByRole('meter', { name: /Week: 18% left/ })).toBeTruthy()
    expect(panel.textContent).toMatch(/burn 4\.3 %\/h/); expect(panel.textContent).toMatch(/wall in 1[78] h/); expect(panel.textContent).toMatch(/budget ~983M\/week/)
    expect(within(panel).getByRole('button', { name: 'Default' })).toBeDisabled()
    fireEvent.click(within(panel).getByRole('button', { name: /Move all agents to/ }))
    // 606: the app's confirm dialog (lib/confirm), answered OK; one question, after a check that moves nothing.
    const confirm = vi.fn((req: { message: string; claimed?: boolean; resolve: (ok: boolean) => void }) => { req.claimed = true; req.resolve(true) })
    const onConfirm = (e: Event) => confirm((e as CustomEvent).detail)
    window.addEventListener('workspace-confirm', onConfirm)
    fireEvent.click(within(panel).getByRole('button', { name: /→ moss/ }))
    await waitFor(() => expect(moveAllWhenIdle).toHaveBeenCalledTimes(2))
    window.removeEventListener('workspace-confirm', onConfirm)
    expect(moveAllWhenIdle.mock.calls).toEqual([['a', 'b', { check: true }], ['a', 'b', undefined]])
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/45 agents move at their next idle moment/) }))
    await screen.findByText(/44 queued for their next idle moment, 1 moved now/)
    fireEvent.click(await screen.findByRole('button', { name: /^moss@example.com/ }))
    const pb = await screen.findByRole('dialog', { name: 'moss capacity' })
    fireEvent.click(within(pb).getByRole('button', { name: 'Set as default' }))
    await waitFor(() => expect(setDefault).toHaveBeenCalledWith('b'))
  })

  it('S3-R2: quotaLeft/quotaLevel stay shared with the throughput chip', () => {
    expect([30, 29, 10, 9, 0].map(quotaLevel)).toEqual(['ok', 'low', 'low', 'critical', 'critical'])
    expect(quotaLeft({ usedPercent: 70.4 })).toBe(30)
    expect(quotaLeft({ usedPercent: 101 })).toBe(0)
    expect(readFileSync(join(__dirname, 'AccountChips.css'), 'utf8')).not.toMatch(/var\(--err\)/)
  })

  it('refetches only when account-relevant pane facts change', async () => {
    const chips = mockChips({ planUsageEnabled: true, chips: [chip({ id: 'a' }), chip({ id: 'b' })] })
    const { rerender } = render(<AccountChips rows={[row()]} />)
    await waitFor(() => expect(chips).toHaveBeenCalledTimes(1))
    rerender(<AccountChips rows={[row({ title: 'renamed' })]} />)
    await new Promise((r) => setTimeout(r, 10))
    expect(chips).toHaveBeenCalledTimes(1)
    rerender(<AccountChips rows={[row({ accountProfileId: 'acct_b' })]} />)
    await waitFor(() => expect(chips).toHaveBeenCalledTimes(2))
  })
})
