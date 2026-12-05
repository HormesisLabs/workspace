/** 444 (founder, 18 Oct: "can't see all the accounts used"; rulings 2–3; the agent: his exact 3 Claude + 1 Codex): the fold
 *  chip names the most urgent account, and its popover lists every account — provider mark, whole identity, % left,
 *  reset, the agents on it. The chips' names are the founder's labels; a label Workspace made up gives way to the email. */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AccountChip } from '../../../shared/accounts'
import type { CodexUsageHome } from '../../../shared/codex-usage'
import type { AgentPaneRow } from '../../stores/agentPaneStates'
import { AccountsFold } from './AccountsFold'
import { claudeFoldAccount } from './AccountChips'
import { codexFoldAccount } from './CodexUsageChip'
import { mostUrgent, publishFoldAccounts, resetFoldAccounts, type FoldAccount } from './accounts-fold'
import { chipLabel, isGeneratedLabel } from './statusbar-v2-model'

const now = Date.now(), reset = Math.floor(now / 1000) + 50 * 60
const chip = (over: Partial<AccountChip>): AccountChip => ({ id: 'x', label: 'X', isDefault: false, identity: 'verified', fpShort: 'abcd', sameAs: null, quota: null, workers: { live: 0, working: 0 }, ...over })
const withWeek = (left: number) => ({ observedAt: now, stale: false, windows: [{ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset, expired: false }], binding: null })
const row = (i: number, name: string, provider: 'claude' | 'codex', accountProfileId: string | null): AgentPaneRow =>
  ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd', projectName: 'HW', title: `pane ${i}`, displayName: name, state: 'idle', provider, accountProfileId } as AgentPaneRow)

// His set: Default Claude + its "(previous account)" twin are one account (main's one chip, two folders).
const PREV = chip({ id: 'acct_q7m2k9xz', label: 'Default Claude (previous account)', email: 'alexmo@mail.test', quota: withWeek(100), dirs: [{ id: 'acct_q7m2k9xz', label: 'Default Claude (previous account)' }, { id: 'acct_default_claude', label: 'Default Claude' }] })
const MAX2 = chip({ id: 'acct_max2', label: 'Claude MAX2', email: 'moss@example-labs.com', quota: withWeek(80) })
const B88 = chip({ id: 'acct_b88', label: 'fixture-inbox', email: 'fixture-inbox@sample.invalid', quota: withWeek(2), capacityLevel: { level: 'wall', why: 'wall in 50 min', rotated: 0, paused: false, laneHold: false } })
const CODEX: CodexUsageHome = { label: 'codex', dir: '~/.codex', agentsHere: true, login: { kind: 'email', email: 'moss@example-labs.com' }, reading: { ok: true, source: 'codex-rollout-undocumented', observedAt: now - 60_000, stale: false, planType: 'pro', limitId: 'codex',
  windows: [{ windowMinutes: 300, usedPercent: 3, resetsAt: reset + 3 * 3600, expired: false }, { windowMinutes: 10080, usedPercent: 4, resetsAt: reset + 4 * 86400, expired: false }] } } as CodexUsageHome
const ROWS = [row(1, 'Nora F.', 'claude', null), row(2, 'Zoe D.', 'claude', 'acct_q7m2k9xz'), row(3, 'Uma H.', 'claude', 'acct_b88'), row(4, 'Leo M.', 'claude', 'acct_b88'), row(5, 'Quill Z.', 'codex', null)]

function founderAccounts(): FoldAccount[] {
  const claude = [PREV, MAX2, B88]
  return [...claude.map((c) => claudeFoldAccount(c, claude.filter((o) => o !== c), ROWS)), codexFoldAccount(CODEX, now, ROWS.filter((r) => r.provider === 'codex'))]
}

afterEach(() => resetFoldAccounts())

