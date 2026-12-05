/** 405 (founder, 10 Oct, on release287/288: "we still have icon padding/alignment issues in the card"; founder-288-lead-card.png).
 *
 *  Measured on release288 in the real Home at 2x (tmp/next191/405-card-icon-alignment/MEASUREMENTS.md): the status row's
 *  counters were spaced by three different rules (6 px from the age to the work icon, 10 to the tasks icon, 5 between the
 *  surfaces glyph and the ⧗ pill where every other pair of boxes is 4 apart), the row's last counter did not end under the
 *  provider mark (the surfaces glyph 1 px short, a last tasks chip 5), and the LEAD caps sat 1 device px high in their outline.
 *
 *  The real map (jsdom render → markup, 332's gallery: every card type and state) laid out in headless Chromium with the app's
 *  CSS at 100 / 70 / 50 %. Every number is a rendered position in the card's own units (screen px ÷ the card's scale), never a
 *  class name:
 *   - a bare counter's icon box starts one row gap + one chip pad after the element before it; an outlined pill one row gap;
 *   - the status row's last element ends on the content's right edge, which is the provider mark's;
 *   - the LEAD caps' ink is centred in the tag (pixels of a 2x screenshot). */
import { cleanup } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { GALLERY_CARDS, NOW, snapshot } from './card-polish.332.testutil'
import { notificationCenter } from '../../stores/notificationCenter'

vi.mock('../../stores/gitStatus', async orig => ({ ...(await orig<object>()),
  useGitStatus: (p: string | null | undefined) => (p === '/w/hw' ? { root: '/w/hw', state: 'dirty', branch: 'main', dirtyCount: 6, ahead: 2, behind: 0, worktree: false } : null) }))

const ZOOMS = [1, .7, .5]
/** index.css `--chip-pad-x` (Badges.tsx `CARD_CHIP.pad`). */
const CHIP_PAD = 5
/** Card units. Positions are sub-pixel layout values; the slack is for the row model's estimated text widths. */
const TOL = .6

type Item = { kind: 'since' | 'workers' | 'work' | 'tasks' | 'surfaces' | 'human' | 'agent'; framed: boolean; left: number; right: number }
type CardM = { label: string; variant: string; rowGap: number; providerRight?: number; contentRight: number; items: Item[] }
type Measured = { z: number; cards: CardM[]; lead?: { above: number; below: number } }

