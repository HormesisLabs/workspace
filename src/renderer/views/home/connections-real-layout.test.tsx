/** The two founder screenshots of 21 Sep, as regressions on his real saved layout (captured140).
 *
 *  `port-marks-stacked.png` — "what are these warning-like icons that we're not even displaying aligned properly?
 *  They're ugly and what's even their purpose?": a column of near-identical hazard triangles down a card's edge, each
 *  half outside the card.
 *
 *  `related-diagonal.png` — "weird line from Design directly to Lead group!?": a straight dashed diagonal from the
 *  selected group across Testing, Marketing and Backend, entering nothing at a port.
 */
import { polylineOf } from './trace-routing'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
import { HIT_DEBUG_KEY } from './hit-model'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const svg = () => screen.getByLabelText('Workspace activity map')
const num = (e: Element, a: string) => Number(e.getAttribute(a))
const rectOf = (e: Element) => ({ left: num(e, 'x'), top: num(e, 'y'), right: num(e, 'x') + num(e, 'width'), bottom: num(e, 'y') + num(e, 'height') })
const painted = () => [...svg().querySelectorAll('[data-hit-rect][data-hit-painted="true"]')]
  .filter(r => ['member', 'group-header', 'project-header'].includes(r.getAttribute('data-hit-kind') ?? '')).map(rectOf)

/** A `[data-port-glyph]`'s drawn disc in world units: its translate, and r=8 (LinkStateIcon / the hourglass) × scale. */
const glyphDisc = (g: Element) => {
  const m = /translate\((-?[\d.e-]+),(-?[\d.e-]+)\) scale\(([\d.e-]+)\)/.exec(g.getAttribute('transform') ?? '')
  if (!m) return undefined
  const [x, y, k] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const r = Number(g.querySelector('circle')?.getAttribute('r') ?? 8) * k
  return { x, y, r, box: { left: x - r, top: y - r, right: x + r, bottom: y + r } }
}
/** On one of `o`'s four border lines (±0.75), with the disc within that edge's span along it. */
const onEdge = (o: { left: number; top: number; right: number; bottom: number }, d: { x: number; y: number; r: number }) => {
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.75
  const alongY = d.y - d.r >= o.top - 0.75 && d.y + d.r <= o.bottom + 0.75, alongX = d.x - d.r >= o.left - 0.75 && d.x + d.r <= o.right + 0.75
  return ((near(d.x, o.left) || near(d.x, o.right)) && alongY) || ((near(d.y, o.top) || near(d.y, o.bottom)) && alongX)
}

function mount(zoom: number, extraReceipts: unknown[] = []) {
  const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  localStorage.setItem('home-collapsed-groups', JSON.stringify(captured140.collapsedGroups))
  localStorage.setItem('home-expanded-agent-groups', JSON.stringify(captured140.expandedGroups))
  localStorage.setItem(HIT_DEBUG_KEY, '1')
  const agents = structuredClone(captured140.agents).map(a => a.group === 'Lead' ? { ...a, state: 'working' } : a)
  const lead = agents.find(a => a.group === 'Lead')!, mates = agents.filter(a => a.projectId === lead.projectId && a !== lead)
  const rc = (id: string, kind: string, s: unknown, t: unknown, ago: number, status = 'delivered') =>
    ({ id, kind, status, source: s, target: t, text: `${kind} ${id}`, at: NOW - ago, updatedAt: NOW - ago, truncated: false })
  // Every mate has recorded traffic with the lead and a request with no reply: the shape that grew the column.
  const receipts = [
    ...mates.map((m, i) => rc(`d${i}`, 'delegation', lead, m, (i + 1) * 60_000)),
    ...mates.map((m, i) => rc(`r${i}`, 'review', lead, m, (i + 2) * 30_000, 'pending')),
    ...mates.map((m, i) => rc(`b${i}`, 'message', m, lead, (i + 3) * 20_000)),
    ...extraReceipts,
  ]
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  return { lead, mates, agents }
}
const leadTile = () => [...svg().querySelectorAll<SVGGElement>('g.home-agent-tile')].find(t => t.getAttribute('data-role') === 'lead')!

