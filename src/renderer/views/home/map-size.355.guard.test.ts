/** 355 (founder, 7 Oct, release268 after ~22 h): Home crashed with "RangeError: Map maximum size exceeded".
 *  The founder's log shows the drawn project positions ratcheting ×1.6 per agent arrival/departure up to y ≈ 1e9, and the
 *  renderer's long tasks growing 6.6 s → 300 s before the crash: routing indexed every 320 px cell a project region covered
 *  (`Grid`, home-layout-graph.ts), one Map per call, until one passed 2^24 entries.
 *  This guard holds three things whatever the geometry and however long the session:
 *  1. routing over extreme rects and points (non-finite, ±1e9, ±1e20, a 1.4e6 px square) finishes fast and never throws;
 *  2. a project drawn past the world bound is journaled as a runaway, once per project;
 *  3. every long-lived Home routing / memo cache is driven past its own cap over simulated hours and stays at it (each one
 *     saturates, so its eviction really runs, and none exceeds its bound). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routeOrthogonal, CARD_ROUTE_SEARCH_MAX_EXPANSIONS, type GRect } from '../home-layout-graph'
import { routeTraces, __resetTraceMemo, __traceCacheSizes, TRACE_CACHE_BOUNDS, type TraceRequest } from './trace-routing'
import { routeOutside, __resetRouteCache, __routeCacheSize, ROUTE_CACHE_MAX } from '../home-traffic'
import { headerLayoutKey, __headerKeysSize, HEADER_KEYS_MAX, HOME_LAYOUT_LIMIT } from '../home-layout'
import { journal, observeDrawnMoves, setLayoutJournalSink, __resetRunawayFlags } from './project-position'
import { isAssignment, __assignmentMemoSize, ASSIGNMENT_MEMO_MAX } from './wait-closes'
import { cleanWorkText, cleanWorkTextCacheSize } from '../home-work-model'

const MAP_LIMIT = 2 ** 24 - 1 // V8's Map/Set entry limit (16 777 215)
const CLEAN_CACHE_MAX = 4000 // home-work-model.ts
const box = (left: number, top: number, w: number, h: number): GRect => ({ left, top, right: left + w, bottom: top + h })
beforeEach(() => { __resetTraceMemo(); __resetRouteCache(); __resetRunawayFlags() })
afterEach(() => { __resetTraceMemo(); __resetRouteCache(); vi.useRealTimers() })

describe('routing survives runaway geometry (the release268 crash)', () => {
  const a = box(0, 0, 200, 80), b = box(600, 0, 200, 80)
  const extreme: Array<[string, GRect]> = [
    ['an edge at +Infinity', { left: 300, top: -50, right: Infinity, bottom: 150 }],
    ['a strip 6e9 px wide', { left: -3e9, top: -50, right: 3e9, bottom: 150 }],
    ['a 1.4e6 px square', box(-7e5, -7e5, 1.4e6, 1.4e6)],
    ['a project region drawn at y ≈ 1e9 (the founder\'s Orbit)', { left: -1159, top: -100, right: 1500, bottom: 1_046_674_212 }],
    // r2 (the agent): indices past 2^53 give a span of 1 while `x++` never advances.
    ['a card at x = 1e20', box(1e20, 0, 200, 80)],
    ['a card at x = -1e20', box(-1e20, 0, 200, 80)],
  ]
  for (const [name, r] of extreme) it(`routeOrthogonal: ${name}`, () => {
    const t = performance.now()
    expect(() => routeOrthogonal([{ from: 'a', to: 'b', weight: 1, a, b }], [a, b, r], 8)).not.toThrow()
    expect(performance.now() - t, 'one call, not a whole-region cell scan').toBeLessThan(2000)
  }, 180_000) // long enough that the unbounded index fails on its RangeError, not on the timeout
  for (const x of [1e20, -1e20]) it(`routeOrthogonal: a wire whose endpoints sit at x = ${x} (the query path)`, () => {
    const far = box(x, 0, 200, 80), farB = box(x, 400, 200, 80)
    const t = performance.now()
    expect(() => routeOrthogonal([{ from: 'a', to: 'b', weight: 1, a: far, b: farB }], [far, farB, a], 8)).not.toThrow()
    expect(performance.now() - t).toBeLessThan(2000)
  })
  it('routeTraces (the render path): traffic between project regions the drift pushed to y ≈ 1e9', () => {
    // The founder's shape: six project regions stacked in a column, every one below the first pushed far down.
    const regions = [0, 1, 2, 3, 4, 5].map(i => box(-2388 + (i % 2) * 1300, i === 0 ? 0 : 1e8 * i, 1200, i === 0 ? 3000 : 1e9))
    const requests: TraceRequest[] = regions.slice(1).map((r, i) => ({ key: `traffic:${i}`, from: regions[0], to: r, obstacles: regions }))
    const t = performance.now()
    expect(() => routeTraces(requests, 0.12)).not.toThrow()
    expect(performance.now() - t).toBeLessThan(4000)
  }, 600_000)
  it('the fallback search\'s state is bounded below the Map limit (≤ 4 entries per expansion)', () => {
    expect(4 * CARD_ROUTE_SEARCH_MAX_EXPANSIONS + 1000).toBeLessThan(MAP_LIMIT)
  })
})

describe('a project drawn beyond the world bound is journaled as a runaway, once per project', () => {
  const key = headerLayoutKey('project', 'orbit'), other = headerLayoutKey('project', 'audiopolis'), layout = { positions: {} }
  const step = (k: string, from: number, to: number) => observeDrawnMoves(new Map([[k, { x: -1159, y: from }]]), new Map([[k, { x: -1159, y: to }]]), layout, 'model: +1 agent')
  it('the release268 step (Orbit 648 168 402 → 1 046 674 212) says runaway; an ordinary move does not', () => {
    const lines: string[] = [], prev = setLayoutJournalSink(line => lines.push(line))
    try {
      const far = step(key, 648_168_402.5, 1_046_674_212.5), near = step(other, 3098.5, 2156.5)
      expect(far.map(m => m.runaway)).toEqual([true])
      expect(near.map(m => m.runaway)).toEqual([undefined])
      journal([...far, ...near], undefined, 'drawn')
      expect(lines.map(l => l.includes('"runaway":true'))).toEqual([true, false])
      expect(HOME_LAYOUT_LIMIT).toBe(1_000_000)
    } finally { setLayoutJournalSink(prev) }
  })
  it('a ratchet 900 000 → 1 100 000 → 1 500 000 → 2 000 000 flags its first step past the bound only; another project flags on its own', () => {
    const flags = [[900_000, 1_100_000], [1_100_000, 1_500_000], [1_500_000, 2_000_000]].map(([f, t]) => step(key, f, t)[0].runaway)
    expect(flags).toEqual([true, undefined, undefined])
    expect(step(other, 900_000, 1_200_000)[0].runaway).toBe(true)
    expect(step(other, 1_200_000, 1_300_000)[0].runaway).toBeUndefined()
  })
})

describe('long-lived Home caches stay bounded over simulated hours', () => {
  const HOURS = 4, POLL_MS = 2000, POLLS = HOURS * 3600_000 / POLL_MS // 7 200 polls
  it(`${HOURS} simulated hours: every cache passes its own cap (eviction runs) and never exceeds it`, () => {
    const max = { memo: 0, wireRoutes: 0, keepFailed: 0, keepWanted: 0, routes: 0, headers: 0, assignments: 0, clean: 0 }
    for (let p = 0; p < POLLS; p++) {
      // Cards that move every poll, a camera that zooms, churning wires (fresh keys), new groups, new hand-offs, new names.
      const zoom = 0.1 + ((p * 7919) % 1000) / 800
      const cards = Array.from({ length: 6 }, (_, i) => box(((p + i) * 37) % 2400, i * 140 + (p % 13), 220, 90))
      routeTraces(cards.slice(1).map((c, i) => ({ key: `link:${p}:${i}`, from: cards[0], to: c, obstacles: cards })), zoom, `scope-${p % 3}`)
      routeOutside(cards[1], cards[2 + (p % 3)], cards)
      for (let g = 0; g < 8; g++) { headerLayoutKey('group', `project-${p}::group-${g}`); max.headers = Math.max(max.headers, __headerKeysSize()) }
      isAssignment(p % 2 ? 'review' : 'delegation', `Lane ${p}: review tmp/next191/${p}/DELIVERY.md`)
      cleanWorkText(`Agent ${p} · step ${p * 3}`, 65)
      const t = __traceCacheSizes()
      max.memo = Math.max(max.memo, t.memo); max.wireRoutes = Math.max(max.wireRoutes, t.wireRoutes)
      max.keepFailed = Math.max(max.keepFailed, t.keepFailed); max.keepWanted = Math.max(max.keepWanted, t.keepWanted)
      max.routes = Math.max(max.routes, __routeCacheSize())
      max.assignments = Math.max(max.assignments, __assignmentMemoSize()); max.clean = Math.max(max.clean, cleanWorkTextCacheSize())
    }
    // Saturated (the workload passed every cap, so eviction ran) and bounded (never above it): each against its own cap.
    expect(max.memo, 'trace memo').toBe(TRACE_CACHE_BOUNDS.memo)
    expect(max.wireRoutes, 'wire routes').toBe(TRACE_CACHE_BOUNDS.wireRoutes)
    expect(max.routes, 'home-traffic route cache').toBe(ROUTE_CACHE_MAX)
    expect(max.headers, 'headerLayoutKey cache').toBe(HEADER_KEYS_MAX)
    expect(max.assignments, 'isAssignment memo').toBe(ASSIGNMENT_MEMO_MAX)
    expect(max.clean, 'cleanWorkText cache').toBe(CLEAN_CACHE_MAX)
    expect(max.keepFailed, 'keep-out failures').toBeLessThanOrEqual(TRACE_CACHE_BOUNDS.keepFailed)
    expect(max.keepWanted, 'keep-out wanted').toBeLessThanOrEqual(TRACE_CACHE_BOUNDS.keepWanted)
  }, 300_000)
  it('enclosed wires through the fallback timer: the enclosure log and the fallback jobs saturate at their caps', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // 345's truly enclosed target (a closed ring around `to`), one fresh wire key per poll.
      const from = box(0, 0, 100, 100), to = box(300, 0, 100, 100)
      const obstacles = [from, to, { left: 260, top: -40, right: 440, bottom: -20 }, { left: 260, top: 120, right: 440, bottom: 140 }, { left: 260, top: -40, right: 280, bottom: 140 }, { left: 420, top: -40, right: 440, bottom: 140 }]
      const N = TRACE_CACHE_BOUNDS.enclosureLogged + 300
      const max = { enclosureLogged: 0, fallbackRoutes: 0 }
      for (let p = 0; p < N; p++) {
        routeTraces([{ key: `enclosed:${p}`, from, to, obstacles }], 1)
        vi.runAllTimers()
        const t = __traceCacheSizes()
        max.enclosureLogged = Math.max(max.enclosureLogged, t.enclosureLogged); max.fallbackRoutes = Math.max(max.fallbackRoutes, t.fallbackRoutes)
      }
      expect(warn.mock.calls.length, 'every fresh enclosed wire was searched and found enclosed').toBe(N)
      expect(max.enclosureLogged, 'enclosure log').toBe(TRACE_CACHE_BOUNDS.enclosureLogged)
      expect(max.fallbackRoutes, 'fallback jobs').toBe(TRACE_CACHE_BOUNDS.fallbackRoutes)
    } finally { warn.mockRestore() }
  }, 300_000)
})