/** The in-page measurement (runs in Chromium). Kept as a string: it is shipped to the browser as is. */
const MEASURE = `
  const { z, html, css } = input
  await page.setViewportSize({ width: 2400, height: 1800 })
  await page.setContent('<html data-theme="dark"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important} .home-map-shell,.home-work-layout,.home-map-surface{height:auto!important;overflow:visible!important} .home-map-surface>svg{width:900px!important;height:550px!important;overflow:visible!important} .home-minimap,.home-viewport-marker{display:none!important} .home-enter-scale{opacity:1!important}</style></head><body style="margin:0;background:rgb(var(--bg))"><div class="hormesis-home" style="width:2400px;height:1800px;position:relative">'+html+'</div></body></html>')
  await page.evaluate(() => document.fonts.ready)
  const m = await page.evaluate(() => {
    const vis = e => { const s = getComputedStyle(e), q = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > .05 && q.width > .1 && q.height > .1 }
    // The box of an element's own text (its glyphs' advance), not of the element.
    const textBox = e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect() }
    const cards = []
    let tag = null
    for (const tile of document.querySelectorAll('g.home-agent-tile')) {
      const surface = tile.querySelector('.home-worker-surface'), content = tile.querySelector('.home-tile-content[data-variant]'), row = tile.querySelector('.home-tile-state')
      if (!surface || !vis(surface) || !content || !row || !vis(row)) continue
      const o = surface.getBoundingClientRect(), scale = o.width / +surface.getAttribute('width'), u = v => +((v - o.left) / scale).toFixed(3)
      const items = []
      const since = row.querySelector('.home-tile-since'); if (since && vis(since)) { const b = textBox(since); items.push({ kind: 'since', framed: false, left: u(b.left), right: u(b.right) }) }
      for (const [kind, sel, iconSel] of [['workers', ':scope > .hi-count', '.hi'], ['work', ':scope > .home-work-badge', '.hi'], ['tasks', ':scope > .home-tasks-chip', '.home-task-glyph']]) {
        const e = row.querySelector(sel); if (!e || !vis(e)) continue
        const icon = e.querySelector(iconSel), last = [...e.querySelectorAll('span')].filter(s => vis(s) && s.textContent.trim() && !s.querySelector('span')).pop()
        if (icon && last) items.push({ kind, framed: false, left: u(icon.getBoundingClientRect().left), right: u(textBox(last).right) })
      }
      const surf = tile.querySelector('.home-surfaces-badge[data-card-chip] .home-surfaces-badge-frame'); if (surf && vis(surf)) { const b = surf.getBoundingClientRect(); items.push({ kind: 'surfaces', framed: false, left: u(b.left), right: u(b.right) }) }
      for (const pill of tile.querySelectorAll('.home-dep-badge')) { const frame = pill.querySelector('rect'); if (!frame || !vis(frame)) continue; const b = frame.getBoundingClientRect(); items.push({ kind: pill.getAttribute('data-which'), framed: true, left: u(b.left), right: u(b.right) }) }
      items.sort((a, b) => a.left - b.left)
      const provider = [...tile.querySelectorAll('.home-card-metadata > :is(.provider-mark, .hi-provider), .home-map-name > :is(.provider-mark, .hi-provider)')].find(vis)
      const cb = content.getBoundingClientRect(), cs = getComputedStyle(content)
      cards.push({ label: (tile.getAttribute('aria-label') || '').split(' · ')[0], variant: content.getAttribute('data-variant'), rowGap: parseFloat(content.style.getPropertyValue('--row-gap')) || 4,
        // its MARGIN box: the official Codex mark is a 1.5em canvas pulled back by −.25em (provider-mark.css), so its mark, not its clear space, meets the edge
        providerRight: provider ? u(provider.getBoundingClientRect().right + parseFloat(getComputedStyle(provider).marginRight) * scale) : undefined, contentRight: u(cb.right - parseFloat(cs.paddingRight) * scale), items })
      const t = tile.querySelector('.home-lead-tag'); if (!tag && t && vis(t)) { const b = t.getBoundingClientRect(); tag = { x: b.left, y: b.top, w: b.width, h: b.height } }
    }
    return { cards, tag }
  })
  // The LEAD caps' ink in the tag, from pixels: the rows inside the outline (2 px in) that differ from the tag's own ground.
  let lead
  if (m.tag && z === 1) {
    const clip = { x: m.tag.x + 2, y: m.tag.y + 1, width: m.tag.w - 4, height: m.tag.h - 2 }
    const png = (await page.screenshot({ clip })).toString('base64')
    lead = await page.evaluate(async s => {
      const bm = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob()), cv = new OffscreenCanvas(bm.width, bm.height), g = cv.getContext('2d'); g.drawImage(bm, 0, 0)
      const d = g.getImageData(0, 0, bm.width, bm.height), at = (x, y) => (y * d.width + x) * 4, ground = [d.data[at(1, d.height >> 1)], d.data[at(1, d.height >> 1) + 1], d.data[at(1, d.height >> 1) + 2]]
      let top = -1, bottom = -1
      // rows 2..h-2: the outline's own antialiasing stays out
      for (let y = 2; y < d.height - 2; y++) for (let x = 0; x < d.width; x++) { const i = at(x, y); if (Math.max(Math.abs(d.data[i] - ground[0]), Math.abs(d.data[i + 1] - ground[1]), Math.abs(d.data[i + 2] - ground[2])) > 60) { if (top < 0) top = y; bottom = y; break } }
      // device px of clear ground above and below the caps, inside the 1-px outline
      return top < 0 ? null : { above: top, below: d.height - 1 - bottom }
    }, png)
  }
  return { z, cards: m.cards, lead: lead || undefined }`

