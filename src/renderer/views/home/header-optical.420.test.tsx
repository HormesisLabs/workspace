/** 357 (founder, 4 Dec, founder-project-header-0525Z.png: the badge, the title, "main" and "+ Agent" "don't share one centre
 *  line"): a header row now has ONE CENTRE LINE, the middle of its title's line; the baseline group described below (420,
 *  485 A v2) put a 10 px chip's middle 2.2 px under an 18 px title's. The harness is unchanged; its line is the title's middle.
 * 420 (founder, 11 Oct ~17:20: "icons still don't seem perfectly aligned with text (icons and numbers with title)").
 *
 *  the agent measured it on 416 (ink at 4x, release CSS): a header row's chips were BOX-centred on the title's line, so they sat
 *  optically high: an icon's ink centred on the title's cap height while a mostly lowercase title's mass sits lower, and an
 *  11 px count's baseline sat above the title's baseline. The rule now:
 *   - every number in a header's metadata (counts, pills, the Git chip's dirty count, the folded sleepers) stands on the
 *     title's BASELINE;
 *   - every icon is centred on the middle of the title's x-height (baseline − x-height / 2);
 *  Measured before (291, 100 %): group counts 1.1 px above the baseline and their icons 2.1 px above the x-height middle;
 *  project counts 1.75, icons 1.3.
 *  485 A v2 (founder on card 3483d661: "consistent sizing and alignment of icons... some look still misaligned somehow"): on
 *  the x-height middle an icon sat 1.25 px above the middle of the count beside it on a project header and 0.8 px on a
 *  group's, and a pill's number 0.7 px off the counts' baseline. An icon labels its count, so the line is the COUNT's: every
 *  icon and every pill frame is centred on the middle of the counts' cap height (baseline − cap / 2), and a pill's number
 *  stands on the baseline like every other count.
 *  The CARD's status row is deliberately NOT changed: its counts already stand on its text's baseline (≤ 0.38 px) and ALL its
 *  icons (state glyph, counters, badges) share one line by 405's rule, the state word's optical centre. Moving only the
 *  counters' icons to the x-height middle put two icon lines 1 px apart on one row (332's guard caught it). The card row is
 *  measured here only for what must hold: counts on the baseline, its counter icons on one line.
 *
 *  The real map (jsdom render → markup, 332's gallery: a project header with every chip, group headers with counts and pills,
 *  card status rows) laid out in headless Chromium with the app's CSS, the map's svg at its viewBox size (one world px = z
 *  screen px, as in the app), at 150 / 100 / 85 / 70 / 50 %, dark and light, at device scale 1 and 4. Every number is SCREEN px:
 *   - baselines from a zero-size inline-block probe placed after the text (its top is the line's baseline);
 *   - the x-height from the title's own font in the page (canvas `measureText('x')`), at the title's screen scale;
 *   - an icon's ink from pixels: the header painted with only that icon visible against the header with nothing visible, the
 *     ink of each row (its strongest pixel), the extent from the first to the last inked row, each edge row counted by its
 *     coverage, its centre. */
import { cleanup } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { snapshot } from './card-polish.332.testutil'

vi.mock('../../stores/gitStatus', async orig => ({ ...(await orig<object>()),
  useGitStatus: (p: string | null | undefined) => (p === '/w/hw' ? { root: '/w/hw', state: 'dirty', branch: 'main', dirtyCount: 6, ahead: 2, behind: 0, worktree: false } : null) }))

const ZOOMS = [1.5, 1, .85, .7, .5]
const THEMES = ['dark', 'light'] as const
const SCALES = [1, 4]
/** Screen px. */
const TOL = .5

type Item = { kind: 'icon' | 'number' | 'pill' | 'box'; cls: string; text: string; off: number | null; boxC?: number }
type Row = { where: 'project' | 'group' | 'card'; title: string; baseline: number; mid: number; xHeight: number; items: Item[] }
type Measured = { z: number; theme: string; dsf: number; rows: Row[]; font: string }

