/** 510 (founder, 26 Oct, tmp/next191/510-accounts-chip/founder-screenshot.png: "Accounts · 5 ✳ alexmo@gma… 0% left",
 *  read as his new default "alexmo", which had 100 % left). Two accounts share the local part "alexmo": the new default
 *  is @icloud, the used-up previous ~/.claude account @gmail with no agents. The fold chip's headline is the lowest
 *  account IN USE (agents on it, or the default); an idle one heads it only when every account is idle, and stays in the
 *  popover. And an unknown or too-new reading never reads "0% left". */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AccountCapacity, AccountChip } from '../../../shared/accounts'
import type { CodexUsageHome } from '../../../shared/codex-usage'
import type { AgentPaneRow } from '../../stores/agentPaneStates'
import { AccountsFold } from './AccountsFold'
import { AccountPanel, claudeFoldAccount } from './AccountChips'
import { codexFoldAccount } from './CodexUsageChip'
import { publishFoldAccounts, resetFoldAccounts } from './accounts-fold'
import { chipIssue, chipPercentText } from './statusbar-v2-model'

const now = Date.now(), reset = Math.floor(now / 1000) + 4 * 86400
const chip = (over: Partial<AccountChip>): AccountChip => ({ id: 'x', label: 'X', isDefault: false, identity: 'verified', fpShort: 'abcd', sameAs: null, quota: null, workers: { live: 0, working: 0 }, ...over })
const withWeek = (left: number) => ({ observedAt: now, stale: false, windows: [{ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset, expired: false }], binding: null })
const row = (i: number, provider: 'claude' | 'codex', accountProfileId: string | null): AgentPaneRow =>
  ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd', projectName: 'HW', title: `pane ${i}`, displayName: `Agent ${i}`, state: 'idle', provider, accountProfileId } as AgentPaneRow)

// His accounts at 20:15 (accounts.list + accounts.capacity + each folder's identity, 26 Oct).
const GMAIL = chip({ id: 'acct_q7m2k9xz', label: 'Default Claude (previous account)', email: 'alexmo@mail.test', quota: withWeek(0), capacityLevel: { level: 'wall', why: 'week used up', rotated: 0, paused: false, laneHold: false },
  dirs: [{ id: 'acct_q7m2k9xz', label: 'Default Claude (previous account)' }, { id: 'acct_default_claude', label: 'Default Claude' }] })
const B88 = chip({ id: 'acct_k3v9p2wd', label: 'fixture-inbox', email: 'fixture-inbox@sample.invalid', usageError: true, workers: { live: 2, working: 1 },
  dirs: [{ id: 'acct_k3v9p2wd', label: 'fixture-inbox' }, { id: 'acct_w4n8c2pd', label: 'Claude MAX2' }] })
const MAX2_PREV = chip({ id: 'acct_ndv5k5nc', label: 'Claude MAX2 (previous account)', email: 'moss@example-labs.com', usageError: true, workers: { live: 1, working: 0 } })
const ALEXMO = chip({ id: 'acct_unjb9hnr', label: 'alexmo', email: 'alexmo@inbox.test', isDefault: true, quota: withWeek(94), workers: { live: 30, working: 6 } })
const CODEX = { label: 'codex', dir: '~/.codex', agentsHere: true, login: { kind: 'email', email: 'moss@example-labs.com' }, reading: { ok: true, source: 'codex-rollout-undocumented', observedAt: now - 60_000, stale: false, planType: 'pro', limitId: 'codex',
  windows: [{ windowMinutes: 300, usedPercent: 3, resetsAt: reset, expired: false }, { windowMinutes: 10080, usedPercent: 4, resetsAt: reset, expired: false }] } } as CodexUsageHome
const ROWS = [row(1, 'claude', 'acct_unjb9hnr'), row(2, 'claude', 'acct_unjb9hnr'), row(3, 'claude', 'acct_w4n8c2pd'), row(4, 'claude', 'acct_ndv5k5nc'), row(5, 'codex', null)]

function publish(chips: AccountChip[], rows = ROWS) {
  publishFoldAccounts('claude', chips.map((c) => claudeFoldAccount(c, chips.filter((o) => o !== c), rows)))
  publishFoldAccounts('codex', [codexFoldAccount(CODEX, now, rows.filter((r) => r.provider === 'codex'))])
}
const fold = () => screen.getByRole('button', { name: /^Accounts · / })

afterEach(() => resetFoldAccounts())

describe('510: the fold chip headlines the lowest account in use', () => {
  it('his 26 Oct accounts: "alexmo 94% left" (the default), never the idle used-up alexmo@mail.test; the popover still lists it at 0%', () => {
    render(<AccountsFold />)
    act(() => publish([GMAIL, B88, MAX2_PREV, ALEXMO]))
    expect(fold().textContent).toContain('Accounts · 5')
    expect(fold().querySelector('.account-chip-name-full')?.textContent).toBe('alexmo')
    expect(fold().querySelector('.account-chip-pct')?.textContent).toBe('94% left')
    expect(fold().getAttribute('title')).toBe('Accounts · 5 — lowest in use: alexmo@inbox.test · 94% left')
    fireEvent.click(fold())
    const gmail = within(screen.getByRole('dialog')).getByText('alexmo@mail.test').closest('li')!
    expect(gmail.querySelector('.accounts-fold-pct')?.textContent).toBe('0% left')
  })

  it('an idle account at 0 % heads the chip once agents move onto it, or when every account is idle', () => {
    render(<AccountsFold />)
    act(() => publish([GMAIL, ALEXMO], [...ROWS, row(9, 'claude', 'acct_default_claude')]))
    expect(fold().querySelector('.account-chip-name-full')?.textContent).toBe('alexmo@mail.test')
    act(() => { resetFoldAccounts(); publishFoldAccounts('claude', [GMAIL, chip({ id: 'b', label: 'b', email: 'b@x.com', quota: withWeek(50) })].map((c, _, all) => claudeFoldAccount(c, all.filter((o) => o !== c), []))) })
    // Alone with "b", its local part is its name again (264).
    expect(fold().querySelector('.account-chip-name-full')?.textContent).toBe('alexmo')
    expect(fold().querySelector('.account-chip-pct')?.textContent).toBe('0% left')
    expect(fold().getAttribute('title')).toBe('Accounts · 2 — lowest: alexmo@mail.test · 0% left')
  })
})

