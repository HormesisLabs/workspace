/** 332 (founder, 5 Oct: founder-card-0510.png, founder-header-0510.png, founder-project-0510.png): "icons are inconsistent in
 *  size; text and icons are misaligned; the state word Working or Idle reads BIGGER than the agent name; the project header
 *  chips have mixed sizes, baselines and paddings".
 *
 *  The real map (jsdom render → markup) measured in headless Chromium with the app's CSS, at 100 / 85 / 70 / 60 / 50 %, dark and
 *  light, on a fixture that draws every card type (lead, PM lead with tasks, Codex, worker) in every activity state the map
 *  paints (working, idle, needs you, waiting, blocked on agents, failed, asleep), plus the project and group headers.
 *  Every size is a SCREEN px (computed CSS size × the card's on-screen scale), so it is what the founder reads.
 *
 *  Asserts the one type scale (card-type.ts `CARD_TYPE`): the name is the largest text on every card at every zoom, the state
 *  word is next, the meta (detail, since, subject, counts) is tertiary; ONE icon box per tier (every card row icon, every
 *  header meta icon); every chip on a row the same height, centred on the row; every header chip the same height.
 *  GALLERY_OUT=<dir> also writes a PNG per card / header per zoom and theme, and the measurements, for the gallery. */
import { cleanup } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { GALLERY_CARDS, snapshot } from './card-polish.332.testutil'

/** The project's Git reading (card-polish.332.testutil.tsx `gitReading()`: main, six changes, two ahead), as main would push it.
 *  The store's push/flush seam left the chip empty inside the full map render, so the fixture answers the hook directly for
 *  the project path. A literal: vi.mock's factory is hoisted above the imports. */
vi.mock('../../stores/gitStatus', async orig => ({ ...(await orig<object>()),
  useGitStatus: (p: string | null | undefined) => (p === '/w/hw' ? { root: '/w/hw', state: 'dirty', branch: 'main', dirtyCount: 6, ahead: 2, behind: 0, worktree: false } : null) }))

const ZOOMS = [1, .85, .7, .6, .5]
const THEMES = ['dark', 'light'] as const

type Box = { x: number; y: number; w: number; h: number }
type Text = Box & { px: number; weight: number; baseline: number; color: string; text: string }
type Icon = Box & { cls: string; cy: number; official?: string }
export type CardM = { key: string; label: string; role: string; work: string; variant: string; scale: number; surface: Box; name?: Text; word?: Text; texts: Record<string, Text>; icons: Icon[]; chips: Icon[]; statusRow?: Box; nameRow?: Box }
export type HeaderM = { level: string; title?: Text; texts: Record<string, Text>; icons: Icon[]; chips: Icon[]; row?: Box }
export type Measured = { z: number; theme: string; cards: CardM[]; headers: HeaderM[] }

