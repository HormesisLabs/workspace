import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PacketLayer } from './PacketLayer'

/** The packet layer draws one group per event on its ROUTED trace, a stream carries its count, a parked packet its
 *  glyph; reduced motion draws a port flash instead of a travelling dot.
 *
 *  Changed on 180 (founder, `related-diagonal.png`): this file used to assert the transient straight trace — the raw
 *  diagonal between two centres that the layer drew when the map had no trace for a pair. That is the behaviour the
 *  founder rejected, so the assertions move with it: a pair with no route draws NO line, and an off-screen recipient
 *  gets a viewport-edge marker instead. The caller now routes every pair with the same router, so `traceOf` returning
 *  undefined means "no route exists", not "improvise one". */
afterEach(cleanup)
const NOW = 1_800_000_000_000
const pts = { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, c: { x: 100, y: 100 } }
// The caller routes every pair it can (HomeActivityMap batches them through `routeTraces`), so a route here is an
// orthogonal polyline on the two cards' ports; `undefined` means the router could not route the pair at all.
const routed: Record<string, { x: number; y: number }[]> = {
  'a|b': [pts.a, { x: 50, y: 0 }, pts.b],
  'b|c': [pts.b, { x: 100, y: 50 }, pts.c],
  'a|c': [pts.a, { x: 0, y: 100 }, pts.c],
}
const traceOf = (f: string, t: string) => routed[`${f}|${t}`]
const boxOf = (id: string) => { const p = pts[id as keyof typeof pts]; return p ? { left: p.x - 10, top: p.y - 10, right: p.x + 10, bottom: p.y + 10 } : undefined }
const nameOf = (id: string) => ({ a: 'Alpha', b: 'Bravo', c: 'Charlie' })[id as 'a']
const VIEWPORT = { left: -50, top: -50, right: 150, bottom: 150 }

describe('PacketLayer', () => {
  it('renders a packet on its routed trace, a stream count and the parked glyph — and never a straight transient line', () => {
    vi.useFakeTimers({ now: NOW })
    const { container } = render(<svg><PacketLayer zoom={1} traceOf={traceOf} boxOf={boxOf} nameOf={nameOf} viewport={VIEWPORT} events={[
      { id: 'p1', from: 'a', to: 'b', kind: 'delivered', at: NOW },
      { id: 'p2', from: 'b', to: 'c', kind: 'message', at: NOW, count: 6 },
      { id: 'p3', from: 'a', to: 'c', kind: 'parked', at: NOW },
      { id: 'p4', from: 'a', to: 'zzz', kind: 'message', at: NOW },
    ]} /></svg>)
    const groups = [...container.querySelectorAll('[data-packet]')]
    expect(groups.map(g => g.getAttribute('data-packet'))).toEqual(['p1', 'p2', 'p3'])   // no endpoint → no packet
    expect(groups[0].querySelector('.home-packet-trace')!.getAttribute('d')).toBe('M0 0 L50 0 L100 0')
    // The founder's line: no packet trace is ever a raw two-point diagonal, and `data-transient` is gone entirely.
    expect(container.querySelector('[data-transient]')).toBeNull()
    for (const g of groups) {
      const d = g.querySelector('.home-packet-trace')!.getAttribute('d')!
      const ps = [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => ({ x: +m[1], y: +m[2] }))
      expect(ps.length, d).toBeGreaterThanOrEqual(3)
      for (let i = 1; i < ps.length; i++) expect(ps[i].x === ps[i - 1].x || ps[i].y === ps[i - 1].y, `segment ${i} of ${d} is diagonal`).toBe(true)
    }
    expect(groups[1]).toHaveAttribute('data-stream', '6'); expect(groups[1].querySelector('.home-packet-count')).toHaveTextContent('6')
    // pcb-routing r2: a parked packet ends as a 12 px port glyph at the recipient's edge (hidden until it parks), no bubble.
    const port = groups[2].querySelector('.home-packet-port')!
    expect(port).not.toBeNull(); expect(port.getAttribute('data-port-px')).toBe('12'); expect(port.getAttribute('transform')).toBe('translate(100 100) scale(1)')
    expect(groups[0].querySelector('.home-packet-port')).toBeNull()
    // A message packet is accent, never white — and a valid colour: the vars are RGB triplets, so rgb() must wrap them
    // (`color: var(--accent)` was invalid and fell back to the inherited near-white on 170).
    for (const g of groups) expect((g as SVGGElement).style.color, g.getAttribute('data-kind')!).toMatch(/^rgb\(var\(--(accent|ok|err|warn)\)\)$/)
    expect((groups[1] as SVGGElement).style.color).toBe('rgb(var(--accent))')
    expect(groups[0].querySelector('.home-packet-dot')!.getAttribute('transform')).toBe('translate(0 0) scale(1)')
    vi.useRealTimers()
  })
  it('hotfix 170: re-rendering with the same events keeps the one packet group and does not restart it (the glow is once)', () => {
    vi.useFakeTimers({ now: NOW })
    const events = [{ id: 'p1', from: 'a', to: 'b', kind: 'delivered' as const, at: NOW }]
    const { container, rerender } = render(<svg><PacketLayer zoom={1} traceOf={traceOf} boxOf={boxOf} nameOf={nameOf} viewport={VIEWPORT} events={events} /></svg>)
    const first = container.querySelector('[data-packet]')
    for (let i = 0; i < 5; i++) rerender(<svg><PacketLayer zoom={1 + i * 0.01} traceOf={traceOf} boxOf={boxOf} nameOf={nameOf} viewport={VIEWPORT} events={events} /></svg>)
    expect(container.querySelectorAll('[data-packet]')).toHaveLength(1)
    expect(container.querySelector('[data-packet]')).toBe(first)
    vi.useRealTimers()
  })
  it('reduced motion: a flash at the recipient port, no travelling dot; nothing when there are no events', () => {
    const { container, rerender } = render(<svg><PacketLayer zoom={2} reducedMotion traceOf={traceOf} boxOf={boxOf} nameOf={nameOf} viewport={VIEWPORT} events={[{ id: 'p1', from: 'a', to: 'b', kind: 'passed', at: NOW }]} /></svg>)
    expect(container.querySelector('.home-packet-dot')).toBeNull()
    expect(container.querySelector('.home-packet-flash')!.getAttribute('transform')).toBe('translate(100 0) scale(0.5)')
    rerender(<svg><PacketLayer zoom={2} traceOf={traceOf} boxOf={boxOf} nameOf={nameOf} viewport={VIEWPORT} events={[]} /></svg>)
    expect(container.querySelector('.home-packets')).toBeNull()
  })
})
