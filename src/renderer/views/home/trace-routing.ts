/** HW#110 PCB traces. Every wire on the Home map is a printed-circuit trace: orthogonal, rounded 90° corners, its own lane
 *  at a screen-constant pitch, a distinct port on its card edge, never under a painted rect, and a bridge (hop) where a
 *  lower-priority trace crosses a higher one. Pure over (requests, zoom); memoised per layout version so a 2 s poll with
 *  the same geometry costs a hash, and a moved card re-routes only the traces its window touches (routeOutside's cache is
 *  local to each wire's window). */
import { routeOrthogonal, createCardRouteSearch, spreadLanes, segmentHitsRect, type GPoint, type GRect } from '../home-layout-graph'
import { ROUTE_WINDOW, routeOutside, type Rect } from '../home-traffic'

/** Screen px between parallel traces in one corridor, at every zoom. */
export const TRACE_PITCH_PX = 6
/** Rounded corner radius, screen px (capped at half the shorter leg). */
export const TRACE_CORNER_PX = 5
/** 385 r4: Settings → Wire corners: Rounded (the default) is the teaser's curve, as far as a wire that goes ROUND the cards
 *  can carry it (founder, 9 Oct: "Teaser curves but around cards"). The teaser's wire is a cubic whose control points sit
 *  max(40, half the gap) WORLD px from its ends (teaser Teaser.tsx `bezier`), so its bend is sized by the cards, not by the
 *  screen: the radius here is 40 world px (never under the Straight 5 screen px), where Straight is 5 screen px at every
 *  zoom. The half-leg cap and `safePaint` are unchanged: they are what keep a bend off a card at any radius, and in a
 *  tight gutter they leave it as tight as it has to be. */
export const TRACE_CORNER_ROUNDED_WORLD = 40
export const roundedCornerPx = (zoom: number): number => Math.max(TRACE_CORNER_PX, TRACE_CORNER_ROUNDED_WORLD * zoom)
let cornerPx = TRACE_CORNER_PX
/** The radius the next routing paints with. Part of the memo key, so a change repaints and nothing stale is served. */
export function setTraceCornerPx(px: number): void { cornerPx = px }
export const traceCornerPx = (): number => cornerPx
/** 385 r5: Wire style: Curved. The teaser's wire as it is (founder, 9 Oct: the cards over the circuits is "not such a
 *  biggie… have it as option"): a cubic whose control points sit max(40, half the gap) world px from its ends along the
 *  direction it leaves and arrives (teaser Teaser.tsx `bezier`), sampled into CURVE_STEPS straight pieces so everything
 *  that reads a wire's `points` or `d` (packets, badges, glow, tests) keeps reading a polyline. Part of the memo key. */
export const TRACE_CURVE_MIN_WORLD = 40
export const CURVE_STEPS = 32
let curved = false
export function setTraceCurved(on: boolean): void { curved = on }
export function curvePoints(route: readonly GPoint[]): GPoint[] {
  const p0 = route[0], p3 = route[route.length - 1]
  const unit = (a: GPoint, b: GPoint) => { const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l } }
  const out = unit(p0, route[1]), into = unit(route[route.length - 2], p3)
  const gap = { x: p3.x - p0.x, y: p3.y - p0.y }
  // The teaser's reach, but never more than half the way between the two ports: two ports close together would otherwise
  // get a loop (seen on the first capture: a 30 px hop drawn as a squiggle).
  const span = Math.hypot(gap.x, gap.y)
  const reach = (d: GPoint) => Math.min(Math.max(TRACE_CURVE_MIN_WORLD, Math.abs(gap.x * d.x + gap.y * d.y) / 2), span / 2)
  const a = reach(out), b = reach(into)
  const p1 = { x: p0.x + out.x * a, y: p0.y + out.y * a }, p2 = { x: p3.x - into.x * b, y: p3.y - into.y * b }
  return Array.from({ length: CURVE_STEPS + 1 }, (_, i) => {
    const t = i / CURVE_STEPS, u = 1 - t
    return { x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x, y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y }
  })
}
/** pcb-routing r2: a picked trace's glow alpha (its own colour; hover is half). */
export const TRACE_GLOW = .35
/** pcb-routing r2: unrelated traces while something is picked or hovered. */
export const TRACE_DIM = .4
/** Bridge radius where a trace hops another, screen px. */
export const TRACE_BRIDGE_PX = 4
/** World px a wire keeps from a painted rect (its stub length and the gutter centre-line offset). */
export const TRACE_CLEARANCE = 8
/** Preferred minimum in screen pixels. Deferred routing may use this world-pixel
 * floor when zooming out would otherwise close a physically open saved gutter. */
export const TRACE_MIN_CLEARANCE_PX = 3
/** 207 (founder 50.png; lapt-0925b at z .22): SCREEN px a detour keeps from every card it does not connect to, measured
 *  from the card grown by its port marks (RULING-r2). `routeOrthogonal`'s world margin (`TRACE_CLEARANCE / 2 − 1` = 3)
 *  shrank to 0.66 px zoomed out, so a wire ran down a card's edge and through its port mark. */
export const TRACE_KEEP_PX = 4
/** How far a port mark's paint may reach past its card's edge, screen px: `markCentre` insets the mark by half its size and
 *  the disc is `portMarkPaintPx(size)` = size · 17.5/16 across, so ≤ 0.6 px at the 12 px target; 1 px covers it. */
export const TRACE_PORT_OVERHANG_PX = 1
/** The world margin `routeOrthogonal` keeps from every rect at `TRACE_CLEARANCE`. */
const MARGIN = Math.max(0, TRACE_CLEARANCE / 2 - 1)
/** World px each UNRELATED card is grown by before routing, so the margin holds `TRACE_KEEP_PX` (+ the port overhang) on
 *  screen. 0 at z ≥ 1 (RULING-r2: the routing there is exactly release219's — clearance 8, one tier, one lane band). */
export const traceKeepExtra = (zoom: number) => zoom >= 1 ? 0 : Math.max(0, (TRACE_KEEP_PX + TRACE_PORT_OVERHANG_PX) / Math.max(zoom, 1e-3) - MARGIN)
/** Hierarchy: active (recent traffic) > idle (structure) > historical (recorded only). */
export const TRACE_ACTIVE = 2, TRACE_IDLE = 1, TRACE_HISTORICAL = 0

