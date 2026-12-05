/** 191 — the icon row: everything a card paints on its top row sits inside the interior, on one centre line, with its
 *  first glyph at the title's left edge (`card-interior.ts`). Unit rules first, then the rendered map's wiring. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { CARD_CHROME_INSET_PX, ICON_ROW_GAP, ICON_ROW_WORLD, cardEdgeInsets, cardInterior, iconRowHeight, iconRowSizes, relationRowSlot } from './card-interior'
import { SelectionLayer } from './SelectionLayer'
import { HomeActivityMap } from '../HomeActivityMap'

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('icon row sizes (mock `.l-head`: 22 px row, 22 px project tile, 16 px provider tag)', () => {
  it('sizes by card class: the project glyph fills the row, secondary glyphs are 16/22 of it', () => {
    expect(iconRowSizes(true, 104)).toEqual({ row: 22, primary: 22, secondary: 16 })
    expect(iconRowSizes(false, 88)).toEqual({ row: 17, primary: 17, secondary: 12.5 })
  })
  it('never lets a glyph exceed 40 % of its card height', () => {
    const s = iconRowSizes(true, 40)
    expect(s.primary).toBeLessThanOrEqual(40 * .4)
    expect(s.secondary).toBeLessThan(s.primary)
  })
})

describe('the relation mark takes the icon row’s leading slot', () => {
  const interior = { left: 110, top: 58, right: 358, bottom: 150 }
  it('starts at the title’s left edge and is centred on the row, at every zoom', () => {
    for (const screen of [.35, .6, 1, 1.3]) {
      const slot = relationRowSlot(interior, 22, screen, 16)
      expect(slot.cx - slot.px / 2 / screen).toBeCloseTo(interior.left)
      expect(slot.cy).toBeCloseTo(interior.top + 11)
      expect(slot.px).toBeGreaterThanOrEqual(10)
      expect(slot.reserve).toBeCloseTo(slot.px / screen + ICON_ROW_GAP)
    }
  })
})

describe('the corner slot (cards without an icon row) keeps the painted disc inside the card', () => {
  const relation = [{ kind: 'message', sentence: 'Big sent 1 message to PM' }] as never
  const discLeftTop = (zoom: number, box: { left: number; top: number; right: number; bottom: number }) => {
    const { container } = render(<svg><SelectionLayer layer="related" zoom={zoom} frames={[]} related={[{ id: 'a', key: 'a', box, relations: relation, container: false }]} /></svg>)
    const g = container.querySelector('.home-relation-icon')!
    const [, x, y, k] = g.getAttribute('transform')!.match(/translate\(([-\d.]+),([-\d.]+)\) scale\(([-\d.]+)\)/)!.map(Number)
    cleanup()
    return { g, left: (x - 9 * k - box.left) * zoom, top: (y - 9 * k - box.top) * zoom }
  }
  it('insets the 18-unit disc (not its 16-unit icon box) by CARD_CHROME_INSET_PX from both edges', () => {
    for (const zoom of [.35, .6, 1]) {
      const box = { left: 100, top: 40, right: 100 + 242 / zoom, bottom: 40 + 64 / zoom }
      const { left, top } = discLeftTop(zoom, box)
      expect(left).toBeCloseTo(CARD_CHROME_INSET_PX)
      expect(top).toBeCloseTo(CARD_CHROME_INSET_PX)
    }
  })
  it('paints at the row slot when the card reserved one, sized to the reserved disc', () => {
    const { container } = render(<svg><SelectionLayer layer="related" zoom={1} frames={[]} related={[{ id: 'a', key: 'a', box: { left: 0, top: 0, right: 258, bottom: 104 }, relations: relation, container: false, row: { x: 18, y: 19, px: 16 } }]} /></svg>)
    const g = container.querySelector('.home-relation-icon')!
    expect(g.getAttribute('data-slot')).toBe('row')
    const [, x, y, k] = g.getAttribute('transform')!.match(/translate\(([-\d.]+),([-\d.]+)\) scale\(([-\d.]+)\)/)!.map(Number)
    expect([x, y]).toEqual([18, 19])
    expect(18 * k).toBeCloseTo(16) // the disc (r = 9 units) paints exactly the reserved px
  })
})

describe('the CSS paints the rule’s numbers, not its own', () => {
  it('sizes the row’s glyphs and gap from the custom properties HomeActivityMap sets from iconRowSizes', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../home-layout.css'), 'utf8')
    expect(css).toMatch(/\.home-card-metadata \{[^}]*gap: var\(--icon-gap/)
    // 332: the identity tile and the row glyphs paint the type scale's boxes (--card-identity 20, --card-icon 12), never
    // larger than the slot the rule reserved for them.
    expect(css).toMatch(/\.home-card-metadata \.project-identity-icon[^{]*\{[^}]*width: min\(var\(--card-identity\), var\(--icon-primary/)
    expect(css).toMatch(/\.home-card-metadata > \.hi \{[^}]*height: min\(var\(--card-icon\), var\(--icon-secondary/)
    expect(css).toMatch(/\.home-card-metadata > \.hi-provider, \.home-tile-content > \.home-map-name > \.hi-provider \{[^}]*margin-left: auto[^}]*height: var\(--icon-secondary/)
  })
})

/** 317 r2 (founder, 4 Oct: on selection nothing on a card moves): a related card's mark used to take a reserved slot in a
 *  row (191/192), which existed only while a neighbour was selected, so selecting PM moved Big's and the agent's rows. The mark
 *  now reserves nothing: it is centred on the card's top edge at its content's right edge, its inner half inside the top
 *  inset every card keeps. */
