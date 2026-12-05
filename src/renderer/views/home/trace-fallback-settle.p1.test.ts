/** P1 (358, the founder's 4 Dec capture, founder.354): the deferred wire router must settle on a busy map.
 *  His trace: 151 fallback slices took 15.4 s of 30 s; each one that finished a search bumped the revision, cleared the
 *  route memo and re-rendered and re-routed the whole map (100–270 ms). Two connections made it never settle:
 *  - W1: a deferred route's version hashes every painted rect on the map, so a card changing ANYWHERE gave every deferred
 *    wire a new whole-board search, even one whose route was still clear (fast routes already hold still: `routeWire`);
 *  - W2: every slice that finished one search announced it: N deferred wires = up to N whole-map re-routes.
 *  Geometry is r4's (trace-r4-regressions.test.ts): the interior card of an 8 px gutter grid, which the fast router cannot
 *  leave below z 1, so its wires go through the deferred search. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetTraceMemo, __traceFallbackStats, routeTraces, subscribeTraceFallback, traceFallbackRevision, type TraceRequest } from './trace-routing'
import { segmentHitsRect, type GRect } from '../home-layout-graph'

const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); __resetTraceMemo() })
afterEach(() => { __resetTraceMemo(); vi.useRealTimers() })

const ZOOM = .5
const grid: GRect[] = []
for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) grid.push({ left: c * 266, top: r * 112, right: c * 266 + 258, bottom: r * 112 + 104 })
const farCards = Array.from({ length: 6 }, (_, i): GRect => ({ left: 1400 + (i % 2) * 400, top: (i >> 1) * 200, right: 1658 + (i % 2) * 400, bottom: (i >> 1) * 200 + 104 }))
/** A card somewhere else on the map (another project), nowhere near any wire. */
const elsewhere = (dy: number): GRect => ({ left: 6000, top: 4000 + dy, right: 6258, bottom: 4104 + dy })
const requestsWith = (extra: GRect[]) => { const obstacles = [...grid, ...farCards, ...extra]; return farCards.map((to, i): TraceRequest => ({ key: `center-far-${i}`, from: grid[4], to, obstacles })) }

/** Route until every wire is drawn, counting the announcements the map would re-render for. */
async function settle(requests: TraceRequest[]) {
  let announced = 0
  const off = subscribeTraceFallback(() => { announced++ })
  let routes = routeTraces(requests, ZOOM)
  for (let t = 0; t < 10_000 && [...routes.values()].some(r => r.pending); t += 25) { await sleep(25); routes = routeTraces(requests, ZOOM) }
  await sleep(2000) // past the announce window (TRACE_FALLBACK_ANNOUNCE_MS); a literal so the file also runs on the base
  routes = routeTraces(requests, ZOOM)
  off()
  return { routes, announced }
}

