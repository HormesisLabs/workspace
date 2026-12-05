/** 553 cut 3: the status bar's fit ladder (`fitStatusBar`, ~20 forced layouts a run) runs only when something in the bar
 *  changes WIDTH, or its structure changes; a text change that moves nothing (a count 2 → 3 in tabular figures) no
 *  longer re-runs it. Real StatusBar markup (the occupied bar of 436), the app's CSS, headless Chromium, the shipped
 *  observer; every painted state is still the bar a fresh fit gives. */
import { act, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'
import { join } from 'node:path'
import { StatusBar } from './StatusBar'
import { fitStatusBar } from './statusbar-fit'
import { notificationCenter } from '../../stores/notificationCenter'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { EMPTY_HEALTH_REPORT } from '../../../shared/workspace-health'
import { appCss, chromiumBinary, inChromium, RENDERER } from '../../views/home/chromium-page.testutil'

const now = Date.now(), reset = Math.floor(now / 1000), GB = 1024 ** 3
const week = (left: number) => ({ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset + 70 * 3600, expired: false })
const acct = (id: string, email: string, left: number, live: number, isDefault: boolean) => ({
  id, label: id, isDefault, identity: 'verified', fpShort: 'abcd', sameAs: null, email, plan: 'Claude Max',
  quota: { observedAt: now, stale: false, windows: [week(left)], binding: week(left) }, workers: { live, working: 2 },
})
const CHIPS = { planUsageEnabled: true, chips: [acct('a', 'alexmo@mail.test', 57, 23, true), acct('b', 'moss@example-labs.com', 79, 11, false)] }
const pane = (i: number, state: string) => ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd1', projectName: 'BirdBite', title: `a${i}`, state, provider: 'claude', accountProfileId: i % 3 ? 'a' : 'b' })
const PANES = [pane(0, 'blocked'), pane(1, 'awaiting'), ...[2, 3, 4].map(i => pane(i, 'working')), pane(5, 'monitoring'), ...Array.from({ length: 31 }, (_, i) => pane(10 + i, 'idle')), pane(50, 'starting')]
const HOST = { level: 'amber', load1: 11.4, cores: 12, freeDisk: 21 * GB, availableMem: 5.1 * GB, reclaimableBytes: 0, deletableBytes: 0, preview: [], lastRun: null, incomplete: false, totalMem: 36 * GB, swapUsed: 0, swapTotal: 0, memPressure: 'ok', top: [] }

async function barMarkup(): Promise<string> {
  ;(window as unknown as { workspace: unknown }).workspace = {
    agentPanes: vi.fn(async () => PANES),
    accounts: { chips: vi.fn(async () => CHIPS), capacity: vi.fn(async () => ({ accounts: [] })), onChanged: () => () => {} },
    codexUsage: vi.fn(async () => ({ checkedAt: now, homes: [] })), archive: { counts: vi.fn(async () => ({ total: 0, pty: { level: 'ok', used: 0, limit: 100 } })) },
    judge: { list: vi.fn(async () => ({ cards: [] })), onUpdated: () => () => {} },
    reports: { list: vi.fn(async () => ({ reports: [], rules: {} })), onUpdated: () => () => {}, onRules: () => () => {}, onArrival: () => () => {}, seen: vi.fn(async () => ({ ok: true })) },
  }
  const finding = { id: 'f1', invariant: 'host-load', code: 'x', severity: 'amber', title: 'Host amber', detail: '', evidence: [], subject: {}, since: now, firstSeenAt: now, lastSeenAt: now, actions: [] }
  workspaceHealthStore.set({ ...EMPTY_HEALTH_REPORT, evaluatedAt: now, status: 'amber', counts: { red: 0, amber: 1 }, findings: [finding], host: HOST } as never)
  notificationCenter.record({ id: 'n-553', severity: 'error', title: 'Build failed · gate red in 3 tests', pending: false, createdAt: now - 4 * 60_000 } as never)
  const bar = render(<StatusBar />)
  await act(async () => { await new Promise(r => setTimeout(r, 2600)) })
  const html = bar.container.innerHTML
  bar.unmount(); notificationCenter.reset(); workspaceHealthStore.set(EMPTY_HEALTH_REPORT)
  return html
}

type Step = { name: string; fits: number; state: string; fresh: string; overflow: number }

describe.skipIf(!chromiumBinary)('553 cut 3: the bar fits on a width change, not on every text change', () => {
  it('a same-width text change runs no ladder; a width change and a new element do, and the bar is as freshly fitted', async () => {
    const markup = await barMarkup(), css = await appCss(markup)
    const src = readFileSync(join(RENDERER, 'components/shared/StatusBar.tsx'), 'utf8')
    expect(src, 'the component installs the shipped fit observer').toContain('return observeStatusBarFit(footer, fitStatusBar)')
    const observer = transformSync(readFileSync(join(RENDERER, 'components/shared/statusbar-fit-observer.ts'), 'utf8'),
      { loader: 'ts', format: 'iife', globalName: 'StatusBarFit' }).code
    const [steps] = inChromium<Step[]>([{ width: 1280, height: 120, markup, css, fit: fitStatusBar.toString(), observer }], `
      await page.setContent('<!doctype html><html data-theme="dark"><head><style>' + input.css + '</style></head><body style="margin:0;font-family:-apple-system,system-ui,sans-serif"><div id="s">' + input.markup + '</div></body></html>')
      await page.addScriptTag({ content: 'var __name = (f) => f; var fitStatusBar = ' + input.fit + '; ' + input.observer + '; window.__fits = 0; window.__stop = StatusBarFit.observeStatusBarFit(document.querySelector("footer"), (f) => { window.__fits++; return fitStatusBar(f) })' })
      const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))))
      const state = () => page.evaluate(() => { const f = document.querySelector('footer'); const r = (e) => Math.round(e.getBoundingClientRect().width); return [f.getAttribute('data-fit'), f.getAttribute('data-squeeze'), f.getAttribute('data-acct'), ...[...f.querySelectorAll('.statusbar-lead, .statusbar-accounts, .statusbar-health, .statusbar-counters')].map(r)].join(' ') })
      // What running the ladder now gives for the bar as it is (on a copy, with the same previous state for the
      // hysteresis, so the observed bar is not touched).
      const fresh = () => page.evaluate(() => {
        const f = document.querySelector('footer'), copy = f.cloneNode(true)
        f.parentElement.appendChild(copy); f.style.display = 'none'
        fitStatusBar(copy)
        const r = (e) => Math.round(e.getBoundingClientRect().width)
        const out = [copy.getAttribute('data-fit'), copy.getAttribute('data-squeeze'), copy.getAttribute('data-acct'), ...[...copy.querySelectorAll('.statusbar-lead, .statusbar-accounts, .statusbar-health, .statusbar-counters')].map(r)].join(' ')
        copy.remove(); f.style.display = ''
        return out
      })
      await frames()
      const out = []
      const step = async (name, fn) => {
        await page.evaluate(() => { window.__fits = 0 })
        await page.evaluate(fn)
        await frames()
        const fits = await page.evaluate(() => window.__fits)
        const s = await state()
        await frames() // fresh() hides the bar for a moment: let the observer's frame pass first
        out.push({ name, fits, state: s, fresh: await fresh(), overflow: await page.evaluate(() => { const f = document.querySelector('footer'); return f.scrollWidth - f.clientWidth }) })
      }
      // A digit in tabular figures: same width. The first all-digit text whose element sets tabular-nums.
      await step('same width', () => {
        const f = document.querySelector('footer'), walk = document.createTreeWalker(f, NodeFilter.SHOW_TEXT)
        for (let t = walk.nextNode(); t; t = walk.nextNode()) {
          if (!/^\\d+$/.test(t.nodeValue) || !t.parentElement.getClientRects().length) continue
          if (!/tabular-nums/.test(getComputedStyle(t.parentElement).fontVariantNumeric)) continue
          const d = t.nodeValue; t.nodeValue = d.slice(0, -1) + (d.endsWith('3') ? '4' : '3'); window.__changed = d + '→' + t.nodeValue; return
        }
        throw new Error('no tabular digit in the bar')
      })
      // The notice's title much longer: widths move.
      await step('wider', () => { const t = document.querySelector('footer .statusbar-notice').children[1]; t.textContent = t.textContent + ' and a much longer tail that needs room'; })
      // A new element in the counters: structure.
      await step('structure', () => { const c = document.querySelector('footer .statusbar-counters'); const s = document.createElement('span'); s.textContent = 'new chip'; c.appendChild(s) })
      await page.evaluate(() => window.__stop())
      return out`)
    const by = Object.fromEntries(steps.map(s => [s.name, s]))
    expect(by['same width'].fits, 'a same-width text change runs no ladder').toBe(0)
    expect(by.wider.fits, 'a width change runs the ladder').toBeGreaterThanOrEqual(1)
    expect(by.structure.fits, 'a new element runs the ladder').toBeGreaterThanOrEqual(1)
    for (const s of steps) {
      expect(s.state, `${s.name}: as a fresh fit`).toBe(s.fresh)
      expect(s.overflow, `${s.name}: overflow`).toBeLessThanOrEqual(0)
    }
  }, 240_000)

  // Codex r1 (cut 3): the branches the bar test does not reach. A plain 500 px footer, a counting fit that changes
  // nothing, a short settle; a display:none span stands for text in a form folded out of sight.
  it('folded text is fitted once after the settle; a structure change fits at once and clears it; dispose cancels it; at the widest state it is taken as is', () => {
    const observer = transformSync(readFileSync(join(RENDERER, 'components/shared/statusbar-fit-observer.ts'), 'utf8'),
      { loader: 'ts', format: 'iife', globalName: 'StatusBarFit' }).code
    const [out] = inChromium<Record<string, number>>([{ width: 800, height: 120, observer }], `
      await page.setContent('<!doctype html><footer style="display:flex;width:500px;height:24px"><span>shown</span><span id="h" style="display:none">folded</span></footer>')
      // 553 r2 (load flake in 329's gate): the page's own clock drives the observer's frames and its settle timer, so a
      // slow frame can never let the settle fire before the 'no fit at once' read.
      await page.clock.install({ time: 0 })
      await page.addScriptTag({ content: input.observer })
      const run = (ms) => page.clock.runFor(ms)
      // release343 gate (21 Nov): the observer's ResizeObserver reports the footer once after observe(), on the REAL
      // frame (the page clock does not drive it). When that frame came after the reset below, its fit was counted as
      // the step's (9 of 60 probe runs under load). So a start is over only when that first report has been delivered:
      // a second observer, created after the shipped one, is called after it in the same frame.
      const start = (fit) => page.evaluate((fit) => {
        const f = document.querySelector('footer'); f.setAttribute('data-fit-n', '2'); f.setAttribute('data-fit', String(fit))
        window.__fits = 0; window.__stop = StatusBarFit.observeStatusBarFit(f, () => { window.__fits++; return 0 }, { settleMs: 120 })
        return new Promise((done) => { const ro = new ResizeObserver(() => { ro.disconnect(); done(null) }); ro.observe(f) })
      }, fit)
      const fits = () => page.evaluate(() => window.__fits)
      const hidden = (t) => page.evaluate((t) => { document.getElementById('h').textContent = t }, t)
      const reset = () => page.evaluate(() => { window.__fits = 0 })
      const out = {}
      await start(0); await run(50); await reset()          // folded (state 0 of 2)
      await hidden('folded 2'); await run(50); out.foldedNow = await fits(); await run(100); out.foldedSettled = await fits()
      await reset(); await hidden('folded 3'); await run(50)
      await page.evaluate(() => document.querySelector('footer').setAttribute('data-reserve-notice', '250')); await run(50)
      out.structureNow = await fits(); await run(200); out.structureSettled = await fits()
      await reset(); await hidden('folded 4'); await run(50); await page.evaluate(() => window.__stop()); await run(200); out.disposed = await fits()
      await start(1); await run(50); await reset()          // widest (state 1 of 2)
      await hidden('widest 2'); await run(250); out.widest = await fits()
      await page.evaluate(() => window.__stop())
      return out`)
    expect(out.foldedNow, 'folded: nothing moved, no fit at once').toBe(0)
    expect(out.foldedSettled, 'folded: one fit after the settle').toBe(1)
    expect(out.structureNow, 'a structure change fits at once').toBe(1)
    expect(out.structureSettled, 'and clears the pending settle').toBe(1)
    expect(out.disposed, 'dispose cancels the settle').toBe(0)
    expect(out.widest, 'widest: taken as is, no settle fit').toBe(0)
  }, 120_000)
})
