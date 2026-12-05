/** 316 (founder, 3 Oct, release265: lead cards zoomed out read "BirdBite Bi…" and "Hormesis …", the age touches the counter
 *  after it — "55s19", "5m40" — the chips crowd, and "stuff disappears as you zoom out and causes others to overlap").
 *
 *  Geometry: the real map, rendered on the founder's captured layout at 100 / 85 / 70 / 60 / 50 % and measured in headless
 *  Chromium with the app's CSS. On every card, no two row elements overlap or touch (a gap under 1 screen px), the HTML
 *  rows and the SVG tail (surfaces glyph, ⧗/✋ pills) included, and no element runs out of its card. The leads carry what
 *  the founder's do: a last output 55 s ago and 19 unseen surfaces, and pending reviews give
 *  cards ⧗ pills.
 *  On release266 this fails at every zoom (the tasks chip under the "19" above the switch, "55s" touching the "19" below it). */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
import { __setSurfaceCountsForTest } from '../../components/surfaces/SurfacesHost'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { CARD_GAP, DETAIL_MIN, NAME_MIN_CHARS, fitRow, nameMinPx, textPx } from './card-row-fit'

describe('316 card-row-fit: priority, whole items, one gap', () => {
  const row = [
    { id: 'glyph', w: 14, keep: true }, { id: 'word', w: 50, keep: true },
    { id: 'detail', w: 90, min: DETAIL_MIN, shrinkFirst: true }, { id: 'since', w: 30, rank: 5 },
    { id: 'workers', w: 22, rank: 2 }, { id: 'tasks', w: 60, rank: 4 }, { id: 'surfaces', w: 32, rank: 1 }, { id: 'deps', w: 29, keep: true },
  ]
  const sum = (ids: string[], fit: ReturnType<typeof fitRow>) => ids.reduce((s, id) => s + fit.width[id], 0) + CARD_GAP * (ids.length - 1)
  it('draws everything, CARD_GAP apart, when it fits', () => {
    const fit = fitRow(1000, row)
    expect(fit.shown.size).toBe(row.length)
    expect(fit.used).toBe(sum(row.map(r => r.id), fit))
  })
  it('the detail ellipsises first and drops whole under DETAIL_MIN; then surfaces → workers → tasks → since; never the word or ⧗', () => {
    const order: string[][] = []
    for (let room = 400; room >= 60; room -= 2) order.push([...fitRow(room, row).shown])
    const goneAt = (id: string) => order.findIndex(s => !s.includes(id))
    expect(goneAt('detail')).toBeLessThan(goneAt('surfaces'))
    expect(goneAt('surfaces')).toBeLessThan(goneAt('workers'))
    expect(goneAt('workers')).toBeLessThan(goneAt('tasks'))
    expect(goneAt('tasks')).toBeLessThan(goneAt('since'))
    for (const s of order) for (const id of ['glyph', 'word', 'deps']) expect(s).toContain(id)
    for (let room = 400; room >= 60; room -= 2) { const fit = fitRow(room, row); if (fit.shown.has('detail')) expect(fit.width.detail).toBeGreaterThanOrEqual(DETAIL_MIN) }
  })
  it('a short detail ("Edit") is whole, not a stub: it stays while the row fits', () => {
    const fit = fitRow(300, [{ id: 'word', w: 50, keep: true }, { id: 'detail', w: 28, min: DETAIL_MIN, shrinkFirst: true }, { id: 'since', w: 20, rank: 5 }])
    expect([...fit.shown]).toEqual(['word', 'detail', 'since'])
    expect(fit.width.detail).toBe(28)
  })
  it('whatever is drawn fits its room (until only kept items are left)', () => {
    for (let room = 400; room >= 130; room -= 1) expect(fitRow(room, row).used).toBeLessThanOrEqual(room)
  })
  it('a name row (asleep card): surfaces and "since" drop before the name is cut; the name never goes under 12 characters while they are left', () => {
    const name = 'BirdBite BigLead', compact = (room: number) => fitRow(room, [{ id: 'glyph', w: 12, keep: true },
      { id: 'name', w: textPx(name, 12, true), keep: true, min: nameMinPx(name, 12) }, { id: 'since', w: textPx('55s', 12), rank: 2 },
      { id: 'surfaces', w: 32, rank: 1 }, { id: 'deps', w: 29, keep: true }])
    for (let room = 260; room >= 80; room -= 1) {
      const fit = compact(room)
      if (fit.width.name < textPx(name, 12, true)) expect([...fit.shown]).not.toContain('since')
      if (fit.shown.has('surfaces')) expect(fit.width.name).toBeGreaterThanOrEqual(nameMinPx(name, 12))
    }
    expect(nameMinPx(name, 12)).toBeCloseTo(textPx(`${name.slice(0, NAME_MIN_CHARS)}…`, 12, true))
  })
})

type Hit = { card: string; z: number; a: string; b: string; gap: number }
type Step = { z: number; cards: number; withDeps: number; tiers: string[]; hits: Hit[]; outside: Array<{ card: string; z: number; item: string }>; leadItems: string[] }

