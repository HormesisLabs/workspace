/** 275 r3 (audit 286 #27, #28): the status bar is ONE row at ONE height in ONE type size. Measured on release259: the bar
 *  was 44 px (an inline style) for 11–13 px content, the agent tallies wrapped into two rows (a 4-column grid for 7
 *  tallies), its items came in seven heights (notice 17.4, account and fleet chips 22, health 24, decisions 18, tallies
 *  15/14, bell 17) and its text in three sizes (13 notice/bell, 11 chips/tallies, 10 "31 idle").
 *  Real components (founder build), real CSS in the app's order, laid out in headless Chromium after the real
 *  `fitStatusBar`, at 800 / 1024 / 1512 px in both themes. 444: 800, not 760 — the window's minimum width (main/index.ts minWidth) and
 *  the supported minimum (444 r2, ruling 3); at 760 this dense bar has no room even for the accounts' minimum. */
import { act, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { StatusBar, STATUS_BAR_HEIGHT_PX } from './StatusBar'
import { fitStatusBar } from './statusbar-fit'
import { notificationCenter } from '../../stores/notificationCenter'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { EMPTY_HEALTH_REPORT } from '../../../shared/workspace-health'
import { appCss, chromiumBinary, inChromium, RENDERER } from '../../views/home/chromium-page.testutil'
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, founderTools: true } }
})

const GB = 1024 ** 3
const now = Date.now(), reset = Math.floor(now / 1000)
const week = (left: number) => ({ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset + 70 * 3600, expired: false })
const acct = (id: string, email: string, left: number, live: number, isDefault: boolean) => ({
  id, label: id, isDefault, identity: 'verified', fpShort: 'abcd', sameAs: null, email, plan: 'Claude Max',
  quota: { observedAt: now, stale: false, windows: [week(left)], binding: week(left) }, workers: { live, working: 2 },
})
const CHIPS = { planUsageEnabled: true, chips: [acct('a', 'alexmo@mail.test', 57, 23, true), acct('b', 'moss@example-labs.com', 79, 11, false)] }
const pane = (i: number, state: string) => ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd1', projectName: 'BirdBite', title: `a${i}`, state, provider: 'claude', accountProfileId: i % 3 ? 'a' : 'b' })
// Every tally shows: blocked, asked, working, monitoring, idle, starting, exited (7 — the grid wrapped them).
const PANES = [pane(0, 'blocked'), pane(1, 'awaiting'), ...[2, 3, 4].map(i => pane(i, 'working')), pane(5, 'monitoring'), ...Array.from({ length: 31 }, (_, i) => pane(10 + i, 'idle')), pane(50, 'starting'), pane(51, 'gone')]
const HOST = { level: 'amber', load1: 11.4, cores: 12, freeDisk: 21 * GB, availableMem: 5.1 * GB, reclaimableBytes: 0, deletableBytes: 0, preview: [], lastRun: null, incomplete: false, totalMem: 36 * GB, swapUsed: 0, swapTotal: 0, memPressure: 'ok', top: [] }
const CARD = { id: 'c1', key: null, version: 1, title: 'Ship 284?', question: 'Ship 284?', choices: ['Approve', 'Reject'], state: 'pending', artifacts: [], createdAt: new Date(now).toISOString(), provenance: {} }

async function barMarkup(): Promise<string> {
  ;(window as unknown as { workspace: unknown }).workspace = {
    agentPanes: vi.fn(async () => PANES), accounts: { chips: vi.fn(async () => CHIPS), capacity: vi.fn(async () => ({ accounts: [] })), onChanged: () => () => {} },
    codexUsage: vi.fn(async () => ({ checkedAt: now, homes: [] })), archive: { counts: vi.fn(async () => ({ total: 3, pty: { level: 'ok', used: 10, limit: 100 } })) },
    judge: { list: vi.fn(async () => ({ cards: [CARD] })), onUpdated: () => () => {} },
  }
  const finding = { id: 'f1', invariant: 'host-load', code: 'x', severity: 'amber', title: 'Host amber', detail: '', evidence: [], subject: {}, since: now, firstSeenAt: now, lastSeenAt: now, actions: [] }
  workspaceHealthStore.set({ ...EMPTY_HEALTH_REPORT, evaluatedAt: now, status: 'amber', counts: { red: 0, amber: 1 }, findings: [finding], host: HOST } as never)
  // 416: blocked / asked count the items that need him: p0's permission and p1's question, real notices as main records them.
  for (const [i, kind] of [[0, 'permission'], [1, 'question']] as const) notificationCenter.record({ id: `ask-p${i}`, attentionKey: `ask-p${i}`, severity: 'warn', title: 'Which shop?', pending: true, createdAt: now - 30_000,
    source: { paneId: `p${i}`, tabId: `t${i}`, domainId: 'd1' }, intendedResponder: { kind: 'human', basis: kind, reason: 'r' }, agentNotice: { kind, paneId: `p${i}`, sessionId: `s${i}` } } as never)
  notificationCenter.record({ id: 'n-ask', severity: 'warn', title: 'Uma H. needs your answer', pending: true, createdAt: now - 20_000, attentionKey: 'k', intendedResponder: { kind: 'human', basis: 'question', reason: 'r' } } as never)
  notificationCenter.record({ id: 'n-update', severity: 'info', title: 'Update ready — v1.0.260', pending: true, createdAt: now - 10_000 } as never)
  notificationCenter.record({ id: 'n-build', severity: 'info', title: 'Build finished · release259 candidate', pending: false, createdAt: now - 5_000 } as never)
  const bar = render(<StatusBar />)
  await act(async () => { await new Promise(r => setTimeout(r, 2600)) }) // the pane poll + the account, judge and archive fetches
  const html = bar.container.innerHTML
  bar.unmount(); workspaceHealthStore.set(EMPTY_HEALTH_REPORT); notificationCenter.reset()
  return html
}

