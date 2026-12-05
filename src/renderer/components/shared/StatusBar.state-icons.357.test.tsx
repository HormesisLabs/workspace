/**
 * 357 (founder, 4 Dec: "we need status icons here otherwise they're just different colored circles impossible to read"):
 * the tallies' state glyphs in the REAL bar: 453's fixture with his crop's counts (2477 archived, eleven tallies up to
 * 223 asleep), the app's CSS and the real fit, in headless Chromium, dark and light.
 * Each glyph is drawn (ink, not an empty box), sits in the bar's one 12 px icon box centred on its count, and the bar
 * keeps its height. `HW_357_SHOTS=<dir> [HW_357_TAG=after]` also writes the bar at real size and at 2× for a judge card.
 */
import { describe, expect, it, vi } from 'vitest'
import { fitStatusBar } from './statusbar-fit'
import { barMarkup, pane } from './statusbar-453.testutil'
import { STATUS_BAR_HEIGHT_PX } from './StatusBar'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'
import { GLOW_ROOM } from '../../glow-room.testutil'
import { notificationCenter } from '../../stores/notificationCenter'

const build = vi.hoisted(() => ({ founder: false }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  const FEATURES = { ...m.FEATURES }
  for (const k of ['founderTools', 'officialProviderMarks', 'agentGraphs'] as const) Object.defineProperty(FEATURES, k, { get: () => build.founder || m.FEATURES[k], enumerable: true })
  return { ...m, FEATURES }
})

const many = (from: number, n: number, state: string, extra: Record<string, unknown> = {}) => Array.from({ length: n }, (_, i) => ({ ...pane(from + i, state, 'claude', 'acct_b88'), ...extra }))
/** His crop: 1 blocked, 5 asked, 3 working, 15 monitoring, 3 idle, 1 waiting, 1 queued, 2 starting, 1 unknown, 1 exited, 223 asleep. */
const FLEET = [...many(1, 1, 'blocked'), ...many(10, 5, 'awaiting'), ...many(20, 1, 'blocked'), ...many(30, 3, 'working'), ...many(40, 15, 'monitoring'), ...many(60, 3, 'idle'),
  ...many(70, 1, 'unknown', { availability: 'launch-deferred' }), ...many(80, 2, 'starting'), ...many(90, 1, 'unknown'), ...many(95, 1, 'gone'), ...many(100, 223, 'unknown', { availability: 'suspended' })]
/** His queue through the real producer (hand-set.ts): one open ask per stopped pane that is his: p1 (blocked) and p10–p14 (asked). p20 is stopped with none: waiting. */
const settle = async () => {
  for (const i of [1, 10, 11, 12, 13, 14]) notificationCenter.record({ id: `ask-${i}`, pending: true, title: 'Claude needs you', attentionKey: `ask-${i}`, source: { domainId: 'd1', tabId: `t${i}`, paneId: `p${i}` }, agentNotice: { kind: 'question', paneId: `p${i}`, sessionId: `s${i}` }, intendedResponder: { kind: 'human', basis: 'question', reason: 'r' } } as never)
  await new Promise(r => setTimeout(r, 50))
}

type Tally = { label: string; shown: boolean; glyph: { w: number; h: number; mid: number } | null; ink: number; numMid: number; h: number }
type Result = { width: number; mode: string; barH: number; tallies: Tally[]; needYou: string; room: { cuts: string[]; seen: string[] } }

