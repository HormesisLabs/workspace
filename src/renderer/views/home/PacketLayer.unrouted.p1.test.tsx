/** P1 W3 (358): a packet the map did not route because both its units are far from the camera is drawn as nothing:
 *  neither a line (the map draws no wire there either, 580) nor an edge marker (before W3 the map routed it, so it had a
 *  line off screen and no marker). When the camera comes near, the map routes it and the packet carries on from the time
 *  it had reached: nothing replays. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PacketLayer } from './PacketLayer'

const NOW = 1_800_000_000_000
const VIEWPORT = { left: -50, top: -50, right: 150, bottom: 150 }
const far = { a: { left: 5000, top: 5000, right: 5100, bottom: 5050 }, b: { left: 6000, top: 5000, right: 6100, bottom: 5050 } }
const boxOf = (id: string) => far[id as 'a']
const route = [{ x: 5100, y: 5025 }, { x: 5550, y: 5025 }, { x: 6000, y: 5025 }]
interface Run { target: Element; currentTime: number }
let runs: Run[] = []
beforeEach(() => {
  runs = []
  vi.useFakeTimers({ now: NOW })
  ;(Element.prototype as unknown as { animate: unknown }).animate = function (this: Element) { const r: Run = { target: this, currentTime: 0 }; runs.push(r); return Object.assign(r, { cancel() {} }) }
})
afterEach(() => { cleanup(); vi.useRealTimers(); delete (Element.prototype as unknown as { animate?: unknown }).animate })

describe('P1 W3 · a packet far from the camera', () => {
  it('is drawn as nothing while the map has not routed it: no line, no edge marker', () => {
    const { container } = render(<svg><PacketLayer zoom={1} viewport={VIEWPORT} boxOf={boxOf} nameOf={() => 'Bravo'} traceOf={() => undefined} unrouted={() => true}
      events={[{ id: 'm1', from: 'a', to: 'b', kind: 'message', at: NOW }, { id: 'p1', from: 'a', to: 'b', kind: 'parked', at: NOW }]} /></svg>)
    expect(container.querySelectorAll('[data-packet]').length).toBe(0)
    expect(container.querySelectorAll('[data-edge-marker]').length).toBe(0)
  })

  it('a pair with no route that the map DID try keeps its edge marker (unchanged)', () => {
    const { container } = render(<svg><PacketLayer zoom={1} viewport={VIEWPORT} boxOf={boxOf} nameOf={() => 'Bravo'} traceOf={() => undefined} unrouted={() => false}
      events={[{ id: 'm1', from: 'a', to: 'b', kind: 'message', at: NOW }]} /></svg>)
    expect(container.querySelectorAll('[data-edge-marker]').length).toBe(1)
  })

  it('once routed (the camera came near), it carries on from the time it had reached: nothing replays', () => {
    const events = [{ id: 'm1', from: 'a', to: 'b', kind: 'message' as const, at: NOW }]
    const layer = (near: boolean) => <svg><PacketLayer zoom={1} viewport={VIEWPORT} boxOf={boxOf} nameOf={() => 'Bravo'} traceOf={() => near ? route : undefined} unrouted={() => !near} events={events} /></svg>
    const r = render(layer(false))
    vi.advanceTimersByTime(400)
    r.rerender(layer(true))
    expect(r.container.querySelectorAll('[data-packet]').length).toBe(1)
    const dot = runs.filter(x => x.target.classList.contains('home-packet-dot'))
    expect(dot.length).toBeGreaterThan(0)
    for (const x of dot) expect(x.currentTime, 'the run starts where it had reached, not at 0').toBeGreaterThanOrEqual(400)
  })
})