describe('510: an unknown or too-new reading never reads "0% left"', () => {
  it('no reading, a just-signed-in account with only a 5-hour sample, a usage error: "—" or the error, null left', () => {
    const fresh = chip({ id: 'new', label: 'alexmo', email: 'alexmo@inbox.test', isDefault: true, quota: { observedAt: now, stale: false, windows: [{ kind: 'five_hour', usedPercent: 0, leftPercent: 100, resetsAt: reset, expired: false }], binding: null } })
    for (const c of [chip({ id: 'none' }), fresh, chip({ id: 'err', usageError: true })]) {
      const a = claudeFoldAccount(c, [], [])
      expect([a.left, chipPercentText(c)], c.id).toEqual([null, c.usageError ? "can't read usage — sign in again" : '—'])
    }
    render(<AccountsFold />)
    act(() => publishFoldAccounts('claude', [chip({ id: 'none', isDefault: true }), fresh].map((c) => claudeFoldAccount(c, [], []))))
    expect(fold().querySelector('.account-chip-pct')?.textContent).toBe('—')
  })

  it('the panel: a gauge with no week reading is "unknown", its bar empty, never "0 % left"', () => {
    const capacity = { id: 'new', label: 'alexmo', fpShort: 'nqsc', profileIds: ['new'], weekLeftPercent: null, fiveHourLeftPercent: null, samples: 1,
      gauge: { observedAt: now, stale: false, weekResetsAt: null, fiveHourResetsAt: null, weekResetSince: null, fiveHourResetSince: null, attemptedAt: now, error: null },
      budget: { tokens: null, low: null, high: null, intervals: 0, r2: null, confidence: 'none' }, burn: { pctPerHour15: null, pctPerHour60: null, tokensPerMinute15: 0, tokensPerMinute60: 0 },
      wallAt: null, fiveHourFillsAt: null, tokensLeft: null, budget5h: { tokens: null, low: null, high: null, intervals: 0, confidence: 'none' }, checks: [], text: '' } as unknown as AccountCapacity
    render(<AccountPanel chip={chip({ id: 'new', label: 'alexmo', email: 'alexmo@inbox.test' })} others={[]} capacity={capacity} onChanged={() => {}} />)
    const meters = screen.getAllByRole('meter')
    expect(meters.map((m) => m.getAttribute('aria-label'))).toEqual(['Week: no reading', '5-hour: no reading'])
    expect(document.body.textContent).not.toMatch(/\b0 ?% left/)
  })
})

describe('510 r3: no usage to show is an icon, its sentence in the label (card a19d7128)', () => {
  const why = "can't read usage — Workspace retries within the hour; Settings → Accounts → Sign in again if it keeps failing"
  it('chipIssue: a failed read, a folder not signed in; a reading wins over a signed-out folder', () => {
    expect(chipIssue(chip({ usageError: true }))).toBe('unreadable')
    expect(chipIssue(chip({ identity: 'signed-out' }))).toBe('sign-in')
    expect(chipIssue(chip({ identity: 'signed-out', usageError: true }))).toBe('sign-in')
    expect(chipIssue(chip({ identity: 'signed-out', quota: withWeek(40) }))).toBeNull()
    expect([chipIssue(chip({})), chipIssue(ALEXMO)]).toEqual([null, null])
  })

  it('the fold chip, every account unreadable: the icon labelled with the sentence, no words; the popover keeps them', () => {
    render(<AccountsFold />)
    act(() => publishFoldAccounts('claude', [B88, MAX2_PREV].map((c, _, all) => claudeFoldAccount(c, all.filter((o) => o !== c), ROWS))))
    expect(within(fold()).getByRole('img', { name: why })).toBeTruthy()
    expect(fold().querySelector('.account-chip-pct'), 'no words in the %\'s place').toBeNull()
    fireEvent.click(fold())
    expect(within(screen.getByRole('dialog')).getAllByText("can't read usage — sign in again")).toHaveLength(2)
  })

  it('the panel says the sentence and what to do', () => {
    render(<AccountPanel chip={MAX2_PREV} others={[]} capacity={null} onChanged={() => {}} />)
    expect(screen.getByText(why)).toBeTruthy()
    render(<AccountPanel chip={chip({ id: 'out', label: 'out', identity: 'signed-out' })} others={[]} capacity={null} onChanged={() => {}} />)
    expect(screen.getByText('not signed in — Settings → Accounts → Sign in')).toBeTruthy()
  })
})