export interface TraceRequest { key: string; from: Rect; to: Rect; obstacles: Rect[]; priority?: number }
export interface Trace {
  key: string; priority: number
  /** The orthogonal polyline (corners sharp): the geometry every check and badge position reads. */
  points: GPoint[]
  /** The painted path: `points` with rounded corners and bridge arcs. */
  d: string
  label: GPoint
  /** Crossings assigned to this trace (subpixel or obstructed hops may not paint). */
  bridges: GPoint[]
  /** A local indicator, not a route to the recipient (packets must not travel it). */
  pending?: boolean
  blocked?: boolean
  badge?: GPoint
}

const round = (n: number) => Math.round(n * 100) / 100
const fmt = (p: GPoint) => `${p.x},${p.y}`
const rectKey = (r: Rect) => `${r.left},${r.top},${r.right},${r.bottom}`
function hash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return `${text.length.toString(36)}-${(h >>> 0).toString(16)}`
}
const obstacleHashes = new WeakMap<Rect[], string>()
const obstaclesHash = (o: Rect[]) => { let h = obstacleHashes.get(o); if (h === undefined) { h = hash(o.map(rectKey).join(';')); obstacleHashes.set(o, h) } return h }

/** One layout version = the endpoints and priorities of every request, the obstacle lists, and the exact zoom. */
export function traceLayoutVersion(requests: TraceRequest[], zoom: number): string {
  return hash(`${zoom}|${requests.map(r => `${r.key}:${rectKey(r.from)}:${rectKey(r.to)}:${r.priority ?? TRACE_IDLE}:${obstaclesHash(r.obstacles)}`).join('|')}`)
}

/** Per-wire routes by the two rects. A route is remembered with the hash of the obstacles in its window; when that
 *  changes (a card moved somewhere in the window) the old route is kept if it is still clear of every painted rect —
 *  so a moved card re-routes only the wires it actually blocks, and the rest hold still. */
const wireRoutes = new Map<string, { local: string; points: GPoint[] | undefined }>()
const WIRE_CACHE_MAX = 4096
const sameRect = (r: Rect, q: Rect) => r.left === q.left && r.top === q.top && r.right === q.right && r.bottom === q.bottom
/** The gutter router (§7 `routeOrthogonal`: perpendicular stubs, gutter centre lines, bend-penalised A*) inside the
 *  wire's window; a wire it cannot route falls back to the older L/Z router, which may run along an edge but never
 *  through a card. (207: the keep-out from unrelated cards is the lane pass's job — `spreadLanes` moves a line off a card
 *  where the gutter has room — so a drag frame costs release219's routing.) */
function routeWire(from: Rect, to: Rect, obstacles: Rect[]): GPoint[] | undefined {
  let w = { left: Math.min(from.left, to.left) - ROUTE_WINDOW, top: Math.min(from.top, to.top) - ROUTE_WINDOW, right: Math.max(from.right, to.right) + ROUTE_WINDOW, bottom: Math.max(from.bottom, to.bottom) + ROUTE_WINDOW }
  const within = (win: Rect) => obstacles.filter(r => r.right > win.left && r.left < win.right && r.bottom > win.top && r.top < win.bottom)
  let local = within(w)
  const key = `${rectKey(from)}|${rectKey(to)}`
  let localHash = hash(local.map(rectKey).join(';'))
  const hit = wireRoutes.get(key)
  if (hit && (hit.local === localHash || (hit.points && stillClear(hit.points, from, to, outside(hit.points, w) ? obstacles : local)))) { hit.local = localHash; return hit.points }
  const isOwn = (o: Rect) => sameRect(o, from) || sameRect(o, to)
  let raw: GPoint[] | undefined
  // 207: the router sees only the obstacles in the wire's window, but a detour (a gutter line off a rect that straddles the
  // window's edge) can leave it — past cards it never saw. A route that enters a card beyond the window is re-routed with
  // the window grown to cover it (lapt-0925b at z .12: the PM → Nils J. wire ran 8 px inside an unseen Tom R.).
  for (let pass = 0; pass < 3; pass++) {
    const own = [from, to].filter(r => !local.some(o => sameRect(o, r)))
    raw = routeOrthogonal([{ from: 'a', to: 'b', weight: 1, a: from, b: to }], [...local, ...own], TRACE_CLEARANCE).routes[0]?.points ?? routeOutside(from, to, local)?.points
    if (!raw || !outside(raw, w)) break
    const pts = raw
    if (!obstacles.some(o => !isOwn(o) && !local.includes(o) && pts.slice(1).some((q, i) => segmentHitsRect(pts[i], q, o)))) break
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y)
    w = { left: Math.min(w.left, ...xs) - ROUTE_WINDOW, top: Math.min(w.top, ...ys) - ROUTE_WINDOW, right: Math.max(w.right, ...xs) + ROUTE_WINDOW, bottom: Math.max(w.bottom, ...ys) + ROUTE_WINDOW }
    local = within(w); localHash = hash(local.map(rectKey).join(';'))
  }
  const points = raw && tidy(raw)
  if (wireRoutes.size >= WIRE_CACHE_MAX) wireRoutes.delete(wireRoutes.keys().next().value!)
  wireRoutes.set(key, { local: localHash, points })
  return points
}
/** 207 r3: a wire that the lane pass can't take off a card although the corridor beside that card has room (its straight leg
 *  also reaches its own card further along — lapt-0925b at z .12, the agent → the agent down the Backend stack) routes once more
 *  with every card but its own two grown by `extra`. Cached per wire like `routeWire`, so an unchanged layout doesn't pay
 *  for it again. Undefined when there is no such route (the lane pass's result stands). */
function keepRoute(from: Rect, to: Rect, obstacles: Rect[], extra: number): GPoint[] | undefined {
  const w = { left: Math.min(from.left, to.left) - ROUTE_WINDOW, top: Math.min(from.top, to.top) - ROUTE_WINDOW, right: Math.max(from.right, to.right) + ROUTE_WINDOW, bottom: Math.max(from.bottom, to.bottom) + ROUTE_WINDOW }
  const local = obstacles.filter(r => r.right > w.left && r.left < w.right && r.bottom > w.top && r.top < w.bottom)
  const key = `${rectKey(from)}|${rectKey(to)}|keep|${round(extra)}`, localHash = hash(local.map(rectKey).join(';'))
  const hit = wireRoutes.get(key)
  if (hit && hit.local === localHash) return hit.points
  const isOwn = (o: Rect) => sameRect(o, from) || sameRect(o, to)
  const grown = local.map(o => isOwn(o) ? o : { left: o.left - extra, top: o.top - extra, right: o.right + extra, bottom: o.bottom + extra })
  const own = [from, to].filter(r => !local.some(o => sameRect(o, r)))
  let raw: GPoint[] | undefined = routeOrthogonal([{ from: 'a', to: 'b', weight: 1, a: from, b: to }], [...grown, ...own], TRACE_CLEARANCE).routes[0]?.points
  // Never trade the keep-out for a pass through a card the window didn't hold.
  if (raw && outside(raw, w) && obstacles.some(o => !isOwn(o) && !local.includes(o) && raw!.slice(1).some((q, i) => segmentHitsRect(raw![i], q, o)))) raw = undefined
  const points = raw && tidy(raw)
  if (wireRoutes.size >= WIRE_CACHE_MAX) wireRoutes.delete(wireRoutes.keys().next().value!)
  wireRoutes.set(key, { local: localHash, points })
  return points
}
/** 207 r3: the cards this wire passes closer than `keep` to (not its own two) where the corridor beside that card — across
 *  just the stretch the card is beside it — is at least two keep-outs wide (room, RULING-r2). Empty when there are none. */