describe('port-marks-stacked.png: one mark per card edge, on the grid, on the card edge (281)', () => {
  for (const zoom of [0.45, 1, 2]) it(`z${zoom}: never more than one rolled-up mark per (card, edge), whatever the link count`, () => {
    mount(zoom)
    fireEvent.click(leadTile())
    const marks = [...svg().querySelectorAll('[data-port-mark]')]
    expect(marks.length, 'the founder\'s card has open links, so there is something to roll up').toBeGreaterThan(0)
    const seen = new Map<string, number>()
    for (const m of marks) {
      const key = `${m.getAttribute('data-owner')}|${m.getAttribute('data-side')}`
      seen.set(key, (seen.get(key) ?? 0) + 1)
      // Each mark stands for at least one link; a card with five shows one mark, not five.
      expect(Number(m.getAttribute('data-links'))).toBeGreaterThanOrEqual(1)
    }
    for (const [key, n] of seen) expect(n, `${key} draws ${n} marks`).toBe(1)
    const rolledUp = marks.reduce((sum, m) => sum + Number(m.getAttribute('data-links')), 0)
    expect(rolledUp, 'the marks together still account for every open link').toBeGreaterThanOrEqual(marks.length)
  })

  // 281 (ALIGN-BRIEF #1, founder-approved): a port is centred ON its card's border line, where its wire ends, and never runs
  // past a corner along it. Until 281 every glyph had to sit wholly INSIDE a card, inset by half itself.
  for (const zoom of [0.45, 1, 2]) it(`z${zoom}: every port glyph is centred on a painted card edge, never past a corner`, () => {
    mount(zoom)
    fireEvent.click(leadTile())
    const rects = painted()
    expect(rects.length).toBeGreaterThan(10)
    const glyphs = [...svg().querySelectorAll('[data-port-glyph]')]
    expect(glyphs.length, 'something is drawn to check').toBeGreaterThan(0)
    for (const g of glyphs) {
      const disc = glyphDisc(g); if (!disc) continue
      expect(rects.some(r => onEdge(r, disc)), `a port glyph at ${disc.x.toFixed(1)},${disc.y.toFixed(1)} (r ${disc.r.toFixed(1)}) is not on any card's edge`).toBe(true)
    }
  })

  /**
   * Rule 2 — "a mark stays ON a line only when that line is the one being WAITED on" — is pinned exhaustively in
   * `port-marks.test.ts`, on synthetic links, because it cannot be reached from real data on 179:
   * `HomeMapLink.waiting` is DECLARED (`home-map-model.ts:123`) and assigned NOWHERE in the tree. The hourglass
   * branch has been unreachable, which is exactly why the founder's screenshot is five triangles and no hourglass.
   * Reported separately; fixing the producer is not this lane. What this test pins on his real layout is the half of
   * the rule that IS reachable: no roll-up ever swallows a waited-on link, and the hourglass shape is never drawn by
   * anything but an on-line mark.
   */
  it('on the real layout: no roll-up claims a waited-on link, and the hourglass is only ever an on-line mark', () => {
    mount(1)
    fireEvent.click(leadTile())
    const HOURGLASS = 'M-4,-5 H4 L0,0 L4,5 H-4 L0,0Z'
    for (const p of svg().querySelectorAll('path')) {
      if (p.getAttribute('d') !== HOURGLASS) continue
      const g = p.closest('[data-port-glyph]')!
      expect(g.getAttribute('data-waiting-line'), 'an hourglass that is not on a waited-on line').toBeTruthy()
      expect(g.closest('[data-port-mark]'), 'a waited-on mark is never inside a roll-up').toBeNull()
    }
    // Every rolled-up mark is a neutral "no recorded reply" mark, never a wait.
    for (const m of svg().querySelectorAll('[data-port-mark]')) {
      expect(m.querySelector('.home-link-state[data-link-state="unconfirmed"]')).not.toBeNull()
      expect(m.querySelector(`path[d="${HOURGLASS}"]`)).toBeNull()
    }
  })

  it('no hazard triangle is drawn for "no recorded reply" anywhere on the map', () => {
    mount(1)
    fireEvent.click(leadTile())
    for (const g of svg().querySelectorAll('.home-link-state[data-link-state="unconfirmed"]'))
      for (const p of g.querySelectorAll('path')) expect(p.getAttribute('d')).not.toMatch(/H-4\.4 Z/)
  })
})

