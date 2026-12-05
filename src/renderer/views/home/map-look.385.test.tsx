/** 385: the map looks like its trailer — rounder wires, a glow on LIVE wires only, one pulse per hand-off, a Map motion
 *  setting — and none of it may cost anything while nothing happens. Performance is the gate, so the rules here are
 *  COUNTS (frames requested, animations started, iterations), which hold on any host; the CPU numbers are in DELIVERY.md. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { BIRDBITE_345 } from './trace-birdbite.345.data'
import { PacketLayer, routeKeyframes, TAIL_DELAYS_MS } from './PacketLayer'
import { GLOW_MS, PACKET_MS, type PacketEvent } from './packets'
import { MAP_MOTION_DEFAULT, MAP_MOTION_KEY, readMapMotion, readWireCorners, steadyOpacity, TEASER_WIRE_PX, traceLive, TRACE_LIVE_MS, useMapMotion, WIRE_CORNERS_DEFAULT, WIRE_CORNERS_KEY } from './map-motion'
import { messageOpacity } from '../home-overview-model'
import { __resetTraceMemo, CURVE_STEPS, curvePoints, roundedCornerPx, routeTraces, setTraceCornerPx, setTraceCurved, TRACE_CORNER_PX, TRACE_CORNER_ROUNDED_WORLD, TRACE_MIN_CLEARANCE_PX, type TraceRequest } from './trace-routing'
import { FEATURES } from '../../../shared/feature-flags'

const NOW = 1_800_000_000_000
type P = { x: number; y: number }
type R = { left: number; top: number; right: number; bottom: number }

/** Every rounded corner of a painted `d`: where it starts, its control point (the polyline's corner) and where it ends. */
function corners(d: string): { from: P; corner: P; to: P }[] {
  const out: { from: P; corner: P; to: P }[] = []
  let at: P = { x: 0, y: 0 }
  for (const m of d.matchAll(/([MLQA])([^MLQA]*)/g)) {
    const n = m[2].trim().split(/[\s,]+/).filter(Boolean).map(Number)
    if (m[1] === 'Q') { out.push({ from: at, corner: { x: n[0], y: n[1] }, to: { x: n[2], y: n[3] } }); at = { x: n[2], y: n[3] } }
    else if (m[1] === 'A') at = { x: n[5], y: n[6] }
    else at = { x: n[n.length - 2], y: n[n.length - 1] }
  }
  return out
}
/** Points ON a quadratic corner (what is painted, not the polyline it replaces). */
const onCurve = (c: { from: P; corner: P; to: P }) => [.125, .25, .375, .5, .625, .75, .875].map(t => ({ x: (1 - t) ** 2 * c.from.x + 2 * (1 - t) * t * c.corner.x + t * t * c.to.x, y: (1 - t) ** 2 * c.from.y + 2 * (1 - t) * t * c.corner.y + t * t * c.to.y }))
const distToRect = (p: P, r: R) => Math.hypot(Math.max(r.left - p.x, 0, p.x - r.right), Math.max(r.top - p.y, 0, p.y - r.bottom))