/** The in-page measurement (runs in Chromium). Kept as a string: it is shipped to the browser as is. */
const MEASURE = `
  const { z, html, css, theme, dsf } = input
  const ctx = await page.context().browser().newContext({ viewport: { width: 2400, height: 1800 }, deviceScaleFactor: dsf })
  const p = await ctx.newPage()
  try {
  await p.setContent('<html data-theme="'+theme+'"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important} .home-map-shell,.home-work-layout,.home-map-surface{height:auto!important;overflow:visible!important} .home-map-surface>svg{overflow:visible!important} .home-minimap,.home-viewport-marker{display:none!important} .home-enter-scale{opacity:1!important} [data-ink-scope] *{visibility:hidden!important} [data-ink-scope] [data-ink-on],[data-ink-scope] [data-ink-on] *{visibility:visible!important}</style></head><body style="margin:0;background:rgb(var(--bg))"><div class="hormesis-home" style="width:2400px;height:1800px;position:relative">'+html+'</div></body></html>')
  await p.evaluate(() => document.fonts.ready)
  // The map's svg at the size its viewBox was made for, so one world px is z screen px, as in the app (a stretched svg
  // would magnify every offset).
  { const vb = await p.evaluate(() => document.querySelector('svg[aria-label="Workspace activity map"]').getAttribute('viewBox').split(/\\s+/).map(Number)); await p.addStyleTag({ content: 'svg[aria-label="Workspace activity map"]{width:' + vb[2] * z + 'px!important;height:' + vb[3] * z + 'px!important;overflow:visible!important}' }) }
  const plan = await p.evaluate(() => {
    const vis = e => { const s = getComputedStyle(e), q = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > .05 && q.width > .1 && q.height > .1 }
    const shownIn = (e, clip) => { const q = e.getBoundingClientRect(), c = clip.getBoundingClientRect(); return vis(e) && q.right > c.left + .5 && q.left < c.right - .5 }
    // The baseline of the line a text node is on: a zero-size inline-block right after it (its bottom margin edge is the baseline).
    // Both go in a plain inline wrapper around the text: where the text is a flex container's own child (a chip's count), the
    // wrapper is the flex item the anonymous one was, and the probe stays on the text's line instead of becoming an item.
    const baselineOf = node => { const w = document.createElement('span'), s = document.createElement('span'); s.style.cssText = 'display:inline-block;width:0;height:0;margin:0;padding:0;border:0;vertical-align:baseline'
      node.parentNode.insertBefore(w, node); w.appendChild(node); w.appendChild(s); const y = s.getBoundingClientRect().top; w.parentNode.insertBefore(node, w); w.remove(); return y }
    const firstText = (el, re) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (re.test(n.textContent.trim())) return n; return null }
    const g = new OffscreenCanvas(8, 8).getContext('2d')
    const metricsOf = el => { const cs = getComputedStyle(el), scale = el.getBoundingClientRect().height / el.offsetHeight, px = parseFloat(cs.fontSize); g.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily; const x = g.measureText('x')
      // the font's line metrics as ratios of its size (what a line box is built from), and the x-height
      return { font: +(px * scale).toFixed(3), asc: +(x.fontBoundingBoxAscent / px).toFixed(4), desc: +(x.fontBoundingBoxDescent / px).toFixed(4), xr: +(x.actualBoundingBoxAscent / px).toFixed(4), cr: +(g.measureText('H').actualBoundingBoxAscent / px).toFixed(4) } }
    const xHeightOf = el => { const m = metricsOf(el); return m.xr * m.font }
    let id = 0
    const rows = []
    const add = (where, scope, titleEl, titleText, meta, skip = null) => { const out = e => (skip && e.closest(skip)) || titleEl.contains(e)
      const baseline = baselineOf(titleText), xh = xHeightOf(titleEl), items = []
      scope.setAttribute('data-ink-row', String(rows.length))
      // Numbers: every text run in the metadata that starts with a digit (counts, pills, the folded "6 asleep").
      const nums = []; { const w = document.createTreeWalker(meta, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const t = n.textContent.trim(); if (/^\\d/.test(t) && !out(n.parentElement) && shownIn(n.parentElement, meta)) nums.push(n) } }
      // 485 A v2: the line icons and pill frames are centred on is the counts' cap middle (the cap height of their font).
      // 357: a HEADER row has one centre line, the middle of its title's line; a card's status row keeps the cap middle.
      const cap = nums.length ? (m => m.cr * m.font)(metricsOf(nums[0].parentElement)) : xh, mid = where === 'card' ? baseline - cap / 2 : baseline - (m => m.xr * m.font)(metricsOf(titleEl)) / 2 /* 357 Part 5: the title's x-height middle (the founder's pick on card v2) */
      for (const n of nums) { const t = n.textContent.trim(); const pill = n.parentElement.closest('.home-dep-pill'); if (pill) { const q = pill.getBoundingClientRect(); items.push({ kind: 'pill', cls: 'home-dep-pill', text: t.slice(0, 12), off: +(q.top + q.height / 2 - mid).toFixed(3) }) } items.push({ kind: 'number', cls: pill ? 'home-dep-pill' : (n.parentElement.getAttribute('class') || n.parentElement.tagName).split(' ')[0], text: t.slice(0, 12), font: metricsOf(n.parentElement).font, capPx: (m => m.cr * m.font)(metricsOf(n.parentElement)), baseline: baselineOf(n), box: (b => +(b.top + b.height / 2).toFixed(3))(n.parentElement.getBoundingClientRect()) }) }
      // Icons: every outermost svg of the metadata (an svg in an svg is part of its glyph), tagged for the pixel pass.
      for (const s of meta.querySelectorAll('svg')) { const outer = s.parentElement.closest('svg'); if (outer && meta.contains(outer)) continue; if (out(s) || !shownIn(s, meta)) continue
        const k = 'i' + (id++); s.setAttribute('data-ink', k); items.push({ kind: 'icon', cls: (s.getAttribute('class') || 'svg').split(' ')[0] + '<' + (s.parentElement.getAttribute('class') || '').split(' ')[0], text: '', ink: k, boxC: (b => +(b.top + b.height / 2).toFixed(3))(s.getBoundingClientRect()), boxH: +s.getBoundingClientRect().height.toFixed(3), shapeC: (q => q ? (b => +(b.top + b.height / 2).toFixed(3))(q.getBoundingClientRect()) : null)(s.querySelector('circle, path')) }) }
      // 357 Part 5: the row's other marks (the badge, the layers icon, "+ Agent", and the chevron, which the map draws in its
      // top layer over the header): boxes, centred on the same line.
      if (where !== 'card') { const hb = scope.getBoundingClientRect(); const boxes = [...scope.querySelectorAll('.project-identity-icon, .home-map-group-glyph, .home-project-add-agent'), ...[...document.querySelectorAll('.home-group-chevron-hit > .home-group-chevron')].filter(c => { const q = c.getBoundingClientRect(); return q.top < hb.bottom && q.bottom > hb.top && q.right <= hb.left + hb.width / 2 && q.left >= hb.left - 40 })]
        for (const e of boxes) { const q = e.getBoundingClientRect(); if (q.width > 0 && q.height > 0) items.push({ kind: 'box', cls: (e.getAttribute('class') || '').split(' ').pop(), text: '', off: null, boxC: +(q.top + q.height / 2).toFixed(3) }) } }
      const r = scope.getBoundingClientRect()
      // only rows wholly on the page can be photographed (the camera can leave a header off it at 150 %)
      if (r.left < 3 || r.top < 3 || r.right > innerWidth - 3 || r.bottom > innerHeight - 3) { scope.removeAttribute('data-ink-row'); for (const i of items) if (i.ink) meta.querySelector('[data-ink="'+i.ink+'"]').removeAttribute("data-ink"); return false }
      rows.push({ where, title: titleText.textContent.trim().slice(0, 24), cssEx: (() => { const q = document.createElement('span'); q.style.cssText = 'display:inline-block;width:0;height:1ex'; titleEl.appendChild(q); const v = q.getBoundingClientRect().height; q.remove(); return +v.toFixed(3) })(), metrics: metricsOf(titleEl), titleBox: (b => +(b.top + b.height / 2).toFixed(3))(titleEl.getBoundingClientRect()), baseline, xHeight: xh, cap, mid, items, clip: { x: Math.floor(r.left) - 2, y: Math.floor(r.top) - 2, width: Math.ceil(r.width) + 4, height: Math.ceil(r.height) + 4 } }); return true
    }
    for (const h of document.querySelectorAll('[data-container-header][data-polish]')) {
      if (!vis(h)) continue
      const project = h.classList.contains('home-map-project-header')
      const title = h.querySelector(project ? '.project-identity-name' : '.home-map-group-name'), meta = project ? h.querySelector('.home-header-meta') : h
      if (!title || !vis(title) || !meta || !vis(meta)) continue
      const tt = firstText(title, /\\S/); if (!tt) continue
      if (!add(project ? 'project' : 'group', h, title, tt, meta, project ? null : '.home-map-group-glyph, .home-header-grip, .home-header-slot')) continue
      // A group's folded sleepers ("6 asleep") sit beside its counts: the same rule.
      const asleep = h.querySelector('.home-group-asleep'); if (asleep && vis(asleep) && !meta.contains(asleep)) { const last = rows[rows.length - 1], n = firstText(asleep, /^\\d/); if (n) last.items.push({ kind: 'number', cls: 'home-group-asleep', text: n.textContent.trim().slice(0, 12), baseline: baselineOf(n) }) }
    }
    // The card's status row: its counters against its own text, the age.
    for (const row of document.querySelectorAll('g.home-agent-tile .home-tile-content[data-variant] > .home-tile-state')) {
      if (!vis(row)) continue
      const since = row.querySelector('.home-tile-since'); if (!since || !vis(since)) continue
      const tt = firstText(since, /\\S/); if (!tt) continue
      const tile = row.closest('g.home-agent-tile')
      if (![...row.children].some(c => c !== since && vis(c))) continue
      if (!add('card', row, since, tt, row, '.home-tile-state > svg, .home-tile-word, .home-tile-what')) continue
      const last = rows[rows.length - 1]; last.title = (tile.getAttribute('aria-label') || '').split(' · ')[0] + ' · ' + last.title
    }
    return rows
  })
  // Drop the age's own text from the card rows' numbers (it starts with a digit): it is the reference.
  for (const r of plan) if (r.where === 'card') r.items = r.items.filter(x => !(x.kind === 'number' && x.cls === 'home-tile-since'))
  const inkRows = async (row, k) => {
    await p.evaluate(([n, k]) => { const s = document.querySelector('[data-ink-row="'+n+'"]'); s.setAttribute('data-ink-scope', ''); document.querySelectorAll('[data-ink-on]').forEach(e => e.removeAttribute('data-ink-on')); if (k) document.querySelector('[data-ink="'+k+'"]').setAttribute('data-ink-on', '') }, [plan.indexOf(row), k])
    const shot = (await p.screenshot({ clip: row.clip })).toString('base64')
    await p.evaluate(n => document.querySelector('[data-ink-row="'+n+'"]').removeAttribute('data-ink-scope'), plan.indexOf(row))
    return shot
  }
  for (const row of plan) {
    const ground = await inkRows(row, null)
    for (const it of row.items) {
      if (it.kind === 'pill') continue
      if (it.kind === 'number') { it.off = +(row.where === 'card' ? it.baseline - row.baseline : it.baseline - it.capPx / 2 - row.mid /* 357 r2: the digits' ink middle against the title's */).toFixed(3); it.blFromBox = +(it.baseline - it.box).toFixed(3); delete it.baseline; continue }
      const on = await inkRows(row, it.ink)
      const centre = await p.evaluate(async ([a, b, dsf]) => {
        const read = async s => { const bm = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob()), cv = new OffscreenCanvas(bm.width, bm.height), c = cv.getContext('2d'); c.drawImage(bm, 0, 0); return c.getImageData(0, 0, bm.width, bm.height) }
        const A = await read(a), B = await read(b), prof = []
        for (let y = 0; y < A.height; y++) { let m = 0; for (let x = 0; x < A.width; x++) { const i = (y * A.width + x) * 4; m = Math.max(m, Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2])) } prof.push(m) }
        const max = Math.max(...prof); if (max < 30) return { c: null, max, w: A.width, h: A.height }
        // The ink's top and bottom edges from coverage: the first and last inked rows count by how strongly they are inked
        // against the icon's strongest pixel, so a part-covered edge row puts the edge inside it (sub-pixel at 1x too).
        // The ink is the run of rows around the strongest one; a faint row cut off from it by more than one blank row per
        // device px is not the icon (357 Part 5: a 9/83 row two blank rows above the dep pill's hand at 50 %, light).
        const lit = y => prof[y] >= max * .1, im = prof.indexOf(max), gap = Math.max(1, Math.round(dsf))
        let t = im, b2 = im
        for (let y = im - 1, blank = 0; y >= 0 && blank <= gap; y--) { if (lit(y)) { t = y; blank = 0 } else blank++ }
        for (let y = im + 1, blank = 0; y < prof.length && blank <= gap; y++) { if (lit(y)) { b2 = y; blank = 0 } else blank++ }
        const top = t + 1 - prof[t] / max, bottom = b2 + prof[b2] / max
        // 357: where the difference is, so a failure says whether it is the icon's own ink or something else that changed.
        let x0 = A.width, x1 = -1; for (let y = t; y <= b2; y++) for (let x = 0; x < A.width; x++) { const i = (y * A.width + x) * 4; if (Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2])) >= max * .1) { x0 = Math.min(x0, x); x1 = Math.max(x1, x) } }
        return { c: (top + bottom) / 2 / dsf, max, dbg: 'rows ' + t + '-' + b2 + ' cols ' + x0 + '-' + x1 + ' max ' + max + ' prof ' + prof.slice(Math.max(0, t - 1), b2 + 2).join(',') }
      }, [on, ground, dsf])
      it.off = centre.c === null ? null : +(row.clip.y + centre.c - row.mid).toFixed(3)
      it.dbg = centre.dbg + ' clip ' + row.clip.x + ',' + row.clip.y + ' boxTop ' + (it.boxC - it.boxH / 2).toFixed(2) + ' h ' + it.boxH
      delete it.ink
    }
    delete row.clip
  }
  const font = await p.evaluate(() => { const t = document.querySelector('.home-map-group-name'); return t ? getComputedStyle(t).fontFamily : '' })
  return { z, theme, dsf, rows: plan, font }
  } finally { await ctx.close() }`