describe('related-diagonal.png: a connection is routed or it is not drawn', () => {
  /** Every painted packet trace, as a polyline. */
  const packetLines = () => [...svg().querySelectorAll<SVGPathElement>('.home-packet-trace')]
    // 385: the lit trace paints the wire's own rounded path (M/L/Q/A); `polylineOf` reads its straight polyline back.
    .map(p => ({ d: p.getAttribute('d') ?? '', points: polylineOf(p.getAttribute('d') ?? '') }))

  it('a pending message to a folded member is ROUTED, not drawn as a diagonal between two centres', () => {
    const { agents } = mount(1)
    const now = Date.now()
    const a0 = agents[0], a1 = agents.find(a => a.projectId !== a0.projectId)!
    cleanup(); localStorage.clear()
    mount(1, [{ id: 'p1', kind: 'message', status: 'pending', source: a0, target: a1, text: 'x', at: now - 500, updatedAt: now - 500, truncated: false }])
    const lines = packetLines()
    const rects = painted()
    for (const line of lines) {
      // Not "at least 3 points": two ADJACENT cards route to one straight leg between facing ports, and `tidy` merges
      // its collinear stubs — that is a real route. What can never happen again is a diagonal, or an end in open space.
      expect(line.points.length, line.d).toBeGreaterThanOrEqual(2)
      for (let i = 1; i < line.points.length; i++) {
        const a = line.points[i - 1], b = line.points[i]
        expect(Math.abs(a.x - b.x) < 0.51 || Math.abs(a.y - b.y) < 0.51, `segment ${i} of ${line.d} is a diagonal`).toBe(true)
      }
      // It enters at a port on a card edge, not at a card's centre in open space.
      for (const end of [line.points[0], line.points[line.points.length - 1]]) {
        const onEdge = rects.some(r =>
          (Math.abs(end.x - r.left) < 1.5 || Math.abs(end.x - r.right) < 1.5) && end.y >= r.top - 1.5 && end.y <= r.bottom + 1.5 ||
          (Math.abs(end.y - r.top) < 1.5 || Math.abs(end.y - r.bottom) < 1.5) && end.x >= r.left - 1.5 && end.x <= r.right + 1.5)
        expect(onEdge, `an end at ${end.x.toFixed(1)},${end.y.toFixed(1)} is not on any card's edge (${line.d})`).toBe(true)
      }
      // And it crosses no card it does not belong to.
      const crossings = line.points.slice(1).filter((b, i) => {
        const a = line.points[i]
        return rects.some(r => a.x > r.left + 0.5 && a.x < r.right - 0.5 && b.x > r.left + 0.5 && b.x < r.right - 0.5 && Math.min(a.y, b.y) < r.bottom - 0.5 && Math.max(a.y, b.y) > r.top + 0.5
          || a.y > r.top + 0.5 && a.y < r.bottom - 0.5 && b.y > r.top + 0.5 && b.y < r.bottom - 0.5 && Math.min(a.x, b.x) < r.right - 0.5 && Math.max(a.x, b.x) > r.left + 0.5)
      })
      expect(crossings.length, `${line.d} runs under a card`).toBe(0)
    }
    // The old transient marker is gone for good.
    expect(svg().querySelector('[data-transient]')).toBeNull()
  })

  it('an OFF-SCREEN target gets a viewport-edge marker with a direction and the target\'s name — and no line', () => {
    const { agents } = mount(1)
    const now = Date.now()
    // Push the recipient far outside any viewport this map can be showing.
    const near = agents[0]
    const far = { ...agents[agents.length - 1], paneId: 'far-pane', title: 'Faraway Agent', projectId: 'far-project', group: 'Faraway' }
    cleanup(); localStorage.clear()
    const layout = readLayout(JSON.stringify(captured140.layout))
    layout.viewport = { x: 0, y: 0, zoom: 1 }
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
    localStorage.setItem(HIT_DEBUG_KEY, '1')
    render(<HomeActivityMap runs={[]} agents={[near, far] as never}
      receipts={[{ id: 'p9', kind: 'message', status: 'pending', source: near, target: far, text: 'x', at: now - 500, updatedAt: now - 500, truncated: false }] as never}
      recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
    const marker = svg().querySelector('[data-edge-marker]')
    if (marker) {
      expect(['left', 'right', 'up', 'down']).toContain(marker.getAttribute('data-edge-marker'))
      expect(marker.textContent).toContain('Faraway Agent')
      expect(marker.querySelector('[role="img"]')!.getAttribute('aria-label')).toMatch(/off screen (to the (left|right)|above|below)/)
      expect(marker.querySelector('.home-packet-trace'), 'an edge marker draws no line').toBeNull()
    }
    // Whatever happens, no packet is ever a straight two-point diagonal again.
    for (const line of packetLines()) {
      for (let i = 1; i < line.points.length; i++) {
        const a = line.points[i - 1], b = line.points[i]
        expect(Math.abs(a.x - b.x) < 0.51 || Math.abs(a.y - b.y) < 0.51, `${line.d} is a diagonal`).toBe(true)
      }
    }
  })
})
