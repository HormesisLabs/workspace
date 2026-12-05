/** 444 r2 (Hani F.'s final review of r1, adopted: hana-dense.444; ruling 3): at the supported minimum — 800 px, the
 *  window's minWidth — the densest bar 275 r3 lays out (7 tallies, a decision card, the archive, two accounts) keeps a
 *  readable account identity: the shown account chip carries a name (at least its first 6 characters + "…") beside its
 *  mark and %, and the bar does not overflow. r1 hid the name there (its step 12). Real components (founder build), real
 *  CSS in the app's order, the real fit, headless Chromium, both themes. */
import { act, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { StatusBar } from './StatusBar'
import { fitStatusBar } from './statusbar-fit'
import { notificationCenter } from '../../stores/notificationCenter'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { EMPTY_HEALTH_REPORT } from '../../../shared/workspace-health'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, founderTools: true, officialProviderMarks: true, agentGraphs: true } }
})

// 275 r3's dense bar (StatusBar.layout.275r3.test.tsx), its fixtures as they are there.
const GB = 1024 ** 3
const now = Date.now(), reset = Math.floor(now / 1000)
const week = (left: number) => ({ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset + 70 * 3600, expired: false })
const acct = (id: string, email: string, left: number, live: number, isDefault: boolean) => ({
  id, label: id, isDefault, identity: 'verified', fpShort: 'abcd', sameAs: null, email, plan: 'Claude Max',
  quota: { observedAt: now, stale: false, windows: [week(left)], binding: week(left) }, workers: { live, working: 2 },
})
const CHIPS = { planUsageEnabled: true, chips: [acct('a', 'alexmo@mail.test', 57, 23, true), acct('b', 'moss@example-labs.com', 79, 11, false)] }
const pane = (i: number, state: string) => ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd1', projectName: 'BirdBite', title: `a${i}`, state, provider: 'claude', accountProfileId: i % 3 ? 'a' : 'b' })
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

type Out = { acct: string; name: string; short: string; pct: string; mark: boolean; overflow: number }

describe.skipIf(!chromiumBinary)('444 r2: the densest bar at 800 px keeps an account identity (Chromium)', () => {
  it('a name (≥ 6 characters + "…"), the mark and the % on the shown account chip; no overflow', async () => {
    const markup = await barMarkup(), css = await appCss(markup)
    const out = inChromium<Out>((['dark', 'light'] as const).map(mode => ({ width: 800, height: 600, mode, markup, css, fit: fitStatusBar.toString() })), `
      await page.setContent('<!doctype html><html data-theme="' + input.mode + '"><head><style>' + input.css + '</style></head><body style="margin:0"><div>' + input.markup + '</div></body></html>')
      await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
      return await page.evaluate(() => {
        const f = document.querySelector('footer'); window.fitStatusBar(f)
        const c = [...f.querySelectorAll('.account-chip')].find(e => e.getClientRects().length), n = c.querySelector('.account-chip-name')
        const full = n.firstElementChild, atMin = !!full && getComputedStyle(full).display === 'none'
        return { acct: f.getAttribute('data-acct') ?? '', name: n.getClientRects().length && n.getBoundingClientRect().width > 0 ? (atMin ? n.dataset.short : n.textContent) : '', short: n.dataset.short ?? '',
          pct: c.querySelector('.account-chip-pct')?.textContent ?? '', mark: !!c.querySelector('[data-provider-mark]')?.getClientRects().length, overflow: f.scrollWidth - f.clientWidth }
      })`)
    for (const [i, r] of out.entries()) {
      const at = `800px ${i ? 'light' : 'dark'} (accounts ${r.acct || '0'})`
      expect.soft(r.name, `${at}: the supported 800 px dense bar keeps an account name`).not.toBe('')
      if (r.name.endsWith('…')) expect.soft(Array.from(r.name).length, `${at}: "${r.name}" keeps 6 characters`).toBeGreaterThanOrEqual(7)
      expect.soft(r.mark, `${at}: the provider mark`).toBe(true)
      expect.soft(r.pct, `${at}: the %`).toMatch(/^\d+%/)
      expect.soft(r.overflow, `${at}: overflow`).toBeLessThanOrEqual(0)
    }
  }, 60_000)
})
