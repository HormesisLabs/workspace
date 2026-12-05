/**
 * N4 (359; founder on founder.358, 5 Dec: "also this is misaligned", tmp/next191/359/founder-statusbar-358.png): the bar's
 * right end at his counts, measured in PAINTED PIXELS. The fleet chip (▶ 4 · ⏲ 1 · ✋ 2 and the tokens/min sparkline), the
 * counters (archive 2547 · ? 2 · ▶ 4 · ⏲ 1 · ○ 13 · ☾ 240) and the "✋ 2 need you" pill: 453's fixture, the app's CSS and the
 * real fit, in headless Chromium at 2× (Retina), dark and light. Each item is shown alone, screenshotted, and its ink box is
 * the pixels that differ from the bar with every item hidden.
 * `HW_N4_DUMP=1` prints the ink table; `HW_N4_SHOTS=<dir> [HW_N4_TAG=after]` writes the bar and his crop at 2× for a judge card.
 */
import { writeFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { fitStatusBar } from './statusbar-fit'
import { barMarkup, pane } from './statusbar-453.testutil'
import { sparkPoints } from './statusbar-v2-model'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'
import { notificationCenter } from '../../stores/notificationCenter'
import { requestAgentPanesPoll } from '../../stores/agentPaneStates'

const build = vi.hoisted(() => ({ founder: false }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  const FEATURES = { ...m.FEATURES }
  for (const k of ['founderTools', 'officialProviderMarks', 'agentGraphs'] as const) Object.defineProperty(FEATURES, k, { get: () => build.founder || m.FEATURES[k], enumerable: true })
  return { ...m, FEATURES }
})

const many = (from: number, n: number, state: string, extra: Record<string, unknown> = {}) => Array.from({ length: n }, (_, i) => ({ ...pane(from + i, state, 'claude', 'acct_b88'), ...extra }))
/** The fleet's tokens/min, as FleetChip reads it (a fresh provider instrument on one working pane). */
const activity = (rate: number) => ({ latest: null, active: [], availability: 'available', historyLimited: false, providerInstrument: { key: 'claude', provider: 'claude', profile: null, scope: 'provider', currentRate: rate, freshInputRate: 0,
  unit: 'output-tokens/min', maximum: null, observedPeak: null, activeWorkers: 4, samples: [], sampleCount: 1, lastEvidenceAt: Date.now(), freshness: 'fresh' } })
/** His crop: 2 asked, 4 working, 1 monitoring, 13 idle, 240 asleep (2547 archived); 2 need you. */
const FLEET = [...many(1, 2, 'awaiting'), ...many(10, 4, 'working'), ...many(20, 1, 'monitoring'), ...many(30, 13, 'idle'), ...many(100, 240, 'unknown', { availability: 'suspended' })]
  .map(r => r.paneId === 'p10' ? { ...r, activity: activity(9700) } : r)
/** His two asks through the real producer, then two more throughput readings so the chip draws its sparkline (it needs two). */
const settle = async () => {
  for (const i of [1, 2]) notificationCenter.record({ id: `ask-${i}`, pending: true, title: 'Claude needs you', attentionKey: `ask-${i}`, source: { domainId: 'd1', tabId: `t${i}`, paneId: `p${i}` }, agentNotice: { kind: 'question', paneId: `p${i}`, sessionId: `s${i}` }, intendedResponder: { kind: 'human', basis: 'question', reason: 'r' } } as never)
  const ws = (window as unknown as { workspace: { agentPanes: () => Promise<unknown[]> } }).workspace
  for (const rate of [8000, 7000]) {
    const rows = FLEET.map(r => r.paneId === 'p10' ? { ...r, activity: activity(rate) } : r)
    ws.agentPanes = vi.fn(async () => rows)
    requestAgentPanesPoll()
    await new Promise(r => setTimeout(r, 700))
  }
}
/** His sparkline's shape (founder-statusbar-358.png): high and level for the first third, a step down, then a slow fall. */
const HIS = [9650, 9700, 9700, 9680, 9700, 9690, 9700, 9700, 9700, 9690, 8000, 7950, 7900, 7880, 7850, 7820, 7800, 7760, 7700, 7650, 7600, 7550, 7500, 7450, 7400, 7350, 7300, 7250, 7000, 6700]
/** Other shapes: level, rising, one spike, falling to nothing. */
const SERIES: Record<string, number[]> = { his: HIS, level: Array(30).fill(5000), rising: Array.from({ length: 30 }, (_, i) => 1000 + i * 300), spike: Array.from({ length: 30 }, (_, i) => i === 20 ? 9000 : 3000), falling: Array.from({ length: 30 }, (_, i) => Math.max(0, 9000 - i * 400)) }

type Ink = { name: string; x0: number; x1: number; y0: number; y1: number; n: number }
type Page = { mode: string; series: string; width: number; squeeze: string; barH: number; rule: number; centre: number; inks: Ink[]; needYou: string; tallies: string[] }

/** The page script: fit the bar, set the sparkline's points, tag each item, and find each one's ink alone (device px, 2×).
 *  Retina as Electron draws it: DSF 1 with the page at zoom 2, so the layout is in device px. Chromium's emulated DSF 2 lays
 *  out in CSS px and snaps a box at 5.5 px (a 22 px item in the 31 px bar) to 6: every item painted 1 device px low, which
 *  his screenshot does not show (his chip and pill sit 9 device px from the rule and 9 from the bottom). */
const MEASURE = `
  // The fit runs where layout is in CSS px, as in Electron; under zoom its measured widths would come back zoomed (2×).
  await page.setContent('<!doctype html><html data-theme="' + input.mode + '"><head><style>' + input.css + '</style></head><body style="margin:0;font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif"><div id="s" style="width:' + input.width + 'px">' + input.markup + '</div></body></html>')
  await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
  const fitted = await page.evaluate(() => { window.fitStatusBar(document.querySelector('footer')); return document.getElementById('s').innerHTML })
  const ctx = await page.context().browser().newContext({ viewport: { width: input.width * 2, height: input.height * 2 }, deviceScaleFactor: 1 })
  const pg = await ctx.newPage()
  try {
  await pg.setContent('<!doctype html><html data-theme="' + input.mode + '"><head><style>' + input.css + '</style><style id="n4"></style></head><body style="margin:0;zoom:2;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif"><div id="s" style="width:' + input.width + 'px">' + fitted + '</div></body></html>')
  const meta = await pg.evaluate(({ points }) => {
    const f = document.querySelector('footer')
    const pl = f.querySelector('.fleet-chip-spark polyline'); if (pl) pl.setAttribute('points', points)
    const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none'
    const T = []
    const tag = (name, el, mode) => { if (!shown(el)) return; const id = 'n4-' + T.length; el.setAttribute('data-n4', ((el.getAttribute('data-n4') ?? '') + ' ' + id).trim()); T.push({ name, id, mode }) }
    const chip = f.querySelector('.fleet-chip')
    tag('chip.box', chip, 'box')
    const words = ['working', 'monitoring', 'needyou']
    ;[...(chip ? chip.children : [])].filter(e => e.tagName === 'SPAN').forEach((g, i) => { tag('chip.' + words[i] + '.glyph', g.querySelector('svg'), 'all'); tag('chip.' + words[i] + '.n', g.querySelector('b'), 'all') })
    tag('chip.spark', f.querySelector('.fleet-chip-spark'), 'all')
    const arch = f.querySelector('[aria-label$="archived panes"]')
    tag('archive.glyph', arch && arch.querySelector('svg'), 'all'); tag('archive.n', arch, 'text')
    const tallies = [...f.querySelectorAll('.throughput-status-tallies button')].filter(shown)
    for (const b of tallies) { const w = b.getAttribute('aria-label').split(' ')[1]; tag(w + '.glyph', b.querySelector('.statusbar-tally-glyph'), 'all'); tag(w + '.n', b, 'text') }
    const pill = f.querySelector('[data-needs-you-chip]')
    tag('pill.box', pill, 'box'); tag('pill.glyph', pill && pill.querySelector('.statusbar-needs-you-hand'), 'all'); tag('pill.n', pill && pill.querySelector('.tabular-nums'), 'all'); tag('pill.words', pill, 'text')
    const r = f.getBoundingClientRect()
    return { clip: { x: r.left, y: r.top, width: r.width, height: r.height }, squeeze: f.getAttribute('data-squeeze') ?? '', targets: T,
      needYou: pill ? pill.textContent : '', tallies: tallies.map(b => b.getAttribute('aria-label')) }
  }, { points: input.points })
  await pg.addScriptTag({ content: \`window.n4px = async (b64) => { const i = new Image(); i.src = 'data:image/png;base64,' + b64; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const x = c.getContext('2d'); x.drawImage(i, 0, 0); return { w: i.width, h: i.height, d: x.getImageData(0, 0, i.width, i.height).data } }\` })
  const style = (css) => pg.evaluate(t => { document.getElementById('n4').textContent = t }, css)
  const HIDE = 'footer * { visibility: hidden !important; transition: none !important; }'
  await style(HIDE)
  // The bar with every item hidden; its top rule's rows give the content box, whose middle is the centre line.
  const bar = await pg.evaluate(async b64 => {
    const b = window.n4blank = await window.n4px(b64)
    const at = (y) => [b.d[(y * b.w + 2) * 4], b.d[(y * b.w + 2) * 4 + 1], b.d[(y * b.w + 2) * 4 + 2]].join()
    let rule = 0; while (rule < b.h && at(rule) === at(0)) rule++
    return { h: b.h, rule, centre: (rule + b.h) / 2 }
  }, (await pg.screenshot({ clip: meta.clip })).toString('base64'))
  const inks = []
  for (const t of meta.targets) {
    const sel = '[data-n4~="' + t.id + '"]'
    await style(HIDE + sel + ', ' + sel + ' * { visibility: visible !important; }' + (t.mode === 'all' ? '' : sel + ' * { visibility: hidden !important; }' + sel + (t.mode === 'box' ? ' { color: transparent !important; }' : ' { border-color: transparent !important; background: transparent !important; }')))
    const ink = await pg.evaluate(async b64 => {
      const a = await window.n4px(b64), b = window.n4blank
      let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1, n = 0
      for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
        const k = (y * a.w + x) * 4, dv = Math.abs(a.d[k] - b.d[k]) + Math.abs(a.d[k + 1] - b.d[k + 1]) + Math.abs(a.d[k + 2] - b.d[k + 2])
        if (dv > 45) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
      }
      return { x0, x1: x1 + 1, y0, y1: y1 + 1, n }
    }, (await pg.screenshot({ clip: meta.clip })).toString('base64'))
    inks.push({ name: t.name, ...ink })
  }
  await style('')
  if (input.shots) {
    const tagN = input.shots + '/n4-' + input.tag + '-' + input.mode + '-' + input.series
    await pg.screenshot({ path: tagN + '-bar-2x.png', clip: meta.clip })
    const chip = inks.find(i => i.name === 'chip.box'), pill = inks.find(i => i.name === 'pill.box')
    if (chip && pill) await pg.screenshot({ path: tagN + '-crop-2x.png', clip: { x: meta.clip.x + chip.x0 - 24, y: meta.clip.y, width: pill.x1 - chip.x0 + 48, height: meta.clip.height } })
  }
  return { mode: input.mode, series: input.series, width: input.width, squeeze: meta.squeeze, barH: bar.h / 2, rule: bar.rule, centre: bar.centre, inks, needYou: meta.needYou, tallies: meta.tallies }
  } finally { await ctx.close() }`

/** Ink centre, device px. */
const mid = (i: Ink) => (i.y0 + i.y1) / 2
/** The items left to right: a glyph and its count each (the chip's three, the archive, the tallies, the pill). */
const ITEMS = ['chip.working', 'chip.monitoring', 'chip.needyou', 'archive', 'asked', 'working', 'monitoring', 'idle', 'asleep', 'pill']
const COUNTERS = ['archive', 'asked', 'working', 'monitoring', 'idle', 'asleep']
/** Device px (2×). An ink box's middle is a whole or half pixel: 1 px is a quarter of a CSS px either side. */
const CENTRE_TOL = 1
/** Device px: the most two glyph→count gaps may differ (glyph air in its 12 px box, a tabular "1"'s side bearings). */
const PAIR_SPREAD = 3
/** Device px: the most two item→item gaps may differ (▶ has 2.5 px of air beside it where a ring has 1.5; "1" is narrow). */
const ITEM_SPREAD = 5
/** Device px: the counters stand as far from the chip as from the pill. */
const SEGMENT_TOL = 2

type Gaps = { pair: Record<string, number>; item: Record<string, number>; segment: Record<string, number>; inset: Record<string, number>; spark: number | null }
function gapsOf(p: Page): Gaps {
  const ink = (n: string) => p.inks.find(i => i.name === n)
  const pair: Record<string, number> = {}, item: Record<string, number> = {}, segment: Record<string, number> = {}, inset: Record<string, number> = {}
  for (const k of ITEMS) { const g = ink(k + '.glyph'), n = ink(k + '.n'); if (g && n) pair[k] = n.x0 - g.x1 }
  const run = (keys: string[]) => keys.slice(1).forEach((k, i) => { const n = ink(keys[i] + '.n'), g = ink(k + '.glyph'); if (n && g) item[`${keys[i]}→${k}`] = g.x0 - n.x1 })
  run(ITEMS.slice(0, 3)); run(COUNTERS)
  const chip = ink('chip.box'), pill = ink('pill.box'), spark = ink('chip.spark'), first = ink(COUNTERS.find(k => ink(k + '.glyph'))! + '.glyph'), last = ink([...COUNTERS].reverse().find(k => ink(k + '.n'))! + '.n')
  if (chip && first) segment['chip→counters'] = first.x0 - chip.x1
  if (last && pill) segment['counters→pill'] = pill.x0 - last.x1
  const chipInk = p.inks.filter(i => i.name.startsWith('chip.') && i.name !== 'chip.box'), pillInk = p.inks.filter(i => i.name.startsWith('pill.') && i.name !== 'pill.box')
  if (chip && chipInk.length) { inset['chip left'] = Math.min(...chipInk.map(i => i.x0)) - chip.x0; inset['chip right'] = chip.x1 - Math.max(...chipInk.map(i => i.x1)) }
  if (pill && pillInk.length) { inset['pill left'] = Math.min(...pillInk.map(i => i.x0)) - pill.x0; inset['pill right'] = pill.x1 - Math.max(...pillInk.map(i => i.x1)) }
  const lastChip = ink('chip.needyou.n')
  return { pair, item, segment, inset, spark: spark && lastChip ? spark.x0 - lastChip.x1 : null }
}
const spread = (r: Record<string, number>) => Math.max(...Object.values(r)) - Math.min(...Object.values(r))
const table = (r: Record<string, number>) => Object.entries(r).map(([k, v]) => `${k} ${v}`).join(', ')

describe.skipIf(!chromiumBinary)('N4 · the status bar\'s right end on one centre line, with one gap (his counts, painted pixels, 2×)', () => {
  it('every glyph, count, sparkline, chip and pill is centred on the bar; glyph→count and item→item gaps are one each', async () => {
    const markup = await barMarkup('none', build, true, false, FLEET, { archived: 2547, settle })
    notificationCenter.reset()
    const css = await appCss(markup)
    const shots = process.env.HW_N4_SHOTS ?? null, tag = process.env.HW_N4_TAG ?? 'after'
    const width = Number(process.env.HW_N4_WIDTH ?? 1100)
    const inputs = (['dark', 'light'] as const).flatMap(mode => Object.keys(SERIES).filter(s => mode === 'dark' || s === 'his').map(series => ({ mode, series, width, height: 80, markup, css, fit: fitStatusBar.toString(), points: sparkPoints(SERIES[series]), shots, tag })))
    const pages = inChromium<Page>(inputs, MEASURE)
    if (process.env.HW_N4_DUMP) writeFileSync(process.env.HW_N4_DUMP, pages.map(p => { const g = gapsOf(p); return [
      `${p.mode} ${p.series} ${p.width}px squeeze '${p.squeeze}' bar ${p.barH}px rule ${p.rule} centre ${p.centre} (device px) need-you "${p.needYou}" tallies ${p.tallies.join(' | ')}`,
      ...p.inks.map(i => `${i.name.padEnd(22)} x ${String(i.x0).padStart(4)}-${String(i.x1).padStart(4)} y ${String(i.y0).padStart(2)}-${String(i.y1).padStart(2)} h ${String(i.y1 - i.y0).padStart(2)} mid ${mid(i).toFixed(1).padStart(5)} off ${(mid(i) - p.centre).toFixed(1).padStart(5)}`),
      `gaps glyph→count: ${table(g.pair)} (spread ${spread(g.pair)})`, `gaps item→item: ${table(g.item)} (spread ${spread(g.item)})`, `gaps count→sparkline: ${g.spark}`,
      `segments: ${table(g.segment)}`, `insets: ${table(g.inset)}`].join('\n') }).join('\n\n') + '\n')
    for (const p of pages) {
      const at = `${p.mode}, ${p.series} sparkline`
      expect(p.barH, `${at}: the bar's height`).toBe(32)
      expect(p.squeeze, `${at}: his bar's form (no words in the chip or the counters)`).toBe('10')
      expect(p.needYou, `${at}: his queue`).toBe('2 need you')
      expect(p.tallies, `${at}: his counters`).toEqual(['2 asked items', '4 working agents', '1 monitoring agents', '13 idle agents', '240 asleep agents'])
      const names = p.inks.map(i => i.name)
      for (const k of ITEMS) for (const part of ['glyph', 'n']) expect(names, `${at}: ${k}.${part} measured`).toContain(`${k}.${part}`)
      for (const k of ['chip.box', 'chip.spark', 'pill.box']) expect(names, `${at}: ${k} measured`).toContain(k)
      // One centre line: every glyph, count, box and the sparkline, whatever its shape. (The pill's words carry a descender: they
      // share the count's baseline, in one text run.)
      const off = p.inks.filter(i => i.name !== 'pill.words').flatMap(i => Math.abs(mid(i) - p.centre) > CENTRE_TOL ? [`${i.name} ${(mid(i) - p.centre).toFixed(1)}`] : [])
      expect.soft(off, `${at}: ink centres off the bar's centre line (${p.centre}), device px`).toEqual([])
      // One gap: glyph→count the same in the chip, the counters and the pill; item→item the same in the chip and the counters;
      // the counters as far from the chip as from the pill.
      const g = gapsOf(p)
      expect.soft(spread(g.pair), `${at}: glyph→count gaps ${table(g.pair)}`).toBeLessThanOrEqual(PAIR_SPREAD)
      expect.soft(spread(g.item), `${at}: item→item gaps ${table(g.item)}`).toBeLessThanOrEqual(ITEM_SPREAD)
      expect.soft(spread(g.segment), `${at}: segments ${table(g.segment)}`).toBeLessThanOrEqual(SEGMENT_TOL)
    }
  }, 300_000)
})