const rowVars = (card: Element) => { const v = card.querySelector<HTMLElement>('.home-tile-content')!.style; return ['--meta-pad-left', '--trailing-pad', '--meta-h'].map(k => v.getPropertyValue(k)).join('|') }

describe('rendered map: 471: the relation mark sits inside the name row', () => {
  const agent = (paneId: string, title: string, group: string) => ({ paneId, sessionId: `s-${paneId}`, title, state: 'working', projectId: 'p', projectName: 'Project', group })
  const agents = [agent('pm', 'PM', 'Lead'), agent('big', 'Big', 'Lead'), agent('sam', 'Sam', 'Backend')]
  const now = Date.now()
  const msg = (id: string, from: typeof agents[number], to: typeof agents[number]) => ({ id, kind: 'message', source: from, target: to, status: 'delivered', text: 'Recorded', at: now, updatedAt: now })
  it('a lead: the relation occupies its name-row slot and its rows do not move', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    render(<HomeActivityMap agents={agents} runs={[] as never} query="" now={now} onAgent={vi.fn()} onRun={vi.fn()} receipts={[msg('m1', agents[1], agents[0])] as never} />)
    const svg = screen.getByLabelText('Workspace activity map')
    const card = () => [...svg.querySelectorAll('[data-home-agent]')].find(g => g.querySelector('.home-map-name')?.textContent?.includes('Big'))!
    const before = rowVars(card())
    fireEvent.click(screen.getByRole('button', { name: /^PM ·/ }))
    const icon = svg.querySelector('[data-related-key*="big"] .home-relation-row-icon')!
    expect(icon.getAttribute('data-slot')).toBe('row')
    expect(icon.closest('.home-map-name')).not.toBeNull()
    expect(icon.getAttribute('width')).toBe('12')
    expect(rowVars(card())).toBe(before)
    expect(card().querySelector<HTMLElement>('.home-tile-content')!.style.getPropertyValue('--meta-pad-left')).toBe('0px')
  })
})

describe('edge ports never take a card’s icon row away', () => {
  // Measured (before/, dark + light, z .6): the selected Codex Lead painted 83.84 screen px tall with a 16 px bottom
  // port band; the gate read 63 < 68 and the card lost its project glyph, crown, provider tag and both badges.
  const box = { left: 0, top: 0, right: 258, bottom: 83.84 / .6 }
  it('the old computation (interior after the port band) is what failed — so this test can fail', () => {
    const withPorts = cardInterior(box, .6, 0, cardEdgeInsets(['bottom'], 16))
    expect((withPorts.bottom - withPorts.top) * .6).toBeLessThan(68)
  })
  it('decides the row from the card, not from its edge overlays', () => {
    expect(iconRowHeight(box, .6, true)).toBeGreaterThan(0)
    expect(iconRowHeight(box, .6, true)).toBe(Math.max(ICON_ROW_WORLD.lead, 17 / .6))
    expect(iconRowHeight({ ...box, right: 150 }, .6, true)).toBe(0) // still declines when the card is too narrow
  })
})

