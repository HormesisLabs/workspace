/** P1 W3 (358, the founder's 4 Dec capture: the packet route memo was 10.7 s of 30 s): a packet whose two units are both
 *  outside the routed area (the view plus one view per side, `nextRouteView`) is not routed, as a link wire is not (580).
 *  Its link wire is not drawn there either, so the base sent every such pair (the rig's 483 parked packets at z .16)
 *  through the router, deferred searches included, on every render. Off screen it is drawn as nothing and gets no edge
 *  marker (PacketLayer.unrouted.p1.test.tsx); in view, packets ride their wires as before. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Routing from './home/trace-routing'
vi.mock('./home/trace-routing', async original => {
  const m = await original<typeof import('./home/trace-routing')>()
  return { ...m, routeTraces: vi.fn(m.routeTraces) }
})
import type { Domain } from '../../shared/types'
import { useDomainStore } from '../stores/domainStore'
import { HomeActivityMap } from './HomeActivityMap'

const now = 1_800_000_000_000
const N = 30
const agents = Array.from({ length: N }, (_, i) => ({ paneId: `p${i}`, sessionId: `s${i}`, tabId: `t${i}`, title: `Agent ${i}`, state: i % 3 ? 'idle' : 'working', projectId: 'project', projectName: 'Project', group: ['Backend', 'Frontend', 'Testing'][i % 3], lastOutputAt: now - 1000, kind: 'claude' }))
const end = (i: number) => ({ sessionId: `s${i}`, paneId: `p${i}`, tabId: `t${i}`, projectId: 'project', title: `Agent ${i}` })
/** Fresh messages, most still waiting on their reader (a parked packet stays until the ledger moves it). */
const receipts = Array.from({ length: 24 }, (_, k) => ({ id: `m${k}`, at: now - 1000 - k, updatedAt: now - 1000 - k, source: end(k % N), target: end((k * 7 + 3) % N), kind: 'message', status: k % 4 ? 'pending' : 'delivered', text: `Brief ${k}`, truncated: false }))
const props = { runs: [], query: '', now, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const domain = { id: 'project', name: 'Project', createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 } as unknown as Domain
const SIZE = { width: 900, height: 550 } // the map's size before it is measured (jsdom measures nothing)

beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ['Date'] })
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [domain] }); Routing.__resetTraceMemo(); vi.mocked(Routing.routeTraces).mockClear()
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })

function mountAt(x: number, y: number) {
  localStorage.setItem('hw.home.layout.v1', JSON.stringify({ version: 1, positions: {}, viewport: { x, y, zoom: 1 } }))
  const tree = () => <HomeActivityMap {...props} agents={agents as never} receipts={receipts as never} />
  const r = render(tree())
  r.rerender(tree())
  const packetRequests = vi.mocked(Routing.routeTraces).mock.calls.flatMap(c => c[0]).filter(q => q.key.startsWith('packet:')).length
  const packets = [...r.container.querySelectorAll('[data-packet]')]
  const lines = packets.map(p => p.querySelector('.home-packet-trace')?.getAttribute('d') ?? '')
  const points = lines.flatMap(d => [...d.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map(m => ({ x: +m[1], y: +m[2] })))
  return { r, packetRequests, packets, lines, points, markers: r.container.querySelectorAll('[data-edge-marker]').length }
}

describe('P1 W3 · packets are routed only where they can be seen', () => {
  it('far from every card: no packet goes through the router, none is drawn on screen, and none is an edge marker', () => {
    const view = { left: -20_000, top: -20_000, right: -20_000 + SIZE.width, bottom: -20_000 + SIZE.height }
    const m = mountAt(view.left, view.top)
    expect(m.packetRequests, 'packet pairs sent to the router with the camera away').toBe(0)
    expect(m.markers, 'no edge markers appear (the packets were routed, off screen, before)').toBe(0)
    expect(m.points.some(p => p.x >= view.left && p.x <= view.right && p.y >= view.top && p.y <= view.bottom), 'no point of any packet line is on screen').toBe(false)
  })

  it('in view: every packet has a line on the map, and none is an edge marker', () => {
    const m = mountAt(0, 0)
    expect(m.packets.length, 'fixture check: the messages are packets on the map').toBeGreaterThan(5)
    expect(m.markers).toBe(0)
    expect(m.lines.every(d => d !== '')).toBe(true)
  })
})
