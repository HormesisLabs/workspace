/** 317 r2 (founder, 4 Oct): "on selection, a card's content must NOT change alignment or position". On release266 + 316 a
 *  selected lead's rows rose 10.5 px to make room for a "···" row, a selected worker dropped its subject line and its rows
 *  rose up to 25 px for an action row, and the selected name went to weight 800 (1.6 px wider, the role beside it moved).
 *
 *  Geometry: the real map on the founder's captured layout at 100 / 85 / 70 / 60 %, rendered once with nothing selected
 *  and once per target card selected (a lead, a worker, the coordinator when there is one), measured in headless Chromium
 *  with the app's CSS in both themes. Every element a person reads on the card sits at the same place, at the same size,
 *  to the pixel (measured at rest: the page runs with animations and transitions off, so an entrance or a tween is never
 *  caught mid-frame). The selection-only control ("···", `.home-card-actions`) is allowed to appear, and it must not overlap
 *  any of those elements: it is an overlay in space the card always keeps (its bottom inset and the gap below). */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

const ZOOMS = [1, .85, .7, .6]
const THEMES = ['dark', 'light'] as const
type Snap = { z: number; target: string; html: string }
type Box = { x: number; y: number; w: number; h: number }
type Measured = { z: number; theme: string; target: string; cards: Record<string, { label: string; role: string; rows: Record<string, Box>; surface: Box; controls: Box[]; marks: Box[] }> }

/** The founder's layout at this zoom, with `pick` selecting one card (by the tile's role) or nothing. */
function snapshot(zoom: number, pick: 'none' | 'lead' | 'worker' | 'coordinator'): Snap | null {
  localStorage.clear()
  const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  localStorage.setItem('home-collapsed-groups', JSON.stringify(captured140.collapsedGroups))
  localStorage.setItem('home-expanded-agent-groups', JSON.stringify(captured140.expandedGroups))
  const agents = structuredClone(captured140.agents).map((a, i) => ({ ...a, lastOutputAt: NOW - 20_000 - i * 61_000 }))
  // Relationships, so a selection has related neighbours (each gets a relation mark): the first lead has messaged five of
  // its project's agents.
  const lead = agents.find(a => a.group === 'Lead')!, mates = agents.filter(a => a.projectId === lead.projectId && a !== lead).slice(0, 5)
  const receipts = mates.map((m, i) => ({ id: `m${i}`, kind: 'message', status: 'delivered', source: lead, target: m, text: 'Recorded', at: NOW - (i + 2) * 30_000, updatedAt: NOW - (i + 2) * 30_000 }))
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  const map = screen.getByLabelText('Workspace activity map')
  let target = ''
  if (pick !== 'none') {
    const tiles = [...map.querySelectorAll<SVGGElement>('g.home-agent-tile')].filter(t => t.getAttribute('data-role') === pick && t.getAttribute('data-hittable') !== 'false')
    // The lead is the one asking for the reviews, so its selection has related neighbours.
    const tile = tiles.find(t => t.getAttribute('data-layout-key') === `node:["pane","${lead.paneId}"]`) ?? tiles[0]
    if (!tile) { cleanup(); return null }
    target = tile.getAttribute('data-layout-key') ?? ''
    fireEvent.click(tile)
    expect(tile.getAttribute('data-selected'), `${pick} selected at ${zoom}`).toBe('true')
  }
  const html = map.closest('.home-arrange')?.outerHTML ?? document.body.innerHTML
  cleanup()
  return { z: zoom, target, html }
}

