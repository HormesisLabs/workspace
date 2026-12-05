import { describe, it, expect, beforeEach } from 'vitest'
import { perfIt } from './perf-test'
import { routeOutside, crosses, __resetRouteCache, type Rect } from './home-traffic'

// The Home map routes every link on every render, and it renders on every 2 s
// poll while agents work. Routing is pure in its geometry, so equal geometry
// must be free the second time, and any change must route again.

const box = (x: number, y: number, w = 100, h = 100): Rect => ({ left: x, top: y, right: x + w, bottom: y + h })
const grid = (n: number): Rect[] => Array.from({ length: n }, (_, i) => box((i % 12) * 240, Math.floor(i / 12) * 160))

beforeEach(() => __resetRouteCache())

describe('routeOutside memo', () => {
  it('returns the same route object for equal geometry in a fresh obstacle array, and a new route once any rect moves', () => {
    const obstacles = grid(40)
    const from = obstacles[0], to = obstacles[15]
    const first = routeOutside(from, to, obstacles)!
    expect(first).toBeDefined()
    first.points.slice(1).forEach((b, i) => expect(obstacles.some((r) => crosses(first.points[i], b, r))).toBe(false))
    // A re-render builds a new obstacle array with the same numbers.
    const again = routeOutside({ ...from }, { ...to }, obstacles.map((r) => ({ ...r })))
    expect(again).toBe(first)
    // One obstacle nudged: different geometry, routed again (and equal, since the nudge is far from the route).
    const moved = obstacles.map((r, i) => (i === 39 ? box(r.left + 1, r.top) : r))
    const rerouted = routeOutside(from, to, moved)!
    expect(rerouted).not.toBe(first)
    expect(rerouted.d).toBe(first.d)
    // An endpoint moved: a different key too.
    expect(routeOutside(box(3, 3), to, obstacles)).not.toBe(first)
  })

  it('remembers "no safe route" as well', () => {
    // Both ends sit inside one big container box: every first segment crosses it.
    const from = box(0, 0), to = box(400, 0), container = box(-1000, -1000, 3000, 3000)
    const obstacles = [from, to, container]
    expect(routeOutside(from, to, obstacles)).toBeUndefined()
    expect(routeOutside(from, to, [...obstacles])).toBeUndefined()
  })

  // Wall-clock: excluded from the default run (see `./perf-test.ts`). `npm run test:perf` to measure it.
  perfIt('is much cheaper on a repeat render of a large map', () => {
    const obstacles = grid(200)
    const links = Array.from({ length: 16 }, (_, i) => [obstacles[i * 3], obstacles[199 - i * 5]] as const)
    const t0 = performance.now()
    for (const [a, b] of links) routeOutside(a, b, obstacles)
    const cold = performance.now() - t0
    const t1 = performance.now()
    for (let render = 0; render < 10; render++) {
      const copy = obstacles.map((r) => ({ ...r }))
      for (const [a, b] of links) routeOutside(a, b, copy)
    }
    const warm = (performance.now() - t1) / 10
    expect(warm).toBeLessThan(cold / 4)
  })
})