describe('385 · wire corners: the teaser\'s curve by default, straight by choice', () => {
  beforeEach(() => { __resetTraceMemo(); setTraceCornerPx(roundedCornerPx(1)) })
  afterEach(() => { setTraceCornerPx(TRACE_CORNER_PX); setTraceCurved(false); localStorage.clear(); useMapMotion.setState({ corners: WIRE_CORNERS_DEFAULT }) })
  const card = (x: number, y: number): R => ({ left: x, top: y, right: x + 200, bottom: y + 80 })

  // r5 (founder on the card, 9 Oct: the cards over the wires is "not such a biggie… have it as option"): the teaser's wire
  // itself, one free curve between the two ports the router chose.
  it('Curved: one free curve between the routed wire\'s own ports, leaving and arriving along its first and last legs', () => {
    const route = [{ x: 100, y: 80 }, { x: 100, y: 200 }, { x: 600, y: 200 }, { x: 600, y: 700 }]
    const pts = curvePoints(route)
    expect(pts).toHaveLength(CURVE_STEPS + 1)
    expect(pts[0]).toEqual(route[0]); expect(pts.at(-1)).toEqual(route.at(-1))
    // It leaves straight down and arrives straight down (the teaser's bottom centre → top centre), like the legs it replaces.
    expect(Math.abs(pts[1].x - pts[0].x)).toBeLessThan(.1 * (pts[1].y - pts[0].y)); expect(pts[1].y).toBeGreaterThan(pts[0].y)
    expect(Math.abs(pts.at(-1)!.x - pts.at(-2)!.x)).toBeLessThan(.1 * (pts.at(-1)!.y - pts.at(-2)!.y)); expect(pts.at(-1)!.y).toBeGreaterThan(pts.at(-2)!.y)
    // A curve, not the route: it leaves the routed corner well alone, and it never doubles back.
    expect(Math.min(...pts.map(p => Math.hypot(p.x - 600, p.y - 200)))).toBeGreaterThan(60)
    for (let i = 1; i < pts.length; i++) { expect(pts[i].y).toBeGreaterThanOrEqual(pts[i - 1].y - 1e-9); expect(pts[i].x).toBeGreaterThanOrEqual(pts[i - 1].x - 1e-9) }
    // Two ports close together: a gentle S between them.
    const near = curvePoints([{ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 20 }])
    expect(near[0]).toEqual({ x: 0, y: 0 }); expect(near.at(-1)).toEqual({ x: 30, y: 20 })
    // …and no loop: the reach is capped at half the way between the ports, so the hop never doubles back.
    for (let i = 1; i < near.length; i++) { expect(near[i].x, 'x never doubles back').toBeGreaterThanOrEqual(near[i - 1].x - 1e-9); expect(near[i].y, 'y never doubles back').toBeGreaterThanOrEqual(near[i - 1].y - 1e-9) }
  })

  it('Curved through the router: same ports as the routed wire, a path of straight pieces only, and no stale route on switching', () => {
    const a = card(0, 0), b = card(900, 700), req = [{ key: 'w', from: a, to: b, obstacles: [a, b, card(450, 350)] }] as TraceRequest[]
    setTraceCornerPx(TRACE_CORNER_PX)
    const routed = routeTraces(req, 1).get('w')!
    setTraceCurved(true)
    const curve = routeTraces(req, 1).get('w')!
    expect(curve.points).toHaveLength(CURVE_STEPS + 1)
    expect(curve.points[0]).toEqual(routed.points[0]); expect(curve.points.at(-1)).toEqual(routed.points.at(-1))
    expect(curve.d).toMatch(/^M[-\d.]+,[-\d.]+( L[-\d.]+,[-\d.]+)+$/)
    expect(curve.bridges).toEqual([])
    expect(curve.d).not.toBe(routed.d)
    setTraceCurved(false)
    expect(routeTraces(req, 1).get('w')!.d, 'back to the routed wire').toBe(routed.d)
  })
  const largest = (px: number, zoom: number) => {
    setTraceCornerPx(px)
    // Two cards far apart on both axes: an L or Z route whose legs are much longer than the radius.
    const a = card(0, 0), b = card(900 / zoom, 700 / zoom)
    const t = routeTraces([{ key: 'w', from: a, to: b, obstacles: [a, b] }], zoom).get('w')!
    const radii = corners(t.d).map(c => Math.hypot(c.corner.x - c.from.x, c.corner.y - c.from.y) * zoom)
    expect(radii.length, `bends at z ${zoom}: ${t.d}`).toBeGreaterThan(0)
    return Math.max(...radii)
  }

  // r4: the teaser's wire bends by a WORLD length (its control points are 40 px from its ends), so the bend keeps its size
  // against the cards at every zoom: 40 world px with room, which is 16 screen px at the founder's 41 %.
  it('Rounded: a bend with room is 40 world px at every zoom, the teaser\'s size against the cards', () => {
    expect(TRACE_CORNER_ROUNDED_WORLD).toBe(40)
    for (const zoom of [1, .41, .2]) expect(largest(roundedCornerPx(zoom), zoom) / zoom, `largest bend at z ${zoom}, world px`).toBeCloseTo(40, 0)
    expect(roundedCornerPx(.05), 'never under the Straight bend').toBe(TRACE_CORNER_PX)
  })

  // Founder, 9 Oct: "the app should follow" the teaser; "Teaser curves but around cards". Straight stays a setting.
  it('Rounded is the default; Straight is the map as it was (5 screen px); switching repaints without a stale route', () => {
    expect(TRACE_CORNER_PX).toBe(5); expect(WIRE_CORNERS_DEFAULT).toBe('rounded')
    // No reset between these: the radius is part of the router's memo key.
    expect(largest(TRACE_CORNER_PX, 1)).toBeCloseTo(5, 1)
    expect(largest(roundedCornerPx(1), 1)).toBeCloseTo(40, 0)
    expect(largest(TRACE_CORNER_PX, 1)).toBeCloseTo(5, 1)
    for (const raw of [null, undefined, '', 'round', '1']) expect(readWireCorners(raw)).toBe('rounded')
    useMapMotion.getState().setCorners('straight')
    expect(localStorage.getItem(WIRE_CORNERS_KEY)).toBe('straight'); expect(useMapMotion.getState().corners).toBe('straight')
    useMapMotion.getState().setCorners('rounded')
    expect(localStorage.getItem(WIRE_CORNERS_KEY), 'the default is not stored').toBeNull()
  })

  // The guards of 345 / 367 read the POLYLINE. A rounder corner is painted INSIDE the bend, which is where the card the
  // wire wraps sits, so this reads the painted curve. Cards packed at the saved 8 px gutter: a wire between two of them
  // bends at gutter crossings, 4 px from four card corners, where a 10 px corner would cut to 2 px from a card. There the
  // corner is drawn square: rounding never brings paint closer to a card than the routing floor (or than the straight
  // wire already is, where the gutter itself is narrower than the floor), and never into the wire's own card.
  it('a corner wrapped tightly round a card is never painted into its keep-out, at any zoom', () => {
    const segToRect = (a: P, b: P, r: R) => Math.hypot(Math.max(r.left - Math.max(a.x, b.x), 0, Math.min(a.x, b.x) - r.right), Math.max(r.top - Math.max(a.y, b.y), 0, Math.min(a.y, b.y) - r.bottom))
    let squared = 0, rounded = 0
    for (const zoom of [2, 1, .5, .3, .12]) {
      __resetTraceMemo()
      const floor = TRACE_MIN_CLEARANCE_PX / zoom
      const grid = [0, 1, 2].flatMap(row => [0, 1, 2].map(col => card(col * 208, row * 88)))
      const from = grid[0], to = grid[8], others = grid.filter(c => c !== from && c !== to)
      const t = routeTraces([{ key: 'w', from, to, obstacles: grid }] as TraceRequest[], zoom).get('w')!
      expect(t.points.length, `routed through the gutters at z ${zoom}`).toBeGreaterThan(2)
      const own = (o: R) => Math.min(...t.points.slice(1).map((q, i) => segToRect(t.points[i], q, o)))
      for (const c of corners(t.d)) for (const p of onCurve(c)) {
        for (const o of others) expect(distToRect(p, o), `corner point ${p.x.toFixed(1)},${p.y.toFixed(1)} to a card at z ${zoom}`).toBeGreaterThanOrEqual(Math.min(floor, own(o)) - 1e-6)
        for (const o of [from, to]) expect(p.x > o.left + .5 && p.x < o.right - .5 && p.y > o.top + .5 && p.y < o.bottom - .5, `corner point inside its own card at z ${zoom}`).toBe(false)
      }
      rounded += corners(t.d).length; squared += t.points.length - 2 - corners(t.d).length
    }
    // The fixture really is tight: some bends had to stay square. (Without this the test would pass on a roomy board.)
    expect(squared, `bends kept square (of ${squared + rounded})`).toBeGreaterThan(0)
  })
})

describe('385 · which wires glow', () => {
  it('a wire is live for 30 s after a hand-off, while a coordinator waits on it, or while its recipient works; otherwise not', () => {
    expect(TRACE_LIVE_MS).toBe(30_000)
    expect(traceLive({ lastAt: NOW - 5_000 }, NOW)).toBe(true)
    expect(traceLive({ lastAt: NOW - TRACE_LIVE_MS }, NOW)).toBe(false)
    expect(traceLive({ lastAt: NOW - 9 * 60_000 }, NOW), 'ACTIVE (10 min) is not LIVE').toBe(false)
    expect(traceLive({ lastAt: null }, NOW)).toBe(false)
    expect(traceLive({ lastAt: NOW - 3_600_000, waiting: true }, NOW)).toBe(true)
    expect(traceLive({ lastAt: NOW - 3_600_000, recipientWorking: true }, NOW)).toBe(true)
  })
})

describe('385 · Map motion setting', () => {
  afterEach(() => { localStorage.clear(); useMapMotion.setState({ motion: MAP_MOTION_DEFAULT }) })
  it('defaults to subtle, reads only its three values, and persists a choice', () => {
    expect(MAP_MOTION_DEFAULT).toBe('subtle')
    for (const raw of [null, undefined, '', 'loud', '1']) expect(readMapMotion(raw)).toBe('subtle')
    for (const v of ['full', 'subtle', 'off'] as const) expect(readMapMotion(v)).toBe(v)
    useMapMotion.getState().setMotion('off')
    expect(localStorage.getItem(MAP_MOTION_KEY)).toBe('off'); expect(useMapMotion.getState().motion).toBe('off')
    useMapMotion.getState().setMotion('subtle')
    expect(localStorage.getItem(MAP_MOTION_KEY), 'the default is not stored').toBeNull()
  })
})