function roomyPasses(points: GPoint[], from: Rect, to: Rect, obstacles: Rect[], keep: number): Rect[] {
  const out: Rect[] = []
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1], h = Math.abs(a.y - b.y) < 1e-6
    const c = h ? a.y : a.x, lo = h ? Math.min(a.x, b.x) : Math.min(a.y, b.y), hi = h ? Math.max(a.x, b.x) : Math.max(a.y, b.y)
    for (const o of obstacles) {
      if (sameRect(o, from) || sameRect(o, to)) continue
      const [oLo, oHi, oMin, oMax] = h ? [o.left, o.right, o.top, o.bottom] : [o.top, o.bottom, o.left, o.right]
      if (oHi <= lo || oLo >= hi) continue
      const d = c <= oMin ? oMin - c : c >= oMax ? c - oMax : -1
      if (d < 0 || d >= keep - 1e-6) continue
      const from0 = Math.max(lo, oLo), to0 = Math.min(hi, oHi), below = c <= oMin // the card is on the + side of the line when `below`
      let far = Infinity
      for (const q of obstacles) {
        const [qLo, qHi, qMin, qMax] = h ? [q.left, q.right, q.top, q.bottom] : [q.top, q.bottom, q.left, q.right]
        if (qHi <= from0 || qLo >= to0) continue
        if (below ? qMax <= c : qMin >= c) far = Math.min(far, below ? c - qMax : qMin - c)
      }
      if (d + far >= 2 * keep && !out.includes(o)) out.push(o)
    }
  }
  return out
}
/** 207 r3: wires whose keep-out re-route found nothing, by request key, with the cards that triggered it. A drag moves a
 *  wire's own card every frame, but not the cards it is too close to: the same attempt is not paid for again. */
const keepFailed = new Map<string, string>()
/** 207 r3: wires whose last route was the keep-out re-route, by request key: they route that way first next time (a drag
 *  re-routes a moved card's wires every frame; this skips the release219 route they would only throw away). */
const keepWanted = new Set<string>()
/** A route that leaves the window it was routed in (its checks then need every obstacle, not the window's). */
const outside = (points: GPoint[], w: Rect) => points.some(p => p.x < w.left || p.x > w.right || p.y < w.top || p.y > w.bottom)
/** A remembered route still keeps `routeOrthogonal`'s margin from every rect but its own two (their stubs). */
function stillClear(points: GPoint[], from: Rect, to: Rect, obstacles: Rect[]): boolean {
  const margin = MARGIN
  for (let i = 0; i + 1 < points.length; i++) for (const o of obstacles) {
    if (sameRect(o, from) || sameRect(o, to)) { if (segmentHitsRect(points[i], points[i + 1], { left: o.left + 1, top: o.top + 1, right: o.right - 1, bottom: o.bottom - 1 })) return false; continue }
    if (segmentHitsRect(points[i], points[i + 1], { left: o.left - margin, top: o.top - margin, right: o.right + margin, bottom: o.bottom + margin })) return false
  }
  return true
}

const grow = (r: Rect, n: number): Rect => ({ left: r.left - n, top: r.top - n, right: r.right + n, bottom: r.bottom + n })
const rectsOverlap = (a: Rect, b: Rect) => a.left < b.right - 1e-6 && a.right > b.left + 1e-6 && a.top < b.bottom - 1e-6 && a.bottom > b.top + 1e-6
/** The only clearance exemption is the perpendicular terminal leg on its OWN port.
 * Bodies are checked even if a caller omitted either endpoint from the obstacles. */
function clearTrace(points: GPoint[], from: Rect, to: Rect, obstacles: Rect[], keep: number): boolean {
  const leaves = (p: GPoint, q: GPoint, r: Rect) =>
    (Math.abs(p.x - r.left) < 1e-6 && q.x < p.x && Math.abs(q.y - p.y) < 1e-6) ||
    (Math.abs(p.x - r.right) < 1e-6 && q.x > p.x && Math.abs(q.y - p.y) < 1e-6) ||
    (Math.abs(p.y - r.top) < 1e-6 && q.y < p.y && Math.abs(q.x - p.x) < 1e-6) ||
    (Math.abs(p.y - r.bottom) < 1e-6 && q.y > p.y && Math.abs(q.x - p.x) < 1e-6)
  if (points.length < 2 || !leaves(points[0], points[1], from) || !leaves(points.at(-1)!, points.at(-2)!, to)) return false
  const bodies = [from, to, ...obstacles]
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1]
    if (a.x !== b.x && a.y !== b.y) return false
    for (const r of bodies) {
      if (segmentHitsRect(a, b, r)) return false
      const port = (i === 0 && sameRect(r, from)) || (i + 2 === points.length && sameRect(r, to))
      if (!port && segmentHitsRect(a, b, grow(r, keep))) return false
    }
  }
  return true
}

/** A short, collision-checked local indicator when the endpoint cannot be reached.
 * If the source itself is completely covered there is no safe ink to add: keep a
 * zero-length record, never invent a segment through the covering card. */