type Item = { name: string; h: number; above: number; below: number }
type Result = { width: number; mode: string; barH: number; cssBarH: string; items: Item[]; tallyTops: number[]; sizes: Record<string, string[]>; overflow: number }

describe.skipIf(!chromiumBinary)('the status bar: one row, one height, one type size (275 r3, audit #27/#28)', () => {
  it('32 px bar; every item a 22 px box centred 5/5; the tallies on one line; every word at 11 px', async () => {
    const markup = await barMarkup()
    for (const piece of ['statusbar-notice', 'account-chip', 'fleet-chip', 'host-chip', 'health-pill', 'throughput-status-tallies'])
      expect(markup, `rendered: ${piece}`).toContain(piece)
    const css = await appCss(markup)
    const inputs = [800, 1024, 1512].flatMap(width => (['dark', 'light'] as const).map(mode => ({ width, height: 160, mode, markup, css, fit: fitStatusBar.toString() })))
    const results = inChromium<Result>(inputs, `
      await page.setContent('<!doctype html><html data-theme="' + input.mode + '"><head><style>' + input.css + '</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div id="s">' + input.markup + '</div></body></html>')
      await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
      return await page.evaluate(() => {
        const f = document.querySelector('footer'); window.fitStatusBar(f)
        const fr = f.getBoundingClientRect(), bt = parseFloat(getComputedStyle(f).borderTopWidth), inner = { top: fr.top + bt, bottom: fr.bottom }
        const shown = (e) => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden'
        const SEL = { notice: '.statusbar-notice', needsYou: '[data-needs-you-chip]', backlog: '[data-notification-bell]', account: '.account-chip', fleet: '.fleet-chip', host: '.host-chip', health: '.health-pill', archive: 'footer > button[aria-label$="archived panes"]', tally: '.throughput-status-tallies button' }
        const items = []
        for (const [name, sel] of Object.entries(SEL)) for (const e of f.querySelectorAll(sel)) if (shown(e)) {
          const r = e.getBoundingClientRect(); items.push({ name, h: r.height, above: r.top - inner.top, below: inner.bottom - r.bottom })
        }
        const sizes = {}
        for (const e of f.querySelectorAll('*')) {
          if (!shown(e) || e.closest('svg')) continue
          if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue
          const s = getComputedStyle(e).fontSize; (sizes[s] ??= []).push(e.textContent.trim().slice(0, 24))
        }
        return { barH: fr.height, cssBarH: getComputedStyle(document.documentElement).getPropertyValue('--hw-status-bar-h').trim(), items,
          tallyTops: [...f.querySelectorAll('.throughput-status-tallies button')].filter(shown).map(b => b.getBoundingClientRect().top), sizes, overflow: f.scrollWidth - f.clientWidth }
      })`).map((r, i) => ({ ...r, width: inputs[i].width, mode: inputs[i].mode }))
    console.info('BAR275R3 ' + JSON.stringify(results.filter(r => r.mode === 'dark').map(r => ({ width: r.width, barH: r.barH, items: [...new Set(r.items.map(i => `${i.name} ${i.h} ${i.above}/${i.below}`))], sizes: Object.fromEntries(Object.entries(r.sizes).map(([k, v]) => [k, v.length])) }))))
    for (const r of results) {
      const at = `${r.width}px ${r.mode}`
      // One height for the bar, the same number the toast stack keeps clear of.
      expect(r.barH, `${at}: bar height`).toBe(STATUS_BAR_HEIGHT_PX)
      expect(STATUS_BAR_HEIGHT_PX).toBe(32)
      expect(r.cssBarH, `${at}: --hw-status-bar-h`).toBe(`${STATUS_BAR_HEIGHT_PX}px`)
      // One item height, centred: every item 22 px with equal air above and below.
      expect(r.items.length, `${at}: items measured`).toBeGreaterThan(8)
      for (const i of r.items) {
        expect(i.h, `${at}: ${i.name} height`).toBe(22)
        expect(Math.abs(i.above - i.below), `${at}: ${i.name} ${i.above}/${i.below}`).toBeLessThanOrEqual(0.5)
      }
      // One row: every tally on the same line.
      expect(new Set(r.tallyTops).size, `${at}: tally rows ${JSON.stringify(r.tallyTops)}`).toBe(1)
      // One type size.
      expect(Object.keys(r.sizes), `${at}: ${JSON.stringify(r.sizes)}`).toEqual(['11px'])
      expect(r.overflow, `${at}: overflow`).toBeLessThanOrEqual(0)
    }
  }, 240_000)

  it('source: no inline height on the bar; the CSS token is the JS constant', () => {
    const src = readFileSync(join(RENDERER, 'components/shared/StatusBar.tsx'), 'utf8')
    expect(src).not.toMatch(/style=\{\{\s*height:\s*STATUS_BAR_HEIGHT_PX/)
    expect(readFileSync(join(RENDERER, 'components/shared/StatusBar.css'), 'utf8')).toMatch(new RegExp(`--hw-status-bar-h:\\s*${STATUS_BAR_HEIGHT_PX}px`))
  })
})
