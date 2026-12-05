/** N4 (359), the founder on card 61d0be43: "I also meant side alignment … some gap between 3 need you … and lateral end of
 *  status bar in the right, like too much looks outta place", then (Addendum 2, tmp/next191/359/founder-statusbar-dock-open.png)
 *  "alingment of status bar changes when I open the lateral agent view !?".
 *  Measured cause: his saved widths (localStorage `workspace.statusbar.reservations.v1`: notice 360, monitors 650, accounts 790)
 *  make the counters the segment that takes the room nobody uses (`flexible`, statusbar-fit.ts), and its items sat at its LEFT
 *  edge: the room was a blank band after "need you", and the counters moved whenever a segment before them changed width.
 *  Docking an agent makes its tab the active one (WorkspaceLayout `activeTabId`), and the bar never repeats a notice from the
 *  tab on screen (StatusBar `suppress`), so the notice segment (his 360 px) comes or goes with the dock.
 *  The real status bar with his accounts, his monitor and his saved widths, measured in Chromium. */
import { describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { createElement } from 'react'
import { writeFileSync } from 'node:fs'
import { StatusBar } from './StatusBar'
import { fitStatusBar } from './statusbar-fit'
import { resetFoldAccounts } from './accounts-fold'
import { reportsStore } from '../../stores/reports'
import { notificationCenter } from '../../stores/notificationCenter'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { EMPTY_HEALTH_REPORT } from '../../../shared/workspace-health'
import { MONITOR_REPORT } from './statusbar-453.testutil'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'

const now = Date.now(), reset = Math.floor(now / 1000) + 4 * 86400
const week = (left: number) => ({ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset, expired: false })
const claude = (id: string, email: string, left: number, live: number, isDefault = false) => ({
  id, label: email, isDefault, identity: 'verified', fpShort: 'abcd', sameAs: null, email, plan: 'Claude Max',
  quota: { observedAt: now, stale: false, windows: [week(left)], binding: week(left) }, workers: { live, working: Math.min(2, live) },
})
/** His four Claude accounts on 05 Dec 04:03Z (founder-screen-358-0403Z.png) and his Codex home. */
const CHIPS = [claude('a1', 'alexmo@mail.test', 100, 2), claude('a2', 'claude@example-labs.com', 60, 25, true), claude('a3', 'alexmo@inbox.test', 5, 143), claude('a4', 'moss@mail.test', 75, 3)]
const CODEX = { checkedAt: now, homes: [{ label: 'codex', dir: '~/.codex', agentsHere: true, login: { kind: 'email', email: 'moss@example-labs.com' }, reading: { ok: true, source: 'codex-rollout-undocumented', observedAt: now - 60_000, stale: false, planType: 'pro',
  windows: [{ windowMinutes: 300, usedPercent: 98, resetsAt: reset, expired: false }, { windowMinutes: 10080, usedPercent: 98, resetsAt: reset, expired: false }] } }] }
const pane = (i: number, state: string) => ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd1', projectName: 'HW', title: `a${i}`, state, provider: 'claude', accountProfileId: 'a2' })
const PANES = [pane(0, 'awaiting'), pane(1, 'working'), ...Array.from({ length: 7 }, (_, i) => pane(10 + i, 'idle'))]
/** His saved widths, as read from his Local Storage on 05 Dec. */
const HIS = { notice: 360.2109375, monitors: 650.34765625, accounts: 790.34375 }
/** The docked agent's tab (the pane that asked): a notice about it is on the bar until the dock shows the agent itself. */
const DOCKED_TAB = 't0'

async function markup(dockOpen: boolean): Promise<string> {
  resetFoldAccounts(); reportsStore.reset(); notificationCenter.reset()
  notificationCenter.record({ id: 'n-build', severity: 'info', title: 'Build finished · founder 358', pending: false, createdAt: now - 5 * 60_000, source: { domainId: 'd1', tabId: DOCKED_TAB } } as never)
  ;(window as unknown as { workspace: unknown }).workspace = {
    agentPanes: vi.fn(async () => PANES), accounts: { chips: vi.fn(async () => ({ planUsageEnabled: true, chips: CHIPS })), capacity: vi.fn(async () => ({ accounts: [] })), onChanged: () => () => {} },
    codexUsage: vi.fn(async () => CODEX), archive: { counts: vi.fn(async () => ({ total: 2545, pty: { level: 'ok', used: 10, limit: 100 } })) },
    judge: { list: vi.fn(async () => ({ cards: [] })), onUpdated: () => () => {} },
    reports: { list: vi.fn(async () => ({ reports: [MONITOR_REPORT], rules: {} })), onUpdated: () => () => {}, onRules: () => () => {}, onArrival: () => () => {}, seen: vi.fn(async () => ({ ok: true })) },
  }
  const finding = { id: 'f1', invariant: 'host-load', code: 'x', severity: 'amber', title: 'Host amber', detail: '', evidence: [], subject: { kind: 'host' } }
  workspaceHealthStore.set({ ...EMPTY_HEALTH_REPORT, evaluatedAt: now, status: 'amber', counts: { red: 0, amber: 1 }, findings: [finding] } as never)
  const bar = render(createElement(StatusBar, { activeTabId: dockOpen ? DOCKED_TAB : 't9' }))
  await act(async () => { await new Promise(r => setTimeout(r, 2600)) }) // the pane poll + the account, Codex, report, judge and archive fetches
  const html = bar.container.innerHTML
  bar.unmount(); workspaceHealthStore.set(EMPTY_HEALTH_REPORT); notificationCenter.reset(); reportsStore.reset(); resetFoldAccounts()
  return html
}

type Side = { lead: string; notice: boolean; overflow: number; gutter: number; left: number; right: number; segs: Array<[string, number, number]>; counters: Array<[string, number, number]> }

describe.skipIf(!chromiumBinary)('N4 · the bar\'s sides: the counters end at the right gutter, wherever the dock is', () => {
  it('his saved widths, dock closed and open, 800 → 2880 px: nothing scrolls sideways, the last item ends at the gutter, nothing moves', async () => {
    const states = [false, true] as const
    const html: string[] = []
    for (const d of states) html.push(await markup(d))
    for (const [i, h] of html.entries()) expect(h.includes('Build finished'), `dock ${states[i] ? 'open' : 'closed'}: the notice ${states[i] ? 'is the docked agent\'s, not repeated' : 'is on the bar'}`).toBe(!states[i])
    const css = await appCss(html.join(''))
    const WIDTHS = [800, 1512, 1920, 2880]
    const shots = process.env.HW_N4_SHOTS, tag = process.env.HW_N4_TAG ?? 'run'
    const inputs = WIDTHS.flatMap(width => states.map((dock, s) => ({ width, height: 80, dock, markup: html[s], css, fit: fitStatusBar.toString(), HIS, shots, tag })))
    const out = inChromium<Side>(inputs, `
      await page.setContent('<!doctype html><html data-theme="dark"><head><style>' + input.css + '</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div id="s">' + input.markup + '</div></body></html>')
      await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
      const side = await page.evaluate(({ HIS }) => {
        const f = document.querySelector('footer')
        for (const [k, v] of Object.entries(HIS)) f.setAttribute('data-reserve-' + k, String(v))
        window.fitStatusBar(f)
        const R = (e) => e.getBoundingClientRect(), fr = R(f), cs = getComputedStyle(f)
        const shown = (e) => !!e && e.getClientRects().length > 0 && R(e).width > 0 && !['fixed', 'absolute'].includes(getComputedStyle(e).position)
        const segs = ['.statusbar-lead', '.statusbar-monitors', '.statusbar-accounts', '.statusbar-health', '.statusbar-counters'].map(q => f.querySelector(q)).filter(shown)
        const items = (seg) => [...seg.children].filter(shown)
        const filled = segs.filter(s => items(s).length), first = items(filled[0])[0], last = items(filled[filled.length - 1]).at(-1)
        const l = f.querySelector('.statusbar-lead')
        const counters = f.querySelector('.statusbar-counters')
        return { lead: [...l.attributes].map(a => a.name + (a.value ? '=' + a.value : '')).join(' ') + ' · ' + getComputedStyle(l).display + ' ' + R(l).width.toFixed(1), notice: !!f.querySelector('[data-testid="statusbar-notice"]'), overflow: f.scrollWidth - f.clientWidth, gutter: parseFloat(cs.paddingRight),
          left: R(first).left - fr.left, right: fr.right - R(last).right,
          segs: segs.map(s => [s.className.split(' ')[0], R(s).left, R(s).right]),
          counters: items(counters).map(e => [(e.getAttribute('class') || e.tagName).split(' ')[0], R(e).left, R(e).right]) }
      }, { HIS: input.HIS })
      if (input.shots) {
        // Retina as Electron paints it (DSF 1, page at zoom 2), with the bar as fitted above in CSS px: under zoom the fit's
        // measured widths would come back zoomed.
        const fitted = await page.evaluate(() => document.getElementById('s').innerHTML)
        const ctx = await page.context().browser().newContext({ viewport: { width: input.width * 2, height: 64 }, deviceScaleFactor: 1 })
        const pg = await ctx.newPage()
        await pg.setContent('<!doctype html><html data-theme="dark"><head><style>' + input.css + '</style></head><body style="margin:0;zoom:2;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div id="s">' + fitted + '</div></body></html>')
        await pg.screenshot({ path: input.shots + '/n4-sides-' + input.tag + '-dock-' + (input.dock ? 'open' : 'closed') + '-' + input.width + '-2x.png', clip: { x: 0, y: 0, width: input.width * 2, height: 64 } })
        await ctx.close()
      }
      return side`)
    const rows = out.map((r, i) => ({ width: inputs[i].width, dock: inputs[i].dock ? 'open' : 'closed', ...r }))
    if (process.env.HW_N4_DUMP) writeFileSync(process.env.HW_N4_DUMP, rows.map(r => `${r.width} dock ${r.dock}: notice ${r.notice} · overflow ${r.overflow} · inset L ${r.left.toFixed(1)} R ${r.right.toFixed(1)} (gutter ${r.gutter})\n  lead ${r.lead}\n  segs ${r.segs.map(([n, a, b]) => `${n} ${a.toFixed(1)}–${b.toFixed(1)}`).join(' | ')}\n  counters ${r.counters.map(([n, a, b]) => `${n} ${a.toFixed(1)}–${b.toFixed(1)}`).join(' | ')}`).join('\n') + '\n')
    for (const r of rows) {
      const at = `${r.width} px, dock ${r.dock}`
      expect.soft(r.overflow, `${at}: nothing scrolls sideways`).toBeLessThanOrEqual(0.5)
      // The last item ends at the bar's own gutter, as the first starts at it: the same inset on both sides.
      expect.soft(Math.abs(r.right - r.gutter), `${at}: right inset ${r.right.toFixed(1)} px, the gutter is ${r.gutter} px`).toBeLessThanOrEqual(0.5)
    }
    for (const width of WIDTHS) {
      const [closed, open] = [rows.find(r => r.width === width && r.dock === 'closed')!, rows.find(r => r.width === width && r.dock === 'open')!]
      const at = (xs: Array<[string, number, number]>) => xs.map(([n, a, b]) => [n, Math.round(a), Math.round(b)])
      // The dock changes the notice's words, never where anything is: his saved notice room is held while it has no notice,
      // so every segment keeps its box and the counters their form and place.
      expect.soft(at(open.counters), `${width} px: the counters with the dock open sit where they sit with it closed`).toEqual(at(closed.counters))
      expect.soft(at(open.segs), `${width} px: every segment keeps its box when the dock opens`).toEqual(at(closed.segs))
    }
  }, 240_000)
})