function blockedTrace(r: TraceRequest, zoom: number): Trace {
  const c = r.from, cx = (c.left + c.right) / 2, cy = (c.top + c.bottom) / 2
  const ports = [{ x: c.right, y: cy, dx: 1, dy: 0 }, { x: c.left, y: cy, dx: -1, dy: 0 }, { x: cx, y: c.top, dx: 0, dy: -1 }, { x: cx, y: c.bottom, dx: 0, dy: 1 }]
  const tx = (r.to.left + r.to.right) / 2, ty = (r.to.top + r.to.bottom) / 2
  ports.sort((a, b) => Math.hypot(a.x - tx, a.y - ty) - Math.hypot(b.x - tx, b.y - ty))
  const keep = TRACE_MIN_CLEARANCE_PX / zoom, radius = 7 / zoom
  const others = [r.to, ...r.obstacles].filter(o => !sameRect(o, c))
  for (const p of ports) for (const px of [18, 12, 10]) {
    const end = { x: p.x + p.dx * px / zoom, y: p.y + p.dy * px / zoom }
    const badgeBox = { left: end.x - radius, right: end.x + radius, top: end.y - radius, bottom: end.y + radius }
    if (rectsOverlap(badgeBox, grow(c, keep)) || others.some(o => segmentHitsRect(p, end, grow(o, keep)) || rectsOverlap(badgeBox, grow(o, keep)))) continue
    const points = [{ x: p.x, y: p.y }, end]
    return { key: r.key, priority: r.priority ?? TRACE_IDLE, blocked: true, points, d: tracePath(points, () => [], 0, 0), label: end, badge: end, bridges: [] }
  }
  const p = { x: ports[0].x, y: ports[0].y }
  return { key: r.key, priority: r.priority ?? TRACE_IDLE, blocked: true, points: [p], d: '', label: p, bridges: [] }
}

/** Drops zero-length legs and merges collinear ones (a zero-length port stub, say). */
function tidy(points: GPoint[]): GPoint[] {
  const out: GPoint[] = []
  for (const p of points) {
    const b = out[out.length - 1], a = out[out.length - 2]
    if (b && Math.abs(b.x - p.x) < 1e-9 && Math.abs(b.y - p.y) < 1e-9) continue
    if (a && b && ((Math.abs(a.x - b.x) < 1e-9 && Math.abs(b.x - p.x) < 1e-9) || (Math.abs(a.y - b.y) < 1e-9 && Math.abs(b.y - p.y) < 1e-9))) { out[out.length - 1] = p; continue }
    out.push(p)
  }
  return out
}


/** Only rare fast-router failures enter this queue. Work waits for geometry to
 * settle, then shares one frame budget across all wires. A budget yield is NOT
 * enclosure: the same cached search resumes later instead of starting over. */
export const TRACE_FALLBACK_SETTLE_MS = 120
export const TRACE_FALLBACK_SLICE_MS = 4
export const TRACE_FALLBACK_STEPS = 32 // generator yields after at most 64 expansions
export const TRACE_FALLBACK_KEEP_PX = 5
/** P1 (358, the founder's 4 Dec capture: 151 slices = 15.4 s of a 30 s trace, each followed by a whole-map render and
 *  re-route): finished searches are announced (revision, memo cleared, the map re-renders) at most once per this window
 *  while the queue still has ready work, and at once when it has none. A burst of N deferred wires costs one map
 *  re-route, not N. */
export const TRACE_FALLBACK_ANNOUNCE_MS = 1000
interface FallbackRoute {
  version: string; request: TraceRequest; keep: number; readyAt: number
  search?: Generator<void, GPoint[] | undefined, void>
  points?: GPoint[]; state: 'pending' | 'found' | 'enclosed'
  remainingClearances: number[]
  /** P1: the keep-out this job was asked for (`keep` may step down to a smaller clearance during the search). */
  wanted: number
  /** P1: the wire was drawn as enclosed (its stub) before this re-search; it stays drawn so until the search ends, and an
   *  end that is enclosed again changes nothing on the map, so it announces nothing. */
  wasEnclosed?: boolean
}
const fallbackRoutes = new Map<string, FallbackRoute>()
const enclosureLogged = new Set<string>() // deliberately session-wide, not evicted with geometry
const fallbackListeners = new Set<() => void>()
let fallbackSearches = 0, fallbackSlices = 0, fallbackMaxSteps = 0, fallbackKept = 0
export const __traceFallbackStats = () => ({ searches: fallbackSearches, slices: fallbackSlices, maxSteps: fallbackMaxSteps, kept: fallbackKept, cached: fallbackRoutes.size, pending: [...fallbackRoutes.values()].filter(r => r.state === 'pending').length })
let fallbackRevision = 0, fallbackTimer: ReturnType<typeof setTimeout> | undefined
/** P1: when the oldest finished-but-unannounced search ended (undefined: nothing waits to be announced). */
let unannouncedSince: number | undefined
function announceFallback(): void {
  unannouncedSince = undefined
  fallbackRevision++; memo.clear(); for (const listener of fallbackListeners) listener()
}
export const traceFallbackRevision = () => fallbackRevision
export const subscribeTraceFallback = (listener: () => void) => {
  fallbackListeners.add(listener)
  return () => { fallbackListeners.delete(listener) }
}
function scheduleFallback(): void {
  if (fallbackTimer !== undefined) return
  const pending = [...fallbackRoutes.values()].filter(r => r.state === 'pending')
  if (!pending.length) { if (unannouncedSince !== undefined) announceFallback(); return }
  const delay = Math.max(16, Math.min(...pending.map(r => r.readyAt)) - performance.now())
  fallbackTimer = setTimeout(runFallbackSlice, delay)
}
function runFallbackSlice(): void {
  fallbackTimer = undefined
  fallbackSlices++
  const started = performance.now(), ready = [...fallbackRoutes.entries()].filter(([, r]) => r.state === 'pending' && r.readyAt <= started)
  let steps = 0, changed = false
  for (const [, route] of ready) {
    while (route.state === 'pending' && steps < TRACE_FALLBACK_STEPS && performance.now() - started < TRACE_FALLBACK_SLICE_MS) {
      if (!route.search) { fallbackSearches++; route.search = createCardRouteSearch(route.request.from, route.request.to, route.request.obstacles, route.keep) }
      const next = route.search.next(); steps++
      if (!next.done) continue
      route.search = undefined
      if (!next.value && route.remainingClearances.length) {
        route.keep = route.remainingClearances.shift()!
        continue // preferred spacing failing is not evidence of enclosure
      }
      route.points = next.value
      route.state = next.value ? 'found' : 'enclosed'
      // P1: enclosed again after a re-search draws the same stub: nothing to announce.
      if (!(route.state === 'enclosed' && route.wasEnclosed)) changed = true
      route.wasEnclosed = undefined
      if (route.state === 'enclosed' && !enclosureLogged.has(route.request.key)) {
        if (enclosureLogged.size >= WIRE_CACHE_MAX) enclosureLogged.clear() // 355: bounded like every other cache here
        enclosureLogged.add(route.request.key)
        console.warn('[Home map] Enclosed connection: no path through card clearance gutters', { key: route.request.key, clearance: route.keep })
      }
    }
    if (steps >= TRACE_FALLBACK_STEPS || performance.now() - started >= TRACE_FALLBACK_SLICE_MS) break
  }
  fallbackMaxSteps = Math.max(fallbackMaxSteps, steps)
  // P1: one announcement per burst. Announce now when no ready search is left (the burst is over) or the oldest finished
  // search has waited the window; otherwise the next slice carries on and announces for all of them.
  const now = performance.now()
  if (changed) unannouncedSince ??= now
  if (unannouncedSince !== undefined && (now - unannouncedSince >= TRACE_FALLBACK_ANNOUNCE_MS || ![...fallbackRoutes.values()].some(r => r.state === 'pending' && r.readyAt <= now))) announceFallback()
  scheduleFallback()
}
function fallbackRoute(q: TraceRequest, keep: number, scope: string, minimum: number): FallbackRoute {
  const key = `${scope}|${q.key}`
  const version = `${rectKey(q.from)}|${rectKey(q.to)}|${obstaclesHash(q.obstacles)}|${keep}`
  const prior = fallbackRoutes.get(key)
  if (prior?.version === version) return prior
  // P1 (358): a found route whose two cards have not moved, that is still clear of every painted rect at the clearance it
  // was found with and for the same requested keep-out (the same zoom), holds still, as a fast route does (`routeWire`):
  // no new search, no announcement. Before, any card changing anywhere on the map gave every deferred wire a new version
  // and a whole-board search, each ending in a whole-map re-route (the founder's map never settled). Its own cards moving
  // always re-routes it (Codex, P1 r1): `clearTrace`'s port check takes a point on the line of a card's side, so a card
  // sliding along the side the wire touches would keep the old end.
  const sameEnds = !!prior && rectKey(prior.request.from) === rectKey(q.from) && rectKey(prior.request.to) === rectKey(q.to)
  if (sameEnds && prior?.state === 'found' && prior.points && prior.wanted === keep && clearTrace(prior.points, q.from, q.to, q.obstacles, prior.keep)) {
    fallbackKept++
    const kept: FallbackRoute = { version, request: q, keep: prior.keep, wanted: keep, remainingClearances: [], points: prior.points, state: 'found', readyAt: prior.readyAt }
    fallbackRoutes.delete(key); fallbackRoutes.set(key, kept)
    return kept
  }
  const points = prior?.points && clearTrace(prior.points, q.from, q.to, q.obstacles, keep) ? prior.points : undefined
  // An 8 world-pixel saved gutter must remain open at lower zooms. Prefer the
  // screen-space clearance, then the 3 world-pixel physical routing floor.
  const remainingClearances = [...new Set([minimum, Math.min(minimum, TRACE_MIN_CLEARANCE_PX)])].filter(n => n < keep)
  const route: FallbackRoute = { version, request: q, keep, wanted: keep, remainingClearances, points, state: 'pending', readyAt: performance.now() + TRACE_FALLBACK_SETTLE_MS, wasEnclosed: prior?.state === 'enclosed' || (prior?.state === 'pending' && prior.wasEnclosed) || undefined }
  // Replace obsolete jobs instead of doing a whole-board search on drag/zoom frames.
  fallbackRoutes.delete(key)
  if (fallbackRoutes.size >= WIRE_CACHE_MAX) fallbackRoutes.delete(fallbackRoutes.keys().next().value!)
  fallbackRoutes.set(key, route)
  scheduleFallback()
  return route
}

