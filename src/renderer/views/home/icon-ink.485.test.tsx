/** 485 A v2 (founder on card 3483d661 v1, 24 Oct: "Alignment needs to be better and consistent sizing and alignment of icons...
 *  some look still misaligned somehow"). Measured on v1 (ink at 4x, dark): in one project header the counters' icons drew
 *  8.4 (⧗ tally), 10.7 (⧗ pill) and 11.3 px (the working ring), a group's 7.7 (●) to 12.2 (⧗); every header icon sat 1.25 px
 *  (project) or 0.8 px (group) above the middle of its count; the top row's dot drew 7 px beside an 11-px hand; the status
 *  bar's fleet glyphs were text: ▶ and ◔ 7 px, ⌛ 11 px, ◔ 1 px low. The rule now, wherever a glyph counts something (a header's
 *  metadata, the top row's counters, the fleet chip):
 *   - three ink sizes, in the icon grid's units (24 to the box): a filled dot or a bare arrow 16, a ring, clock, crescent,
 *     square or check 18, an hourglass or a hand 20 (home-icons.css `--hi-optical`);
 *   - the ink is centred on the middle of its count's ink (≤ 0.5 px);
 *   - v3 (founder on card a0c9122d: "padding seems inconsistent a bit maybe"): a framed counter (top-row counters and list
 *     chips, the header's ⧗ / ✋ pills, the fleet chip) has its ink as far from its left edge as from its right one, and in
 *     the top row an icon sits beside its count whatever the count's digits (the room for more digits is the chip's edges').
 *  The real markup (332's gallery for the headers, the birdBite map's toolbar, 453's status bar with his fleet), the app's
 *  CSS, headless Chromium at device scale 4. Each glyph and each count is painted alone against its row with nothing painted;
 *  its ink is the box of the pixels that differ (edge rows and columns counted by their coverage). */
import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { birdBite, NOW as BB_NOW } from '../home-layout-invariants.fixtures'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { GIT_PROJECT_PATH, gitReading, snapshot } from './card-polish.332.testutil'
import { barMarkup, pane } from '../../components/shared/statusbar-453.testutil'

vi.mock('../../stores/gitStatus', async orig => ({ ...(await orig<object>()), useGitStatus: (p: string | null | undefined) => (p === GIT_PROJECT_PATH ? gitReading() : null) }))

const FLEET = [pane(1, 'awaiting', 'claude', 'acct_b88'), ...Array.from({ length: 31 }, (_, i) => pane(10 + i, 'working', 'claude', 'acct_b88')),
  ...Array.from({ length: 4 }, (_, i) => pane(50 + i, 'monitoring', 'claude', 'acct_b88')), ...Array.from({ length: 10 }, (_, i) => pane(60 + i, 'idle', 'claude', 'acct_max2'))]
/** Ink size in grid units (the box is 24), by icon id (`data-icon`, or a map state glyph's `data-work`). */
const TIER: Record<string, number> = { working: 16, streaming: 16, 'sends-to': 16, 'receives-from': 16,
  idle: 18, queued: 18, 'no-updates': 18, monitoring: 18, starting: 18, 'needs-you': 18, asleep: 18, archived: 18, 'link-pending': 18, schedule: 18, running: 18, delivered: 18,
  waiting: 20, 'waits-agent': 20, 'waits-human': 20, 'blocked-by': 20 }
/** Grid units: half a px of a 12-px box. */
const UNIT_TOL = 1
/** Screen px. */
const TOL = .5
const COUNTERS = '.home-map-tally, .hi-count, .home-dep-pill, .home-asleep-chip, .rts-counter, .home-drawer-chip, .fleet-chip'