let measured: Measured[] = []
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const describeRow = (m: Measured, r: Row) => `${m.theme} z${m.z} x${m.dsf} ${r.where} "${r.title}"`

describe.skipIf(!chromiumBinary)('420 · 357: a header row has ONE centre line: counts, pills and icons on the middle of the title\'s line (150 → 50 %, dark/light, 1x/4x)', () => {
  beforeAll(async () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    vi.stubGlobal('workspace', {})
    const snaps = ZOOMS.map(z => ({ z, html: snapshot(z) }))
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(snaps.map(s => s.html).join('\n'))
    measured = inChromium<Measured>(THEMES.flatMap(theme => SCALES.flatMap(dsf => snaps.map(s => ({ ...s, css, theme, dsf })))), MEASURE)
    if (process.env.HTML_OUT) (await import('node:fs')).writeFileSync(process.env.HTML_OUT, snaps.find(s => s.z === 1)!.html)
    if (process.env.MEASURE_OUT) (await import('node:fs')).writeFileSync(process.env.MEASURE_OUT, JSON.stringify(measured, null, 1))
  }, 900_000)

  it('the fixture measures a project header, group headers with counts and the folded asleep text, and card status rows, at every zoom', () => {
    for (const m of measured) {
      const where = new Set(m.rows.filter(r => r.items.length).map(r => r.where))
      for (const w of ['project', 'group', 'card']) expect(where.has(w as Row['where']), `${w} at ${m.theme} z${m.z} x${m.dsf}`).toBe(true)
      if (m.z <= 1) expect(m.rows.some(r => r.items.some(i => i.cls === 'SPAN' && r.where === 'project')), `project counts at z${m.z}`).toBe(true)
      expect(m.rows.every(r => r.items.every(i => i.kind === 'number' || i.kind === 'box' || i.off !== null)), `every icon has ink at z${m.z} x${m.dsf}`).toBe(true)
    }
  })

  it('357 Part 5: the badge, the chevron, the layers icon and "+ Agent" are centred on the same line (within 1 px: boxes centred on a pixel-rounded line box)', () => {
    const off = measured.flatMap(m => m.rows.flatMap(r => r.items.filter(i => i.kind === 'box' && Math.abs(i.boxC! - r.mid) > 1).map(i => `${describeRow(m, r)} ${i.cls} ${(i.boxC! - r.mid).toFixed(2)}`)))
    expect(off).toEqual([])
  })
  it('every header count is centred on the title\'s line; a card\'s counts stand on its text\'s baseline (≤ 0.5 px)', () => {
    const off = measured.flatMap(m => m.rows.flatMap(r => r.items.filter(i => i.kind === 'number' && Math.abs(i.off!) > TOL).map(i => `${describeRow(m, r)} ${i.cls} "${i.text}" ${i.off!.toFixed(2)}`)))
    expect(off).toEqual([])
  })

  it('every dep pill (a framed mark, its number centred in it) is centred on the row\'s centre line (≤ 0.5 px)', () => {
    expect(measured.some(m => m.rows.some(r => r.where === 'group' && r.items.some(i => i.kind === 'pill'))), 'a group header with pills').toBe(true)
    const off = measured.flatMap(m => m.rows.flatMap(r => r.items.filter(i => i.kind === 'pill' && Math.abs(i.off!) > TOL).map(i => `${describeRow(m, r)} pill "${i.text}" ${i.off!.toFixed(2)}`)))
    expect(off).toEqual([])
  })

  it('every icon\'s box is centred on the row\'s centre line (≤ 0.5 px)', () => {
    const off = measured.flatMap(m => m.rows.filter(r => r.where !== 'card').flatMap(r => r.items.filter(i => i.kind === 'icon' && Math.abs(i.boxC! - r.mid) > TOL).map(i => `${describeRow(m, r)} ${i.cls} ${(i.boxC! - r.mid).toFixed(2)}`)))
    expect(off).toEqual([])
  })

  it('a card\'s status row is left on its own rule: its counters\' icons share one line (≤ 0.5 px)', () => {
    const off = measured.flatMap(m => m.rows.filter(r => r.where === 'card').flatMap(r => {
      const ys = r.items.filter(i => i.kind === 'icon').map(i => i.boxC!)
      return ys.length > 1 && Math.max(...ys) - Math.min(...ys) > TOL ? [`${describeRow(m, r)} icon lines ${ys.map(y => y.toFixed(2))}`] : []
    }))
    expect(off).toEqual([])
  })

  /** Chromium paints an inline <svg> at its layout box SNAPPED to a whole layout px, and the map lays its headers out in world
   *  px, so the ink can land up to half a world px (z / 2 screen px) from the box, plus half a device px when it is rasterised
   *  (measured on 291 + 420, a group's pill at 150 %: box and shape 0.03 px from the x-height middle, ink 0.61 px at 4x, 0.80
   *  at 1x). The rule is the box's (above); the painted ink follows its box within that snap, and is held to 0.5 px wherever
   *  the snap is smaller. */
  const snap = (z: number, dsf: number) => Math.max(TOL, z / 2 + .5 / dsf)
  it('every icon\'s ink is centred on the row\'s centre line (≤ 0.5 px, or within the svg\'s pixel snap of its box)', () => {
    const off = measured.flatMap(m => m.rows.filter(r => r.where !== 'card').flatMap(r => r.items.filter(i => i.kind === 'icon' && i.off !== null && (Math.abs(i.off) > snap(m.z, m.dsf) || Math.abs(i.off - (i.boxC! - r.mid)) > snap(m.z, m.dsf))).map(i => `${describeRow(m, r)} ${i.cls} ink ${i.off!.toFixed(2)} box ${(i.boxC! - r.mid).toFixed(2)} [${(i as Item & { dbg?: string }).dbg}]`)))
    expect(off).toEqual([])
  })
})
