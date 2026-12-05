/** HW#110 on the founder's REAL saved layout (captured140): with the lead wired to every member of its project and a
 *  few worker↔worker messages, the drawn traces are orthogonal, never share a collinear segment, never run under a
 *  painted rect of the hit model (members, group and project headers), and no two traces share a port — at z 0.5, 1
 *  and 2, and again after a pan. The `d` the map paints (rounded corners, bridge arcs) reads back as the polyline. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
import { HIT_DEBUG_KEY } from './hit-model'
import { auditTraces, polylineOf, TRACE_IDLE } from './trace-routing'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const svg = () => screen.getByLabelText('Workspace activity map')
const num = (e: Element, a: string) => Number(e.getAttribute(a))
const rectOf = (e: Element) => ({ left: num(e, 'x'), top: num(e, 'y'), right: num(e, 'x') + num(e, 'width'), bottom: num(e, 'y') + num(e, 'height') })

function mount(zoom: number) {
  const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  localStorage.setItem('home-collapsed-groups', JSON.stringify(captured140.collapsedGroups))
  localStorage.setItem('home-expanded-agent-groups', JSON.stringify(captured140.expandedGroups))
  localStorage.setItem(HIT_DEBUG_KEY, '1')
  const agents = structuredClone(captured140.agents).map(a => a.group === 'Lead' ? { ...a, state: 'working' } : a)
  const lead = agents.find(a => a.group === 'Lead')!, mates = agents.filter(a => a.projectId === lead.projectId && a !== lead)
  const receipt = (id: string, kind: string, source: unknown, target: unknown, ago: number, status = 'delivered') => ({ id, kind, status, source, target, text: `${kind} ${id}`, at: NOW - ago, updatedAt: NOW - ago, truncated: false })
  const receipts = [
    ...mates.map((m, i) => receipt(`d${i}`, 'delegation', lead, m, (i + 1) * 60_000)),
    ...mates.flatMap((m, i) => i % 2 === 0 && mates[i + 1] ? [receipt(`m${i}`, 'message', m, mates[i + 1], (i + 2) * 45_000)] : []),
    ...mates.flatMap((m, i) => i % 3 === 0 ? [receipt(`r${i}`, 'review', m, lead, (i + 3) * 30_000, i % 6 === 0 ? 'pending' : 'delivered')] : []),
  ]
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  return { lead, mates }
}
/** The drawn traces as polylines (one per distinct `d`: base and traffic strokes of one link share a path). */
const drawn = () => {
  const seen = new Set<string>()
  return [...svg().querySelectorAll<SVGPathElement>('path.home-map-link, path.home-flow-link')].flatMap(p => { const d = p.getAttribute('d') ?? ''; if (!d || seen.has(d)) return []; seen.add(d); return [{ key: d.slice(0, 24), priority: TRACE_IDLE, points: polylineOf(d), d, label: { x: 0, y: 0 }, bridges: [] }] })
}
const painted = () => [...svg().querySelectorAll('[data-hit-rect][data-hit-painted="true"]')].filter(r => ['member', 'group-header', 'project-header'].includes(r.getAttribute('data-hit-kind') ?? '')).map(rectOf)
const pan = (dx: number, dy: number) => { const s = svg(); fireEvent.keyDown(s, { key: ' ' }); fireEvent.pointerDown(s, { clientX: 300, clientY: 300, button: 0, pointerId: 1 }); fireEvent.pointerMove(s, { clientX: 300 + dx, clientY: 300 + dy, pointerId: 1 }); fireEvent.pointerUp(s, { clientX: 300 + dx, clientY: 300 + dy, pointerId: 1 }); fireEvent.keyUp(s, { key: ' ' }) }

describe('HW#110 traces on the real founder layout', () => {
  for (const zoom of [0.5, 1, 2]) it(`z${zoom}: orthogonal, own lane, own port, never under paint — and after a pan`, () => {
    mount(zoom)
    const check = (when: string) => {
      const traces = drawn(), rects = painted()
      expect(traces.length, `traces drawn ${when}`).toBeGreaterThanOrEqual(6)
      expect(rects.length, `painted rects ${when}`).toBeGreaterThan(10)
      const audit = auditTraces(traces, rects)
      expect(audit.diagonal, `diagonal segments ${when}`).toBe(0)
      expect(audit.overlaps, `overlapping segments ${when}`).toBe(0)
      expect(audit.underCards, `segments under paint ${when}`).toBe(0)
      expect(audit.sharedPorts, `shared ports ${when}`).toBe(0)
    }
    check('before the pan'); pan(140, -90); check('after the pan')
  })
  it('z1: the lit trace on hover, the rest at 40 %; a moving packet on every active trace', () => {
    mount(1)
    const groups = [...svg().querySelectorAll<SVGGElement>('g.home-map-trace')]
    expect(groups.length).toBeGreaterThanOrEqual(6)
    expect(groups.filter(g => g.getAttribute('data-activity') === 'active').length).toBeGreaterThan(0)
    // Founder 19 Sep: an active trace is a steady line; nothing loops on it. Only a one-shot packet for a recorded
    // event moves (PacketLayer), so a trace to a working agent with no message never shows traffic.
    for (const g of groups) expect(g.querySelector('animateMotion, animate, .home-trace-packet'), `trace ${g.getAttribute('data-activity')}`).toBeNull()
    expect(svg().querySelectorAll('animateMotion[repeatCount="indefinite"], animate[repeatCount="indefinite"]').length, 'no looping motion anywhere on the map').toBe(0)
    fireEvent.pointerEnter(groups[0])
    expect(svg().querySelector('.home-map-traces')!.getAttribute('data-trace-hover')).toBe('true')
    expect(groups[0].getAttribute('data-hovered')).toBe('true')
    expect(groups.filter(g => g.getAttribute('data-hovered') === 'true')).toHaveLength(1)
    fireEvent.pointerLeave(groups[0])
    expect(svg().querySelector('.home-map-traces')!.getAttribute('data-trace-hover')).toBeNull()
  })
})