describe('P1 · the deferred router settles on a busy map', () => {
  it('the geometry really is deferred work (fixture check), and every wire ends drawn and off every card', async () => {
    const { routes } = await settle(requestsWith([]))
    expect(__traceFallbackStats().searches, 'these wires go through the deferred search').toBeGreaterThan(0)
    for (const t of routes.values()) {
      expect(t.pending, t.key).not.toBe(true)
      expect(t.points.length, t.key).toBeGreaterThanOrEqual(2)
      expect(t.points.slice(1).some((b, i) => [...grid, ...farCards].some(o => o !== grid[4] && o !== farCards[+t.key.split('-')[2]] && segmentHitsRect(t.points[i], b, o))), t.key).toBe(false)
    }
  })

  it('W1: a card changing elsewhere on the map re-searches no deferred wire and re-renders nothing; the wires hold still', async () => {
    const first = await settle(requestsWith([elsewhere(0)]))
    const searches = __traceFallbackStats().searches, revision = traceFallbackRevision()
    // Ten 2 s polls, each moving a card in another project (a state row appearing, a card growing): new obstacle lists.
    let routes = first.routes, announced = 0
    const off = subscribeTraceFallback(() => { announced++ })
    for (let poll = 1; poll <= 10; poll++) { routes = routeTraces(requestsWith([elsewhere(poll * 10)]), ZOOM); await sleep(2000) }
    routes = routeTraces(requestsWith([elsewhere(100)]), ZOOM)
    off()
    expect(__traceFallbackStats().searches - searches, 'deferred searches started by far-away changes').toBe(0)
    expect(announced, 'whole-map re-renders asked for by the router').toBe(0)
    expect(traceFallbackRevision()).toBe(revision)
    for (const [key, t] of routes) expect(t.points, key).toEqual(first.routes.get(key)!.points)
  })

  it('W1: a card moving ONTO a held wire still gets it re-routed off the card', async () => {
    const first = await settle(requestsWith([]))
    const held = first.routes.get('center-far-0')!
    // A card dropped across the held wire's longest leg.
    const legs = held.points.slice(1).map((b, i) => ({ a: held.points[i], b, len: Math.abs(b.x - held.points[i].x) + Math.abs(b.y - held.points[i].y) })).sort((p, q) => q.len - p.len)
    const mid = { x: (legs[0].a.x + legs[0].b.x) / 2, y: (legs[0].a.y + legs[0].b.y) / 2 }
    const blocker: GRect = { left: mid.x - 20, top: mid.y - 20, right: mid.x + 20, bottom: mid.y + 20 }
    const { routes } = await settle(requestsWith([blocker]))
    const t = routes.get('center-far-0')!
    expect(t.points.slice(1).some((b, i) => segmentHitsRect(t.points[i], b, blocker)), 'never drawn through the new card').toBe(false)
  })

  it('W1 (review r1, Codex): a held wire whose recipient slides along the side it touches is routed to the moved card', async () => {
    // Codex's probe: centre source, one recipient at [1400,0,1658,104], an unrelated card far away. The recipient then moves
    // 700 px down, keeping its left edge: the old end (1400,52) still lies on the line x = 1400, but no longer on the card.
    const recipient: GRect = { left: 1400, top: 0, right: 1658, bottom: 104 }, moved: GRect = { left: 1400, top: 700, right: 1658, bottom: 804 }
    const far: GRect = { left: 5000, top: 5000, right: 5040, bottom: 5040 }
    const request = (to: GRect): TraceRequest[] => [{ key: 'centre-recipient', from: grid[4], to, obstacles: [...grid, to, far] }]
    const first = (await settle(request(recipient))).routes.get('centre-recipient')!
    expect(first.points.length, 'fixture check: the first route is drawn').toBeGreaterThanOrEqual(2)
    const t = (await settle(request(moved))).routes.get('centre-recipient')!
    const end = t.points.at(-1)!
    const onCard = (p: { x: number; y: number }, r: GRect) => p.x >= r.left - 1 && p.x <= r.right + 1 && p.y >= r.top - 1 && p.y <= r.bottom + 1
    expect(t.pending, 'the moved wire is drawn').not.toBe(true)
    expect(onCard(end, moved), `the wire ends on the moved card, not at its old place (${end.x},${end.y})`).toBe(true)
    expect(onCard(t.points[0], grid[4]), 'and still starts on its source').toBe(true)
  })

  it('W2: one burst of deferred wires is announced once, not once per finished search', async () => {
    // A busy board: 30 wires out of the gutter grid's interior card, more than one slice's search budget.
    const many = Array.from({ length: 30 }, (_, i): GRect => ({ left: 1400 + (i % 5) * 300, top: Math.floor(i / 5) * 150, right: 1658 + (i % 5) * 300, bottom: Math.floor(i / 5) * 150 + 104 }))
    const obstacles = [...grid, ...many]
    const { routes, announced } = await settle(many.map((to, i): TraceRequest => ({ key: `burst-${i}`, from: grid[4], to, obstacles })))
    expect(__traceFallbackStats().slices, 'the burst spans several slices').toBeGreaterThan(1)
    expect([...routes.values()].filter(t => t.pending)).toEqual([])
    expect(announced, 'whole-map re-renders for one burst').toBe(1)
  })
})