const memo = new Map<string, Map<string, Trace>>()
const MEMO_MAX = 16
/** 355 test hook: every long-lived cache in this module, by size (the guard test bounds them after simulated hours). */
export const __traceCacheSizes = () => ({ memo: memo.size, wireRoutes: wireRoutes.size, keepFailed: keepFailed.size, keepWanted: keepWanted.size, fallbackRoutes: fallbackRoutes.size, enclosureLogged: enclosureLogged.size, wireFailed: wireFailed.size })
export const TRACE_CACHE_BOUNDS = { memo: MEMO_MAX, wireRoutes: WIRE_CACHE_MAX, keepFailed: WIRE_CACHE_MAX, keepWanted: WIRE_CACHE_MAX, fallbackRoutes: WIRE_CACHE_MAX, enclosureLogged: WIRE_CACHE_MAX, wireFailed: WIRE_CACHE_MAX } as const
/** Test hook. */
export function __resetTraceMemo(): void {
  memo.clear(); wireRoutes.clear(); keepFailed.clear(); keepWanted.clear(); wireFailed.clear()
  if (fallbackTimer !== undefined) clearTimeout(fallbackTimer)
  fallbackTimer = undefined; fallbackRoutes.clear(); enclosureLogged.clear(); fallbackRevision++; unannouncedSince = undefined
  fallbackSearches = 0; fallbackSlices = 0; fallbackMaxSteps = 0; fallbackKept = 0
}

/** 367: a wire this routing cannot draw is dropped and logged once (by key), never thrown into the Home render: release280's
 *  map went down on one wire ("Cannot destructure property 's' of 'pairs[pi]'"). */
const wireFailed = new Set<string>()
function dropWire(key: string, why: string, detail?: unknown): void {
  if (wireFailed.has(key)) return
  if (wireFailed.size >= WIRE_CACHE_MAX) wireFailed.clear()
  wireFailed.add(key)
  console.warn(`[trace-routing] wire ${key} not drawn: ${why}`, detail ?? '')
}
function guarded<T>(key: string, route: () => T): T | undefined {
  try { return route() } catch (error) { dropWire(key, 'routing threw', error); return undefined }
}
const finiteRect = (r: Rect) => Number.isFinite(r.left) && Number.isFinite(r.top) && Number.isFinite(r.right) && Number.isFinite(r.bottom)
/** A card with a non-finite edge can't be drawn or routed to; an obstacle with one can't be painted, so it blocks nothing. */
function drawable(requests: TraceRequest[]): TraceRequest[] {
  return requests.flatMap(r => {
    if (!finiteRect(r.from) || !finiteRect(r.to)) { dropWire(r.key, 'a card has a non-finite edge', { from: rectKey(r.from), to: rectKey(r.to) }); return [] }
    return [r.obstacles.every(finiteRect) ? r : { ...r, obstacles: r.obstacles.filter(finiteRect) }]
  })
}

