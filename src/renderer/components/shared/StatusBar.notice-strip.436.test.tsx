/** 436: the notice and the report strip never draw over each other. Founder screenshot (release301, 1512 px): the notice's
 *  red dot and "4m" age sat on top of the strip's red dot and "Hormesis", then the headline. The notice's floor
 *  (`.statusbar-notice { min-width: min(20%, 400px) }`, lane 201) lost to its own `min-w-0` utility, which the bundle
 *  emits later; the strip's whole-content basis took the room, the notice went to 0 px and its unshrinkable dot and age
 *  spilled out of it.
 *  453 (ruling 6): the two are the bar's left segment (statusbar-fit.ts; StatusBar.unfold.453.test.tsx pins how the
 *  bar's room is dealt between the three segments). Here: inside it nothing overlaps and only text is cut; and on a
 *  resize every painted frame is already fitted to its width (436 r3: never a frame with the old width's room).
 *  Real StatusBar + ReportStrip markup, the app's CSS in the app's order (utilities last), headless Chromium after the
 *  real `fitStatusBar`, at 760 / 1024 / 1512 px in both themes; an occupied bar (two account chips, the 275 r3 pane mix,
 *  host and health) and a bare one (the notice and the strip only). */
import { act, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'
import { join } from 'node:path'
import { StatusBar } from './StatusBar'
import { fitStatusBar } from './statusbar-fit'
import { notificationCenter } from '../../stores/notificationCenter'
import { reportsStore } from '../../stores/reports'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { EMPTY_HEALTH_REPORT } from '../../../shared/workspace-health'
import { localDay, type Report, type ReportRevision } from '../../../shared/reports'
import { appCss, chromiumBinary, inChromium, RENDERER } from '../../views/home/chromium-page.testutil'

const now = Date.now(), day = localDay(new Date(now)), reset = Math.floor(now / 1000), GB = 1024 ** 3
const HEADLINE = 'Disk at 14 GB: run the Workspace removal command today, then restart the fleet'
const rev = (over: Partial<ReportRevision>): ReportRevision => ({
  rev: 1, at: new Date(now - 60_000).toISOString(), runId: null, title: 'Disk', severity: 'bad', headline: { text: HEADLINE },
  publisher: { paneId: 'p1', agentName: 'Ops' }, arrival: 'card', ...over,
})
const report = (id: string, projectName: string, r: ReportRevision): Report => ({
  id, projectId: id, projectName, name: id, period: 'day', owner: 'pane:p1',
  buckets: [{ key: `day:${day}`, period: 'day', arrived: false, revisions: [r] }],
  incidents: {}, seenRev: 0, lastRev: 1, createdAt: r.at, updatedAt: r.at,
})
const REPORTS = [
  report('disk', 'Hormesis', rev({})),
  report('sales', 'Roboshop', rev({ severity: 'good', title: 'Sales', headline: { value: 3, unit: 'sales' } })),
]
// The occupied bar: StatusBar.layout.275r3's accounts, panes and host.
const week = (left: number) => ({ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset + 70 * 3600, expired: false })
const acct = (id: string, email: string, left: number, live: number, isDefault: boolean) => ({
  id, label: id, isDefault, identity: 'verified', fpShort: 'abcd', sameAs: null, email, plan: 'Claude Max',
  quota: { observedAt: now, stale: false, windows: [week(left)], binding: week(left) }, workers: { live, working: 2 },
})
const CHIPS = { planUsageEnabled: true, chips: [acct('a', 'alexmo@mail.test', 57, 23, true), acct('b', 'moss@example-labs.com', 79, 11, false)] }
const pane = (i: number, state: string) => ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd1', projectName: 'BirdBite', title: `a${i}`, state, provider: 'claude', accountProfileId: i % 3 ? 'a' : 'b' })
const PANES = [pane(0, 'blocked'), pane(1, 'awaiting'), ...[2, 3, 4].map(i => pane(i, 'working')), pane(5, 'monitoring'), ...Array.from({ length: 31 }, (_, i) => pane(10 + i, 'idle')), pane(50, 'starting'), pane(51, 'gone')]
const HOST = { level: 'amber', load1: 11.4, cores: 12, freeDisk: 21 * GB, availableMem: 5.1 * GB, reclaimableBytes: 0, deletableBytes: 0, preview: [], lastRun: null, incomplete: false, totalMem: 36 * GB, swapUsed: 0, swapTotal: 0, memPressure: 'ok', top: [] }

async function barMarkup(occupied: boolean): Promise<string> {
  ;(window as unknown as { workspace: unknown }).workspace = {
    agentPanes: vi.fn(async () => occupied ? PANES : []),
    accounts: { chips: vi.fn(async () => occupied ? CHIPS : { planUsageEnabled: false, chips: [] }), capacity: vi.fn(async () => ({ accounts: [] })), onChanged: () => () => {} },
    codexUsage: vi.fn(async () => ({ checkedAt: now, homes: [] })), archive: { counts: vi.fn(async () => ({ total: 0, pty: { level: 'ok', used: 0, limit: 100 } })) },
    judge: { list: vi.fn(async () => ({ cards: [] })), onUpdated: () => () => {} },
    reports: { list: vi.fn(async () => ({ reports: REPORTS, rules: {} })), onUpdated: () => () => {}, onRules: () => () => {}, onArrival: () => () => {}, seen: vi.fn(async () => ({ ok: true })) },
  }
  reportsStore.reset()
  if (occupied) {
    const finding = { id: 'f1', invariant: 'host-load', code: 'x', severity: 'amber', title: 'Host amber', detail: '', evidence: [], subject: {}, since: now, firstSeenAt: now, lastSeenAt: now, actions: [] }
    workspaceHealthStore.set({ ...EMPTY_HEALTH_REPORT, evaluatedAt: now, status: 'amber', counts: { red: 0, amber: 1 }, findings: [finding], host: HOST } as never)
  }
  notificationCenter.record({ id: 'n-436', severity: 'error', title: 'Build failed · release302 gate red in 3 tests (437 follow-up)', pending: false, createdAt: now - 4 * 60_000 } as never)
  const bar = render(<StatusBar />)
  await act(async () => { await new Promise(r => setTimeout(r, occupied ? 2600 : 600)) }) // the pane poll + the account fetches
  const html = bar.container.innerHTML
  bar.unmount(); notificationCenter.reset(); reportsStore.reset(); workspaceHealthStore.set(EMPTY_HEALTH_REPORT)
  return html
}

type Box = { l: number; r: number; t: number; b: number }
type Part = { name: string; box: Box; ellipsis: boolean; cut: boolean }
type Layout = { overflow: number; lead: Box; notice: Box; strip: Box; clips: { notice: boolean; strip: boolean }; stripHidden: boolean; parts: Part[] }
type Result = Layout & { width: number; mode: string; occupied: boolean }

describe.skipIf(!chromiumBinary)('the notice and the report strip never overlap (436), in the bar\'s left segment (453)', () => {
  it('nothing overlaps; both stay inside the left segment; only text is cut, with "…"', async () => {
    const inputs: { width: number; height: number; mode: 'dark' | 'light'; occupied: boolean; markup: string; css: string; fit: string }[] = []
    for (const occupied of [true, false]) {
      const markup = await barMarkup(occupied)
      for (const piece of ['statusbar-notice', 'rp-strip', 'Hormesis', HEADLINE, ...(occupied ? ['account-chip', 'fleet-chip', 'throughput-status-tallies'] : [])])
        expect(markup, `rendered (${occupied ? 'occupied' : 'bare'}): ${piece}`).toContain(piece)
      const css = await appCss(markup)
      for (const width of [760, 1024, 1512]) for (const mode of ['dark', 'light'] as const)
        inputs.push({ width, height: 120, mode, occupied, markup, css, fit: fitStatusBar.toString() })
    }
    const results = inChromium<Layout>(inputs, `
      await page.setContent('<!doctype html><html data-theme="' + input.mode + '"><head><style>' + input.css + '</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div id="s">' + input.markup + '</div></body></html>')
      await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
      return await page.evaluate(() => {
        const f = document.querySelector('footer'); window.fitStatusBar(f)
        const box = (e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom } }
        const lead = f.querySelector('.statusbar-lead'), n = f.querySelector('.statusbar-notice'), s = f.querySelector('.rp-strip')
        const part = (name, e) => ({ name, box: box(e), ellipsis: getComputedStyle(e).textOverflow === 'ellipsis', cut: e.scrollWidth > e.clientWidth + 0.5 })
        const [dot, title, age] = n.children, item = s.querySelector('.rp-strip-item')
        const parts = [part('notice dot', dot), part('notice title', title), part('notice age', age), part('strip dot', item.querySelector('.rp-dot')), part('project', item.querySelector('.rp-p')), part('headline', item.querySelector('.rp-strip-t'))]
        const clips = { notice: getComputedStyle(n).overflowX !== 'visible', strip: getComputedStyle(s).overflowX !== 'visible' }
        return { overflow: f.scrollWidth - f.clientWidth, lead: box(lead), notice: box(n), strip: box(s), clips, stripHidden: getComputedStyle(s).visibility === 'hidden', parts }
      })`).map((r, i) => ({ ...r, width: inputs[i].width, mode: inputs[i].mode, occupied: inputs[i].occupied })) as Result[]
    const overlap = (a: Box, b: Box) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5
    const inside = (a: Box, b: Box) => a.l >= b.l - 0.5 && a.r <= b.r + 0.5
    for (const r of results) {
      const at = `${r.width}px ${r.mode} ${r.occupied ? 'occupied' : 'bare'}`
      expect(r.overflow, `${at}: overflow`).toBeLessThanOrEqual(0)
      // What each part PAINTS: an item that clips (overflow hidden) shows only the part inside it; a part clipped away
      // entirely (the strip out of sight) paints nothing.
      const painted = r.parts.map(p => {
        const item = p.name.startsWith('notice') ? r.notice : r.strip, clip = p.name.startsWith('notice') ? r.clips.notice : r.clips.strip
        const box = clip ? { ...p.box, l: Math.max(p.box.l, item.l), r: Math.min(p.box.r, item.r) } : p.box
        return { ...p, box, item, shown: box.r - box.l > 0.5 && !(r.stripHidden && !p.name.startsWith('notice')) }
      }).filter(p => p.shown)
      // No two painted parts touch (the founder's picture: the notice's age over the strip's dot), each stays inside its
      // item, and both items inside the left segment (453).
      for (const [i, a] of painted.entries()) for (const b of painted.slice(i + 1))
        expect(overlap(a.box, b.box), `${at}: ${a.name} ${JSON.stringify(a.box)} over ${b.name} ${JSON.stringify(b.box)}`).toBe(false)
      for (const p of painted) expect(inside(p.box, p.item), `${at}: ${p.name} ${JSON.stringify(p.box)} inside its item`).toBe(true)
      if (!r.stripHidden) expect(overlap(r.notice, r.strip), `${at}: notice ${JSON.stringify(r.notice)} over strip ${JSON.stringify(r.strip)}`).toBe(false)
      // The notice's box hangs 4 px into the bar's padding (−4 px margins round its own padding); it clips its content.
      expect(inside({ ...r.notice, l: r.notice.l + 4, r: r.notice.r - 4 }, r.lead), `${at}: the notice inside the left segment`).toBe(true)
      if (!r.stripHidden) expect(inside(r.strip, r.lead), `${at}: the strip inside the left segment`).toBe(true)
      // The dots and the age are whole; only text is cut, and with "…" (the title, the headline, the project name past its 40 % cap).
      const by = Object.fromEntries(r.parts.map(p => [p.name, p]))
      for (const name of ['notice dot', 'notice age']) {
        expect(by[name].box.r - by[name].box.l, `${at}: ${name} width`).toBeGreaterThan(4)
        expect(by[name].cut, `${at}: ${name} cut`).toBe(false)
      }
      for (const p of painted) if (p.cut) expect(['notice title', 'headline', 'project'].includes(p.name) && p.ellipsis, `${at}: ${p.name} is cut without "…"`).toBe(true)
    }
  }, 240_000)
  // 436 r3 (Quill's review of r2): the measured width went stale on a resize until the next frame's refit, and that frame
  // pushed the chips off the bar. 453: a resize refits at once (StatusBar.tsx's observer runs after layout, before the
  // paint), so every painted frame is the fitted bar for its width. A second observer, made after the bar's, sees each
  // frame as it will paint; it is compared with a fresh fit at the same width.
  it('on a resize, every painted frame is the fitted bar for its width', async () => {
    const markup = await barMarkup(true), css = await appCss(markup)
    // 502 moved the shipped observer into a helper. Run that helper, retaining
    // the same every-painted-frame geometry assertions below.
    const src = readFileSync(join(RENDERER, 'components/shared/StatusBar.tsx'), 'utf8')
    expect(src, 'the component installs the shipped fit observer').toContain('return observeStatusBarFit(footer, fitStatusBar)')
    const observer = transformSync(readFileSync(join(RENDERER, 'components/shared/statusbar-fit-observer.ts'), 'utf8'),
      { loader: 'ts', format: 'iife', globalName: 'StatusBarFit' }).code
    expect(observer, 'the shipped observer includes pre-paint resize fitting').toContain('new ResizeObserver(')
    const effect = `${observer}; return StatusBarFit.observeStatusBarFit(footer, fitStatusBar)`
    const WIDTHS = [1512, 760, 1024, 1512, 900, 760, 1300]
    type Frame = { width: number; state: string; over: boolean; overflow: number }
    const runs = inChromium<{ frames: Frame[]; fresh: Record<number, string> }>((['dark', 'light'] as const).map(mode => ({ width: 1512, height: 120, mode, markup, css, fit: fitStatusBar.toString(), effect, WIDTHS })), `
      const doc = '<!doctype html><html data-theme="' + input.mode + '"><head><style>' + input.css + '</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div id="s">' + input.markup + '</div></body></html>'
      // The bar's state: its attributes and every segment's box.
      const STATE = 'window.__state = () => { const f = document.querySelector("footer"), r = (e) => { const b = e.getBoundingClientRect(); return Math.round(b.left) + "+" + Math.round(b.width) }; const after = []; for (let e = f.querySelector(".statusbar-accounts").nextElementSibling; e; e = e.nextElementSibling) after.push(e.getClientRects().length ? r(e) : "-"); return [f.getAttribute("data-squeeze"), f.getAttribute("data-acct"), f.querySelector(".statusbar-lead").getAttribute("data-lead-strip-out"), r(f.querySelector(".statusbar-lead")), r(f.querySelector(".statusbar-accounts")), ...after].join(" ") }'
      await page.setViewportSize({ width: 1512, height: 120 })
      await page.setContent(doc)
      await page.addScriptTag({ content: 'var __name = (f) => f; var fitStatusBar = ' + input.fit + '; ' + STATE + '; window.__stop = (() => { const footer = document.querySelector("footer");' + input.effect + '})();' })
      // Made after the bar's observer, so it sees each frame after the bar's refit, as it will paint.
      await page.evaluate(() => {
        window.__frames = []
        new ResizeObserver(() => {
          const f = document.querySelector('footer'), n = f.querySelector('.statusbar-notice'), s = f.querySelector('.rp-strip')
          const age = n.children[2].getBoundingClientRect(), nb = n.getBoundingClientRect(), dot = s.querySelector('.rp-dot').getBoundingClientRect(), sb = s.getBoundingClientRect()
          const a = { l: Math.max(age.left, nb.left), r: Math.min(age.right, nb.right) }, d = { l: Math.max(dot.left, sb.left), r: Math.min(dot.right, sb.right) }
          const shown = getComputedStyle(s).visibility !== 'hidden'
          window.__frames.push({ width: window.innerWidth, state: window.__state(), overflow: f.scrollWidth - f.clientWidth, over: shown && a.r - a.l > 0.5 && d.r - d.l > 0.5 && Math.min(a.r, d.r) - Math.max(a.l, d.l) > 0.5 })
        }).observe(document.querySelector('footer'))
      })
      for (const w of input.WIDTHS) { await page.setViewportSize({ width: w, height: 120 }); for (let i = 0; i < 3; i++) await page.evaluate(() => new Promise(r => requestAnimationFrame(r))) }
      const frames = await page.evaluate(() => { window.__stop(); return window.__frames })
      // A fresh fit at each width: what the bar is when laid out there from the start.
      const fresh = {}
      for (const w of new Set(input.WIDTHS)) {
        await page.setViewportSize({ width: w, height: 120 })
        await page.setContent(doc)
        await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit + '; ' + STATE })
        fresh[w] = await page.evaluate(() => { window.fitStatusBar(document.querySelector('footer')); return window.__state() })
      }
      return { frames, fresh }`)
    for (const [m, { frames, fresh }] of runs.entries()) {
      const mode = m ? 'light' : 'dark'
      expect(new Set(frames.map(f => f.width)), `${mode}: a frame at every width`).toEqual(new Set(WIDTHS))
      for (const [i, f] of frames.entries()) {
        const at = `${mode}: frame ${i} at ${f.width} px`
        expect(f.state, `${at}: as freshly fitted there`).toBe(fresh[f.width])
        expect(f.overflow, `${at}: overflow`).toBeLessThanOrEqual(0)
        expect(f.over, `${at}: the notice's age over the strip's dot`).toBe(false)
      }
    }
  }, 240_000)
})