/** jsdom has no WAAPI: a recording stand-in, so the tests can count what the layer asks the browser to run. */
interface Recorded { target: Element; frames: Keyframe[]; options: KeyframeAnimationOptions; currentTime: number; cancelled: boolean }
function recordAnimations(): Recorded[] {
  const calls: Recorded[] = []
  ;(Element.prototype as unknown as { animate: unknown }).animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
    const rec: Recorded = { target: this, frames, options, currentTime: 0, cancelled: false }
    calls.push(rec)
    return { get currentTime() { return rec.currentTime }, set currentTime(v: number) { rec.currentTime = v }, cancel() { rec.cancelled = true } }
  }
  return calls
}
const route: Record<string, P[]> = { 'a|b': [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 300 }] }
const traceOf = (f: string, t: string) => route[`${f}|${t}`]
const ev = (id: string, kind: PacketEvent['kind'] = 'message', extra: Partial<PacketEvent> = {}): PacketEvent => ({ id, from: 'a', to: 'b', kind, at: NOW, ...extra })

describe('385 · a pulse per hand-off, and nothing running when nothing happens', () => {
  let raf: ReturnType<typeof vi.fn>
  beforeEach(() => { vi.useFakeTimers({ now: NOW }); raf = vi.fn(() => 1); vi.stubGlobal('requestAnimationFrame', raf) })
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); delete (Element.prototype as unknown as { animate?: unknown }).animate })

  it('never asks for a frame: no rAF loop, with or without packets', () => {
    recordAnimations()
    const { rerender } = render(<svg><PacketLayer zoom={1} traceOf={traceOf} events={[ev('p1'), ev('p2', 'parked'), ev('p3', 'failed')]} /></svg>)
    act(() => { vi.advanceTimersByTime(5000) })
    rerender(<svg><PacketLayer zoom={1} traceOf={traceOf} events={[]} /></svg>)
    expect(raf, 'requestAnimationFrame calls').not.toHaveBeenCalled()
  })

  it('one event starts one run: finite, transform and opacity only, along the routed wire; a re-render starts nothing', () => {
    const calls = recordAnimations()
    const events = [ev('p1')]
    const { container, rerender } = render(<svg><PacketLayer zoom={2} traceOf={traceOf} events={events} /></svg>)
    const dot = container.querySelector('.home-packet-dot')!
    const moves = calls.filter(c => c.target === dot && c.frames.some(f => 'transform' in f))
    expect(moves, 'transform animations on the dot').toHaveLength(1)
    // 100 px across then 300 px down: the corner is a quarter of the way; the dot keeps its screen size (1 / zoom).
    expect(moves[0].frames.map(f => [f.offset, f.transform])).toEqual([[0, 'translate(0px, 0px) scale(0.5)'], [.25, 'translate(100px, 0px) scale(0.5)'], [1, 'translate(100px, 300px) scale(0.5)']])
    expect(moves[0].frames).toEqual(routeKeyframes(route['a|b'], 2))
    expect(moves[0].options.duration).toBe(PACKET_MS)
    for (const c of calls) {
      expect(Number.isFinite(c.options.iterations ?? 1), 'finite iterations').toBe(true)
      expect((c.options.iterations ?? 1), 'iterations').toBeLessThanOrEqual(2)
      expect(Number(c.options.duration) + Number(c.options.delay ?? 0), 'the whole run').toBeLessThanOrEqual(2 * PACKET_MS + GLOW_MS)
      for (const f of c.frames) expect(Object.keys(f).filter(k => !['offset', 'easing', 'transform', 'opacity'].includes(k)), 'animated properties').toEqual([])
    }
    const started = calls.length
    for (let i = 0; i < 4; i++) rerender(<svg><PacketLayer zoom={2} traceOf={traceOf} events={events} /></svg>)
    expect(calls.length, 'animations after re-rendering the same events at the same zoom').toBe(started)
    // A zoom step re-aims the run where it was, it does not start it again.
    act(() => { vi.advanceTimersByTime(200) })
    rerender(<svg><PacketLayer zoom={1} traceOf={traceOf} events={events} /></svg>)
    expect(calls.slice(0, started).every(c => c.cancelled), 'the old run is cancelled').toBe(true)
    expect(calls.slice(started).every(c => c.currentTime === 200), 'the new one resumes at 200 ms').toBe(true)
    expect(calls.length - started).toBe(started)
  })

  it('a packet is dropped once, when its run and glow are over; a parked one stays', () => {
    recordAnimations()
    const onDone = vi.fn()
    render(<svg><PacketLayer zoom={1} traceOf={traceOf} events={[ev('p1'), ev('p2', 'parked')]} onDone={onDone} /></svg>)
    act(() => { vi.advanceTimersByTime(PACKET_MS + GLOW_MS - 1) })
    expect(onDone).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
    expect(onDone.mock.calls).toEqual([[['p1']]])
    act(() => { vi.advanceTimersByTime(600_000) })
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount(), 'timers left for a parked packet').toBe(0)
  })

  it('the lit trace and its glow draw the wire\'s painted path (rounded), not the bare polyline', () => {
    recordAnimations()
    const d = 'M0,0 L90,0 Q100,0 100,10 L100,300'
    const { container } = render(<svg><PacketLayer zoom={1} traceOf={traceOf} pathOf={() => d} events={[ev('p1')]} /></svg>)
    expect(container.querySelector('.home-packet-trace')!.getAttribute('d')).toBe(d)
    expect(container.querySelector('.home-packet-glow')!.getAttribute('d')).toBe(d)
  })

  it('zoomed out the layer says so, and the styles drop everything soft (halo, glow, tail, ripple)', () => {
    recordAnimations()
    const far = render(<svg><PacketLayer zoom={.2} motion="full" traceOf={traceOf} events={[ev('p1')]} /></svg>)
    expect(far.container.querySelector('.home-packets')!.hasAttribute('data-far')).toBe(true)
    far.unmount()
    const near = render(<svg><PacketLayer zoom={.41} motion="full" traceOf={traceOf} events={[ev('p1')]} /></svg>)
    expect(near.container.querySelector('.home-packets')!.hasAttribute('data-far')).toBe(false)
    expect(readFileSync(join(__dirname, 'packets.css'), 'utf8')).toMatch(/\.home-packets\[data-far\] :is\(\.home-packet-glow, \.home-packet-halo, \.home-packet-tail, \.home-packet-ripple\) \{ display: none; \}/)
  })

  it('subtle is one dot; full adds a short tail and a ripple where it lands', () => {
    recordAnimations()
    const subtle = render(<svg><PacketLayer zoom={1} traceOf={traceOf} events={[ev('p1')]} /></svg>)
    expect(subtle.container.querySelectorAll('.home-packet-dot')).toHaveLength(1)
    expect(subtle.container.querySelectorAll('.home-packet-tail, .home-packet-ripple')).toHaveLength(0)
    subtle.unmount()
    const full = render(<svg><PacketLayer zoom={1} motion="full" traceOf={traceOf} events={[ev('p1')]} /></svg>)
    expect(full.container.querySelectorAll('.home-packet-tail')).toHaveLength(TAIL_DELAYS_MS.length)
    expect(full.container.querySelectorAll('.home-packet-ripple')).toHaveLength(1)
  })

  // r2 (the agent, fix 3): Off used to drop a hand-off at once, so one between two agents with no drawn wire showed nothing.
  it('motion off: a hand-off is its routed wire lit and still for the packet\'s feedback time, then dropped; nothing is animated', () => {
    const calls = recordAnimations()
    const onDone = vi.fn()
    const { container } = render(<svg><PacketLayer zoom={1} motion="off" traceOf={traceOf} events={[ev('p1'), ev('p2', 'parked'), ev('p3', 'message', { count: 6 })]} onDone={onDone} /></svg>)
    expect(calls, 'animations with motion off').toHaveLength(0)
    for (const id of ['p1', 'p2', 'p3']) {
      const el = container.querySelector(`[data-packet="${id}"]`)!
      expect(el.hasAttribute('data-still'), `${id} is still`).toBe(true)
      expect(el.querySelector('.home-packet-trace')!.getAttribute('d'), `${id}: its routed wire`).toBe('M0 0 L100 0 L100 300')
    }
    const sheet = readFileSync(join(__dirname, 'packets.css'), 'utf8')
    expect(sheet).toMatch(/\.home-packets \[data-still\] :is\(\.home-packet-trace, \.home-packet-glow\) \{ opacity: \.55; \}/)
    expect(sheet).toMatch(/\.home-packets \[data-still\] :is\(\.home-packet-dot, \.home-packet-tail, \.home-packet-ripple, \.home-packet-flash\) \{ display: none; \}/)
    expect((container.querySelector('[data-packet="p2"] .home-packet-port') as SVGGElement).style.opacity).toBe('1')
    expect(onDone, 'not dropped before its time').not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(PACKET_MS + GLOW_MS) })
    expect(onDone.mock.calls.flat(2).sort()).toEqual(['p1', 'p3'])
    expect(vi.getTimerCount(), 'timers left (the parked one has none)').toBe(0)
  })

  const hide = (hidden: boolean) => { vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden); act(() => { document.dispatchEvent(new Event('visibilitychange')) }) }
  it('a hand-off that arrives while the window is hidden is never animated, also after the window returns', () => {
    const calls = recordAnimations()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const onDone = vi.fn(), events = [ev('p1')]
    const { container } = render(<svg><PacketLayer zoom={1} traceOf={traceOf} events={events} onDone={onDone} /></svg>)
    expect(container.querySelector('[data-packet="p1"]')!.hasAttribute('data-still')).toBe(true)
    hide(false)
    expect(container.querySelector('[data-packet="p1"]')!.hasAttribute('data-still'), 'still after the return').toBe(true)
    expect(calls, 'animations').toHaveLength(0)
    act(() => { vi.advanceTimersByTime(PACKET_MS + GLOW_MS) })
    expect(onDone.mock.calls).toEqual([[['p1']]])
  })

  // r2 (fix 2): hidden was read only when a run started, so hiding mid-pulse left its animations running.
  it('hiding the window during a pulse cancels every animation of it, leaves it still, and the return replays nothing', () => {
    const calls = recordAnimations()
    const onDone = vi.fn(), events = [ev('p1'), ev('p2', 'parked')]
    const { container } = render(<svg><PacketLayer zoom={1} motion="full" traceOf={traceOf} events={events} onDone={onDone} /></svg>)
    const started = calls.length
    expect(started).toBeGreaterThan(4)
    act(() => { vi.advanceTimersByTime(200) })
    hide(true)
    expect(calls.filter(c => !c.cancelled), 'animations left running while hidden').toHaveLength(0)
    expect(container.querySelector('[data-packet="p1"]')!.hasAttribute('data-still')).toBe(true)
    expect((container.querySelector('[data-packet="p2"] .home-packet-port') as SVGGElement).style.opacity, 'the parked one rests at its port').toBe('1')
    hide(false)
    expect(calls.length, 'animations started on the return').toBe(started)
    // A hand-off AFTER the return is news and animates.
    const { container: c2 } = render(<svg><PacketLayer zoom={1} traceOf={traceOf} events={[ev('p9')]} /></svg>)
    expect(c2.querySelector('[data-packet="p9"]')!.hasAttribute('data-still')).toBe(false)
    expect(calls.length).toBeGreaterThan(started)
    act(() => { vi.advanceTimersByTime(PACKET_MS + GLOW_MS) })
    expect(onDone.mock.calls).toEqual([[['p1']]])
  })

  it('the map leaving the screen stills a pulse the same way', () => {
    const calls = recordAnimations()
    let report: (e: { isIntersecting: boolean }[]) => void = () => {}
    const seen: Element[] = []
    vi.stubGlobal('IntersectionObserver', class { constructor(cb: typeof report) { report = cb } observe(el: Element) { seen.push(el) } disconnect() {} })
    const { container } = render(<svg><PacketLayer zoom={1} traceOf={traceOf} events={[ev('p1')]} /></svg>)
    expect(seen, 'the map\'s own svg is watched').toEqual([container.querySelector('svg')])
    act(() => { report([{ isIntersecting: false }]) })
    expect(calls.filter(c => !c.cancelled)).toHaveLength(0)
    expect(container.querySelector('[data-packet="p1"]')!.hasAttribute('data-still')).toBe(true)
  })

  // r2 (fix 5): the route was not an effect input, so a wire that moved under a packet left the dot on the old one.
  it('a route that changes under a packet in flight re-aims it at the time it had reached', () => {
    const calls = recordAnimations()
    const events = [ev('p1')]
    let pts: P[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 150 }]
    const moving = () => pts
    const { container, rerender } = render(<svg><PacketLayer zoom={1} traceOf={moving} events={events} /></svg>)
    const dot = container.querySelector('.home-packet-dot')!
    const aim = () => calls.filter(c => c.target === dot && !c.cancelled && c.frames.some(f => 'transform' in f))
    expect(aim()).toHaveLength(1)
    expect(aim()[0].frames.at(-1)!.transform).toBe('translate(100px, 150px) scale(1)')
    act(() => { vi.advanceTimersByTime(200) })
    const before = calls.length
    // The same geometry in a NEW array (every render makes one) starts nothing.
    pts = pts.map(p => ({ ...p })); rerender(<svg><PacketLayer zoom={1} traceOf={moving} events={events} /></svg>)
    expect(calls.length, 'animations after an identical route').toBe(before)
    pts = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 300 }]; rerender(<svg><PacketLayer zoom={1} traceOf={moving} events={events} /></svg>)
    expect(container.querySelector('.home-packet-trace')!.getAttribute('d'), 'the painted wire').toBe('M0 0 L200 0 L200 300')
    expect(aim(), 'one live run on the dot').toHaveLength(1)
    expect(aim()[0].frames.at(-1)!.transform, 'it ends at the new port').toBe('translate(200px, 300px) scale(1)')
    expect(aim()[0].currentTime, 'elapsed time is kept').toBe(200)
    expect(calls.slice(0, before).every(c => c.cancelled), 'the old aim is cancelled').toBe(true)
  })

  it('Reduce motion turned on during a pulse cancels its travel', () => {
    const calls = recordAnimations()
    const events = [ev('p1')]
    const { rerender } = render(<svg><PacketLayer zoom={1} traceOf={traceOf} events={events} /></svg>)
    expect(calls.length).toBeGreaterThan(0)
    rerender(<svg><PacketLayer zoom={1} reducedMotion traceOf={traceOf} events={events} /></svg>)
    expect(calls.filter(c => !c.cancelled)).toHaveLength(0)
  })
})