describe.skipIf(!chromiumBinary)('357 · the tallies\' state glyphs in the real bar', () => {
  it('each glyph is drawn in the 12 px icon box, centred on its count; the bar keeps its height', async () => {
    const markup = await barMarkup('none', build, true, false, FLEET, { archived: 2477, settle })
    notificationCenter.reset()
    const css = await appCss(markup)
    const shots = process.env.HW_357_SHOTS ?? null, tag = process.env.HW_357_TAG ?? 'after'
    const results = inChromium<Result>([1512, 1920].flatMap(width => (['dark', 'light'] as const).flatMap(mode => [1, 2].map(zoom => ({ width: width * zoom, height: 60 * zoom, cssWidth: width, zoom, mode, markup, css, fit: fitStatusBar.toString(), shots, tag, room: GLOW_ROOM })))), `
      await page.setContent('<!doctype html><html data-theme="' + input.mode + '"><head><style>' + input.css + '</style></head><body style="margin:0;zoom:' + input.zoom + ';background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif"><div id="s" style="width:' + input.cssWidth + 'px">' + input.markup + '</div></body></html>')
      await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
      const out = await page.evaluate(({ width, mode, zoom }) => {
        const f = document.querySelector('footer'); window.fitStatusBar(f)
        const R = e => e.getBoundingClientRect()
        const tallies = [...f.querySelectorAll('.throughput-status-tallies button')].filter(b => b.getClientRects().length).map(b => {
          const g = b.querySelector('[data-state-icon]'), svg = g && g.querySelector('svg'), num = document.createRange()
          num.selectNode([...b.childNodes].find(n => n.nodeType === 3))
          const rs = svg ? [...svg.children].map(R) : [], ink = rs.length ? Math.max(Math.max(...rs.map(r => r.right)) - Math.min(...rs.map(r => r.left)), Math.max(...rs.map(r => r.bottom)) - Math.min(...rs.map(r => r.top))) : 0
          return { label: b.getAttribute('aria-label'), shown: !!g && g.getClientRects().length > 0, glyph: g ? { w: R(g).width / zoom, h: R(g).height / zoom, mid: (R(g).top + R(g).height / 2) / zoom } : null, ink: ink / zoom, numMid: (R(num).top + R(num).height / 2) / zoom, h: R(b).height / zoom }
        })
        return { width, mode, barH: R(f).height / zoom, tallies, needYou: f.querySelector('[data-needs-you-chip]')?.textContent ?? '' }
      }, { width: input.cssWidth, mode: input.mode, zoom: input.zoom })
      if (input.shots) {
        const f = await page.$('footer'), box = await f.boundingBox()
        await page.screenshot({ path: input.shots + '/statusbar-' + input.tag + '-' + input.mode + '-' + input.cssWidth + '-' + input.zoom + 'x.png', clip: { x: 0, y: 0, width: box.width, height: box.height + 8 * input.zoom } })
        const c = await page.$('.statusbar-counters'), cb = await c.boundingBox()
        await page.screenshot({ path: input.shots + '/counters-' + input.tag + '-' + input.mode + '-' + input.cssWidth + '-' + input.zoom + 'x.png', clip: { x: cb.x - 8, y: 0, width: cb.width + 16, height: box.height } })
      }
      // 357 Part 5: no glow in the bar is cut by a box (the footer clips: overflow hidden). Today the bar draws none: the one
      // glow its CSS holds, the throughput LED's pulse, belongs to ThroughputInstruments, which the app does not mount (only its
      // helpers are imported). The sweep is here so a glow added later is caught.
      out.room = await page.evaluate('(' + input.room + ')(null)')
      return out`)
    for (const r of results) {
      expect(r.room.cuts, `${r.width} ${r.mode}: glows cut by a box in the bar (${r.room.seen.join(', ')})`).toEqual([])
      const at = `${r.width}px ${r.mode}`
      expect(r.barH, `${at}: the bar's height`).toBe(STATUS_BAR_HEIGHT_PX)
      expect(r.needYou, `${at}: his queue`).toBe('6 need you')
      expect(r.tallies.map(t => t.label), `${at}: every tally of his crop`).toEqual(['1 blocked item', '5 asked items', '3 working agents', '15 monitoring agents', '2 starting agents', '1 waiting agents', '1 queued agents', '3 idle agents', '1 unknown agents', '1 exited agents', '223 asleep agents'])
      for (const t of r.tallies) {
        expect(t.glyph, `${at}: "${t.label}" has a glyph`).not.toBeNull()
        expect([t.glyph!.w, t.glyph!.h], `${at}: "${t.label}" in the 12 px icon box`).toEqual([12, 12])
        // Drawn and shown: at least 7 px of ink in the 12 px box (the dot was 6; the fleet chip's triangle is 7.5), never past the box.
        expect(t.shown, `${at}: "${t.label}" glyph on screen`).toBe(true)
        expect(t.ink, `${at}: "${t.label}" ink`).toBeGreaterThanOrEqual(7)
        expect(t.ink, `${at}: "${t.label}" ink`).toBeLessThanOrEqual(12.5)
        expect(Math.abs(t.glyph!.mid - t.numMid), `${at}: "${t.label}" glyph centred on its count`).toBeLessThanOrEqual(1)
        expect(t.h, `${at}: "${t.label}" one item height`).toBe(22)
      }
    }
  }, 300_000)
})
