// 650 (release334, 18 Nov 08:22 snapshot): 22 messages parked on the map held 66 compositor layers (every lit wire, halo
// and port glyph kept promoted by finished animations that filled their end values) while he typed. A parked packet's
// arrival plays once; after it the packet is the same picture as plain styles, with no animation left to promote a layer.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PacketLayer, parkedSettleMs } from './PacketLayer'
import { PACKET_MS, type PacketEvent } from './packets'

const NOW = 1_800_000_000_000
const route: Record<string, Array<{ x: number; y: number }>> = { 'a|b': [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 300 }] }
const traceOf = (f: string, t: string) => route[`${f}|${t}`]
const ev = (id: string, kind: PacketEvent['kind']): PacketEvent => ({ id, from: 'a', to: 'b', kind, at: NOW })

/** jsdom has no WAAPI: a stand-in that records what the layer asks the browser to run (as map-look.385.test.tsx). */
interface Recorded { target: Element; cancelled: boolean }
function recordAnimations(): Recorded[] {
  const calls: Recorded[] = []
  ;(Element.prototype as unknown as { animate: unknown }).animate = function (this: Element) {
    const rec: Recorded = { target: this, cancelled: false }
    calls.push(rec)
    return { currentTime: 0, cancel() { rec.cancelled = true } }
  }
  return calls
}
const live = (calls: Recorded[]) => calls.filter(c => !c.cancelled)
const opacity = (root: Element, cls: string) => Number((root.querySelector(cls) as SVGElement | null)?.style.opacity)

beforeEach(() => { vi.useFakeTimers({ now: NOW }) })
afterEach(() => { cleanup(); vi.useRealTimers(); delete (Element.prototype as unknown as { animate?: unknown }).animate })

it('a parked packet plays its arrival, then keeps its picture with no animation left (full motion, tail included)', () => {
  const calls = recordAnimations()
  const { container } = render(<svg><PacketLayer zoom={1} motion="full" traceOf={traceOf} events={[ev('p', 'parked')]} /></svg>)
  expect(live(calls).length, 'the arrival runs').toBeGreaterThan(0)
  act(() => { vi.advanceTimersByTime(parkedSettleMs() - 1) })
  expect(live(calls).length, 'still arriving: the tail trails the dot by 90 ms').toBeGreaterThan(0)
  act(() => { vi.advanceTimersByTime(1) })
  expect(live(calls), 'animations left on a parked packet').toEqual([])
  // The picture the finished runs held: the port glyph shown, the wire and its glow at .35, the dot hidden.
  const g = container.querySelector('[data-packet="p"]')!
  expect(opacity(g, '.home-packet-port')).toBe(1)
  expect(opacity(g, '.home-packet-trace')).toBe(.35)
  expect(opacity(g, '.home-packet-glow')).toBe(.35)
  expect(opacity(g, '.home-packet-dot')).toBe(0)
  expect(vi.getTimerCount(), 'timers left').toBe(0)
})

it('a zoom after it parked re-aims the picture through the render, and starts nothing', () => {
  const calls = recordAnimations()
  const { container, rerender } = render(<svg><PacketLayer zoom={1} traceOf={traceOf} events={[ev('p', 'parked')]} /></svg>)
  act(() => { vi.advanceTimersByTime(parkedSettleMs()) })
  const started = calls.length
  rerender(<svg><PacketLayer zoom={2} traceOf={traceOf} events={[ev('p', 'parked')]} /></svg>)
  expect(calls.length, 'animations started by the zoom').toBe(started)
  const g = container.querySelector('[data-packet="p"]')!
  expect(g.querySelector('.home-packet-port')!.getAttribute('transform')).toBe('translate(100 300) scale(0.5)')
  expect(opacity(g, '.home-packet-port')).toBe(1)
})

it('a zoom DURING the arrival still re-aims the run where it was (unchanged)', () => {
  const calls = recordAnimations()
  const { rerender } = render(<svg><PacketLayer zoom={1} traceOf={traceOf} events={[ev('p', 'parked')]} /></svg>)
  act(() => { vi.advanceTimersByTime(PACKET_MS / 2) })
  const started = calls.length
  rerender(<svg><PacketLayer zoom={2} traceOf={traceOf} events={[ev('p', 'parked')]} /></svg>)
  expect(calls.slice(0, started).every(c => c.cancelled)).toBe(true)
  expect(calls.length - started, 'the run is replayed at its time').toBe(started)
  act(() => { vi.advanceTimersByTime(parkedSettleMs()) })
  expect(live(calls)).toEqual([])
})

it('a moving packet keeps its run until it is dropped (unchanged): nothing is cut short', () => {
  const calls = recordAnimations()
  const onDone = vi.fn()
  render(<svg><PacketLayer zoom={1} traceOf={traceOf} events={[ev('m', 'message')]} onDone={onDone} /></svg>)
  act(() => { vi.advanceTimersByTime(parkedSettleMs() + 100) })
  expect(live(calls).length, 'the glow is still fading').toBeGreaterThan(0)
  expect(onDone).not.toHaveBeenCalled()
})