describe('385 · nothing loops', () => {
  const css = (file: string) => readFileSync(join(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  it('no wire or packet animation is infinite, and no blur filter sits under an animated wire', () => {
    for (const file of ['packets.css', 'traces.css']) expect(css(file), `${file} has an infinite animation`).not.toMatch(/infinite/)
    // r2 (the agent, fix 4): a stream's dashes are steady. Only transform and opacity animate on the packet layer.
    expect(css('packets.css'), 'packets.css animates a paint property').not.toMatch(/stroke-dashoffset|home-packet-stream/)
    for (const frames of css('packets.css').match(/@keyframes home-port-flash \{[\s\S]*?\} \}/g)!) expect(frames.replace(/\b(opacity|transform)\b/g, '')).not.toMatch(/[a-z-]+:/)
    expect(css('packets.css').match(/\.home-packet-trace \{[^}]*\}/)![0], 'the packet trace').not.toMatch(/filter/)
    for (const rule of css('traces.css').match(/\.home-map-glow[^{]*\{[^}]*\}/g)!) expect(rule, 'the glow is strokes, not a filter').not.toMatch(/filter|blur/)
    // The "working" wire used to march for ever (home-flow … infinite) with no event behind it.
    expect(css('../../index.css')).not.toMatch(/home-flow\b/)
    expect(css('../../index.css').match(/\.home-map-link\[data-moving='true'\][^{]*\{[^}]*\}/g)!.join('\n')).not.toMatch(/animation/)
  })
  // r2 (the agent, 8 Oct): at the default level an idle map draws no frames, so a card's ambient loop plays a few beats
  // when its state changes and rests; only Map motion: Full loops, and only through its own attribute rule.
  it('a card\'s ambient loop is finite by default and endless only under Map motion: Full', () => {
    const sheets = { 'working.css': 'home-working-ring', 'lod.css': 'home-lod-breathe', '../../components/icons/home-icons.css': 'hi-breathe' }
    for (const [file, name] of Object.entries(sheets)) {
      const text = css(file)
      const uses = text.match(new RegExp(`animation: ${name} [^;]*;`, 'g'))!
      expect(uses.length, `${file} plays ${name}`).toBeGreaterThan(0)
      for (const use of uses) expect(use, `${file}: ${name} at the default level`).toMatch(/ [1-9]\d?;$/)
      expect(text, `${file}: no endless shorthand`).not.toMatch(/animation:[^;]*infinite/)
      const endless = text.match(/[^{}]*\{[^}]*animation-iteration-count: infinite;[^}]*\}/g)!
      expect(endless.length, `${file}: Full keeps the loop`).toBeGreaterThan(0)
      for (const rule of endless) for (const sel of rule.slice(0, rule.indexOf('{')).split(',')) expect(sel.trim(), `${file}: endless only under Full`).toMatch(/^(\.home-arrange )?\[data-map-motion='full'\] /)
      // The loop ends where the card rests: its last keyframe is the resting value, so stopping is not a jump.
      expect(text, `${file}: @keyframes ${name}`).toMatch(new RegExp(`@keyframes ${name} \\{ (0%, 100%|50%) `))
    }
  })
  // r2: measured on the founder map, the last thing drawing frames at rest was each poll nudging a message wire's opacity.
  it('a message wire\'s fade moves in steps, so a poll with no news changes no style and starts no transition', () => {
    const at = NOW - 7 * 60_000
    const polls = Array.from({ length: 12 }, (_, i) => steadyOpacity(messageOpacity(at, NOW + i * 5_000)))
    expect(new Set(polls).size, `one minute of polls: ${polls.join(' ')}`).toBeLessThanOrEqual(2)
    expect(new Set(Array.from({ length: 12 }, (_, i) => messageOpacity(at, NOW + i * 5_000))).size, 'the raw value moves on every poll').toBe(12)
    for (const o of [1, .5, .14]) expect(Math.abs(steadyOpacity(o) - o)).toBeLessThanOrEqual(.025 + 1e-9)
    const map = readFileSync(join(__dirname, '../HomeActivityMap.tsx'), 'utf8')
    expect(map.match(/intensity\.opacity/g)!.length, 'every use goes through steadyOpacity').toBe(map.match(/steadyOpacity\(intensity\.opacity\)/g)!.length)
  })
  it('motion off silences every animation and transition on the map', () => {
    expect(css('traces.css')).toMatch(/\[data-map-motion='off'\], \[data-map-motion='off'\] \* \{ animation: none !important; transition: none !important; \}/)
  })
})

