import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AccountChips } from './AccountChips'
import { CodexUsageChips } from './CodexUsageChip'
import type { AccountChip } from '../../../shared/accounts'
import type { CodexUsageSnapshot } from '../../../shared/codex-usage'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

/**
 * 201 (founder: "we need to display mail for the different provider accounts in the bottom"): one chip per provider
 * account in the bottom bar — provider mark, the account's EMAIL, its usage bar + % — details on hover, default marked.
 */
const reset = Math.floor(Date.now() / 1000) + 3600
const week = (left: number) => ({ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset, expired: false })
// 444: a label Workspace made up ("Default Claude"), so the chip names the email; a founder's own label leads instead (AccountsFold.444).
const chip = (over: Partial<AccountChip>): AccountChip => ({ id: 'a', label: 'Default Claude', isDefault: false, identity: 'verified', fpShort: 'abcd', sameAs: null,
  quota: { observedAt: Date.now(), stale: false, windows: [week(57)], binding: week(57) }, workers: { live: 3, working: 1 }, ...over })
const row = (over: Partial<AgentPaneRow> = {}): AgentPaneRow => ({ sessionId: 's1', tabId: 't', paneId: 'p', projectId: null, projectName: null, title: 'a', state: 'idle', provider: 'claude', ...over })
afterEach(() => { delete (window as unknown as { workspace?: unknown }).workspace })

describe('provider account chips (201)', () => {
  it('a Claude account chip shows the Claude mark and the whole email, the default one marked', async () => {
    const chips = vi.fn(async () => ({ planUsageEnabled: true, chips: [chip({ id: 'a', email: 'alexmo@mail.test', isDefault: true }), chip({ id: 'b', email: 'moss@example-labs.com' })] }))
    ;(window as unknown as { workspace: unknown }).workspace = { accounts: { chips } }
    render(<AccountChips rows={[row()]} />)
    const a = await screen.findByRole('button', { name: /^alexmo@mail\.test/ })
    expect(a.querySelector('[data-provider-mark]')?.getAttribute('data-provider-mark')).toBe('claude')
    expect(a.querySelector('.account-chip-name')?.textContent).toBe('alexmo') // 264: the local part on the chip, the email on hover
    expect(a.getAttribute('title')).toMatch(/^alexmo@mail\.test/)
    expect(a.querySelector('.account-chip-name')?.getAttribute('title')).toBeNull() // the chip's own title carries the details
    expect(a.querySelector('.account-chip-default')).not.toBeNull()
    expect(a.textContent).toContain('57%')
    const b = screen.getByRole('button', { name: /^moss@example-labs\.com/ })
    expect(b.querySelector('.account-chip-name')?.textContent).toBe('moss')
    expect(b.querySelector('.account-chip-default')).toBeNull()
  })

  it('a Codex chip shows the Codex mark, its usage, and on hover how many Codex agents run', async () => {
    const snap: CodexUsageSnapshot = { checkedAt: Date.now(), homes: [{ label: 'codex', dir: '~/.codex', agentsHere: true, reading: { ok: true, source: 'codex-rollout-undocumented', observedAt: Date.now(), stale: false, planType: 'pro', limitId: 'codex',
      windows: [{ windowMinutes: 300, usedPercent: 30, resetsAt: reset, expired: false }, { windowMinutes: 10080, usedPercent: 60, resetsAt: reset + 86400, expired: false }] } }] }
    ;(window as unknown as { workspace: unknown }).workspace = { codexUsage: vi.fn(async () => snap) }
    render(<CodexUsageChips rows={[row({ provider: 'codex', state: 'working' }), row({ provider: 'codex', paneId: 'p2', sessionId: 's2' }), row()]} />)
    await waitFor(() => expect(document.querySelector('.codex-usage-chip')).not.toBeNull())
    const c = document.querySelector('.codex-usage-chip') as HTMLElement
    expect(c.querySelector('[data-provider-mark]')?.getAttribute('data-provider-mark')).toBe('codex')
    expect(c.textContent).toContain('40%')
    expect(c.getAttribute('title')).toMatch(/2 Codex agents, 1 working/)
    // 264: and on the chip face, like the Claude chips.
    expect(c.querySelector('.account-chip-agents')?.textContent).toBe('2')
    expect(c.textContent).toContain('40% left')
  })

  it('judge 38690cf4 ("I still wanna see number of agents + that fill bar"): both on the chip face, at every width ≥ 1100 px', async () => {
    const chips = vi.fn(async () => ({ planUsageEnabled: true, chips: [chip({ id: 'a', email: 'alexmo@mail.test', workers: { live: 23, working: 5 } })] }))
    ;(window as unknown as { workspace: unknown }).workspace = { accounts: { chips } }
    render(<AccountChips rows={[row()]} />)
    const a = await screen.findByRole('button', { name: /^alexmo@mail\.test/ })
    expect(a.querySelector('.account-chip-agents')?.textContent).toBe('23')
    expect(a.querySelector('.account-chip-bar[role="meter"]')?.getAttribute('aria-valuenow')).toBe('57')
    // No width rule may hide them at the founder's 1512 px (the v1 of this lane hid the bar under 1700 px).
    const css = readFileSync(join(__dirname, 'AccountChips.css'), 'utf8')
    for (const m of css.matchAll(/@media \(max-width: (\d+)px\) \{([^}]*)\}/g)) {
      if (/account-chip-(bar|agents)/.test(m[2])) expect(Number(m[1])).toBeLessThan(1512)
    }
  })
})
