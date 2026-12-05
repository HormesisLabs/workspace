/** 367 (release280, 8 Oct 05:43): Home went down with "Cannot destructure property 's' of 'pairs[pi]' as it is undefined"
 *  (build → routeOrthogonal → routeWire → computeTraces → routeTraces). routeOrthogonal packed each candidate as
 *  `round(cost) · 2^22 + index` in one float and decoded the index back with `%`. A non-finite cost made the key NaN
 *  (NaN % 2^22 = NaN, pairs[NaN]); a cost past 2^31 pushed the key past 2^53, where the low bits that held the index are
 *  rounded away (pairs[≥ pairs.length]). Either throws inside a render memo, and the top-level boundary takes the app down.
 *  This guard holds:
 *  1. routeOrthogonal never throws, whatever the geometry: non-finite endpoints are unrouted, extreme costs never decode
 *     to a candidate that was not packed, and an endpoint with no clear port is unrouted;
 *  2. every route it returns is finite and starts and ends on its own two cards;
 *  3. ordinary routes are exactly what they were (a pinned fingerprint over seeded layouts, recorded on release280);
 *  4. one bad wire never takes down routeTraces: the other wires are still drawn. */
import { beforeEach, describe, expect, it } from 'vitest'
import { routeOrthogonal, KEY_COST_MAX, type GPoint, type GRect, type RouteRequest } from '../home-layout-graph'
import { routeTraces, __resetTraceMemo, type TraceRequest } from './trace-routing'
import { __resetRouteCache } from '../home-traffic'

const box = (left: number, top: number, w: number, h: number): GRect => ({ left, top, right: left + w, bottom: top + h })
const req = (a: GRect, b: GRect): RouteRequest => ({ from: 'a', to: 'b', weight: 1, a, b })
const onEdge = (p: GPoint, r: GRect) => (p.x === r.left || p.x === r.right) && p.y >= r.top && p.y <= r.bottom || (p.y === r.top || p.y === r.bottom) && p.x >= r.left && p.x <= r.right
/** Routes it returns are finite and end on their own cards; anything else is unrouted. */
function routeSafely(a: GRect, b: GRect, obstacles: GRect[], clearance = 8) {
  let out: ReturnType<typeof routeOrthogonal> | undefined
  expect(() => { out = routeOrthogonal([req(a, b)], obstacles, clearance) }).not.toThrow()
  const { routes, unrouted } = out!
  expect(routes.length + unrouted.length).toBe(1)
  for (const r of routes) {
    expect(r.points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)), 'finite points').toBe(true)
    expect(onEdge(r.points[0], a) && onEdge(r.points[r.points.length - 1], b), 'ends on its own cards').toBe(true)
  }
  return out!
}
beforeEach(() => { __resetTraceMemo(); __resetRouteCache() })