export function routeTraces(requests: TraceRequest[], zoom = 1, scope = ''): Map<string, Trace> {
  const version = `${scope}:${cornerPx}:${curved ? "c" : "r"}:${fallbackRevision}:${traceLayoutVersion(requests, zoom)}`
  const hit = memo.get(version)
  if (hit) return hit
  const out = computeTraces(drawable(requests), zoom, scope)
  if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value!)
  memo.set(version, out)
  return out
}

function computeTraces(requests: TraceRequest[], zoom: number, scope: string): Map<string, Trace> {
  const z = Math.max(zoom, 1e-3)
  const pitch = TRACE_PITCH_PX / z, corner = cornerPx / z, bridge = TRACE_BRIDGE_PX / z
  const extra = traceKeepExtra(z)
  const routed = requests.flatMap(r => { const points = guarded(r.key, () => (extra && keepWanted.has(r.key) ? keepRoute(r.from, r.to, r.obstacles, extra) : undefined) ?? routeWire(r.from, r.to, r.obstacles)); return points ?[{ key: r.key, points, fromRect: r.from, toRect: r.to, priority: r.priority ?? TRACE_IDLE }] : [] })
  const obstacles = [...new Set(requests.flatMap(r => r.obstacles))]
  // 207: lanes keep the screen keep-out from every card, moving a line off a card it came too close to where the gutter
  // has room (RULING-r2); at z ≥ 1 `extra` is 0 and this is release219's lane pass.
  let spread = spreadLanes(routed, pitch, obstacles, extra ? MARGIN + extra : undefined)
  if (extra) {
    // 207 r3: a close pass with room that the lanes couldn't fix: that wire alone routes again off the grown cards, then
    // every lane is laid out again. Only below z 1, only for such wires, cached per wire (the drag bench has none).
    const keep = MARGIN + extra, byKey = new Map(requests.map(q => [q.key, q]))
    let changed = false
    const again = routed.map((r, i) => {
      const q = byKey.get(r.key)!
      const near = roomyPasses(spread[i].points, r.fromRect, r.toRect, q.obstacles, keep)
      if (!near.length) return r
      const why = `${round(extra)}|${near.map(rectKey).sort().join(';')}`
      if (keepFailed.get(r.key) === why) return r
      const kept = guarded(r.key, () => keepRoute(r.fromRect, r.toRect, q.obstacles, extra))
      if (!kept) { if (keepFailed.size >= WIRE_CACHE_MAX) keepFailed.delete(keepFailed.keys().next().value!); keepFailed.set(r.key, why); keepWanted.delete(r.key); return r }
      keepFailed.delete(r.key); if (keepWanted.size >= WIRE_CACHE_MAX) keepWanted.clear(); keepWanted.add(r.key)
      changed = true
      return { ...r, points: kept }
    })
    if (changed) spread = spreadLanes(again, pitch, obstacles, keep)
  }
  // 345: lane spreading changes the geometry after the router's checks. Enforce the
  // invariant on the FINAL line, including endpoint bodies and cards outside the
  // routing window. A failed repair is a local indicator, never unsafe geometry.
  const minimum = TRACE_MIN_CLEARANCE_PX / z
  const byKey = new Map(requests.map(r => [r.key, r]))
  let repaired = false
  spread = spread.flatMap(r => {
    const q = byKey.get(r.key)!
    if (clearTrace(r.points, q.from, q.to, q.obstacles, minimum)) return [r]
    repaired = true
    const fixed = guarded(r.key, () => routeOrthogonal([{ from: 'a', to: 'b', a: q.from, b: q.to, weight: 1 }], q.obstacles, 2 * (minimum + 1)).routes[0]?.points)
    return fixed && clearTrace(fixed, q.from, q.to, q.obstacles, minimum) ? [{ ...r, points: tidy(fixed) }] : []
  })
  if (repaired) {
    spread = spreadLanes(spread, pitch, obstacles, Math.max(minimum, MARGIN + extra))
    spread = spread.filter(r => { const q = byKey.get(r.key)!; return clearTrace(r.points, q.from, q.to, q.obstacles, minimum) })
  }
  // The bounded deferred search is cached independently of the fast-route memo.
  // All recovered detours join the same lane pass; they are never appended after it.
  const complete = new Set(spread.map(r => r.key))
  for (const key of complete) { const cachedKey = `${scope}|${key}`; if (fallbackRoutes.get(cachedKey)?.state === 'pending') fallbackRoutes.delete(cachedKey) }
  const deferred = new Map<string, FallbackRoute>()
  const fallbackKeep = Math.max(minimum, TRACE_FALLBACK_KEEP_PX / z)
  for (const q of requests) if (!complete.has(q.key)) {
    const result = fallbackRoute(q, fallbackKeep, scope, minimum)
    deferred.set(q.key, result)
    if (result.points) spread.push({ key: q.key, points: result.points, fromRect: q.from, toRect: q.to, priority: q.priority ?? TRACE_IDLE })
  }
  if (deferred.size) {
    const original = new Map(spread.map(r => [r.key, r]))
    const laneKeep = Math.min(Math.max(minimum, MARGIN + extra, fallbackKeep), ...[...deferred.values()].filter(r => r.points).map(r => r.keep))
    const laidOut = spreadLanes(spread, pitch, obstacles, laneKeep)
    spread = laidOut.map(r => {
      const q = byKey.get(r.key)!, keep = deferred.get(r.key)?.keep ?? minimum
      // Prefer the offset lane. If a packed gutter has no room to shift, retain
      // the proven card-safe centreline (crossings get bridges below), never an
      // unbounded search over other wires or a permanently invisible connection.
      return clearTrace(r.points, q.from, q.to, q.obstacles, keep) ? r : original.get(r.key)!
    })
  }
  // Bridges: at each interior crossing of a horizontal and a vertical segment of two traces, the lower-priority trace
  // (ties: the later request) hops. Bridges are found on the spread geometry, so they sit where the paint crosses.
  type Seg = { t: number; k: number; a: GPoint; b: GPoint; h: boolean }
  const segs: Seg[] = []
  spread.forEach((r, t) => { for (let k = 0; k + 1 < r.points.length; k++) { const a = r.points[k], b = r.points[k + 1]; const h = Math.abs(a.y - b.y) < 1e-6, v = Math.abs(a.x - b.x) < 1e-6; if (h !== v) segs.push({ t, k, a, b, h }) } })
  const hs = segs.filter(s => s.h), vs = segs.filter(s => !s.h)
  const bridgesBySeg = new Map<string, Bridge[]>()
  const hops = (s: Seg, p: GPoint) => { const id = `${s.t}:${s.k}`; bridgesBySeg.set(id, [...(bridgesBySeg.get(id) ?? []), p]) }
  const lower = (i: number, j: number) => spread[i].priority < spread[j].priority || (spread[i].priority === spread[j].priority && i > j)
  for (const H of hs) for (const V of vs) {
    if (H.t === V.t) continue
    const x = V.a.x, y = H.a.y
    const x1 = Math.min(H.a.x, H.b.x), x2 = Math.max(H.a.x, H.b.x), y1 = Math.min(V.a.y, V.b.y), y2 = Math.max(V.a.y, V.b.y)
    if (x > x1 + 1e-6 && x < x2 - 1e-6 && y > y1 + 1e-6 && y < y2 - 1e-6) hops(lower(H.t, V.t) ? H : V, { x, y })
  }
  // 207 (RULING-r2): below z 1 a hop keeps the keep-out too. It bows toward whichever side of its leg has more room to the
  // nearest card, and shrinks (to half) where even that side is short; at z ≥ 1 every hop is release219's (bows up/left).
  // Verifier C's 1.1 px at the founder zoom was a hop bowing toward Tom R., not the route (22.85 world px off him).
  const keepWorld = Math.max(minimum, MARGIN + extra, deferred.size ? fallbackKeep : 0)
  const shaped = (s: Seg, p: GPoint): Bridge => {
    if (!keepWorld) return p
    let lo = Infinity, hi = Infinity // room below / above the line (−x/+x on a vertical leg, −y/+y on a horizontal one)
    for (const o of obstacles) {
      const [oLo, oHi, oMin, oMax] = s.h ? [o.left, o.right, o.top, o.bottom] : [o.top, o.bottom, o.left, o.right]
      const at = s.h ? p.x : p.y, c = s.h ? p.y : p.x
      if (oHi <= at - bridge - keepWorld || oLo >= at + bridge + keepWorld || (oMin < c && oMax > c)) continue // a card past the hop's ends but within the keep-out counts
      if (oMin >= c) hi = Math.min(hi, oMin - c); else lo = Math.min(lo, c - oMax)
    }
    const up = lo >= hi, room = up ? lo : hi // "up" = the default bow (−y / −x)
    return { ...p, flip: !up, r: Math.min(bridge, Math.max(0, room - keepWorld)) }
  }
  for (const [id, list] of bridgesBySeg) { const [t, k] = id.split(':').map(Number); const s = segs.find(u => u.t === t && u.k === k)!; bridgesBySeg.set(id, list.map(p => shaped(s, p))) }
  const out = new Map<string, Trace>()
  spread.forEach((r, t) => {
    const bridges: GPoint[] = []
    for (let k = 0; k + 1 < r.points.length; k++) bridges.push(...(bridgesBySeg.get(`${t}:${k}`) ?? []).map(b => ({ x: b.x, y: b.y })))
    const longest = r.points.slice(1).map((b, i) => ({ a: r.points[i], b, length: Math.abs(b.x - r.points[i].x) + Math.abs(b.y - r.points[i].y) })).sort((a, b) => b.length - a.length)[0]
    const q = byKey.get(r.key)!
    const near = (box: Rect, p: GPoint) => box.left >= p.x - corner * 2 && box.right <= p.x + corner * 2 && box.top >= p.y - corner * 2 && box.bottom <= p.y + corner * 2
    const paintObstacles = [q.from, q.to, ...q.obstacles]
    const paintKeep = deferred.get(r.key)?.keep ?? minimum
    const safePaint = (box: Rect) => !paintObstacles.some(o => {
      const port = (sameRect(o, q.from) && near(box, r.points[0])) || (sameRect(o, q.to) && near(box, r.points.at(-1)!))
      return rectsOverlap(box, port ? o : grow(o, paintKeep))
    })
    if (curved && r.points.length >= 2) {
      // 385 r5, Wire style: Curved (the teaser's wire, by the founder's choice): one free curve between the SAME two ports the
      // router chose, leaving and arriving along the routed wire's own first and last legs. It goes where it goes: the
      // cards are painted over the wires, so a curve passes behind a card in its way. No bridges, no keep-out.
      const pts = curvePoints(r.points)
      out.set(r.key, { key: r.key, priority: r.priority, points: pts, bridges: [], label: pts[pts.length >> 1], d: pts.map((p, i) => `${i ? 'L' : 'M'}${+p.x.toFixed(2)},${+p.y.toFixed(2)}`).join(' ') })
      return
    }
    const d = tracePath(r.points, k => bridgesBySeg.get(`${t}:${k}`) ?? [], corner, bridge, safePaint)
    out.set(r.key, { key: r.key, priority: r.priority, points: r.points, bridges, label: longest ? { x: (longest.a.x + longest.b.x) / 2, y: (longest.a.y + longest.b.y) / 2 } : r.points[0], d })
  })
  for (const r of requests) if (!out.has(r.key)) {
    const result = deferred.get(r.key) ?? fallbackRoute(r, fallbackKeep, scope, minimum)
    if (result.state === 'enclosed' || (result.state === 'pending' && result.wasEnclosed)) out.set(r.key, blockedTrace(r, z))
    else out.set(r.key, { key: r.key, priority: r.priority ?? TRACE_IDLE, pending: true, points: [], d: '', label: { x: r.from.right, y: (r.from.top + r.from.bottom) / 2 }, bridges: [] })
  }
  return out
}