describe('192 · a worker has no icon row of its own: its chrome merges into rows it already has', () => {
  const agent = (paneId: string, title: string, group: string) => ({ paneId, sessionId: `s-${paneId}`, title, state: 'working', projectId: 'p', projectName: 'Project', group })
  const agents = [agent('pm', 'PM', 'Lead'), agent('sam', 'Sam', 'Backend'), agent('kip', 'Kip', 'Backend')]
  const now = Date.now()
  const msg = (id: string, from: typeof agents[number], to: typeof agents[number]) => ({ id, kind: 'message', source: from, target: to, status: 'delivered', text: 'Recorded', at: now, updatedAt: now })
  const cardOf = (svg: HTMLElement, name: string) => [...svg.querySelectorAll('[data-home-agent]')].find(g => g.querySelector('.home-map-name')?.textContent?.includes(name))!
  it('draws no metadata row on a worker, so its name is the first row (Lena: never an empty reserved row)', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    render(<HomeActivityMap agents={agents} runs={[] as never} query="" now={now} onAgent={vi.fn()} onRun={vi.fn()} receipts={[msg('m1', agents[1], agents[0])] as never} />)
    const svg = screen.getByLabelText('Workspace activity map')
    const sam = cardOf(svg, 'Sam')
    expect(sam.querySelector('.home-card-metadata')).toBeNull()
    expect(sam.querySelector('.home-tile-content')!.firstElementChild).toHaveClass('home-map-name')
    expect(cardOf(svg, 'PM').querySelector('.home-card-metadata')).not.toBeNull() // a lead's row always holds its identity
  })
  it('471: a worker relation lives in its name row; selection preserves the status row', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    render(<HomeActivityMap agents={agents} runs={[] as never} query="" now={now} onAgent={vi.fn()} onRun={vi.fn()} receipts={[msg('m1', agents[1], agents[0])] as never} />)
    const svg = screen.getByLabelText('Workspace activity map')
    const before = rowVars(cardOf(svg, 'Sam'))
    fireEvent.click(screen.getByRole('button', { name: /^PM ·/ }))
    const icon = svg.querySelector('[data-related-key*="sam"] .home-relation-row-icon')!
    expect(icon.getAttribute('data-slot')).toBe('row')
    expect(icon.closest('.home-map-name')).not.toBeNull()
    expect(icon.getAttribute('width')).toBe('12')
    expect(rowVars(cardOf(svg, 'Sam'))).toBe(before)
  })
})

// 1d, K12 ("everything scales down"): these replace 192's "arrowheads hold a screen floor" and "no arrowheads at Far".
// The floor made heads grow as the world shrank (the founder's "huge arrows", next191/49.png), and the Far rule dropped
// the heads that floor made collide. A head is now a fixed world size at every zoom, and none is dropped.
// 273 (founder, 1 Oct 19:05: "circuits aren't getting rescaled properly") replaces K12 1d's world-size heads: every
// connector line holds its screen weight, so a head keeps its proportion to it at every zoom (icon-floor.ts).
describe('273 · an arrowhead keeps its proportion to its line at every zoom', () => {
  it('a stroke-unit head is its design multiple of the painted line; a user-unit head is its design in screen px', async () => {
    const { arrowMarkerSize } = await import('./icon-floor')
    for (const zoom of [.2, .35, .6, 1, 1.3]) {
      expect(arrowMarkerSize(5, zoom)).toBe(5) // links and the spawn trace: × the painted stroke
      expect(arrowMarkerSize(6, zoom, 'userSpaceOnUse') * zoom).toBeCloseTo(6, 12) // traffic: user units, scaled by the camera
    }
  })
  for (const zoom of [.35, .5]) it(`the rendered markers paint their design size at z ${zoom}, at Far as at Mid`, () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    localStorage.setItem('hw.home.layout.v1', JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom } }))
    render(<HomeActivityMap agents={[{ paneId: 'pm', sessionId: 's-pm', title: 'PM', state: 'working', projectId: 'p', projectName: 'Project', group: 'Lead' }]} runs={[] as never} query="" now={Date.now()} onAgent={vi.fn()} onRun={vi.fn()} receipts={[]} />)
    const markers = [...document.querySelectorAll('marker')]
    expect(markers.length).toBe(5)
    for (const m of markers) {
      const painted = Number(m.getAttribute('markerWidth')) * (m.getAttribute('markerUnits') === 'userSpaceOnUse' ? zoom : 1)
      expect(painted).toBeCloseTo(m.id.includes('-traffic') ? 6 : 5, 12)
    }
  })
})