function markupAt(zoom: number): string {
  const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  localStorage.setItem('home-collapsed-groups', JSON.stringify(captured140.collapsedGroups))
  localStorage.setItem('home-expanded-agent-groups', JSON.stringify(captured140.expandedGroups))
  // The founder's leads: idle with a last output 55 s ago ("55s") and 19 unseen surfaces; workers a few surfaces each.
  const agents = structuredClone(captured140.agents).map((a, i) => ({ ...a, lastOutputAt: NOW - (a.group === 'Lead' ? 55_000 : 20_000 + i * 61_000) }))
  const total: Record<string, number> = {}, unseen: Record<string, number> = {}
  agents.forEach((a, i) => { if (!a.paneId) return; total[a.paneId] = a.group === 'Lead' ? 21 : [3, 0, 12][i % 3]; unseen[a.paneId] = a.group === 'Lead' ? 19 : i % 2 ? 2 : 0 })
  __setSurfaceCountsForTest({ total, unseen })
  const lead = agents.find(a => a.group === 'Lead')!, mates = agents.filter(a => a.projectId === lead.projectId && a !== lead)
  const rc = (id: string, kind: string, s: unknown, t: unknown, ago: number, status = 'delivered') =>
    ({ id, kind, status, source: s, target: t, text: `${kind} ${id}`, at: NOW - ago, updatedAt: NOW - ago, truncated: false })
  const receipts = [...mates.slice(0, 5).map((m, i) => rc(`r${i}`, 'review', lead, m, (i + 2) * 30_000, 'pending'))]
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  const html = screen.getByLabelText('Workspace activity map').closest('.home-arrange')?.outerHTML ?? document.body.innerHTML
  cleanup(); __setSurfaceCountsForTest(null)
  return html
}

describe.skipIf(!chromiumBinary)('316 no card row element overlaps or touches a neighbour, 100 % down to 50 %', () => {
  const ZOOMS = [1, .85, .7, .6, .5]
  let steps: Step[] = []
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  beforeAll(async () => {
    localStorage.clear()
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const markup = ZOOMS.map(markupAt)
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(markup.join('\n'))
    steps = inChromium<Step>(ZOOMS.map((z, i) => ({ z, html: markup[i], css, width: 1600, height: 1000 })), `
      const { z, html, css } = input
      await page.setContent('<html data-theme="dark"><head><style>'+css+'</style></head><body style="margin:0;background:rgb(var(--bg))"><div style="width:1600px;height:1000px;position:relative">'+html+'</div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      return await page.evaluate((z) => {
        const vis = e => { const s = getComputedStyle(e), q = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && !e.closest('.sr-only') && q.width > .5 && q.height > .5 }
        const hits = [], outside = [], tiers = []; let leadItems = [], withDeps = 0
        const tiles = [...document.querySelectorAll('g.home-agent-tile')]
        for (const tile of tiles) {
          const name = (tile.getAttribute('aria-label') || '').split(' · ')[0]
          tiers.push(tile.getAttribute('data-zoom-tier'))
          const surface = tile.querySelector('.home-worker-surface'); if (!surface) continue
          const cr = surface.getBoundingClientRect()
          const items = []
          for (const row of tile.querySelectorAll('.home-card-metadata, .home-tile-content > .home-map-name, .home-tile-subject, .home-tile-state, .home-compact-row'))
            for (const c of row.children) if (vis(c)) items.push({ el: c, text: (c.textContent || c.getAttribute('class') || '').trim().slice(0, 30) })
          for (const g of tile.querySelectorAll('.home-dep-badge, .home-surfaces-badge')) if (vis(g)) items.push({ el: g, text: g.getAttribute('class') + ':' + (g.textContent || '').trim().slice(-4) })
          const R = items.map(i => i.el.getBoundingClientRect())
          for (let i = 0; i < items.length; i++) {
            if (R[i].left < cr.left - .5 || R[i].right > cr.right + .5) outside.push({ card: name, z, item: items[i].text })
            for (let j = i + 1; j < items.length; j++) {
              const a = R[i], b = R[j]
              if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) <= 1) continue
              const gap = Math.max(b.left - a.right, a.left - b.right)
              if (gap < 1) hits.push({ card: name, z, a: items[i].text, b: items[j].text, gap: +gap.toFixed(1) })
            }
          }
          if (tile.querySelector('.home-dep-badge')) withDeps++
          if (tile.getAttribute('data-role') === 'lead') leadItems = items.map(i => i.text)
        }
        return { z, cards: tiles.length, withDeps, tiers, hits, outside, leadItems }
      }, z)`)
  }, 240_000)

  it('the fixture is the founder case: leads with "since" and 19 unseen surfaces, cards with ⧗ pills; the full card at every zoom', () => {
    expect(steps.map(s => s.z)).toEqual(ZOOMS)
    for (const s of steps) {
      expect(s.cards, `cards at ${s.z}`).toBeGreaterThan(5)
      // 316 r2: no compact variant below 70 % (the card is scaled as one picture); every tile draws its full card.
      expect(s.tiers.filter(t => t !== null), `no zoom tier at ${s.z}`).toEqual([])
    }
    const lead = steps[0].leadItems.join(' | ')
    expect(lead, 'the lead draws its "since" and its 19 unseen surfaces').toMatch(/55s[\s\S]*home-surfaces-badge:[^|]*19/)
    for (const s of steps) expect(s.withDeps, `cards with ⧗/✋ pills at ${s.z}`).toBeGreaterThan(0)
  })
  for (const z of ZOOMS) it(`at ${Math.round(z * 100)} %: no two row elements overlap or touch, and none leaves its card`, () => {
    const s = steps.find(v => v.z === z)!
    expect(s.hits, JSON.stringify(s.hits.slice(0, 6))).toEqual([])
    expect(s.outside, JSON.stringify(s.outside.slice(0, 6))).toEqual([])
  })
})