/** A hop on a trace: where it crosses, and (207, below z 1) its own radius cap and whether it bows down/right instead. */
export type Bridge = GPoint & { r?: number; flip?: boolean }
/** Path data for an orthogonal polyline: `Q` corners of radius ≤ `corner` (each leg keeps at least half of itself), and
 *  `A` half-circle bridges of radius ≤ `bridge` at the given points along each segment. Every corner's control point and
 *  every arc end lies on the polyline, so a reader that keeps M/L/Q/A coordinates recovers the straight geometry. */
export function tracePath(points: GPoint[], bridgesOf: (segment: number) => Bridge[], corner: number, bridge: number, safePaint?: (bounds: Rect) => boolean): string {
  if (points.length < 2) return points.length ? `M${fmt(points[0])}` : ''
  const legs = points.slice(1).map((b, i) => { const dx = b.x - points[i].x, dy = b.y - points[i].y, len = Math.abs(dx) + Math.abs(dy); return { a: points[i], b, len, ux: len ? Math.sign(dx) : 0, uy: len ? Math.sign(dy) : 0 } })
  const bounds = (a: GPoint, b: GPoint): Rect => ({ left: Math.min(a.x, b.x), right: Math.max(a.x, b.x), top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y) })
  const radiusAt = (i: number) => {
    if (i < 0 || i >= legs.length - 1) return 0
    const a = legs[i], b = legs[i + 1], r = Math.max(0, Math.min(corner, a.len / 2, b.len / 2))
    const box = bounds({ x: a.b.x - a.ux * r, y: a.b.y - a.uy * r }, { x: a.b.x + b.ux * r, y: a.b.y + b.uy * r })
    return safePaint && !safePaint(box) ? 0 : r
  }
  let d = `M${fmt(points[0])}`
  legs.forEach((leg, i) => {
    const rIn = radiusAt(i - 1), rOut = radiusAt(i)
    const at = (t: number) => ({ x: leg.a.x + leg.ux * t, y: leg.a.y + leg.uy * t })
    let pos = rIn
    // Bridges along this leg, in travel order, each kept clear of the corners and of each other.
    const ts = bridgesOf(i).map(p => ({ t: Math.abs(p.x - leg.a.x) + Math.abs(p.y - leg.a.y), cap: p.r ?? bridge, flip: !!p.flip })).sort((u, v) => u.t - v.t)
    for (const { t, cap, flip } of ts) {
      const r = Math.min(bridge, cap, (t - pos) / 2, (leg.len - rOut - t) / 2)
      if (r < 0.5) continue
      // The hop bows up for horizontal legs and left for vertical ones, whichever way the leg runs (207: or the other way,
      // `flip`, where that side has more room to the nearest card).
      const sweep = (leg.ux !== 0 ? (leg.ux > 0 ? 1 : 0) : (leg.uy > 0 ? 0 : 1)) ^ (flip ? 1 : 0)
      const box = bounds(at(t - r), at(t + r))
      if (leg.ux !== 0) { if (flip) box.bottom += r; else box.top -= r } else { if (flip) box.right += r; else box.left -= r }
      if (safePaint && !safePaint(box)) continue
      d += ` L${fmt(at(t - r))} A${r},${r} 0 0 ${sweep} ${fmt(at(t + r))}`
      pos = t + r
    }
    if (rOut > 0) { const next = legs[i + 1]; d += ` L${fmt(at(leg.len - rOut))} Q${fmt(leg.b)} ${fmt({ x: leg.b.x + next.ux * rOut, y: leg.b.y + next.uy * rOut })}` }
    else d += ` L${fmt(leg.b)}`
  })
  return d
}