/** The in-page measurement (runs in Chromium). Kept as a string: it is shipped to the browser as is. */
const MEASURE = `
  const { z, html, css, theme, out } = input
  await page.setViewportSize({ width: 2400, height: 1800 })
  await page.setContent('<html data-theme="'+theme+'"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important} .home-map-shell,.home-work-layout,.home-map-surface{height:auto!important;overflow:visible!important} .home-map-surface>svg{width:900px!important;height:550px!important;overflow:visible!important} .home-minimap,.home-viewport-marker{display:none!important} .home-enter-scale{opacity:1!important}</style></head><body style="margin:0;background:rgb(var(--bg))"><div class="hormesis-home" style="width:2400px;height:1800px;position:relative">'+html+'</div></body></html>')
  await page.evaluate(() => document.fonts.ready)
  const m = await page.evaluate(({ z }) => {
    const vis = e => { const s = getComputedStyle(e), q = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > .05 && q.width > .1 && q.height > .1 }
    const R = (r, o) => ({ x: +(r.left - o.left).toFixed(2), y: +(r.top - o.top).toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) })
    // A text's baseline: a zero-size inline-block at the baseline of its first line.
    const text = (e, o, scale) => { if (!e || !vis(e)) return undefined
      const s = getComputedStyle(e), probe = document.createElement('span'); probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'
      const own = c => [...c.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())
      const leaf = own(e) ? e : [...e.querySelectorAll('*')].find(own) || e
      const ls = getComputedStyle(leaf)
      leaf.appendChild(probe); const b = probe.getBoundingClientRect().top; probe.remove()
      return { ...R(e.getBoundingClientRect(), o), px: +(parseFloat(ls.fontSize) * scale).toFixed(2), weight: +ls.fontWeight, baseline: +(b - o.top).toFixed(2), color: ls.color, text: e.textContent.trim().slice(0, 28) } }
    // An icon's BOX: an HTML-hosted <svg> by its CSS box; an <svg> nested in SVG by its declared width/height through its parent's
    // transform (its bounding rect would be its ink, not its box).
    const declared = e => { if (e.tagName.toLowerCase() !== 'svg' || e.parentElement?.namespaceURI !== 'http://www.w3.org/2000/svg' || !e.getAttribute('width')) return null
      const m = e.parentElement.getScreenCTM(), p = new DOMPoint(+(e.getAttribute('x') || 0), +(e.getAttribute('y') || 0)).matrixTransform(m)
      const w = +e.getAttribute('width') * m.a, h = +e.getAttribute('height') * m.d; return { left: p.x, top: p.y, right: p.x + w, bottom: p.y + h, width: w, height: h } }
    // 485 A v2: a counter's glyph is drawn at its ink size by a \`scale\` about its centre (home-icons.css --hi-optical); its BOX is
    // the rect without that scale.
    const unscaled = (e, r) => { const s = getComputedStyle(e).scale, k = s && s !== 'none' ? parseFloat(s) : 1; if (k === 1) return r
      const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2, w = r.width / k, h = r.height / k; return { left: cx - w / 2, right: cx + w / 2, top: cy - h / 2, bottom: cy + h / 2, width: w, height: h } }
    const icon = (e, o) => { const r = declared(e) || unscaled(e, e.getBoundingClientRect()); return { ...R(r, o), cls: (e.getAttribute('class') || e.tagName).trim().split(/\\s+/).join('.') + (e.closest('[data-chip-kind]') ? ':' + e.closest('[data-chip-kind]').getAttribute('data-chip-kind') : ''), cy: +((r.top + r.bottom) / 2 - o.top).toFixed(2), official: e.closest('[data-official]')?.getAttribute('data-provider-mark') || undefined } }
    const top = (list) => list.filter((e, i, a) => !a.some(p => p !== e && p.contains(e)))
    const cards = [], headers = []
    for (const tile of document.querySelectorAll('g.home-agent-tile')) {
      const surface = tile.querySelector('.home-worker-surface'); if (!surface || !vis(surface)) continue
      const o = surface.getBoundingClientRect(), scale = o.width / +surface.getAttribute('width')
      const body = tile.querySelector('.home-tile-content')
      const texts = {}
      for (const [k, sel] of [['role', '.home-card-role'], ['subject', '.home-tile-subject'], ['detail', '.home-tile-state > .home-tile-what'], ['since', '.home-tile-since'], ['provider', '.hi-provider'], ['leadTag', '.home-lead-tag, .home-card-metadata .home-map-label'], ['tasks', '.home-tasks-chip'], ['work', '.home-work-badge']]) { const t = text(tile.querySelector(sel), o, scale); if (t) texts[k] = t }
      const svgCount = [...tile.querySelectorAll('.home-dep-badge-count, .home-surfaces-badge text')].filter(vis)
      svgCount.forEach((e, i) => { const r = e.getBoundingClientRect(); texts['svgcount' + i] = { ...R(r, o), px: +(parseFloat(getComputedStyle(e).fontSize) * scale).toFixed(2), weight: +getComputedStyle(e).fontWeight, baseline: 0, color: getComputedStyle(e).fill, text: e.textContent } })
      const icons = top([...tile.querySelectorAll('svg, img, .project-identity-icon')].filter(e => e !== tile.ownerSVGElement && !e.closest('.home-card-actions') && e.closest('g.home-agent-tile') === tile && (e.closest('.home-tile-content') || e.closest('.home-dep-badge, .home-surfaces-badge'))).filter(vis))
        .map(e => icon(e, o))
      // SVG-drawn badges carry their icon as a nested svg/g: count the badge icons, not their frames.
      for (const b of tile.querySelectorAll('.home-dep-badge .hi, .home-surfaces-badge .hi, .home-surfaces-badge svg')) if (vis(b) && !icons.some(i => i.x === R(b.getBoundingClientRect(), o).x && i.y === R(b.getBoundingClientRect(), o).y)) icons.push(icon(b, o))
      const chips = top([...tile.querySelectorAll('.hi-provider, .home-work-badge, .home-tasks-chip, .home-dep-badge, .home-surfaces-badge, .home-tile-wake, .home-lead-tag, .home-card-metadata .home-map-label, .home-card-chip')].filter(vis)).map(e => icon(e, o))
      const sr = tile.querySelector('.home-tile-state'), nr = tile.querySelector('.home-map-name')
      const halo = tile.querySelector('.home-map-halo')
      cards.push({ bg: halo ? getComputedStyle(halo).fill : '', key: tile.getAttribute('data-layout-key'), label: (tile.getAttribute('aria-label') || '').split(' · ')[0], role: tile.getAttribute('data-role'), work: tile.getAttribute('data-work'), variant: body?.getAttribute('data-variant') || '', scale: +scale.toFixed(4),
        surface: { x: +o.left.toFixed(2), y: +o.top.toFixed(2), w: +o.width.toFixed(2), h: +o.height.toFixed(2) },
        nameCut: (e => { if (!e || e.scrollWidth <= e.clientWidth + 1) return false
          // R-NAME (DESIGN §3): the person's name is never cut; the " — Role" suffix is the first thing to give way.
          const role = e.querySelector('.home-card-role'); if (!role) return true
          return (role.getBoundingClientRect().left - e.getBoundingClientRect().left) / scale > e.clientWidth + .5 })(tile.querySelector('.home-card-name-text')),
        roleCut: (e => !!e && e.scrollWidth > e.clientWidth + 1)(tile.querySelector('.home-card-name-text')), name: text(tile.querySelector('.home-card-name-text'), o, scale), word: text(tile.querySelector('.home-tile-word') || tile.querySelector('.home-tile-state > span:not(.home-tile-what):not(.home-tile-since):not(.sr-only):not(.hi-count):not(.home-card-relation-slot)'), o, scale), texts, icons, chips,
        statusRow: sr && vis(sr) ? R(sr.getBoundingClientRect(), o) : undefined, nameRow: nr && vis(nr) ? R(nr.getBoundingClientRect(), o) : undefined })
    }
    for (const h of document.querySelectorAll('[data-container-header]')) {
      if (!vis(h)) continue
      const o = h.getBoundingClientRect(), fo = h.closest('foreignObject'), scale = fo ? o.width / h.offsetWidth : 1
      const title = text(h.querySelector('.project-identity-name, .home-map-group-name'), o, scale)
      const metaRoot = h.querySelector('.home-header-meta') || h.querySelector('.home-map-group-counts') || h
      const chipEls = top([...metaRoot.querySelectorAll('.home-git-chip, .git-chip, [class*="git-chip"], .home-project-asleep, [class*="asleep-chip"], .home-map-tally > *, .home-dep-pill, .home-related-count, .hi-count, .home-group-asleep, .home-header-chip')].filter(vis))
      const texts = {}; chipEls.forEach((e, i) => { const t = text(e, o, scale); if (t) texts[i + ':' + (e.getAttribute('class') || e.tagName).split(' ')[0]] = t })
      headers.push({ level: h.getAttribute('data-level'), title, texts,
        icons: top([...h.querySelectorAll('svg, img')].filter(e => !e.closest('.home-header-grip') && vis(e))).map(e => icon(e, o)), chips: chipEls.map(e => icon(e, o)),
        row: R(o, o) })
    }
    return { cards, headers }
  }, { z })
  if (out) {
    const fs = await import('node:fs')
    const pad = Math.round(10 * z)
    for (const c of m.cards) { const s = c.surface; const buf = await page.screenshot({ clip: { x: Math.max(0, s.x - pad), y: Math.max(0, s.y - pad), width: s.w + 2 * pad, height: s.h + 2 * pad } }); fs.writeFileSync(out + '/card-' + c.key.replace(/[^a-z0-9]+/gi, '_') + '-' + z + '-' + theme + '.png', buf) }
    // 332 r4: the lead row as one picture (every lead card's surface, unioned), to compare the tile, tag and name lines.
    const leads = m.cards.filter(c => /_pane_(lead|pm|lz|ln|ls)_/.test('_' + c.key.replace(/[^a-z0-9]+/gi, '_') + '_'))
    if (leads.length) { const x0 = Math.min(...leads.map(c => c.surface.x)), y0 = Math.min(...leads.map(c => c.surface.y)), x1 = Math.max(...leads.map(c => c.surface.x + c.surface.w)), y1 = Math.max(...leads.map(c => c.surface.y + c.surface.h))
      fs.writeFileSync(out + '/leadrow-' + z + '-' + theme + '.png', await page.screenshot({ clip: { x: Math.max(0, x0 - pad), y: Math.max(0, y0 - pad), width: x1 - x0 + 2 * pad, height: y1 - y0 + 2 * pad } })) }
    const hs = await page.$$('[data-container-header]')
    let hi = 0
    for (const h of hs) { const b = await h.boundingBox(); if (!b || b.width < 2) continue; const lvl = await h.getAttribute('data-level'); const buf = await page.screenshot({ clip: { x: Math.max(0, b.x - 6), y: Math.max(0, b.y - 6), width: Math.min(b.width, 900) + 12, height: b.height + 12 } }); fs.writeFileSync(out + '/header-' + lvl + '-' + (hi++) + '-' + z + '-' + theme + '.png', buf) }
    const full = await page.screenshot({ clip: { x: 0, y: 0, width: 1600, height: 1100 } }); fs.writeFileSync(out + '/map-' + z + '-' + theme + '.png', full)
  }
  return { z, theme, ...m }`