type Ink = { t: number; b: number; l: number; r: number }
type Item = { kind: 'glyph' | 'count'; id: string; where?: string; of?: number; box?: number; ink?: Ink }
type Frame = { cls: string; l: number; r: number; ink?: Ink }
type Row = { label: string; items: Item[]; frames: Frame[] }
/** v3: the counters with a frame (a border or a fill), whose paddings are measured. */
const FRAMED = '.rts-counter, .home-drawer-chip, .home-dep-pill, .fleet-chip'
/** v3, screen px: a framed counter's ink is as far from its left edge as from its right one, within this. */
const PAD_TOL = 1.5
/** v3, screen px: in the top row a counter's icon is at most this far from its count's ink (5 px of gap and the air beside
 *  two glyphs), at one digit as at three. */
const ICON_TO_COUNT = 9

const MEASURE = String.raw`
  const { html, css, rows: rowSels, zoom, width, counters, framed } = input
  const ctx = await page.context().browser().newContext({ viewport: { width, height: 1600 }, deviceScaleFactor: 4 })
  const p = await ctx.newPage()
  try {
  await p.setContent('<html data-theme="dark"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important} .home-map-shell,.home-work-layout,.home-map-surface{height:auto!important;overflow:visible!important} .home-map-surface>svg{overflow:visible!important} .home-minimap,.home-viewport-marker{display:none!important} .home-enter-scale{opacity:1!important} [data-ink-scope] *{visibility:hidden!important} [data-ink-scope] [data-ink-on],[data-ink-scope] [data-ink-on] *{visibility:visible!important}</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div class="hormesis-home" style="width:'+width+'px;position:relative">'+html+'</div></body></html>')
  await p.evaluate(() => document.fonts.ready)
  if (zoom) { const vb = await p.evaluate(() => { const s = document.querySelector('svg[aria-label="Workspace activity map"]'); return s ? s.getAttribute('viewBox').split(/\s+/).map(Number) : null }); if (vb) await p.addStyleTag({ content: 'svg[aria-label="Workspace activity map"]{width:' + vb[2] * zoom + 'px!important;height:' + vb[3] * zoom + 'px!important;overflow:visible!important}' }) }
  const plan = await p.evaluate(([rowSels, counters, framed]) => {
    const vis = e => { const s = getComputedStyle(e), q = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > .05 && q.width > .1 && q.height > .1 }
    const rows = []; let id = 0
    for (const [label, sel] of rowSels) for (const r of document.querySelectorAll(sel)) {
      const q = r.getBoundingClientRect(); if (!vis(r) || q.right > innerWidth + 1) continue
      const items = []
      for (const c of r.querySelectorAll('svg')) {
        // (an svg inside an svg of the counter is part of its glyph; the headers themselves live in the map's svg)
        const box = c.closest(counters), outer = c.parentElement.closest('svg'); if (!box || !r.contains(box) || !vis(c) || (outer && box.contains(outer))) continue
        const k = 'i' + id++; c.setAttribute('data-ink', k)
        items.push({ k, kind: 'glyph', id: c.getAttribute('data-icon') || c.getAttribute('data-work') || 'svg', where: (box.getAttribute('class') || '').split(' ')[0], box: parseFloat(getComputedStyle(c).height) })
        // Its count: the first text in the counter after the glyph that starts with a digit.
        const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT); let n = w.nextNode()
        for (; n; n = w.nextNode()) if ((c.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) && /^\d/.test(n.textContent.trim()) && vis(n.parentElement)) break
        if (!n) continue
        const s = document.createElement('span'); n.parentNode.insertBefore(s, n); s.appendChild(n)
        const k2 = 'i' + id++; s.setAttribute('data-ink', k2); items.push({ k: k2, kind: 'count', id: n.textContent.trim().slice(0, 8), of: items.length - 1 })
      }
      // v3: the framed counters, for their paddings: the frame's border box against the ink of everything in it.
      const frames = []
      for (const f of r.querySelectorAll(framed)) { if (!vis(f)) continue; const b = f.getBoundingClientRect(), k = 'f' + id++; f.setAttribute('data-ink-frame', k); frames.push({ k, cls: (f.getAttribute('class') || '').split(' ')[0], l: b.left, r: b.right }) }
      if (!items.length && !frames.length) continue
      r.setAttribute('data-ink-row', String(rows.length))
      const x = Math.max(0, Math.floor(q.left) - 2), y = Math.max(0, Math.floor(q.top) - 2)
      rows.push({ label, items, frames, clip: { x, y, width: Math.min(Math.ceil(q.width) + 4, innerWidth - x), height: Math.ceil(q.height) + 4 } })
    }
    return rows
  }, [rowSels, counters, framed])
  const shot = async (n, k) => {
    await p.evaluate(([n, k]) => { const s = document.querySelector('[data-ink-row="'+n+'"]'); s.setAttribute('data-ink-scope', ''); document.querySelectorAll('[data-ink-on]').forEach(e => e.removeAttribute('data-ink-on'))
      if (k && k[0] === 'f') document.querySelectorAll('[data-ink-frame="'+k+'"] > *').forEach(e => e.setAttribute('data-ink-on', '')); else if (k) document.querySelector('[data-ink="'+k+'"]').setAttribute('data-ink-on', '') }, [n, k])
    const b = (await p.screenshot({ clip: plan[n].clip })).toString('base64')
    await p.evaluate(n => document.querySelector('[data-ink-row="'+n+'"]').removeAttribute('data-ink-scope'), n)
    return b
  }
  for (let n = 0; n < plan.length; n++) {
    const row = plan[n], ground = await shot(n, null)
    for (const it of [...row.items, ...row.frames]) {
      const ink = await p.evaluate(async ([a, b]) => {
        const read = async s => { const bm = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob()), cv = new OffscreenCanvas(bm.width, bm.height), c = cv.getContext('2d'); c.drawImage(bm, 0, 0); return c.getImageData(0, 0, bm.width, bm.height) }
        const A = await read(a), B = await read(b), rowP = new Array(A.height).fill(0), colP = new Array(A.width).fill(0)
        for (let y = 0; y < A.height; y++) for (let x = 0; x < A.width; x++) { const i = (y * A.width + x) * 4, d = Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2])); if (d > rowP[y]) rowP[y] = d; if (d > colP[x]) colP[x] = d }
        const max = Math.max(...rowP); if (max < 30) return null
        const edge = prof => { const t = prof.findIndex(v => v >= max * .1), e = prof.length - 1 - [...prof].reverse().findIndex(v => v >= max * .1); return [t + 1 - prof[t] / max, e + prof[e] / max] }
        const [t, b2] = edge(rowP), [l, r] = edge(colP)
        return { t: t / 4, b: b2 / 4, l: l / 4, r: r / 4 }
      }, [await shot(n, it.k), ground])
      if (ink) it.ink = { t: row.clip.y + ink.t, b: row.clip.y + ink.b, l: row.clip.x + ink.l, r: row.clip.x + ink.r } // page px, as the frames are
    }
    for (const it of [...row.items, ...row.frames]) delete it.k
    delete row.clip
  }
  return plan
  } finally { await ctx.close() }`

