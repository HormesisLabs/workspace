/** 510 (founder, 26 Oct, tmp/next191/510-accounts-chip/founder-screenshot.png): his five accounts folded into "Accounts · 5".
 *  Two of them said "can't read usage — sign in again", 252 px each at the narrowest unfolded step, and his saved accounts
 *  width (790 px) capped the segment. r3 (card a19d7128: "communicated more shortly or through icons"): an unreadable
 *  account is an icon in the %'s place, never wider than the same chip with a reading. r2: the saved width is a floor.
 *  The real status bar and the app's CSS, measured in Chromium. */
import { describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { createElement } from 'react'
import { StatusBar } from './StatusBar'
import { fitStatusBar } from './statusbar-fit'
import { resetFoldAccounts } from './accounts-fold'
import { reportsStore } from '../../stores/reports'
import { notificationCenter } from '../../stores/notificationCenter'
import { HEALTH_NOTICE, MONITOR_REPORT } from './statusbar-453.testutil'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'

const now = Date.now(), reset = Math.floor(now / 1000) + 4 * 86400
const week = (left: number) => ({ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset, expired: false })
const claude = (id: string, label: string, email: string, left: number | null, live: number, extra: Record<string, unknown> = {}) => ({
  id, label, isDefault: false, identity: 'verified', fpShort: 'abcd', sameAs: null, email, plan: 'Claude Max',
  quota: left === null ? null : { observedAt: now, stale: false, windows: [week(left)], binding: week(left) }, workers: { live, working: Math.min(2, live) }, ...extra,
})
/** His accounts at 20:15, the two unreadable ones as real (non-timeout) failures. */
const CHIPS = [
  claude('acct_q7m2k9xz', 'Default Claude (previous account)', 'alexmo@mail.test', 0, 0, { dirs: [{ id: 'acct_q7m2k9xz', label: 'Default Claude (previous account)' }, { id: 'acct_default_claude', label: 'Default Claude' }] }),
  claude('acct_k3v9p2wd', 'fixture-inbox', 'fixture-inbox@sample.invalid', null, 2, { usageError: true, dirs: [{ id: 'acct_k3v9p2wd', label: 'fixture-inbox' }, { id: 'acct_w4n8c2pd', label: 'Claude MAX2' }] }),
  claude('acct_ndv5k5nc', 'Claude MAX2 (previous account)', 'moss@example-labs.com', null, 1, { usageError: true }),
  claude('acct_unjb9hnr', 'alexmo', 'alexmo@inbox.test', 94, 30, { isDefault: true }),
]
/** The same five with both reads OK (their last readings kept through a timeout, d1ae7163). */
const READ_OK = CHIPS.map((c) => (c as { usageError?: boolean }).usageError ? claude(c.id, c.label, c.email, c.id === 'acct_k3v9p2wd' ? 60 : 40, c.workers.live, { dirs: (c as { dirs?: unknown }).dirs }) : c)
const CODEX = { checkedAt: now, homes: [{ label: 'codex', dir: '~/.codex', agentsHere: true, login: { kind: 'email', email: 'moss@example-labs.com' }, reading: { ok: true, source: 'codex-rollout-undocumented', observedAt: now - 60_000, stale: false, planType: 'pro', limitId: 'codex',
  windows: [{ windowMinutes: 300, usedPercent: 3, resetsAt: reset, expired: false }, { windowMinutes: 10080, usedPercent: 4, resetsAt: reset, expired: false }] } }] }
const pane = (i: number, provider: string, acct: string | null) => ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd1', projectName: 'HW', title: `a${i}`, state: 'idle', provider, accountProfileId: acct })
const PANES = [...Array.from({ length: 30 }, (_, i) => pane(i, 'claude', 'acct_unjb9hnr')), pane(40, 'claude', 'acct_w4n8c2pd'), pane(41, 'claude', 'acct_k3v9p2wd'), pane(42, 'claude', 'acct_ndv5k5nc'), pane(43, 'codex', null)]
const LADDER = ['', '1', '2', '3', '4', '5']

/** His bar: `lead` adds his failing monitor (the Monitors chip) and a notice, as on 22 Oct (453). */
async function markup(chips: unknown[] = CHIPS, lead = false): Promise<string> {
  resetFoldAccounts(); reportsStore.reset(); notificationCenter.reset()
  if (lead) notificationCenter.record({ id: 'n-health', severity: 'error', title: HEALTH_NOTICE, pending: false, createdAt: now - 56_000 } as never)
  ;(window as unknown as { workspace: unknown }).workspace = {
    agentPanes: vi.fn(async () => PANES), accounts: { chips: vi.fn(async () => ({ planUsageEnabled: true, chips })), capacity: vi.fn(async () => ({ accounts: [] })), onChanged: () => () => {} },
    codexUsage: vi.fn(async () => CODEX), archive: { counts: vi.fn(async () => ({ total: 955, pty: { level: 'ok', used: 10, limit: 100 } })) },
    judge: { list: vi.fn(async () => ({ cards: [] })), onUpdated: () => () => {} },
    reports: { list: vi.fn(async () => ({ reports: lead ? [MONITOR_REPORT] : [], rules: {} })), onUpdated: () => () => {}, onRules: () => () => {}, onArrival: () => () => {}, seen: vi.fn(async () => ({ ok: true })) },
  }
  const bar = render(createElement(StatusBar))
  await act(async () => { await new Promise(r => setTimeout(r, 2600)) }) // the pane poll + the account and Codex fetches
  const html = bar.container.innerHTML
  bar.unmount(); resetFoldAccounts(); notificationCenter.reset(); reportsStore.reset()
  return html
}

describe.skipIf(!chromiumBinary)('510: an account with no usage to show (Chromium)', () => {
  it('his five with two unreadable: an icon in the %\'s place at every step, its sentence in its label and hover, never wider than the same chip with a reading', async () => {
    type Chip = { name: string; w: number; text: string; icons: string[]; title: string | null }
    const pages = [await markup(CHIPS), await markup(READ_OK)]
    const css = await appCss(pages[0] + pages[1])
    const [err, ok] = inChromium<{ steps: Chip[][]; forms: number[] }>(pages.map((html) => ({ width: 2560, height: 120, markup: html, css, fit: fitStatusBar.toString(), LADDER })), `
      await page.setContent('<!doctype html><html data-theme="dark"><head><style>' + input.css + '</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div id="s">' + input.markup + '</div></body></html>')
      await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
      return await page.evaluate(({ LADDER }) => {
        const f = document.querySelector('footer'), box = f.querySelector('.statusbar-accounts')
        window.fitStatusBar(f)
        const R = (e) => e.getBoundingClientRect()
        const seg = (els) => { const s = els.filter(e => e.getClientRects().length && R(e).width > 0); return s.length ? Math.max(...s.map(e => R(e).right)) - Math.min(...s.map(e => R(e).left)) : 0 }
        f.setAttribute('data-seg-measure', '')
        const steps = [], forms = []
        for (const a of LADDER) {
          if (a) f.setAttribute('data-acct', a); else f.removeAttribute('data-acct')
          steps.push([...f.querySelectorAll('.account-chips .account-chip')].map(c => ({ name: c.querySelector('.account-chip-name-full').textContent, w: R(c).width, text: c.innerText.replace(/\\s+/g, ' ').trim(),
            icons: [...c.querySelectorAll('.account-chip-issue [role="img"]')].map(i => i.getAttribute('aria-label')), title: c.querySelector('.account-chip-issue')?.getAttribute('title') ?? null })))
          forms.push(seg([...box.children]))
        }
        f.removeAttribute('data-seg-measure')
        return { steps, forms }
      }, { LADDER: input.LADDER })`)
    const why = "can't read usage — Workspace retries within the hour; Settings → Accounts → Sign in again if it keeps failing"
    LADDER.forEach((a, k) => {
      const at = `step ${a || 'whole'}`
      for (const c of err.steps[k]) {
        const twin = ok.steps[k].find((o) => o.name === c.name)!
        expect.soft(c.w, `${at}: ${c.name} (${c.text}) no wider than with a reading (${twin.text})`).toBeLessThanOrEqual(twin.w + 0.5)
        if (!c.icons.length) continue
        expect.soft([c.icons, c.title], `${at}: ${c.name}: one icon, its sentence as label and hover`).toEqual([[why], why])
        expect.soft(c.text, `${at}: ${c.name}: no words for the error on the chip`).not.toMatch(/read usage|sign in/i)
      }
      expect.soft(err.steps[k].filter((c) => c.icons.length).length, `${at}: both unreadable chips draw the icon`).toBe(2)
      // An error never makes the bar fold: the accounts with two unreadable are never wider than with every read OK.
      expect.soft(err.forms[k], `${at}: the accounts' form with two errors (${Math.round(err.forms[k])}) vs reads OK (${Math.round(ok.forms[k])})`).toBeLessThanOrEqual(ok.forms[k] + 0.5)
    })
  }, 120_000)

  /** His saved segment widths (localStorage workspace.statusbar.reservations.v1, 26 Oct), his window 2560 px wide. */
  const HIS = { accounts: 790.34375, monitors: 650.34765625, notice: 360.2109375 }
  const WIDTHS = [1512, 1728, 1920, 2560]
  const STEPS = ['', '1', '2', '3', '4', '5', 'f1', 'f2', 'f3', 'min']
  type Fit = { acct: string; forms: number[]; reserve: number; box: number; blank: number; overflow: number; order: boolean; overlap: boolean }
  it('his saved widths (accounts 790): the accounts unfold into room no other segment uses, fold only when it is not there, nothing overlaps', async () => {
    const variants: Array<{ name: string; html: string; css: string }> = []
    for (const [name, chips, lead] of [['reads OK', READ_OK, false], ['2 errors', CHIPS, false], ['reads OK + monitor + notice', READ_OK, true], ['2 errors + monitor + notice', CHIPS, true]] as const) {
      const html = await markup([...chips], lead)
      variants.push({ name, html, css: await appCss(html) })
    }
    const inputs = variants.flatMap((v) => WIDTHS.map((width) => ({ width, height: 120, markup: v.html, css: v.css, fit: fitStatusBar.toString(), STEPS, HIS, name: v.name })))
    const out = inChromium<Fit>(inputs, `
      await page.setContent('<!doctype html><html data-theme="dark"><head><style>' + input.css + '</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div id="s">' + input.markup + '</div></body></html>')
      await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
      return await page.evaluate(({ STEPS, HIS }) => {
        const f = document.querySelector('footer'), box = f.querySelector('.statusbar-accounts')
        for (const [k, v] of Object.entries(HIS)) f.setAttribute('data-reserve-' + k, String(v))
        window.fitStatusBar(f)
        const R = (e) => e.getBoundingClientRect(), acct = f.getAttribute('data-acct') ?? ''
        const shown = (e) => !!e && e.getClientRects().length > 0 && R(e).width > 0
        const segs = ['.statusbar-lead', '.statusbar-monitors', '.statusbar-accounts', '.statusbar-health', '.statusbar-counters'].map(q => f.querySelector(q)).filter(shown)
        const order = segs.every((e, i) => i === 0 || R(segs[i - 1]).right <= R(e).left + 0.5)
        // Blank room beyond the accounts' own box: what Health and the counters hold past their content (the notice's and
        // the monitors' saved widths are theirs).
        const span = (els) => { const s = els.filter(e => shown(e) && !['fixed', 'absolute'].includes(getComputedStyle(e).position)); return s.length ? Math.max(...s.map(e => R(e).right)) - Math.min(...s.map(e => R(e).left)) : 0 }
        const blank = ['.statusbar-health', '.statusbar-counters'].map(q => f.querySelector(q)).filter(shown).reduce((sum, e) => sum + R(e).width - span([...e.children]), 0)
        const boxW = R(box).width, overflow = f.scrollWidth - f.clientWidth
        f.setAttribute('data-seg-measure', '')
        const forms = STEPS.map(a => { if (a) f.setAttribute('data-acct', a); else f.removeAttribute('data-acct'); return span([...box.children]) })
        f.removeAttribute('data-seg-measure'); if (acct) f.setAttribute('data-acct', acct); else f.removeAttribute('data-acct')
        return { acct, forms, reserve: HIS.accounts, box: boxW, blank, overflow, order, overlap: overflow > 0.5 }
      }, { STEPS: input.STEPS, HIS: input.HIS })`)
    out.forEach((r, i) => {
      const at = `${inputs[i].name} @${inputs[i].width}: accounts ${r.acct || 'whole'} in ${Math.round(r.box)} px, blank ${Math.round(r.blank)} px, forms ${r.forms.map(Math.round).join('/')}`
      expect.soft([r.order, r.overlap], `${at}: segments in order, nothing overlaps`).toEqual([true, false])
      const k = STEPS.indexOf(r.acct)
      // His saved width is the accounts' floor wherever the bar holds all three saved widths (narrower, 462 scales them).
      // N4 (359): his notice's saved room is held while no notice shows (the variants' Health notice is never on the bar),
      // so with the monitor the three fit from 2560, not 1920.
      if (!inputs[i].name.includes('monitor') || inputs[i].width >= 2560) expect.soft(r.box + 0.5, `${at}: the saved width is the accounts' floor`).toBeGreaterThanOrEqual(r.reserve)
      // Folded or compacted only when the next wider form does not fit in its box plus the room the bar leaves blank.
      if (k > 0) expect.soft(r.forms[k - 1] - r.box, `${at}: the next wider form needs more than the blank room`).toBeGreaterThan(r.blank - 4)
    })
    // At his 2560 px the five show individually, whole, with or without the monitor and the notice.
    for (const [i, r] of out.entries()) if (inputs[i].width === 2560 && !inputs[i].name.includes('2 errors + monitor')) expect.soft(r.acct, `${inputs[i].name} @2560`).toBe('')
  }, 240_000)
})