describe('444 · names', () => {
  it("the founder's own label; a Workspace-made one gives way to the email's local part", () => {
    expect(isGeneratedLabel('Default Claude')).toBe(true)
    expect(isGeneratedLabel('Default Claude (previous account)')).toBe(true)
    expect(isGeneratedLabel('Claude MAX2')).toBe(false)
    expect([PREV, MAX2, B88].map((c) => chipLabel(c, [PREV, MAX2, B88].filter((o) => o !== c)))).toEqual(['alexmo', 'Claude MAX2', 'fixture-inbox'])
  })

  it('his 3 + 1 as the fold sees them: one entry per account, the right agents on each, the 2 % one most urgent', () => {
    const all = founderAccounts()
    expect(all.map((a) => [a.provider, a.name, a.left, a.agents])).toEqual([
      ['claude', 'alexmo', 100, ['Nora F.', 'Zoe D.']], // the default folder's pane counts: one account, two folders
      ['claude', 'Claude MAX2', 80, []],
      ['claude', 'fixture-inbox', 2, ['Uma H.', 'Leo M.']],
      ['codex', 'moss', 96, ['Quill Z.']],
    ])
    expect(all.map((a) => a.full)).toEqual(['alexmo@mail.test', 'Claude MAX2 · moss@example-labs.com', 'fixture-inbox@sample.invalid', 'Codex · moss@example-labs.com'])
    expect(mostUrgent(all)?.name).toBe('fixture-inbox')
  })

  it('most urgent: the lowest reading; an account with no reading never outranks one with a reading', () => {
    const a = (name: string, left: number | null) => ({ key: name, provider: 'claude', name, full: name, left, pct: '', tone: 'normal', stale: false, reset: null, agents: [] }) as FoldAccount
    expect(mostUrgent([a('none', null), a('fifty', 50), a('ten', 10)])?.name).toBe('ten')
    expect(mostUrgent([a('none', null), a('fifty', 50)])?.name).toBe('fifty')
    expect(mostUrgent([])).toBeNull()
  })
})

describe('444 · the fold chip and its popover', () => {
  it('"Accounts · 4" with the most urgent account\'s mark, name and %; the popover lists every account', () => {
    render(<AccountsFold />)
    act(() => { publishFoldAccounts('claude', founderAccounts().filter((a) => a.provider === 'claude')); publishFoldAccounts('codex', founderAccounts().filter((a) => a.provider === 'codex')) })
    const chipButton = screen.getByRole('button', { name: /^Accounts · 4/ })
    // "+3" shows instead of "Accounts · 4" only on narrow bars (fit step 8+, CSS).
    expect(chipButton.textContent).toBe('Accounts · 4fixture-inbox2% left+3')
    expect(chipButton.querySelector('[data-provider-mark]')?.getAttribute('data-provider-mark')).toBe('claude')
    expect(chipButton.getAttribute('data-capacity')).toBe('wall')
    fireEvent.click(chipButton)
    const dialog = screen.getByRole('dialog', { name: 'Accounts · 4' })
    const rows = within(dialog).getAllByRole('listitem')
    // Lowest first; each row: mark, name, whole identity, % left, reset, agents.
    expect(rows.map((r) => [r.querySelector('[data-provider-mark]')?.getAttribute('data-provider-mark'), r.querySelector('b')?.textContent, r.querySelector('.accounts-fold-pct')?.textContent])).toEqual([
      ['claude', 'fixture-inbox', '2% left'], ['claude', 'Claude MAX2', '80% left'], ['codex', 'moss', '96% left'], ['claude', 'alexmo', '100% left'],
    ])
    expect(rows[0].getAttribute('data-urgent')).toBe('true')
    expect(rows[0].querySelector('.accounts-fold-full')?.textContent).toBe('fixture-inbox@sample.invalid')
    expect(rows[0].querySelector('.accounts-fold-reset')?.textContent).toMatch(/^↻ \d\d:\d\d( [AP]M)?$/) // the locale's clock (formatReset)
    expect(rows[0].querySelector('.accounts-fold-agents')?.textContent).toBe('2 agents: Uma H., Leo M.')
    expect(rows[1].querySelector('.accounts-fold-full')?.textContent).toBe('Claude MAX2 · moss@example-labs.com')
    expect(rows[1].querySelector('.accounts-fold-agents')?.textContent).toBe('no agents')
    expect(rows[2].querySelector('.accounts-fold-full')?.textContent).toBe('Codex · moss@example-labs.com')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('no accounts: no fold chip', () => {
    const { container } = render(<AccountsFold />)
    expect(container.innerHTML).toBe('')
  })
})
