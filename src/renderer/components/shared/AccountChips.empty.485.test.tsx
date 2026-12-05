import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountChips } from './AccountChips'
import { CodexUsageChips } from './CodexUsageChip'
import type { AccountChip } from '../../../shared/accounts'
import type { CodexUsageSnapshot } from '../../../shared/codex-usage'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

/**
 * 485 A6 (the agent (2), AUDIT.md "One chip, one counter"): a status-bar account chip with no reading showed an empty
 * usage bar and "—", and one with no agents "👤 0" (`alexmo ▬ — 👤 0`). With no reading the chip is its mark and its name;
 * why is in the chip's hover. No live agents, no count. A chip with a reading is unchanged.
 */
const reset = Math.floor(Date.now() / 1000) + 3600
const week = (left: number) => ({ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset, expired: false })
const chip = (over: Partial<AccountChip>): AccountChip => ({ id: 'a', label: 'Default Claude', isDefault: false, identity: 'verified', fpShort: 'abcd', sameAs: null,
  quota: { observedAt: Date.now(), stale: false, windows: [week(57)], binding: week(57) }, workers: { live: 3, working: 1 }, ...over })
const row = (over: Partial<AgentPaneRow> = {}): AgentPaneRow => ({ sessionId: 's1', tabId: 't', paneId: 'p', projectId: null, projectName: null, title: 'a', state: 'idle', provider: 'claude', ...over })
const parts = (c: Element) => ({ bar: !!c.querySelector('.account-chip-bar'), left: c.querySelector('.account-chip-left')?.textContent ?? null, agents: c.querySelector('.account-chip-agents')?.textContent ?? null })
afterEach(() => { delete (window as unknown as { workspace?: unknown }).workspace })

describe('485 A6 · an account chip with nothing to say says nothing', () => {
  it('Claude: no reading and no agents → mark and name only, why in the hover; a reading keeps bar, % and count', async () => {
    const chips = vi.fn(async () => ({ planUsageEnabled: true, chips: [chip({ id: 'a', email: 'alexmo@mail.test', quota: null as never, workers: { live: 0, working: 0 } }), chip({ id: 'b', email: 'moss@example-labs.com' })] }))
    ;(window as unknown as { workspace: unknown }).workspace = { accounts: { chips } }
    render(<AccountChips rows={[row()]} />)
    const empty = await screen.findByRole('button', { name: /^alexmo@mail\.test/ })
    expect(parts(empty)).toEqual({ bar: false, left: null, agents: null })
    expect(empty.querySelector('.account-chip-name')?.textContent).toBe('alexmo')
    expect(empty.getAttribute('title'), 'why there is no %').toMatch(/week: no plan reading yet/)
    expect(parts(screen.getByRole('button', { name: /^moss@example-labs\.com/ }))).toEqual({ bar: true, left: '57% left', agents: '3' })
  })

  it('Codex: usage unknown and no agents → mark and name only, why in the hover', async () => {
    const snap: CodexUsageSnapshot = { checkedAt: Date.now(), homes: [{ label: 'work', dir: '~/.codex-work', agentsHere: true, reading: { ok: false, why: 'no-reading', observedAt: null } }] }
    ;(window as unknown as { workspace: unknown }).workspace = { codexUsage: vi.fn(async () => snap) }
    render(<CodexUsageChips rows={[row()]} />)
    await waitFor(() => expect(document.querySelector('.codex-usage-chip')).not.toBeNull())
    const c = document.querySelector('.codex-usage-chip')!
    expect(parts(c)).toEqual({ bar: false, left: null, agents: null })
    expect(c.getAttribute('title'), 'why there is no %').toMatch(/usage unknown: no Codex session here has reported usage yet/)
  })
})