/** The founder's saved BirdBite layout (345's fixture), public and founder flags: the glow follows the live wires exactly. */
for (const founder of [false, true]) describe(`385 · the glow on the real map (${founder ? 'founder' : 'public'} flags)`, () => {
  const flags = ['founderTools', 'officialProviderMarks', 'agentGraphs'] as const
  const saved: Record<string, unknown> = {}
  beforeEach(() => {
    for (const f of flags) if (f in FEATURES) { saved[f] = (FEATURES as Record<string, unknown>)[f]; (FEATURES as Record<string, unknown>)[f] = founder }
    localStorage.clear(); __resetTraceMemo()
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); for (const f of flags) if (f in saved) (FEATURES as Record<string, unknown>)[f] = saved[f]; useMapMotion.setState({ motion: MAP_MOTION_DEFAULT }) })

  const agents = BIRDBITE_345.agents
  const lead = 3
  /** The lead has messaged four mates: two just now, two 9 minutes ago (still ACTIVE, no longer LIVE). Nobody works. */
  const mount = (zoom: number, idle = true) => {
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ ...BIRDBITE_345.layout, viewport: { x: -2000, y: -300, zoom } }))
    const fleet = agents.map(a => idle ? { ...a, state: 'idle' } : a)
    const receipts = [[4, 5_000], [5, 12_000], [6, 9 * 60_000], [7, 9 * 60_000]].map(([to, ago], i) => ({ id: `m${i}`, kind: 'message', status: 'delivered', truncated: false, text: 'Review src/report.ts', source: fleet[lead], target: fleet[to], at: NOW - ago, updatedAt: NOW - ago }))
    render(<HomeActivityMap runs={[]} agents={fleet as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
    const svg = screen.getByLabelText('Workspace activity map')
    // Recorded messages are drawn for the selected card (as in 345's guard): select the lead.
    fireEvent.click([...svg.querySelectorAll('[data-home-agent]')].find(e => e.getAttribute('data-layout-key')?.includes(agents[lead].paneId))!)
    return svg
  }

  for (const zoom of [1, .41, .2]) it(`z ${zoom}: only live wires glow, each glow is its wire's own path, and the map says how much it moves`, () => {
    const svg = mount(zoom)
    expect(svg.getAttribute('data-map-motion')).toBe('subtle')
    const wires = [...svg.querySelectorAll('.home-map-trace[data-trace]')]
    if (process.env.DBG385) console.error(JSON.stringify(wires.map(w => [w.getAttribute('data-trace')?.slice(0, 40), w.getAttribute('data-activity'), w.getAttribute('data-live')])))
    const live = wires.filter(w => w.getAttribute('data-live') === 'true'), active = wires.filter(w => w.getAttribute('data-activity') === 'active')
    expect(live.length, 'live wires').toBe(2)
    expect(active.length, 'active wires (10 min) outnumber live ones (30 s)').toBeGreaterThan(live.length)
    const glows = [...svg.querySelectorAll('.home-map-glows [data-glow]')]
    expect(glows.map(g => g.getAttribute('data-glow')).sort()).toEqual(live.map(w => w.getAttribute('data-trace')).sort())
    for (const g of glows) {
      const wire = live.find(w => w.getAttribute('data-trace') === g.getAttribute('data-glow'))!
      const d = wire.querySelector('.home-map-link')!.getAttribute('d')
      expect([...g.querySelectorAll('path.home-map-glow')].map(p => p.getAttribute('d'))).toEqual([d, d])
    }
    // The glow never takes a click from its wire.
    expect(svg.querySelector('.home-map-glows')!.getAttribute('aria-hidden')).toBe('true')
    expect(svg.querySelector('.home-map-glows')!.getAttribute('data-trace-far')).toBe(zoom < .35 ? 'true' : null)
  })

  it('the setting reaches the map: off is one attribute the styles read', () => {
    act(() => { useMapMotion.getState().setMotion('off') })
    expect(mount(.41).getAttribute('data-map-motion')).toBe('off')
  })

  // r2: the first cut of the Full rule put the map's attribute OUTSIDE `.home-arrange` (its ancestor) and matched nothing.
  it('Full: the rules that keep a working card looping match real working cards on the mounted map', () => {
    act(() => { useMapMotion.getState().setMotion('full') })
    mount(1, false)
    const sheet = readFileSync(join(__dirname, 'working.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = sheet.match(/[^{}]*\{[^}]*animation-iteration-count: infinite;[^}]*\}/g)!
    expect(document.querySelectorAll('.home-agent-tile[data-work="working"] .home-map-halo').length, 'working cards drawn').toBeGreaterThan(0)
    for (const rule of rules) expect(document.querySelectorAll(rule.slice(0, rule.indexOf('{')).trim()).length, rule).toBeGreaterThan(0)
    cleanup()
    act(() => { useMapMotion.getState().setMotion('subtle') })
    mount(1, false)
    for (const rule of rules) expect(document.querySelectorAll(rule.slice(0, rule.indexOf('{')).trim()).length, 'not in Subtle').toBe(0)
  })

  /** The same scene as `mount`, kept as an element factory so a test can re-render it later, or with its tab hidden. */
  const noop = vi.fn()
  const scene = (zoom: number) => {
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ ...BIRDBITE_345.layout, viewport: { x: -2000, y: -300, zoom } }))
    const fleet = agents.map(a => ({ ...a, state: 'idle' }))
    const receipts = [[4, 5_000], [5, 12_000], [6, 9 * 60_000], [7, 9 * 60_000]].map(([to, ago], i) => ({ id: `m${i}`, kind: 'message', status: 'delivered', truncated: false, text: 'Review src/report.ts', source: fleet[lead], target: fleet[to], at: NOW - ago, updatedAt: NOW - ago }))
    return (now: number, visible?: boolean) => <HomeActivityMap runs={[]} agents={fleet as never} receipts={receipts as never} recent={{}} now={now} visible={visible} query="" onAgent={noop} onRun={noop} onInspect={noop} />
  }
  const pickLead = () => fireEvent.click([...screen.getByLabelText('Workspace activity map').querySelectorAll('[data-home-agent]')].find(e => e.getAttribute('data-layout-key')?.includes(agents[lead].paneId))!)

  // r3 (the agent, fix 1): steps of .05 still STARTED the wire's 600 ms opacity transition as time passed (74 frames in an
  // idle 20 s). The fade with age now sits on a group with no transition; the path that has the transition keeps a
  // constant opacity, so no amount of time passing can start it.
  it('time passing alone changes only the age group\'s opacity, never the opacity of the path that carries the transition', () => {
    const el = scene(1), r = render(el(NOW))
    pickLead()
    const read = () => [...document.querySelectorAll<SVGGElement>('.home-map-trace[data-trace] .home-map-aged')].map(g => ({ age: g.style.opacity, path: (g.querySelector('.home-relationship-traffic') as SVGPathElement).style.opacity, kind: g.querySelector('.home-relationship-traffic')!.getAttribute('data-kind') }))
    const before = read()
    expect(before.length, 'message wires drawn').toBeGreaterThan(1)
    expect(before.some(w => w.age === '1'), 'a fresh wire at full strength').toBe(true)
    // Every message path sits inside an age group: none is left carrying its own age.
    expect(document.querySelectorAll('.home-map-link[data-kind="message"]').length).toBe(document.querySelectorAll('.home-map-aged > .home-map-link[data-kind="message"]').length)
    // A minute of polls and then four minutes: several opacity steps, no event. (Few re-renders: this is a big map.)
    const seen = new Set(before.map(w => w.path))
    for (const ms of [20_000, 40_000, 60_000, 4 * 60_000]) { r.rerender(el(NOW + ms)); for (const w of read()) seen.add(w.path) }
    const after = read()
    expect(after.some(w => Number(w.age) < 1 && Number(w.age) > .14), `the fade moved: ${after.map(w => w.age).join(' ')}`).toBe(true)
    expect([...seen], 'the transitioned path\'s own opacity over the whole interval').toEqual(['1'])
    for (const w of after) expect(w.kind).toBe('message')
    // Nothing gives the age group a transition or an animation, in any sheet the map loads.
    for (const file of ['../../index.css', 'traces.css', 'packets.css', 'lod.css', 'working.css']) expect(readFileSync(join(__dirname, file), 'utf8'), file).not.toMatch(/home-map-aged/)
  })

  // r3 (fix 2): Workspace keeps an inactive tab mounted with `visibility: hidden` and tells the map through `visible`.
  // That neither hides the document nor ends the svg's intersection, so the map hands it to the packet layer itself.
  it('the map\'s tab going hidden stills a hand-off in flight, and the return replays nothing', () => {
    const calls = recordAnimations()
    try {
      const el = scene(1), r = render(el(NOW))
      const packets = () => [...document.querySelectorAll('.home-packets [data-packet]')]
      expect(packets().length, 'hand-offs in flight').toBeGreaterThan(0)
      const started = calls.length
      expect(started, 'animations started while visible').toBeGreaterThan(0)
      r.rerender(el(NOW, false))
      expect(calls.filter(c => !c.cancelled), 'animations left running in the hidden tab').toHaveLength(0)
      for (const p of packets()) expect(p.hasAttribute('data-still'), `${p.getAttribute('data-packet')} is still`).toBe(true)
      r.rerender(el(NOW, true))
      expect(calls.length, 'animations started on the return').toBe(started)
      for (const p of packets()) expect(p.hasAttribute('data-still'), 'still after the return').toBe(true)
    } finally { delete (Element.prototype as unknown as { animate?: unknown }).animate }
  })

  // r6 (the agent on r5): the hand-off layer was rendered at two places in the tree (beneath the cards for Curved, above
  // them otherwise), so choosing a wire style remounted it: packets frozen by a hidden tab forgot they were still and
  // ran again (16 animations on four old packets). One instance now; only its host node moves.
  it('switching the wire style keeps the hand-off layer: hand-offs stilled by a hidden tab are not replayed, in either direction', () => {
    const calls = recordAnimations()
    try {
      const el = scene(1), r = render(el(NOW))
      const svg = screen.getByLabelText('Workspace activity map')
      const packets = () => [...svg.querySelectorAll('.home-packets [data-packet]')]
      const before = packets()
      expect(before.length, 'hand-offs in flight').toBeGreaterThan(0)
      r.rerender(el(NOW, false)); r.rerender(el(NOW, true))
      const started = calls.length
      for (const style of ['curved', 'straight', 'rounded'] as const) {
        act(() => { useMapMotion.getState().setCorners(style) })
        expect(calls.length, `animations started by choosing ${style}`).toBe(started)
        const now = packets()
        expect(now.map(p => p.getAttribute('data-packet')), `${style}: the same hand-offs`).toEqual(before.map(p => p.getAttribute('data-packet')))
        now.forEach((p, i) => { expect(p, `${style}: the packet's element is kept, not remounted`).toBe(before[i]); expect(p.hasAttribute('data-still'), `${style}: still`).toBe(true) })
        expect(svg.querySelectorAll('.home-packets'), `${style}: one hand-off layer`).toHaveLength(1)
        expect(svg.querySelector('.home-packets')!.closest('.home-packet-slot')!.getAttribute('data-slot'), `${style}: where the layer sits`).toBe(style === 'curved' ? 'under' : 'over')
      }
    } finally {
      delete (Element.prototype as unknown as { animate?: unknown }).animate
      act(() => { useMapMotion.getState().setCorners('rounded') }); setTraceCurved(false); setTraceCornerPx(TRACE_CORNER_PX)
    }
  })

  it('a hand-off in flight when the wire style changes keeps its element and its start time: it is re-aimed, never restarted from zero', () => {
    const calls = recordAnimations()
    const clock = vi.spyOn(Date, 'now')
    try {
      clock.mockReturnValue(1_000_000)
      const el = scene(1); render(el(NOW))
      const svg = screen.getByLabelText('Workspace activity map')
      const before = [...svg.querySelectorAll('.home-packets [data-packet]')]
      const started = calls.length
      expect(started, 'animations started while visible').toBeGreaterThan(0)
      clock.mockReturnValue(1_000_300)
      act(() => { useMapMotion.getState().setCorners('curved') })
      expect([...svg.querySelectorAll('.home-packets [data-packet]')], 'elements kept').toEqual(before)
      const again = calls.slice(started)
      expect(again.length, 'the curved route re-aims the packets').toBeGreaterThan(0)
      for (const c of again) expect(c.currentTime, 'a re-aimed run continues at the time it had reached').toBe(300)
    } finally {
      clock.mockRestore()
      delete (Element.prototype as unknown as { animate?: unknown }).animate
      act(() => { useMapMotion.getState().setCorners('rounded') }); setTraceCurved(false); setTraceCornerPx(TRACE_CORNER_PX)
    }
  })

  it('a map mounted in a hidden tab animates no hand-off', () => {
    const calls = recordAnimations()
    try {
      render(scene(1)(NOW, false))
      expect(calls, 'animations in a tab that is not shown').toHaveLength(0)
    } finally { delete (Element.prototype as unknown as { animate?: unknown }).animate }
  })

  // r4 (the agent on r3): a wire that only grows OLD turns historical at ten minutes and its trace goes 1 → .5. That rode
  // the trace's 160 ms opacity transition, so an idle map animated once. The trace now eases only while a hover or a
  // selection dims the others; this crosses the boundary with no event and nothing picked or hovered.
  it('a wire turning historical with age changes at once: no trace eases unless the human is hovering or selecting', () => {
    const el = scene(1), r = render(el(NOW))
    pickLead()
    const acts = () => new Map([...document.querySelectorAll('.home-map-trace[data-trace]')].map(t => [t.getAttribute('data-trace')!, t.getAttribute('data-activity')]))
    const before = acts()
    r.rerender(el(NOW + 2 * 60_000))
    const after = acts()
    const aged = [...after].filter(([key, activity]) => activity === 'historical' && before.get(key) === 'active')
    expect(aged.length, `wires that crossed ten minutes: ${JSON.stringify([...before])} → ${JSON.stringify([...after])}`).toBeGreaterThan(0)
    const sheet = readFileSync(join(__dirname, 'traces.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    // r5 (the agent on r4: rule ORDER did not hold; the far rule out-ranked the hovered one). Now by construction: every rule
    // that sets a TRACE's opacity from its age applies only while the layer is neither hovered nor selected, and that is
    // exactly when no trace has a transition. The rendered cascade (computed styles, every state) is checked in a real
    // browser by rig/cascade-probe.mjs; jsdom does not cascade these sheets, so this guards the stylesheet's shape.
    const byAge = sheet.match(/[^{}]*\{[^}]*\}/g)!.filter(rule => { const sel = rule.slice(0, rule.indexOf('{')); return /\.home-map-trace\[data-activity=[^\]]*\]\s*$/.test(sel.trim()) && /opacity:/.test(rule) })
    expect(byAge.length, 'age rules on the trace group').toBe(2)
    for (const rule of byAge) expect(rule.slice(0, rule.indexOf('{')), 'an age rule is off while hovering or selecting').toContain(":not([data-trace-select='true'], [data-trace-hover='true']) .home-map-trace[data-activity=")
    // Every rule that gives a trace a transition is scoped to the layer being hovered or selected (or turns it off).
    const eased = sheet.match(/[^{}]*\{[^}]*transition:[^}]*\}/g)!.filter(rule => /home-map-trace\b/.test(rule.slice(0, rule.indexOf('{'))) && !/transition: none/.test(rule))
    expect(eased.length, 'the hover / selection easing is kept').toBe(1)
    for (const rule of eased) expect(rule.slice(0, rule.indexOf('{')).trim()).toBe(".home-map-traces:is([data-trace-select='true'], [data-trace-hover='true']) .home-map-trace")
    // And no other sheet the map loads eases a trace group.
    for (const file of ['../../index.css', 'packets.css', '../home-layout.css']) expect(readFileSync(join(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/\.home-map-trace\b[^{]*\{[^}]*transition:(?! none)/)
  })

  it('Wire corners reaches the map: the teaser\'s bend by default, the 5 px bend when Straight; the map says which', () => {
    const widest = (svg: Element) => Math.max(...[...svg.querySelectorAll('.home-map-trace[data-trace] .home-map-link')].flatMap(p => corners(p.getAttribute('d') ?? '').map(c => Math.hypot(c.corner.x - c.from.x, c.corner.y - c.from.y))))
    const rounded = mount(1)
    expect(rounded.getAttribute('data-wire-corners')).toBe('rounded')
    expect(widest(rounded), 'default (rounded): wider than the straight bend, never over 40').toBeGreaterThan(5.5)
    expect(widest(rounded)).toBeLessThanOrEqual(40 + 1e-6)
    cleanup()
    act(() => { useMapMotion.getState().setCorners('straight') })
    const straight = mount(1)
    expect(straight.getAttribute('data-wire-corners')).toBe('straight')
    expect(widest(straight), 'straight').toBeCloseTo(5, 1)
    act(() => { useMapMotion.getState().setCorners('rounded') })
    setTraceCornerPx(TRACE_CORNER_PX)
  })

  // r4 (founder: "a more intense yellow"): the halo that dulled the wire is Full only, and Rounded is the teaser's thin wire.
  const order = (svg: Element) => { const all = [...svg.querySelectorAll('*')]; return { packets: all.indexOf(svg.querySelector('.home-packets')!), wires: all.indexOf(svg.querySelector('.home-map-traces')!), firstCard: all.indexOf(svg.querySelector('[data-home-agent]')!), lastCard: all.indexOf([...svg.querySelectorAll('[data-home-agent]')].at(-1)!) } }
  it('routed wire styles: wires are drawn beneath the cards and the hand-off above them', () => {
    const routed = order(mount(1))
    expect(routed.wires, 'wires are under the cards').toBeLessThan(routed.firstCard)
    expect(routed.packets, 'the hand-off is drawn above the cards').toBeGreaterThan(routed.lastCard)
  })

  it('Wire style: Curved on the map: wires and the hand-off that rides them are drawn beneath the cards', () => {
    act(() => { useMapMotion.getState().setCorners('curved') })
    const svg = mount(1), curved = order(svg)
    expect(svg.getAttribute('data-wire-corners')).toBe('curved')
    expect(curved.packets, 'curved: a hand-off layer exists').toBeGreaterThan(-1)
    expect(curved.packets, 'curved: the hand-off is beneath the cards').toBeLessThan(curved.firstCard)
    for (const p of svg.querySelectorAll('.home-map-trace[data-trace] .home-map-link')) expect(corners(p.getAttribute('d') ?? ''), 'a curved wire has no routed corners').toHaveLength(0)
    act(() => { useMapMotion.getState().setCorners('rounded') })
    setTraceCurved(false); setTraceCornerPx(TRACE_CORNER_PX)
  })

  // r5 (the agent on r4): the stylesheet's 1.4 px lost to the message wires' INLINE rate width, so r4's thin wire was thin
  // only by luck of the rate. The width that is rendered is the inline one: checked here, on the mounted map.
  it('Rounded: a message wire\'s rendered (inline) width is the teaser\'s 1.4 px; Straight keeps the width by message rate', () => {
    const widths = (svg: Element) => [...svg.querySelectorAll<SVGPathElement>('.home-map-trace[data-trace] .home-relationship-traffic, .home-map-trace[data-trace] .home-relationship-base')].map(p => p.style.strokeWidth)
    const rounded = widths(mount(1))
    expect(rounded.length).toBeGreaterThan(1)
    expect([...new Set(rounded)], 'rounded (default)').toEqual([String(TEASER_WIRE_PX)])
    cleanup()
    act(() => { useMapMotion.getState().setCorners('straight') })
    const straight = widths(mount(1))
    expect(straight.every(w => w === String(TEASER_WIRE_PX)), `straight keeps rate widths: ${straight.join(' ')}`).toBe(false)
    act(() => { useMapMotion.getState().setCorners('rounded') })
    setTraceCornerPx(TRACE_CORNER_PX)
  })

  it('the default wire is crisp: the halo is drawn only under Map motion: Full, and Rounded is 1.4 px', () => {
    const traces = readFileSync(join(__dirname, 'traces.css'), 'utf8'), packets = readFileSync(join(__dirname, 'packets.css'), 'utf8')
    expect(traces).toContain("[data-map-motion]:not([data-map-motion='full']) .home-map-glows { display: none; }")
    expect(packets).toContain(".home-packets:not([data-motion='full']) .home-packet-glow { display: none; }")
    expect(traces).toContain(":is([data-wire-corners='rounded'], [data-wire-corners='curved']) .home-map-trace[data-activity='active'] .home-map-link { stroke-width: 1.4; }")
    expect(traces).toContain(":is([data-wire-corners='rounded'], [data-wire-corners='curved']) .home-packet-trace { stroke-width: 1.4; }")
  })
})
