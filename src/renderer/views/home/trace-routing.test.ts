/** HW#110 PCB traces on a synthetic 100-link board: zero overlap, zero under a card, distinct ports, orthogonal only,
 *  every crossing bridged on the lower-priority trace, pitch ≥ 6 screen px where the gutter allows, deterministic,
 *  incremental (a moved card re-routes only the traces its window touches) and ≤ 16 ms per change. */
import { beforeEach, describe, expect, it } from 'vitest'
import { perfIt } from '../perf-test'
import { __resetRouteCache } from '../home-traffic'
import { overlappingSegments, PORT_INSET, segmentHitsRect } from '../home-layout-graph'
import { __resetTraceMemo, auditTraces, polylineOf, routeTraces, TRACE_ACTIVE, TRACE_HISTORICAL, TRACE_IDLE, TRACE_KEEP_PX, TRACE_PITCH_PX, TRACE_PORT_OVERHANG_PX, traceKeepExtra, tracePath, type Trace, type TraceRequest } from './trace-routing'
import { LIVE_0925B } from './trace-live0925b.data'

type Rect = { left: number; top: number; right: number; bottom: number }
/** 207 (L1): segments that run within `px` SCREEN px of a card that is not one of their own two ends — along its edge,
 *  through the port mark that sits just inside it, or inside it. The ends are the request's own rects (their stubs). */
function hugs(traces: Map<string, Trace>, requests: TraceRequest[], zoom: number, px: number): string[] {
  const g = px / zoom, same = (a: Rect, b: Rect) => a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom
  return requests.flatMap(r => {
    const t = traces.get(r.key); if (!t) return []
    return r.obstacles.filter(o => !same(o, r.from) && !same(o, r.to)).flatMap(o => t.points.slice(1).some((q, i) => segmentHitsRect(t.points[i], q, { left: o.left - g, top: o.top - g, right: o.right + g, bottom: o.bottom + g }))
      ? [`${r.key} runs within ${px} px of card ${o.left},${o.top},${o.right},${o.bottom}`] : [])
  })
}
/** 207 r2: the painted apex of every hop (bridge arc) in a trace's `d` — the part of the stroke furthest off its line. */
function hopApexes(d: string): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = []
  for (const m of d.matchAll(/L(-?[\d.]+),(-?[\d.]+) A([\d.]+),[\d.]+ 0 0 ([01]) (-?[\d.]+),(-?[\d.]+)/g)) {
    const [x1, y1, r, sweep, x2, y2] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number), len = Math.hypot(x2 - x1, y2 - y1) || 1
    const ux = (x2 - x1) / len, uy = (y2 - y1) / len, [nx, ny] = sweep === 1 ? [uy, -ux] : [-uy, ux]
    out.push({ x: (x1 + x2) / 2 + r * nx, y: (y1 + y2) / 2 + r * ny })
  }
  return out
}
function live0925b(): TraceRequest[] {
  const rect = ([left, top, right, bottom]: [number, number, number, number]): Rect => ({ left, top, right, bottom })
  const rects = LIVE_0925B.rects.map(rect), obstacles = rects.slice(0, LIVE_0925B.obstacleCount)
  return LIVE_0925B.requests.map(([a, b, priority], i) => ({ key: `r${i}`, from: rects[a], to: rects[b], obstacles, priority }))
}
/** 10 × 10 cards (224 × 88) on a 300 × 160 grid: 76 / 72 px gutters. Seeded LCG picks `links` distinct pairs. */
function board(seed = 7, links = 100) {
  const cards: Rect[] = []
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) cards.push({ left: c * 300, top: r * 160, right: c * 300 + 224, bottom: r * 160 + 88 })
  let s = seed; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const pairs = new Set<string>(); const requests: TraceRequest[] = []
  while (requests.length < links) {
    const a = Math.floor(rnd() * cards.length), b = Math.floor(rnd() * cards.length)
    if (a === b || pairs.has(`${a}-${b}`) || pairs.has(`${b}-${a}`)) continue
    pairs.add(`${a}-${b}`)
    requests.push({ key: `l${requests.length}`, from: cards[a], to: cards[b], obstacles: cards, priority: [TRACE_HISTORICAL, TRACE_IDLE, TRACE_ACTIVE][requests.length % 3] })
  }
  return { cards, requests }
}
const fresh = () => { __resetRouteCache(); __resetTraceMemo() }
beforeEach(fresh)

