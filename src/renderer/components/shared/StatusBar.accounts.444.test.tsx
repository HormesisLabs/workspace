/** 444 (founder, 18 Oct, founder-screenshot.png: "ar… 100%", "moss 80%", the Codex chip "moss 9…" cut mid-number, and a
 *  third Claude account — the 2 % one — out of sight: "can't see all the accounts used"). The real status bar, real CSS in
 *  the app's order, laid out in headless Chromium after the real `fitStatusBar`, at 760 / 800 / 960 / 1024 / 1512 px, dark and light,
 *  public and founder builds, with 1, 3 (his layout: 2 Claude + 1 Codex), 5 accounts, and his exact 3 + 1 set (the agent):
 *   - every account shows: its own chip, or — when they don't all fit — ONE "Accounts · N" chip; never a half-visible chip;
 *   - on a chip the % is whole and the name readable (the founder's label; a Workspace-made one gives way to the email);
 *     the provider mark stays;
 *   - the most urgent account (lowest % left) is never the one out of sight: its chip shows, or the fold chip names it;
 *   - 453 (ruling 6): the accounts are the bar's centre segment, between the notice's and the right one, which ends the
 *     bar (StatusBar.unfold.453.test.tsx pins how the room is dealt between the three). */
import { act, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { StatusBar } from './StatusBar'
import { fitStatusBar } from './statusbar-fit'
import { resetFoldAccounts } from './accounts-fold'
import { notificationCenter } from '../../stores/notificationCenter'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { EMPTY_HEALTH_REPORT } from '../../../shared/workspace-health'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'

const build = vi.hoisted(() => ({ founder: false }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  const FEATURES = { ...m.FEATURES }
  // Founder builds flip these three (founder-build.mjs); a getter so one file renders both builds.
  for (const k of ['founderTools', 'officialProviderMarks', 'agentGraphs'] as const) Object.defineProperty(FEATURES, k, { get: () => build.founder || m.FEATURES[k], enumerable: true })
  return { ...m, FEATURES }
})

const GB = 1024 ** 3
const now = Date.now(), reset = Math.floor(now / 1000)
const week = (left: number) => ({ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset + 50 * 60, expired: false })
const claude = (id: string, label: string, email: string, left: number, live: number, extra: Record<string, unknown> = {}) => ({
  id, label, isDefault: false, identity: 'verified', fpShort: 'abcd', sameAs: null, email, plan: 'Claude Max',
  quota: { observedAt: now, stale: false, windows: [week(left)], binding: week(left) }, workers: { live, working: Math.min(2, live) }, ...extra,
})
const codex = (email: string, used: number) => ({ checkedAt: now, homes: [{ label: 'codex', dir: '~/.codex', agentsHere: true, login: { kind: 'email', email }, reading: { ok: true, source: 'codex-rollout-undocumented', observedAt: now - 60_000, stale: false, planType: 'pro', limitId: 'codex',
  windows: [{ windowMinutes: 300, usedPercent: 3, resetsAt: reset + 3 * 3600, expired: false }, { windowMinutes: 10080, usedPercent: used, resetsAt: reset + 4 * 86400, expired: false }] } }] })
const WIDTHS = [760, 800, 960, 1024, 1512]
const NO_CODEX = { checkedAt: now, homes: [] }

type Account = { name: string; provider: 'claude' | 'codex'; pct: number }
type AccountSet = { name: string; chips: unknown[]; codex: unknown; accounts: Account[] }
// His exact set (the agent, 18 Oct): "Default Claude" and "Default Claude (previous account)" are ONE account (one fingerprint, main's
// one chip with two folders), "Claude MAX2" 80 %, "fixture-inbox" 2 % (its wall in ~50 min), and Codex.
const FOUNDER: AccountSet = { name: 'founder 3+1', chips: [
  claude('acct_q7m2k9xz', 'Default Claude (previous account)', 'alexmo@mail.test', 100, 9, { isDefault: true, dirs: [{ id: 'acct_q7m2k9xz', label: 'Default Claude (previous account)' }, { id: 'acct_default_claude', label: 'Default Claude' }] }),
  claude('acct_max2', 'Claude MAX2', 'moss@example-labs.com', 80, 14),
  claude('acct_b88', 'fixture-inbox', 'fixture-inbox@sample.invalid', 2, 23, { capacityLevel: { level: 'wall', why: 'wall in 50 min', rotated: 0, paused: false, laneHold: false } }),
], codex: codex('moss@example-labs.com', 4), accounts: [
  { name: 'alexmo', provider: 'claude', pct: 100 }, { name: 'Claude MAX2', provider: 'claude', pct: 80 }, { name: 'fixture-inbox', provider: 'claude', pct: 2 }, { name: 'moss', provider: 'codex', pct: 96 },
] }
const SETS: AccountSet[] = [
  { name: '1 account', chips: [claude('a', 'Work', 'alexmo@mail.test', 64, 5)], codex: NO_CODEX, accounts: [{ name: 'Work', provider: 'claude', pct: 64 }] },
  { name: '3 accounts (2 Claude + 1 Codex)', chips: [claude('a', 'Default Claude', 'alexmo@mail.test', 100, 9, { isDefault: true }), claude('b', 'Claude MAX2', 'moss@example-labs.com', 80, 14)], codex: codex('moss@example-labs.com', 9),
    accounts: [{ name: 'alexmo', provider: 'claude', pct: 100 }, { name: 'Claude MAX2', provider: 'claude', pct: 80 }, { name: 'moss', provider: 'codex', pct: 91 }] },
  { name: '5 accounts (4 Claude + 1 Codex)', chips: [claude('a', 'Personal', 'alexmo@mail.test', 71, 3, { isDefault: true }), claude('b', 'Claude MAX2', 'moss@example-labs.com', 80, 14), claude('c', 'Team Pro', 'team@example-labs.com', 8, 2), claude('d', 'Spare', 'spare@example-labs.com', 55, 0)], codex: codex('moss@example-labs.com', 30),
    accounts: [{ name: 'Personal', provider: 'claude', pct: 71 }, { name: 'Claude MAX2', provider: 'claude', pct: 80 }, { name: 'Team Pro', provider: 'claude', pct: 8 }, { name: 'Spare', provider: 'claude', pct: 55 }, { name: 'moss', provider: 'codex', pct: 70 }] },
  FOUNDER,
]
const pane = (i: number, state: string, provider: string, accountProfileId: string | null) => ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd1', projectName: 'HW', title: `a${i}`, state, provider, accountProfileId })
const PANES = [pane(0, 'blocked', 'claude', 'b'), pane(1, 'awaiting', 'claude', 'a'), ...[2, 3, 4].map(i => pane(i, 'working', 'claude', 'a')), pane(5, 'monitoring', 'claude', 'a'),
  ...Array.from({ length: 12 }, (_, i) => pane(10 + i, 'idle', 'claude', 'b')), pane(40, 'working', 'codex', null), pane(41, 'idle', 'codex', null)]
const HOST = { level: 'amber', load1: 11.4, cores: 12, freeDisk: 21 * GB, availableMem: 5.1 * GB, reclaimableBytes: 0, deletableBytes: 0, preview: [], lastRun: null, incomplete: false, totalMem: 36 * GB, swapUsed: 0, swapTotal: 0, memPressure: 'ok', top: [] }

async function barMarkup(set: AccountSet, founder: boolean): Promise<string> {
  build.founder = founder
  resetFoldAccounts()
  ;(window as unknown as { workspace: unknown }).workspace = {
    agentPanes: vi.fn(async () => PANES), accounts: { chips: vi.fn(async () => ({ planUsageEnabled: true, chips: set.chips })), capacity: vi.fn(async () => ({ accounts: [] })), onChanged: () => () => {} },
    codexUsage: vi.fn(async () => set.codex), archive: { counts: vi.fn(async () => ({ total: 3, pty: { level: 'ok', used: 10, limit: 100 } })) },
    judge: { list: vi.fn(async () => ({ cards: [] })), onUpdated: () => () => {} },
  }
  const finding = { id: 'f1', invariant: 'host-load', code: 'x', severity: 'amber', title: 'Host amber', detail: '', evidence: [], subject: {}, since: now, firstSeenAt: now, lastSeenAt: now, actions: [] }
  workspaceHealthStore.set({ ...EMPTY_HEALTH_REPORT, evaluatedAt: now, status: 'amber', counts: { red: 0, amber: 1 }, findings: [finding], host: HOST } as never)
  notificationCenter.record({ id: 'n-ask', severity: 'warn', title: 'Uma H. needs your answer', pending: true, createdAt: now - 20_000, attentionKey: 'k', intendedResponder: { kind: 'human', basis: 'question', reason: 'r' } } as never)
  const bar = render(<StatusBar />)
  await act(async () => { await new Promise(r => setTimeout(r, 2600)) }) // the pane poll + the account, Codex, judge and archive fetches
  const html = bar.container.innerHTML
  bar.unmount(); workspaceHealthStore.set(EMPTY_HEALTH_REPORT); notificationCenter.reset(); resetFoldAccounts()
  return html
}

type Shown = { fold: boolean; word: string; provider: string; name: string; nameW: number; nameCut: boolean; pct: string; pctWhole: boolean; clipped: boolean; mark: boolean }
type Seg = { l: number; r: number }
type Result = { level: number; acct: string; overflow: number; chips: Shown[]; leadShown: boolean; left: Seg; centre: Seg; right: Seg; start: number; end: number; gap: number }

describe.skipIf(!chromiumBinary)('444: every account on the status bar, whole or folded (Chromium)', () => {
  it('1, 3, 5 accounts and his 3 + 1, at 760 / 800 / 960 / 1024 / 1512, dark and light, public and founder', async () => {
    const pages: Array<{ set: AccountSet; founder: boolean; markup: string; css: string }> = []
    for (const founder of [false, true]) for (const set of SETS) {
      const markup = await barMarkup(set, founder)
      // Two or more accounts: the fold chip is rendered (hidden until the fold step); one account is its own chip.
      expect.soft(markup.includes('accounts-fold-slot'), `${set.name}: fold chip rendered`).toBe(set.accounts.length > 1)
      pages.push({ set, founder, markup, css: await appCss(markup) })
    }
    const inputs = pages.flatMap(p => WIDTHS.flatMap(width => (['dark', 'light'] as const).map(mode => ({ width, height: 160, mode, markup: p.markup, css: p.css,
      fit: fitStatusBar.toString() }))))
    const results = inChromium<Result>(inputs, `
      await page.setContent('<!doctype html><html data-theme="' + input.mode + '"><head><style>' + input.css + '</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div id="s">' + input.markup + '</div></body></html>')
      await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
      return await page.evaluate(() => {
        const f = document.querySelector('footer')
        const level = window.fitStatusBar(f), fr = f.getBoundingClientRect()
        const shown = (e) => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden'
        // At the minimum the name shows its first 6 characters + "…" (its data-short), the whole name stays its text.
        const visible = (n) => n.firstElementChild && getComputedStyle(n.firstElementChild).display === 'none' ? n.dataset.short : n.textContent
        const chips = [...f.querySelectorAll('.account-chip')].filter(shown).map(c => {
          const r = c.getBoundingClientRect(), box = (c.closest('.account-chips') ?? c.closest('.account-chip-slot')).getBoundingClientRect()
          const name = c.querySelector('.account-chip-name'), pct = c.querySelector('.account-chip-pct'), mark = c.querySelector('[data-provider-mark]')
          return { fold: c.classList.contains('accounts-fold'), word: c.querySelector('.accounts-fold-word')?.textContent ?? '', provider: mark?.getAttribute('data-provider-mark') ?? '',
            name: shown(name) ? visible(name) : '', nameW: shown(name) ? name.getBoundingClientRect().width : 0, nameCut: shown(name) && name.scrollWidth > name.clientWidth + 0.5, pct: shown(pct) ? pct.innerText.replace(/\\s+/g, ' ').trim() : '',
            pctWhole: shown(pct) && pct.scrollWidth <= pct.clientWidth + 0.5 && pct.getBoundingClientRect().right <= r.right + 0.5,
            clipped: c.scrollWidth > c.clientWidth + 0.5 || r.right > box.right + 0.5 || r.left < box.left - 0.5 || r.right > fr.right + 0.5, mark: shown(mark) }
        })
        // 453: the three segments — the notice's box, the accounts' box, everything after it.
        const box = f.querySelector('.statusbar-accounts'), lead = f.querySelector('.statusbar-lead'), R = (e) => e.getBoundingClientRect()
        const after = []; for (let e = box.nextElementSibling; e; e = e.nextElementSibling) if (e.getClientRects().length && R(e).width > 0) after.push(e)
        const cs = getComputedStyle(f)
        return { level, acct: f.getAttribute('data-acct') ?? '', overflow: f.scrollWidth - f.clientWidth, chips, leadShown: lead.getClientRects().length > 0, left: { l: R(lead).left, r: R(lead).right }, centre: { l: R(box).left, r: R(box).right },
          right: { l: Math.min(...after.map(e => R(e).left)), r: Math.max(...after.map(e => R(e).right)) }, start: fr.left + parseFloat(cs.paddingLeft), end: fr.right - parseFloat(cs.paddingRight), gap: parseFloat(cs.columnGap) || 0 }
      })`)
    const rows: string[] = []
    results.forEach((r, i) => {
      const { width, mode } = inputs[i], { set, founder } = pages[Math.floor(i / (WIDTHS.length * 2))]
      const at = `${set.name}, ${founder ? 'founder' : 'public'}, ${width}px ${mode} (right ${r.level}, accounts ${r.acct || '0'})`
      const FOLD = ['f1', 'f2', 'f3', 'min']
      rows.push(`${at}: ${r.chips.map(c => c.fold ? `[${c.word} · ${c.provider} ${c.name} ${c.pct}]` : `[${c.provider} ${c.name} ${c.pct}]`).join(' ')}`)
      const urgent = set.accounts.reduce((a, b) => (b.pct < a.pct ? b : a))
      const fold = r.chips.filter(c => c.fold), single = r.chips.filter(c => !c.fold)
      // Never a half-visible chip; every shown chip keeps its mark and its whole %.
      // Soft: one run reports every case that fails, not only the first.
      for (const c of r.chips) {
        expect.soft(c.clipped, `${at}: ${c.name} clipped`).toBe(false)
        expect.soft(c.pctWhole, `${at}: ${c.name} % whole ("${c.pct}")`).toBe(true)
        expect.soft(c.mark, `${at}: ${c.name} provider mark`).toBe(true)
        // A readable name on every chip, at every width (ruling 3: no exemption): whole, cut after a few letters, or at
        // the minimum its first 6 characters + "…" — never "ar…".
        expect.soft(c.name, `${at}: a name on the chip`).not.toBe('')
        if (c.nameCut) expect.soft(c.nameW, `${at}: ${c.name} cut but readable (${c.nameW} px)`).toBeGreaterThanOrEqual(40)
        if (c.name.endsWith('…')) expect.soft(Array.from(c.name).length, `${at}: "${c.name}" keeps 6 characters`).toBeGreaterThanOrEqual(7)
      }
      expect.soft(r.overflow, `${at}: overflow`).toBeLessThanOrEqual(0)
      // 453 (ruling 6): the accounts in their own segment, between the left one and the right one, which ends the bar.
      // 453 r3 ruling 1: with no notice and no strip the left segment is gone and the accounts start the bar.
      if (r.leadShown) {
        expect.soft(r.left.l, `${at}: the left segment starts the bar`).toBeCloseTo(r.start, 0)
        expect.soft(r.centre.l - r.left.r, `${at}: left | accounts`).toBeCloseTo(r.gap, 0)
      } else expect.soft(r.centre.l, `${at}: no notice: the accounts start the bar`).toBeCloseTo(r.start, 0)
      expect.soft(r.right.l - r.centre.r, `${at}: accounts | right`).toBeCloseTo(r.gap, 0)
      expect.soft(r.right.r, `${at}: the right segment ends the bar`).toBeCloseTo(r.end, 0)
      if (fold.length) {
        // Folded: ONE chip, no account chip beside it, naming the most urgent account.
        expect.soft([fold.length, single.length], `${at}: one fold chip, nothing else`).toEqual([1, 0])
        expect.soft(FOLD, `${at}: folded only at the accounts' fold steps`).toContain(r.acct)
        expect.soft(fold[0].word, at).toBe(`Accounts · ${set.accounts.length}`)
        expect.soft(fold[0].provider, `${at}: the urgent account's mark`).toBe(urgent.provider)
        expect.soft(urgent.name.startsWith(fold[0].name.replace(/…$/, '')), `${at}: names "${fold[0].name}" for ${urgent.name}`).toBe(true)
        expect.soft(fold[0].pct.replace(/ left$/, ''), `${at}: the lowest %`).toBe(`${urgent.pct}%`)
      } else {
        // Every account its own chip, in order, each saying its own name and %.
        expect.soft(single.map(c => [c.provider, c.pct.replace(/ left$/, '')]), at).toEqual(set.accounts.map(a => [a.provider, `${a.pct}%`]))
        single.forEach((c, k) => expect.soft(set.accounts[k].name.startsWith(c.name.replace(/…$/, '')), `${at}: "${c.name}" for ${set.accounts[k].name}`).toBe(true))
        if (set.accounts.length > 1) expect.soft(FOLD.slice(0, 3), `${at}: unfolded below the fold steps`).not.toContain(r.acct)
      }
    })
    // HW's vitest hides console output: the matrix goes to a file when asked for.
    if (process.env.ACCOUNTS444_OUT) writeFileSync(process.env.ACCOUNTS444_OUT, results.map((r, i) => `${rows[i]} · overflow ${r.overflow}`).join('\n') + '\n')
    // At his 1512 px the 1- and 3-account bars show every chip whole, names in full.
    for (const [i, r] of results.entries()) {
      const { width } = inputs[i], { set } = pages[Math.floor(i / (WIDTHS.length * 2))]
      if (width === 1512 && set.accounts.length <= 3) {
        expect(r.chips.some(c => c.fold), `${set.name} 1512: not folded`).toBe(false)
        expect(r.chips.map(c => c.name), `${set.name} 1512: whole names`).toEqual(set.accounts.map(a => a.name))
      }
    }
  }, 300_000)
})