let measured: Measured[] = []
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe.skipIf(!chromiumBinary)('405 · the card\'s counters share one gap rule and one right edge; the LEAD caps are centred (100 / 70 / 50 %)', () => {
  beforeAll(async () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    vi.stubGlobal('workspace', {})
    // 416: a ✋ is a real ask, not a pane's blocked state. The gallery's two "needs you" cards get one each (a tool
    // approval, as main records it), so the row still carries every kind of counter, ✋ included.
    notificationCenter.reset()
    for (const [key, , a] of GALLERY_CARDS) if (key === 'lead-needs' || key === 'worker-needs') notificationCenter.record({ id: `perm-${a.paneId}`, attentionKey: `perm-${a.paneId}`, severity: 'warn', title: 'Approve: npm test', detail: 'npm test', createdAt: NOW - 60_000, pending: true,
      source: { paneId: a.paneId, tabId: a.tabId, domainId: a.projectId }, intendedResponder: { kind: 'human', basis: 'permission', reason: 'tool approval' },
      agentNotice: { kind: 'permission', paneId: a.paneId, sessionId: a.sessionId } } as never)
    const snaps = ZOOMS.map(z => ({ z, html: snapshot(z) }))
    notificationCenter.reset()
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(snaps.map(s => s.html).join('\n'))
    measured = inChromium<Measured>(snaps.map(s => ({ ...s, css })), MEASURE)
    if (process.env.MEASURE_OUT) (await import('node:fs')).writeFileSync(process.env.MEASURE_OUT, JSON.stringify(measured, null, 1))
  }, 600_000)

  const counters = (c: CardM) => c.items.filter(i => i.kind !== 'since')

  it('the fixture draws every kind of counter: work, tasks, surfaces, ⧗ and ✋, after an age and after each other', () => {
    for (const m of measured) {
      const kinds = new Set(m.cards.flatMap(c => counters(c).map(i => i.kind)))
      for (const k of ['work', 'tasks', 'surfaces', 'agent', 'human']) expect(kinds.has(k as Item['kind']), `${k} at ${m.z}`).toBe(true)
      expect(m.cards.some(c => c.items.some((i, n) => n > 0 && i.kind !== 'since' && c.items[n - 1].kind !== 'since')), `a counter after a counter at ${m.z}`).toBe(true)
    }
  })

  it('a bare counter\'s icon starts one row gap + one chip pad after its neighbour, an outlined pill one row gap', () => {
    const off: string[] = []
    for (const m of measured) for (const c of m.cards) c.items.forEach((item, n) => {
      if (!n || item.kind === 'since') return
      const gap = item.left - c.items[n - 1].right, want = c.rowGap + (item.framed ? 0 : CHIP_PAD)
      if (Math.abs(gap - want) > TOL) off.push(`${m.z} ${c.label}: ${c.items[n - 1].kind} → ${item.kind} ${gap.toFixed(2)} (want ${want})`)
    })
    expect(off).toEqual([])
  })

  it('the status row\'s last counter ends on the content\'s right edge, under the provider mark', () => {
    const off: string[] = []
    for (const m of measured) for (const c of m.cards) {
      const last = counters(c).pop(); if (!last) continue
      const edge = c.providerRight ?? c.contentRight
      if (Math.abs(last.right - edge) > TOL) off.push(`${m.z} ${c.label}: ${last.kind} ends ${(edge - last.right).toFixed(2)} short of ${c.providerRight === undefined ? 'the content edge' : 'the provider mark'}`)
      if (c.providerRight !== undefined && Math.abs(c.providerRight - c.contentRight) > TOL) off.push(`${m.z} ${c.label}: the provider mark ends ${(c.contentRight - c.providerRight).toFixed(2)} from the content edge`)
    }
    expect(off).toEqual([])
  })

  it('the LEAD caps are centred in their outline: the ground above and below differs by less than a device pixel', () => {
    const lead = measured.find(m => m.z === 1)?.lead
    expect(lead, 'a LEAD tag at 100 %').toBeTruthy()
    expect(Math.abs(lead!.above - lead!.below), `above ${lead!.above} below ${lead!.below} (device px at 2x)`).toBeLessThanOrEqual(1)
  })
})