describe('routeOrthogonal never decodes a candidate it did not pack', () => {
  const a = box(0, 0, 200, 80), b = box(600, 0, 200, 80)
  const nonFinite: Array<[string, GRect]> = [
    ['a NaN left', { left: NaN, top: 0, right: 200, bottom: 80 }],
    ['an Infinity right', { left: 0, top: 0, right: Infinity, bottom: 80 }],
    ['a -Infinity top', { left: 0, top: -Infinity, right: 200, bottom: 80 }],
    ['all NaN', { left: NaN, top: NaN, right: NaN, bottom: NaN }],
  ]
  for (const [name, r] of nonFinite) {
    it(`an endpoint with ${name} is unrouted`, () => {
      expect(routeSafely(r, b, [r, b]).unrouted).toEqual([{ from: 'a', to: 'b' }])
      expect(routeSafely(a, r, [a, r]).unrouted).toEqual([{ from: 'a', to: 'b' }])
    })
  }
  it('a NaN obstacle is ignored; the wire routes as it would without it', () => {
    const plain = routeSafely(a, b, [a, b]).routes
    expect(plain).toHaveLength(1)
    expect(routeSafely(a, b, [a, b, { left: NaN, top: NaN, right: NaN, bottom: NaN }]).routes).toEqual(plain)
  })
  it('a wall from -Infinity to +Infinity between the cards: every finite candidate is blocked; no infinite one is decoded', () => {
    const wall = { left: 380, top: -Infinity, right: 420, bottom: Infinity }
    expect(routeSafely(a, b, [a, b, wall]).routes).toEqual([])
  })
  // Cost · 2^22 passes 2^53 once a candidate is ≥ 2^31 px long: the index's low bits are rounded away.
  for (const gap of [3e9, 1e12, 1e15]) it(`cards ${gap.toExponential()} px apart`, () => {
    routeSafely(box(0, 0, 200, 80), box(0, gap, 200, 80), [])
    routeSafely(box(0, 0, 200, 80), box(gap, gap, 200, 80), [])
  })
  it('cards at ±1e9', () => {
    routeSafely(box(-1e9, -1e9, 200, 80), box(1e9, 1e9, 200, 80), [])
    routeSafely(box(-1e9, 0, 200, 80), box(1e9, 0, 200, 80), [box(-5e8, -1e9, 1e9, 2e9)])
  })
  // The probe that proved it (8 Oct, unpatched release280): 1 579 of 10 500 such layouts threw at gaps 2.2e9–1e13, and 0 of
  // 4 500 at gaps 1e6–1e9. Dense obstacles block the cheap candidates, so the far-down, rounded-away keys are decoded.
  it('dense layouts whose candidates cost past 2^31 px never decode a pair that does not exist', () => {
    let seed = 7
    const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 }
    for (const gap of [2e9, 2.2e9, 1e10, 2.2e12]) for (let n = 0; n < 300; n++) {
      const a = box(0, 0, 200, 80), b = box(rand() < .5 ? 0 : gap, gap, 200, 80), obstacles = [a, b]
      for (let i = 5 + Math.floor(rand() * 60); i > 0; i--) { const c = rand() < .5 ? a : b; obstacles.push(box(c.left - 500 + rand() * 1000, c.top - 500 + rand() * 1000, 20 + rand() * 300, 20 + rand() * 200)) }
      routeSafely(a, b, obstacles, rand() < .5 ? 8 : 30)
    }
  }, 120_000)
  it('the cost cap keeps every packed key a safe integer', () => {
    expect(KEY_COST_MAX).toBe(2 ** 31 - 1)
    expect(KEY_COST_MAX * 2 ** 22 + (2 ** 22 - 1)).toBe(Number.MAX_SAFE_INTEGER)
  })
  it('a project region drawn ±1.2e9 px tall between two cards (only the detours past 2^31 px are left)', () => {
    const l = box(-1400, 0, 200, 80), r = box(1600, 0, 200, 80), region = { left: -1159, top: -1.2e9, right: 1500, bottom: 1.2e9 }
    routeSafely(l, r, [l, r, region])
  })
  // r2 (the agent, review of r1): capping every cost at 2^31 − 1 tied the long detours and picked them by port index, so B's
  // far (right) port won and the wire grew 216 px. Candidates past the cap keep their true cost: the cheapest still wins.
  for (const h of [1.2e9, 2e9, 5e9, 1e12]) it(`a wall ±${h.toExponential()} px between two ordinary cards: the cheapest detour, into B's near port`, () => {
    const l = { left: -1400, top: 0, right: -1200, bottom: 80 }, r = { left: 1600, top: 0, right: 1800, bottom: 80 }, wall = { left: -1159, top: -h, right: 1500, bottom: h }
    const [route] = routeSafely(l, r, [l, r, wall]).routes
    expect(route.points[0]).toEqual({ x: -1200, y: 40 })
    expect(route.points[route.points.length - 1]).toEqual({ x: 1600, y: 40 })
  })
  it('empty port sets: a card boxed in on every side is unrouted (both ends, and both at once)', () => {
    const ring = (r: GRect) => [{ left: r.left - 6, top: r.top - 6, right: r.right + 6, bottom: r.top - 1 }, { left: r.left - 6, top: r.bottom + 1, right: r.right + 6, bottom: r.bottom + 6 }, { left: r.left - 6, top: r.top - 6, right: r.left - 1, bottom: r.bottom + 6 }, { left: r.right + 1, top: r.top - 6, right: r.right + 6, bottom: r.bottom + 6 }]
    expect(routeSafely(a, b, [a, b, ...ring(a)]).unrouted).toHaveLength(1)
    expect(routeSafely(a, b, [a, b, ...ring(b)]).unrouted).toHaveLength(1)
    expect(routeSafely(a, b, [a, b, ...ring(a), ...ring(b)]).unrouted).toHaveLength(1)
  })
})

describe('ordinary routes are unchanged', () => {
  // Seeded layouts: 3–9 cards in a 2400 × 1600 field (overlaps allowed), clearance 8 and the zoomed-out keep-out 30.
  const rng = (seed: number) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 }
  function fingerprint(): { hash: string; routed: number; unrouted: number } {
    const rand = rng(367)
    let h = 0x811c9dc5, routed = 0, unrouted = 0
    const mix = (s: string) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) } }
    for (let n = 0; n < 400; n++) {
      const count = 3 + Math.floor(rand() * 7), offset = n % 5 === 0 ? 900_000 : 0
      const cards = Array.from({ length: count }, () => box(offset + Math.round(rand() * 2400), Math.round(rand() * 1600), 120 + Math.round(rand() * 160), 60 + Math.round(rand() * 80)))
      const out = routeOrthogonal(cards.slice(1).map((c, i) => ({ from: '0', to: String(i + 1), weight: 1, a: cards[0], b: c })), cards, n % 2 ? 8 : 30)
      routed += out.routes.length; unrouted += out.unrouted.length
      mix(JSON.stringify(out))
    }
    return { hash: (h >>> 0).toString(16), routed, unrouted }
  }
  it('400 seeded layouts route exactly as release280 did', () => {
    expect(fingerprint()).toEqual(PINNED)
  }, 120_000)
})

describe('one bad wire never takes down routeTraces', () => {
  it('a wire with a non-finite card is dropped; the others are drawn', () => {
    const cards = [box(0, 0, 200, 80), box(600, 0, 200, 80), box(0, 300, 200, 80)]
    const bad = { left: NaN, top: 0, right: 200, bottom: 80 }
    const requests: TraceRequest[] = [
      { key: 'good:1', from: cards[0], to: cards[1], obstacles: cards },
      { key: 'bad', from: bad, to: cards[1], obstacles: [...cards, bad] },
      { key: 'bad:inf', from: cards[2], to: { left: 600, top: 300, right: Infinity, bottom: 380 }, obstacles: cards },
      { key: 'good:2', from: cards[0], to: cards[2], obstacles: cards },
    ]
    let traces: Map<string, unknown> | undefined
    expect(() => { traces = routeTraces(requests, 1) }).not.toThrow()
    expect(traces!.has('good:1') && traces!.has('good:2')).toBe(true)
  })
})

/** Recorded on release280 (unpatched hw-280-release, 8 Oct): red-base.txt in tmp/next191/367-wire-router-crash. */
const PINNED = { hash: '21bad3ac', routed: 2038, unrouted: 3 }