let measured: Measured[] = []
const setup = () => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  vi.stubGlobal('workspace', {})
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe.skipIf(!chromiumBinary)('332 · one type scale, one icon box per tier, one chip spec (every card type and state, 100 → 50 %)', () => {
  beforeAll(async () => {
    setup()
    const snaps = ZOOMS.map(z => ({ z, html: snapshot(z) }))
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(snaps.map(s => s.html).join('\n'))
    const out = process.env.GALLERY_OUT
    if (process.env.HTML_OUT) { const fs = await import('node:fs'); fs.writeFileSync(process.env.HTML_OUT + '.css', css); snaps.forEach(s => fs.writeFileSync(`${process.env.HTML_OUT}-${s.z}.html`, s.html)) }
    measured = inChromium<Measured>(THEMES.flatMap(theme => snaps.map(s => ({ ...s, theme, css, out }))), MEASURE)
    if (process.env.MEASURE_OUT) (await import('node:fs')).writeFileSync(process.env.MEASURE_OUT, JSON.stringify(measured, null, 1))
  }, 600_000)

  it('the fixture draws every gallery card at every zoom in both themes', () => {
    for (const m of measured) expect(m.cards.length, `${m.theme} ${m.z}`).toBeGreaterThanOrEqual(GALLERY_CARDS.length)
  })

  it('the project header draws its Git chip (branch and dirty count) at 100, 85 and 70 % in both themes', () => {
    for (const m of measured.filter(x => x.z >= .7)) {
      const p = m.headers.find(h => h.level === 'project')
      expect(p?.chips.some(c => c.cls.split(/[.:]/).includes('git-chip')), `${m.theme} ${m.z}`).toBe(true)
    }
  })

  it.each(THEMES.flatMap(t => ZOOMS.map(z => [t, z] as const)))('%s at %s: the name is the largest text on every card; the state word never reads bigger', (theme, z) => {
    const m = measured.find(x => x.theme === theme && x.z === z)!, bad: string[] = []
    for (const c of m.cards) {
      if (!c.name) { bad.push(`${c.label}: no name`); continue }
      if (c.word && !(c.name.px > c.word.px)) bad.push(`${c.label}: name ${c.name.px} px ≤ state word ${c.word.px} px`)
      if (c.word && c.word.weight > c.name.weight) bad.push(`${c.label}: state word ${c.word.weight} heavier than name ${c.name.weight}`)
      for (const [k, t] of Object.entries(c.texts)) if (k !== 'role' && !(t.px < c.name.px)) bad.push(`${c.label}: ${k} ${t.px} px ≥ name ${c.name.px} px`)
      // Tertiary (meta) never outranks the state word.
      for (const k of ['detail', 'since', 'subject']) { const t = c.texts[k]; if (t && c.word && t.px > c.word.px + .01) bad.push(`${c.label}: ${k} ${t.px} px > state word ${c.word.px} px`) }
    }
    expect(bad).toEqual([])
  })

  it.each(THEMES.flatMap(t => ZOOMS.map(z => [t, z] as const)))('%s at %s: no person\'s name is cut (R-NAME; the role suffix gives way first)', (theme, z) => {
    const m = measured.find(x => x.theme === theme && x.z === z)!
    expect(m.cards.filter(c => (c as CardM & { nameCut?: boolean }).nameCut).map(c => c.label)).toEqual([])
  })

  it.each(THEMES.flatMap(t => ZOOMS.map(z => [t, z] as const)))('%s at %s: one icon box on every card row (status glyph, counters, provider, run glyph, badges)', (theme, z) => {
    const m = measured.find(x => x.theme === theme && x.z === z)!, sizes = new Map<string, string[]>()
    for (const c of m.cards) for (const i of c.icons) {
      if (/project-identity/.test(i.cls)) continue // the lead's project tile is the identity tier, not a row icon
      // 332 r5: the official Codex mark (founder builds) is its brand file with the prescribed clear space: a 1.5em canvas whose
      // flower is 2/3 of it (provider-mark.css, 280 judge v1). What it draws is the flower, so the flower is its icon box.
      const drawn = i.cls.startsWith('IMG') && i.official === 'codex' ? 2 / 3 : 1
      const s = `${(Math.max(i.w, i.h) * drawn / c.scale).toFixed(1)}`; sizes.set(s, [...(sizes.get(s) ?? []), `${c.label}:${i.cls}`])
    }
    expect([...sizes.keys()], JSON.stringify(Object.fromEntries(sizes))).toHaveLength(1)
  })

  it.each(THEMES.flatMap(t => ZOOMS.map(z => [t, z] as const)))('%s at %s: card chips share one height; bare status counts share the text baseline', (theme, z) => {
    const m = measured.find(x => x.theme === theme && x.z === z)!, bad: string[] = []
    const hs = new Set<string>()
    for (const c of m.cards) for (const ch of c.chips) {
      hs.add((ch.h / c.scale).toFixed(1))
      // 471 A replaces box-centred bare counters with baseline-aligned numbers.
      // Framed chips still centre; optical icon checks below remain unchanged.
      const count = ch.cls === 'home-work-badge' ? c.texts.work : ch.cls === 'home-tasks-chip' ? c.texts.tasks : undefined
      if (count) {
        const ref = c.texts.since ?? c.word
        if (ref && Math.abs(count.baseline - ref.baseline) > .5) bad.push(`${c.label}: count baseline ${count.baseline} vs ${ref.baseline}`)
        continue
      }
      const row = [c.statusRow, c.nameRow].filter(Boolean).find(r => ch.cy >= r!.y - .5 && ch.cy <= r!.y + r!.h + .5)
      if (row && Math.abs(ch.cy - (row.y + row.h / 2)) > .75) bad.push(`${c.label}: ${ch.cls} centre ${ch.cy} vs row centre ${(row.y + row.h / 2).toFixed(2)}`)
    }
    expect(bad).toEqual([])
    expect([...hs], 'chip heights (card units)').toHaveLength(1)
  })

  it.each(THEMES.flatMap(t => ZOOMS.map(z => [t, z] as const)))('%s at %s: icons sit on their text\'s optical centre (within 0.75 px)', (theme, z) => {
    const m = measured.find(x => x.theme === theme && x.z === z)!, bad: string[] = []
    for (const c of m.cards) {
      const ref = c.word ?? c.name; if (!ref || !c.statusRow) continue
      // The x-height centre of the state word: the eye centres an icon on it.
      const mid = ref.baseline - ref.px * .36
      for (const i of c.icons) if (i.cy >= c.statusRow.y && i.cy <= c.statusRow.y + c.statusRow.h && Math.abs(i.cy - mid) > .75) bad.push(`${c.label}: ${i.cls} centre ${i.cy} vs text centre ${mid.toFixed(2)}`)
    }
    expect(bad).toEqual([])
  })

  // 420 (founder: "icons still don't seem perfectly aligned with text (icons and numbers with title)"): a header's counts
  // stand on the title's BASELINE and its icons on the title's x-height middle (header-optical.420.test.tsx holds both to
  // 0.5 px in real Chromium), so a chip's BOX is no longer centred on the title's line box: it stays within 2.5 px of it
  // (the largest is the project header at 85 %: 2.24 px, where the count's baseline was 2.75 px off before 420).
  // 485 A v2 (founder on card 3483d661): icons and the ⧗ / ✋ pills are centred on their COUNT's cap middle, which on a project
  // header is 1.25 px under the title's x-height middle; the project's pill frame is 2.71 px under the title's line centre at
  // 100 %. Within 3 px.
  it.each(THEMES.flatMap(t => ZOOMS.map(z => [t, z] as const)))('%s at %s: header chips are one height, one icon box and one count size, by the title\'s line', (theme, z) => {
    const m = measured.find(x => x.theme === theme && x.z === z)!, bad: string[] = []
    for (const h of m.headers.filter(x => x.chips.length)) {
      const heights = new Set(h.chips.map(c => c.h.toFixed(1))), px = new Set(Object.values(h.texts).map(t => t.px.toFixed(1)))
      const icons = new Set(h.icons.filter(i => !/project-identity|home-map-group-glyph|chevron/.test(i.cls)).map(i => Math.max(i.w, i.h).toFixed(1)))
      if (heights.size > 1) bad.push(`${h.level} ${h.title?.text}: chip heights ${[...heights]}`)
      if (px.size > 1) bad.push(`${h.level} ${h.title?.text}: count sizes ${[...px]}`)
      if (icons.size > 1) bad.push(`${h.level} ${h.title?.text}: icon boxes ${[...icons]}`)
      const centre = h.title ? h.title.y + h.title.h / 2 : undefined
      // 357 r2: a coarse "same row" check on BOXES. The row's rule is on ink now (the metadata's capitals on the middle of the
      // title's: header-optical.420), which raises a 10 px chip's box 2.8 px against an 18 px title's, so a chip whose box is
      // not centred on its own text (the Git chip: 3.06) passes 3. Held to 3.5.
      if (centre != null) for (const c of h.chips) if (Math.abs(c.cy - centre) > 3.5) bad.push(`${h.level} ${h.title?.text}: ${c.cls} centre ${c.cy} vs title ${centre.toFixed(2)}`)
      if (h.title) for (const t of Object.values(h.texts)) if (!(t.px < h.title.px)) bad.push(`${h.level}: count ${t.px} ≥ title ${h.title.px}`)
    }
    expect(bad).toEqual([])
  })
})
