/** 367: one wire whose routing throws (for any reason, not only the packed-key decode release280 hit) is skipped and
 *  logged once; every other wire on the map is still drawn, and routeTraces never throws into the Home render memo.
 *  r2 (the agent): that holds for the zoomed-out keep-out reroute too (`keepRoute`, below z 1), on the real founder layout. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GRect } from '../home-layout-graph'
import { LIVE_0925B } from './trace-live0925b.data'

const POISON = 4242 // a card whose left edge is here makes the router throw
const fault = vi.hoisted(() => ({ keepOut: false, hits: 0 }))
vi.mock('../home-layout-graph', async importOriginal => {
  const real = await importOriginal<typeof import('../home-layout-graph')>()
  return {
    ...real,
    routeOrthogonal: (...args: Parameters<typeof real.routeOrthogonal>) => {
      const poisoned = args[0].some(q => q.a.left === POISON || q.b.left === POISON)
      if (poisoned || (fault.keepOut && (new Error().stack ?? '').includes('keepRoute'))) { fault.hits++; throw new TypeError("Cannot destructure property 's' of 'pairs[pi]' as it is undefined.") }
      return real.routeOrthogonal(...args)
    },
  }
})
const { routeTraces, __resetTraceMemo, __traceCacheSizes } = await import('./trace-routing')

const box = (left: number, top: number, w: number, h: number): GRect => ({ left, top, right: left + w, bottom: top + h })
let warn: ReturnType<typeof vi.spyOn>
beforeEach(() => { __resetTraceMemo(); fault.keepOut = false; fault.hits = 0; warn = vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { warn.mockRestore(); __resetTraceMemo() })
const warnedKeys = () => warn.mock.calls.map(call => String(call[0])).filter(m => m.includes('routing threw')).map(m => m.split(' ')[2])

describe('one wire that throws in routing', () => {
  const a = box(0, 0, 200, 80), b = box(600, 0, 200, 80), c = box(0, 300, 200, 80), poison = box(POISON, 0, 200, 80)
  const cards = [a, b, c, poison]
  const requests = [
    { key: 'good:ab', from: a, to: b, obstacles: cards },
    { key: 'bad', from: a, to: poison, obstacles: cards },
    { key: 'good:ac', from: a, to: c, obstacles: cards },
  ]
  it('is skipped; the other wires are drawn and routeTraces does not throw', () => {
    let traces: Map<string, unknown> | undefined
    expect(() => { traces = routeTraces(requests, 1) }).not.toThrow()
    expect([...traces!.keys()].filter(k => k.startsWith('good')).sort()).toEqual(['good:ab', 'good:ac'])
    // The skipped wire goes on to the deferred card search like any unrouted wire (its own indicator), never a throw.
  })
  it('is logged once, not on every frame', () => {
    for (let zoom = 1; zoom < 1.5; zoom += 0.1) routeTraces(requests, zoom)
    expect(warnedKeys()).toEqual(['bad'])
    expect(__traceCacheSizes().wireFailed).toBe(1)
  })
})

describe('the zoomed-out keep-out reroute throws (the real founder layout, lapt-0925b, at z 0.12)', () => {
  const rects = LIVE_0925B.rects.map(([left, top, right, bottom]) => ({ left, top, right, bottom }))
  const requests = LIVE_0925B.requests.map(([from, to, priority], i) => ({ key: String(i), from: rects[from], to: rects[to], priority, obstacles: rects }))
  it('Home keeps every wire it drew without the fault; each failing wire is logged once', () => {
    const healthy = new Set(routeTraces(requests, 0.12).keys())
    __resetTraceMemo()
    fault.keepOut = true
    let traces: Map<string, unknown> | undefined
    for (const zoom of [0.12, 0.13, 0.14]) expect(() => { traces = routeTraces(requests, zoom) }).not.toThrow()
    expect(fault.hits, 'the reroute ran and threw').toBeGreaterThan(0)
    expect(new Set(routeTraces(requests, 0.12).keys())).toEqual(healthy)
    expect(traces!.size).toBeGreaterThan(0)
    const keys = warnedKeys()
    expect(keys.length).toBeGreaterThan(0)
    expect(new Set(keys).size, 'once per wire').toBe(keys.length)
  })
})