describe.skipIf(!chromiumBinary)('485 A v2 · a counter\'s glyph: one of three ink sizes, centred on its count (headers, top row, status bar)', () => {
  it('every counting glyph draws its tier\'s ink and is centred on its count\'s ink (≤ 0.5 px), 4x, dark', async () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    vi.stubGlobal('workspace', {})
    const gallery = snapshot(1)
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const s = birdBite()
    const v = render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={BB_NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
    const toolbar = v.container.querySelector('.home-map-toolbar')!.outerHTML
    v.unmount()
    const bar = await barMarkup('his state', { founder: false }, false, false, FLEET)
    const css = await appCss(gallery + toolbar + bar)
    const runs = [
      { html: gallery, zoom: 1, width: 2400, rows: [['header', '[data-container-header][data-polish]']] },
      { html: toolbar, zoom: 0, width: 1920, rows: [['top row', '.home-map-toolbar']] },
      { html: bar, zoom: 0, width: 1920, rows: [['status bar', 'footer']] },
    ].map(x => inChromium<Row[]>([{ ...x, css, counters: COUNTERS, framed: FRAMED }], MEASURE)[0])
    const rows = runs.flat()
    if (process.env.INK_OUT) (await import('node:fs')).writeFileSync(process.env.INK_OUT, JSON.stringify(rows, null, 1))
    const glyphs = rows.flatMap(r => r.items.filter(i => i.kind === 'glyph').map(i => ({ row: r.label, ...i })))
    // The fixture shows what the founder saw: header ⧗ / ● / ○ / the pill / ☾, the top row's ● ⧗ ✋, the fleet chip's three.
    for (const [row, ids] of [['header', ['waiting', 'working', 'idle', 'waits-agent', 'asleep']], ['top row', ['working', 'waits-agent', 'waits-human']], ['status bar', ['streaming', 'monitoring', 'waits-human']]] as const)
      for (const id of ids) expect(glyphs.some(g => g.row === row && g.id === id && g.ink), `${row}: a ${id} glyph with ink`).toBe(true)
    const size = glyphs.filter(g => g.ink && TIER[g.id]).flatMap(g => { const u = Math.max(g.ink!.b - g.ink!.t, g.ink!.r - g.ink!.l) / g.box! * 24
      return Math.abs(u - TIER[g.id]) > UNIT_TOL ? [`${g.row} ${g.where} ${g.id}: ${u.toFixed(1)} units, its size is ${TIER[g.id]}`] : [] })
    expect(size, 'ink size by tier').toEqual([])
    const centre = rows.flatMap(r => r.items.flatMap((g, n) => {
      if (g.kind !== 'glyph' || !g.ink) return []
      const c = r.items.find(i => i.kind === 'count' && i.of === n && i.ink)
      if (!c) return []
      const off = (g.ink!.t + g.ink!.b) / 2 - (c.ink!.t + c.ink!.b) / 2
      return Math.abs(off) > TOL ? [`${r.label} ${g.where} ${g.id} beside "${c.id}": ${off.toFixed(2)} px`] : []
    }))
    expect(centre, 'each glyph on its count\'s middle').toEqual([])
    // v3 (founder on card a0c9122d: "padding seems inconsistent a bit maybe"): measured on v2, the ⧗ pill's count stood 1.6 px
    // from the frame's right edge and its icon 3.5 px from the left; the fleet chip 11.9 against 9.9; and a top-row counter
    // kept its count's spare room between the icon and a single digit (16–25 px).
    const frames = rows.flatMap(r => r.frames.map(f => ({ row: r.label, ...f })))
    for (const cls of ['rts-counter', 'home-drawer-chip', 'home-dep-pill', 'fleet-chip']) expect(frames.some(f => f.cls === cls && f.ink), `a ${cls} with ink`).toBe(true)
    const pads = frames.filter(f => f.ink).flatMap(f => { const l = f.ink!.l - f.l, r = f.r - f.ink!.r
      return Math.abs(l - r) > PAD_TOL ? [`${f.row} ${f.cls}: ink ${l.toFixed(1)} px from the left edge, ${r.toFixed(1)} from the right`] : [] })
    expect(pads, 'a framed counter\'s ink, as far from both edges').toEqual([])
    const holes = rows.filter(r => r.label === 'top row').flatMap(r => r.items.flatMap((g, n) => {
      const c = g.kind === 'glyph' && g.ink ? r.items.find(i => i.kind === 'count' && i.of === n && i.ink) : undefined
      return c && c.ink!.l - g.ink!.r > ICON_TO_COUNT ? [`${g.where} ${g.id} → "${c.id}": ${(c.ink!.l - g.ink!.r).toFixed(1)} px`] : []
    }))
    expect(holes, 'a top-row icon beside its count').toEqual([])
  }, 300_000)
})