/** The straight polyline back out of a painted `d` (M/L/Q/A): corners are the Q control points, arc ends stay on the line. */
export function polylineOf(d: string): GPoint[] {
  const out: GPoint[] = []
  for (const m of d.matchAll(/([MLQA])([^MLQA]*)/g)) {
    const nums = m[2].trim().split(/[\s,]+/).filter(Boolean).map(Number)
    if (m[1] === 'A') out.push({ x: nums[5], y: nums[6] })
    else for (let i = 0; i + 1 < nums.length; i += 2) out.push({ x: nums[i], y: nums[i + 1] })
  }
  // Drop the collinear intermediates so tests see the true bends only.
  const kept: GPoint[] = []
  for (const p of out) {
    const a = kept[kept.length - 2], b = kept[kept.length - 1]
    if (a && b && ((Math.abs(a.x - b.x) < 1e-6 && Math.abs(b.x - p.x) < 1e-6) || (Math.abs(a.y - b.y) < 1e-6 && Math.abs(b.y - p.y) < 1e-6))) kept[kept.length - 1] = p
    else kept.push(p)
  }
  return kept
}

/** Checks a set of traces the way the harness checker and the tests do. */
export interface TraceAudit { overlaps: number; underCards: number; sharedPorts: number; diagonal: number; crossings: number; unbridged: number; minPitch: number | null }
export function auditTraces(traces: Trace[], painted: GRect[]): TraceAudit {
  type S = { t: number; a: GPoint; b: GPoint; h: boolean; v: boolean; end: boolean }
  const segs: S[] = []
  traces.forEach((tr, t) => { for (let k = 0; k + 1 < tr.points.length; k++) { const a = tr.points[k], b = tr.points[k + 1]; if (Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6) continue; segs.push({ t, a, b, h: Math.abs(a.y - b.y) < 1e-6, v: Math.abs(a.x - b.x) < 1e-6, end: k === 0 || k + 2 === tr.points.length }) } })
  let overlaps = 0, crossings = 0, unbridged = 0
  const pitches: number[] = []
  const lo = (s: S) => s.h ? Math.min(s.a.x, s.b.x) : Math.min(s.a.y, s.b.y), hi = (s: S) => s.h ? Math.max(s.a.x, s.b.x) : Math.max(s.a.y, s.b.y), c = (s: S) => s.h ? s.a.y : s.a.x
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const s = segs[i], u = segs[j]; if (s.t === u.t) continue
    if ((s.h && u.h) || (s.v && u.v)) {
      const span = Math.min(hi(s), hi(u)) - Math.max(lo(s), lo(u))
      if (span <= 0.5) continue
      if (Math.abs(c(s) - c(u)) < 0.5) overlaps++; else pitches.push(Math.abs(c(s) - c(u)))
    } else if ((s.h && u.v) || (s.v && u.h)) {
      const H = s.h ? s : u, V = s.h ? u : s, x = V.a.x, y = H.a.y
      if (x > lo(H) + 0.5 && x < hi(H) - 0.5 && y > lo(V) + 0.5 && y < hi(V) - 0.5) { crossings++; if (!traces[H.t].bridges.some(p => Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6) && !traces[V.t].bridges.some(p => Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6)) unbridged++ }
    }
  }
  const ends = traces.flatMap((t, i) => [t.points[0], t.points[t.points.length - 1]].map(q => ({ i, q })))
  let sharedPorts = 0
  for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) if (ends[i].i !== ends[j].i && Math.hypot(ends[i].q.x - ends[j].q.x, ends[i].q.y - ends[j].q.y) < 0.5) sharedPorts++
  const diagonal = segs.filter(s => !s.h && !s.v).length
  const underCards = segs.filter(s => painted.some(r => segmentHitsRect(s.a, s.b, { left: r.left + 0.5, top: r.top + 0.5, right: r.right - 0.5, bottom: r.bottom - 0.5 }))).length
  return { overlaps, underCards, sharedPorts, diagonal, crossings, unbridged, minPitch: pitches.length ? Math.min(...pitches) : null }
}
