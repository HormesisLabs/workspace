/** 213 D (founder, 53.png): the ⋯ port mark "isn't perfectly aligned with the circuit part". Measured on the
 *  screenshot: the mark's centre ~3.5 CSS px off the link line it annotates. Cause (measured below on release212's
 *  PortMarks, RED): the collapsed mark was snapped to the port GRID (mid + k·pitch), but an edge carrying an EVEN number
 *  of lanes spreads them at mid ± pitch/2 — so the snapped mark sat exactly half a lane pitch (3 screen px) off its own
 *  line at every zoom: 6.65 world px at z0.45, 2.98 at z1, 0.98 at z3.
 *
 *  K12: at every zoom, each mark's centre is on one of ITS open links' paths — level with that route's attach point
 *  across the edge, within 0.5 world px. Measured from the DOM: the mark's `translate()` against the painted path.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const svg = () => screen.getByLabelText('Workspace activity map')

/** The founder's saved layout, every mate with an unanswered request from the lead: the shape that draws ⋯ marks. */
function mount(zoom: number, open: number) {
  const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  localStorage.setItem('home-collapsed-groups', JSON.stringify(captured140.collapsedGroups))
  localStorage.setItem('home-expanded-agent-groups', JSON.stringify(captured140.expandedGroups))
  const agents = structuredClone(captured140.agents).map(a => a.group === 'Lead' ? { ...a, state: 'working' } : a)
  const lead = agents.find(a => a.group === 'Lead')!, mates = agents.filter(a => a.projectId === lead.projectId && a !== lead)
  const rc = (id: string, kind: string, s: unknown, t: unknown, ago: number, status = 'delivered') =>
    ({ id, kind, status, source: s, target: t, text: `${kind} ${id}`, at: NOW - ago, updatedAt: NOW - ago, truncated: false })
  const receipts = [
    // `open` mates have requests without a reply (the links a ⋯ mark stands for); every mate has traffic, so each
    // edge carries lanes for links that are NOT open too — a mark between them sits on the wrong line, or on none.
    ...mates.slice(0, open).map((m, i) => rc(`d${i}`, 'delegation', lead, m, (i + 1) * 60_000)),
    ...mates.slice(0, open).map((m, i) => rc(`r${i}`, 'review', lead, m, (i + 2) * 30_000, 'pending')),
    ...mates.slice(0, open + 1).map((m, i) => rc(`b${i}`, 'message', m, lead, (i + 3) * 20_000)),
  ]
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  fireEvent.click([...svg().querySelectorAll<SVGGElement>('g.home-agent-tile')].find(t => t.getAttribute('data-role') === 'lead')!)
}

const translate = (g: Element) => {
  const m = /translate\((-?[\d.e-]+),(-?[\d.e-]+)\)/.exec(g.getAttribute('transform') ?? '')
  return m ? { x: Number(m[1]), y: Number(m[2]) } : undefined
}
/** Every OPEN link's route attach point on its owner (the path's first point), world units — the lines a ⋯ mark annotates. */
const routeStarts = () => [...svg().querySelectorAll('[data-trace^="link:"] path.home-relationship-traffic[data-open="true"]')].map(p => {
  const m = /(-?[\d.]+)[ ,](-?[\d.]+)/.exec(p.getAttribute('d') ?? '')
  return m ? { x: +m[1], y: +m[2] } : undefined
}).filter((p): p is { x: number; y: number } => !!p)

describe('213 D: the ⋯ mark is centred on its link path at every zoom (K12)', () => {
  for (const open of [1, 2, 3, 4, 5, 6]) for (const zoom of [0.45, 0.8, 1, 1.5, 2, 3]) it(`${open} open, z${zoom}: every collapsed mark sits on a route, within 0.5 world px`, () => {
    mount(zoom, open)
    const marks = [...svg().querySelectorAll('[data-port-mark]')]
    expect(marks.length, 'the founder\'s layout draws ⋯ marks at this zoom').toBeGreaterThan(0)
    const starts = routeStarts()
    expect(starts.length, 'open links are drawn').toBeGreaterThan(0)
    const misses: string[] = []
    for (const m of marks) {
      const c = translate(m.querySelector('.home-port-mark-roll')!)!
      const side = m.getAttribute('data-side')!
      const horizontal = side === 'left' || side === 'right'
      // The route that leaves this edge next to the mark: its attach point is across the edge from the mark's centre,
      // by at most the mark's own inset (≤ one 12 px mark at this zoom).
      const reach = 16 / zoom
      const near = starts.filter(p => horizontal ? Math.abs(p.x - c.x) <= reach : Math.abs(p.y - c.y) <= reach)
      const off = Math.min(...near.map(p => horizontal ? Math.abs(p.y - c.y) : Math.abs(p.x - c.x)))
      if (!(off <= 0.5)) misses.push(`${m.getAttribute('data-mark')} (${side}, ${m.getAttribute('data-links')} links) off its line by ${off.toFixed(2)} world px`)
    }
    expect(misses).toEqual([])
  })
})