describe('HW#110 traces on the 100-link board', () => {
  for (const zoom of [1, 0.5, 0.25]) it(`z${zoom}: orthogonal, own lane, own port, never under a card, every crossing bridged`, () => {
    const { cards, requests } = board()
    const traces = [...routeTraces(requests, zoom).values()]
    expect(traces).toHaveLength(100)
    const audit = auditTraces(traces, cards)
    expect(audit.diagonal).toBe(0)
    expect(audit.overlaps).toBe(0)
    expect(overlappingSegments(traces)).toEqual([])
    expect(audit.underCards).toBe(0)
    expect(audit.sharedPorts).toBe(0)
    expect(audit.unbridged).toBe(0)
    expect(audit.crossings).toBeGreaterThan(0)
    // Every port sits on an edge of its card, inset from the corners.
    for (const t of traces) {
      const r = requests.find(q => q.key === t.key)!
      for (const [p, rect] of [[t.points[0], r.from], [t.points[t.points.length - 1], r.to]] as const) {
        const onV = (Math.abs(p.x - rect.left) < 1e-6 || Math.abs(p.x - rect.right) < 1e-6) && p.y >= rect.top + PORT_INSET - 1e-6 && p.y <= rect.bottom - PORT_INSET + 1e-6
        const onH = (Math.abs(p.y - rect.top) < 1e-6 || Math.abs(p.y - rect.bottom) < 1e-6) && p.x >= rect.left + PORT_INSET - 1e-6 && p.x <= rect.right - PORT_INSET + 1e-6
        expect(onV || onH, `${t.key} port ${p.x},${p.y} on its card edge`).toBe(true)
      }
    }
    // 100 links through 72–76 px gutters: up to 24 traces share one gutter, so the pitch there is what the gutter
    // allows (≈ 3 px) — distinct still. The sparse board below holds the full 6 screen px. 207 (RULING-r2): below z 1 the
    // keep-out from the cards comes first, so a crowded gutter's lanes may close to half a screen px (a twelfth of the
    // pitch) before the bundle gives the keep-out up; at z ≥ 1 there is no keep-out and the floor is unchanged.
    expect(audit.minPitch).not.toBeNull()
    expect(audit.minPitch!).toBeGreaterThanOrEqual(zoom >= 1 ? 2.5 : Math.min(2.5, TRACE_PITCH_PX / zoom / 12) - 1e-6)
  })

  // 207 (founder 50.png → Kip's lapt-0925b repro): at the founder's saved zoom (.22) the dashed PM → Nils J. link ran
  // down Tom R.'s right edge, 3 WORLD px off it (0.66 screen px) — through his port mark. The keep-out was world-constant.
  it('lapt-0925b at the founder zoom: the PM → Nils J. detour keeps 4 px (+ the port mark) clear of Tom R.', () => {
    const requests = live0925b(), z = LIVE_0925B.zoom
    const traces = routeTraces(requests, z)
    expect(traces.size).toBe(requests.length)
    // 4 px from the card grown by its port mark (≤ 1 px past the edge): 5 px from the card box. A literal, so the check
    // cannot pass vacuously on a router that doesn't export the constants.
    expect(hugs(traces, [requests[LIVE_0925B.HUG]], z, 4.99)).toEqual([])
    // …and so does the painted stroke where it hops a crossing wire (r1/r2's 1.1 px was a hop bowing toward Tom R.).
    const hug = requests[LIVE_0925B.HUG], g = 4.99 / z, apexes = hopApexes(traces.get(hug.key)!.d)
    expect(apexes.length).toBeGreaterThan(0)
    const unrelated = hug.obstacles.filter(o => o !== hug.from && o !== hug.to)
    expect(apexes.filter(p => unrelated.some(o => p.x > o.left - g && p.x < o.right + g && p.y > o.top - g && p.y < o.bottom + g))).toEqual([])
  })
  // 207 r3 (VERDICT-219-links-r2): at z .12 the the agent → the agent leg ran 0.36 px down the Backend stack's edge with open map
  // beside it — its straight leg also reaches its own card, so only a new route keeps it off; at z .45 the agent → the agent sat
  // 3.51 px off the agent in a 9.6 px corridor — too narrow for the keep-out, so it takes the middle.
  it('lapt-0925b at z .12: the Uma C. → Zoe E. wire keeps 4 px (+ the port mark) off the Backend stack', () => {
    const requests = live0925b(), traces = routeTraces(requests, 0.12)
    expect(hugs(traces, [requests[LIVE_0925B.STACK]], 0.12, 4.99)).toEqual([])
  })
  it('lapt-0925b at z .45: the Yara H. → Uma C. wire takes the middle of its 9.6 px corridor (≥ 4.5 px each side)', () => {
    const requests = live0925b(), traces = routeTraces(requests, 0.45)
    expect(hugs(traces, [requests[LIVE_0925B.CORRIDOR]], 0.45, 4.5)).toEqual([])
  })
  // RULING-r2: close passes only where the gutter has no room — and never inside a card, at the founder's zoom or further
  // out (z .12: a detour that left its routing window once ran through a column of cards it never saw).
  for (const z of [0.12, LIVE_0925B.zoom]) it(`lapt-0925b at z ${z.toFixed(2)}: no wire runs inside a card it does not connect to`, () => {
    const requests = live0925b(), traces = routeTraces(requests, z)
    expect(traces.size).toBe(requests.length)
    expect(hugs(traces, requests, z, -0.01)).toEqual([])
    expect(auditTraces([...traces.values()], requests[0].obstacles).underCards).toBe(0)
  })
  it('at z ≥ 1 there is no keep-out: the routing is release219\'s (clearance 8, one lane band)', () => {
    expect([TRACE_KEEP_PX, TRACE_PORT_OVERHANG_PX]).toEqual([4, 1])
    for (const z of [1, 1.3, 2]) expect(traceKeepExtra(z)).toBe(0)
    expect(traceKeepExtra(0.99)).toBeGreaterThan(0)
  })

  // A 76 px gutter holds 12 lanes at z1 and 6 at z0.5 before the pitch must give. 207: at z .5 the keep-out takes 10 world
  // px ((4 + 1) / .5) off each side of the gutter, so its 6 lanes close from 6 to 5 screen px.
  for (const [zoom, links] of [[1, 24], [0.5, 16]] as const) it(`z${zoom}: ${links} links keep the full ${TRACE_PITCH_PX} screen px pitch (less the keep-out below z 1)`, () => {
    const { cards, requests } = board(11, links)
    const audit = auditTraces([...routeTraces(requests, zoom).values()], cards)
    expect(audit.overlaps + audit.underCards + audit.sharedPorts + audit.unbridged).toBe(0)
    expect(audit.minPitch).not.toBeNull()
    expect(audit.minPitch!).toBeGreaterThanOrEqual((zoom >= 1 ? TRACE_PITCH_PX : TRACE_PITCH_PX - 1) / zoom - 1e-6)
    // 207: where the gutters have room, a detour keeps a screen-constant gap from every card it does not connect to.
    expect(hugs(routeTraces(requests, zoom), requests, zoom, 3)).toEqual([])
  })

  it('the painted d (rounded corners, bridge arcs) reads back as the straight polyline', () => {
    const { requests } = board()
    for (const t of routeTraces(requests, 1).values()) {
      const back = polylineOf(t.d)
      expect(back.length).toBe(polylineOf(t.points.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' ')).length)
      back.forEach((p, i) => { const q = polylineOf(t.points.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' '))[i]; expect(Math.abs(p.x - q.x) + Math.abs(p.y - q.y)).toBeLessThan(0.02) })
      if (t.bridges.length) expect(t.d).toContain(' A')
      if (t.points.length > 2) expect(t.d).toContain(' Q')
    }
  })

  it('tracePath: corners keep half of each leg; a bridge too close to a corner is dropped', () => {
    const d = tracePath([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 100 }], () => [], 5, 4)
    expect(d).toBe('M0,0 L2,0 Q4,0 4,2 L4,100')
    const hop = tracePath([{ x: 0, y: 0 }, { x: 100, y: 0 }], k => (k === 0 ? [{ x: 50, y: 0 }, { x: 99.5, y: 0 }] : []), 5, 4)
    expect(hop).toBe('M0,0 L46,0 A4,4 0 0 1 54,0 L100,0')
  })

  it('is deterministic: the same board routes byte-equal, cold or cached', () => {
    const { requests } = board()
    const a = [...routeTraces(requests, 1).values()].map(t => t.d)
    fresh()
    const b = [...routeTraces(requests, 1).values()].map(t => t.d)
    expect(b).toEqual(a)
    expect(routeTraces(requests, 1)).toBe(routeTraces(requests, 1)) // same layout version → the memoised map
  })

  it('moving one card re-routes only the traces its window touches', () => {
    const { cards, requests } = board()
    const before = routeTraces(requests, 1)
    const moved = 44, dx = 30, dy = 20
    const cards2 = cards.map((c, i) => i === moved ? { left: c.left + dx, top: c.top + dy, right: c.right + dx, bottom: c.bottom + dy } : c)
    const requests2 = requests.map(r => ({ ...r, from: cards2[cards.indexOf(r.from)], to: cards2[cards.indexOf(r.to)], obstacles: cards2 }))
    const after = routeTraces(requests2, 1)
    const box = { left: Math.min(cards[moved].left, cards2[moved].left) - 480, top: Math.min(cards[moved].top, cards2[moved].top) - 480, right: Math.max(cards[moved].right, cards2[moved].right) + 480, bottom: Math.max(cards[moved].bottom, cards2[moved].bottom) + 480 }
    const inWindow = (t: { points: { x: number; y: number }[] }) => t.points.slice(1).some((q, i) => { const p = t.points[i]; return Math.max(p.x, q.x) >= box.left && Math.min(p.x, q.x) <= box.right && Math.max(p.y, q.y) >= box.top && Math.min(p.y, q.y) <= box.bottom })
    // Geometry, not paint: a bridge appears on any trace a re-routed wire now crosses, and that is not a re-route.
    const changed = [...after.values()].filter(t => JSON.stringify(t.points) !== JSON.stringify(before.get(t.key)!.points))
    expect(changed.length).toBeGreaterThan(0)

    // Each changed trace runs through the moved card's window, or shares a corridor (transitively) with one that does:
    // a re-routed wire re-spreads the bundles it joins or leaves, nothing else moves.
    const near = (a: { points: { x: number; y: number }[] }, b: { points: { x: number; y: number }[] }) => {
      const segs = (t: typeof a) => t.points.slice(1).map((q, i) => ({ p: t.points[i], q }))
      return segs(a).some(s => segs(b).some(u => { const sh = s.p.y === s.q.y, uh = u.p.y === u.q.y; if (sh !== uh) return false; const c = sh ? Math.abs(s.p.y - u.p.y) : Math.abs(s.p.x - u.p.x); const lo = Math.max(Math.min(sh ? s.p.x : s.p.y, sh ? s.q.x : s.q.y), Math.min(uh ? u.p.x : u.p.y, uh ? u.q.x : u.q.y)), hi = Math.min(Math.max(sh ? s.p.x : s.p.y, sh ? s.q.x : s.q.y), Math.max(uh ? u.p.x : u.p.y, uh ? u.q.x : u.q.y)); return hi > lo && c < 3 * TRACE_PITCH_PX }))
    }
    const explained = new Set(changed.filter(t => inWindow(t) || inWindow(before.get(t.key)!)).map(t => t.key))
    for (let grew = true; grew;) { grew = false; for (const t of changed) { if (explained.has(t.key)) continue; if (changed.some(u => explained.has(u.key) && (near(t, u) || near(before.get(t.key)!, before.get(u.key)!)))) { explained.add(t.key); grew = true } } }
    expect(changed.filter(t => !explained.has(t.key)).map(t => t.key)).toEqual([])
  })

  // Wall-clock: excluded from the default run (see `../perf-test.ts`). `npm run test:perf` to measure it.
  perfIt('≤ 16 ms per change on 100 links (median of 5 moves, warm)', () => {
    const { cards, requests } = board()
    routeTraces(requests, 1)
    const times: number[] = []
    for (let i = 0; i < 5; i++) {
      const moved = 11 + i * 17, dx = 10 + i
      const cards2 = cards.map((c, j) => j === moved ? { left: c.left + dx, top: c.top, right: c.right + dx, bottom: c.bottom } : c)
      const requests2 = requests.map(r => ({ ...r, from: cards2[cards.indexOf(r.from)], to: cards2[cards.indexOf(r.to)], obstacles: cards2 }))
      const t0 = performance.now(); routeTraces(requests2, 1); times.push(performance.now() - t0)
    }
    times.sort((a, b) => a - b)
    expect(times[2]).toBeLessThanOrEqual(16)
    const t0 = performance.now(); routeTraces(requests, 1); expect(performance.now() - t0).toBeLessThan(2) // memo hit
  })
})