describe.skipIf(!chromiumBinary)('317 r2 · selecting a card moves nothing on it (100 % down through the compact switch)', () => {
  let measured: Measured[] = []
  const setup = () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    // A click flushes the stores' effects, which subscribe through the preload bridge; none of them is under test here.
    vi.stubGlobal('workspace', {})
  }
  beforeEach(() => { localStorage.clear(); setup() })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  beforeAll(async () => {
    setup()
    const snaps = ZOOMS.flatMap(z => (['none', 'lead', 'worker', 'coordinator'] as const).map(p => snapshot(z, p)).filter((s): s is Snap => !!s))
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(snaps.map(s => s.html).join('\n'))
    measured = inChromium<Measured>(THEMES.flatMap(theme => snaps.map(s => ({ ...s, theme, css }))), `
      const { z, html, css, theme, target } = input
      await page.setContent('<html data-theme="'+theme+'"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important}</style></head><body style="margin:0;background:rgb(var(--bg))"><div style="width:1600px;height:1000px;position:relative">'+html+'</div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      return await page.evaluate(({ z, theme, target }) => {
        const vis = e => { const s = getComputedStyle(e), q = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && q.width > .1 && q.height > .1 }
        const box = (r, o) => ({ x: +(r.left - o.left).toFixed(2), y: +(r.top - o.top).toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) })
        const cards = {}
        for (const tile of document.querySelectorAll('g.home-agent-tile')) {
          const key = tile.getAttribute('data-layout-key'), surface = tile.querySelector('.home-worker-surface'); if (!key || !surface) continue
          const o = surface.getBoundingClientRect(), rows = {}
          // Every element a person reads: a path of tag.class:index from the tile, so a row that appears, goes or
          // changes order is a different key. The selection-only control and the selection ring are not content.
          const walk = (el, path) => [...el.children].forEach((c, i) => {
            if (c.closest('.home-card-actions, .home-relation-row-icon')) return
            const p = path + '/' + c.tagName.toLowerCase() + '.' + String(c.getAttribute('class') || '').trim().split(/\\s+/)[0] + ':' + i
            if (c.matches('.home-tile-content *, .home-dep-badge, .home-surfaces-badge, .home-compact-row, .home-compact-row *') && vis(c)) rows[p] = box(c.getBoundingClientRect(), o)
            walk(c, p)
          })
          walk(tile, '')
          cards[key] = { label: (tile.getAttribute('aria-label') || '').split(' · ')[0], role: tile.getAttribute('data-role'), rows, surface: { x: +o.left.toFixed(2), y: +o.top.toFixed(2), w: +o.width.toFixed(2), h: +o.height.toFixed(2) },
            controls: [...tile.querySelectorAll('.home-card-actions > *')].filter(vis).map(c => box(c.getBoundingClientRect(), o)),
            marks: [...document.querySelectorAll('[data-related-key] .home-relation-row-icon')].filter(m => m.closest('[data-related-key]').getAttribute('data-related-key') === key && vis(m)).map(m => box(m.getBoundingClientRect(), o)) }
        }
        return { z, theme, target, cards }
      }, { z, theme, target })`)
  }, 300_000)

  it('the fixture selects a lead and a worker at every zoom, in both themes', () => {
    for (const theme of THEMES) for (const z of ZOOMS) for (const role of ['lead', 'worker']) {
      const m = measured.find(x => x.theme === theme && x.z === z && x.target && x.cards[x.target]?.role === role)
      expect(m, `${theme} ${z} ${role}`).toBeTruthy()
      expect(Object.keys(m!.cards[m!.target].rows).length, `${theme} ${z} ${role} rows measured`).toBeGreaterThan(1)
    }
  })

  it.each(THEMES.flatMap(theme => ZOOMS.map(z => [theme, z] as const)))('%s at %s: every row element of every card (the selected one and its related neighbours) is where it was, to the pixel', (theme, z) => {
    const base = measured.find(m => m.theme === theme && m.z === z && !m.target)!
    const moved: string[] = []
    for (const m of measured.filter(x => x.theme === theme && x.z === z && x.target)) for (const key of Object.keys(base.cards)) {
      const off = base.cards[key], on = m.cards[key]
      if (!on) { moved.push(`${off.label}: gone when ${m.cards[m.target].label} is selected`); continue }
      for (const k of new Set([...Object.keys(off.rows), ...Object.keys(on.rows)])) {
        const p = off.rows[k], q = on.rows[k]
        if (!p || !q) { moved.push(`${on.label} (${on.role}) ${k}: ${p ? 'gone' : 'appears'} when ${m.cards[m.target].label} is selected`); continue }
        const d = Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y), Math.abs(p.w - q.w), Math.abs(p.h - q.h))
        if (d > 0.01) moved.push(`${on.label} (${on.role}) ${k}: Δ${d.toFixed(2)} px (${p.x},${p.y} ${p.w}×${p.h} → ${q.x},${q.y} ${q.w}×${q.h})`)
      }
    }
    expect(moved).toEqual([])
  })

  it.each(THEMES.flatMap(theme => ZOOMS.map(z => [theme, z] as const)))('%s at %s: the selected card itself is where it was, at the same size', (theme, z) => {
    const base = measured.find(m => m.theme === theme && m.z === z && !m.target)!
    const moved: string[] = []
    for (const m of measured.filter(x => x.theme === theme && x.z === z && x.target)) {
      const p = base.cards[m.target].surface, q = m.cards[m.target].surface
      const d = Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y), Math.abs(p.w - q.w), Math.abs(p.h - q.h))
      if (d > 0.01) moved.push(`${m.cards[m.target].label}: Δ${d.toFixed(2)} px (${p.x},${p.y} ${p.w}×${p.h} → ${q.x},${q.y} ${q.w}×${q.h})`)
    }
    expect(moved).toEqual([])
  })

  const overlaps = (c: Box, r: Box) => Math.min(c.x + c.w, r.x + r.w) - Math.max(c.x, r.x) > .5 && Math.min(c.y + c.h, r.y + r.h) - Math.max(c.y, r.y) > .5
  it('the selection-only control overlaps none of the card\'s content', () => {
    const hits: string[] = []
    for (const m of measured.filter(x => x.target)) {
      const on = m.cards[m.target]
      expect(on.controls.length, `${m.theme} ${m.z} ${on.label} shows its "···"`).toBeGreaterThan(m.z >= .7 ? 0 : -1)
      for (const c of on.controls) for (const [k, r] of Object.entries(on.rows)) if (overlaps(c, r)) hits.push(`${m.theme} ${m.z} ${on.label}: ${k}`)
    }
    expect(hits).toEqual([])
  })

  it('a related neighbour\'s relation mark overlaps none of its content', () => {
    const hits: string[] = []
    let marks = 0
    for (const m of measured.filter(x => x.target)) for (const card of Object.values(m.cards)) for (const mk of card.marks) {
      marks++
      for (const [k, r] of Object.entries(card.rows)) if (!/home-card-relation-slot|strong.home-map-name:[0-9]+$/.test(k) && overlaps(mk, r)) hits.push(`${m.theme} ${m.z} ${card.label}: ${k}`)
    }
    expect(marks, 'the fixture has related neighbours').toBeGreaterThan(0)
    expect(hits).toEqual([])
  })
})
