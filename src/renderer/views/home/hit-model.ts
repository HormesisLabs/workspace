import type { Rect } from './drawn-geometry'

/**
 * "What you see is what you click" (founder, 16 Sep; BRIEF §6). The hit model lists every rect on the Home map
 * that can take a pointer, from the SAME geometry the paint uses (`drawnCardRect` for members, the container
 * boxes, header strips and grips as drawn). It is the source of the `?hit` debug overlay and of the fixture
 * test: no hittable rect without a painted one, and no two hittable rects overlap unless one nests the other.
 */
export type HitKind = 'member' | 'group-header' | 'project-header' | 'container' | 'grip' | 'handle' | 'chevron'

export interface HitRect {
  key: string
  kind: HitKind
  rect: Rect
  /** The hit rect this one is allowed to overlap: a member's group, a header's or grip's container, a group's project. */
  parent?: string
  /** False when the element exists in the model but draws nothing at this stop (massed follower, faded to 0):
   *  such an element must not take pointer events, and the overlay draws it hatched so the gap is visible. */
  painted: boolean
  label?: string
}

const EPS = 0.5
export const rectsOverlap = (a: Rect, b: Rect) => a.left < b.right - EPS && b.left < a.right - EPS && a.top < b.bottom - EPS && b.top < a.bottom - EPS

/** True when `a` is an ancestor of `b` (or the reverse) through `parent` links. */
export function nested(a: HitRect, b: HitRect, byKey: Map<string, HitRect>): boolean {
  const up = (from: HitRect, to: HitRect) => { let p = from.parent; const seen = new Set<string>(); while (p && !seen.has(p)) { if (p === to.key) return true; seen.add(p); p = byKey.get(p)?.parent } return false }
  return up(a, b) || up(b, a)
}

export interface HitConflicts { unpainted: HitRect[]; overlaps: Array<[HitRect, HitRect]> }

const isHeader = (r: HitRect) => r.kind === 'group-header' || r.kind === 'project-header'
/** The §6 violations in a hit set. Unpainted rects are listed (they must be non-hittable in the DOM). Overlaps
 *  exclude parent/child nesting, and a container's edge band under a header: the band is 10 screen px either side
 *  of a painted boundary line and headers paint above bands everywhere (HomeActivityMap hit order), so where they
 *  share a pixel the header takes the pointer, exactly as it takes the paint. A group's collapse control (201) is the
 *  top layer by design — a 24 screen px square that may reach past its header onto a link, port or card — so where it
 *  shares a pixel with anything it takes the pointer, again exactly as it takes the paint. */
export function hitConflicts(rects: HitRect[]): HitConflicts {
  const byKey = new Map(rects.map(r => [r.key, r]))
  const hittable = rects.filter(r => r.painted)
  const overlaps: Array<[HitRect, HitRect]> = []
  for (let i = 0; i < hittable.length; i++) for (let j = i + 1; j < hittable.length; j++) {
    const a = hittable[i], b = hittable[j]
    if (!rectsOverlap(a.rect, b.rect) || nested(a, b, byKey)) continue
    if ((a.kind === 'container' && isHeader(b)) || (b.kind === 'container' && isHeader(a))) continue
    if (a.kind === 'chevron' || b.kind === 'chevron') continue
    overlaps.push([a, b])
  }
  return { unpainted: rects.filter(r => !r.painted), overlaps }
}

/** Is the `?hit` overlay on: `?hit` in the page URL, or `localStorage['hw.home.debug.hit'] = '1'`. */
export const HIT_DEBUG_KEY = 'hw.home.debug.hit'
export function hitOverlayEnabled(): boolean {
  try { if (/[?&]hit(?:=|&|$)/.test(location.search) || /[?&]hit(?:=|&|$)/.test(location.hash)) return true } catch { /* no location */ }
  try { return localStorage.getItem(HIT_DEBUG_KEY) === '1' } catch { return false }
}

// ── Regions (L3 cad-selection-gestures): what a marquee rectangle or a lasso polygon covers ──────────────────────
// Pure geometry over painted rects, shared by marquee (rect), lasso (polygon, the agent's tool) and ⌘A (the viewport).
export interface Point { x: number; y: number }
/** A selection region answers the two questions the selection rule asks of every painted rect. */
export interface Region { contains(r: Rect): boolean; touches(r: Rect): boolean }

export const rectContains = (outer: Rect, inner: Rect) => inner.left >= outer.left && inner.right <= outer.right && inner.top >= outer.top && inner.bottom <= outer.bottom
export const rectTouches = (a: Rect, b: Rect) => a.right >= b.left && a.left <= b.right && a.bottom >= b.top && a.top <= b.bottom
export const rectFromPoints = (from: Point, to: Point): Rect => ({ left: Math.min(from.x, to.x), right: Math.max(from.x, to.x), top: Math.min(from.y, to.y), bottom: Math.max(from.y, to.y) })
export const rectRegion = (from: Point, to: Point): Region => { const R = rectFromPoints(from, to); return { contains: (r) => rectContains(R, r), touches: (r) => rectTouches(R, r) } }

/** Even-odd point in polygon; a point on an edge counts as inside. */
export function pointInPolygon(p: Point, poly: Point[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j]
    if (onSegment(p, a, b)) return true
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}
const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
const onSegment = (p: Point, a: Point, b: Point) => Math.abs(cross(a, b, p)) < 1e-9 && p.x >= Math.min(a.x, b.x) - 1e-9 && p.x <= Math.max(a.x, b.x) + 1e-9 && p.y >= Math.min(a.y, b.y) - 1e-9 && p.y <= Math.max(a.y, b.y) + 1e-9
export function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true
  return onSegment(a, c, d) || onSegment(b, c, d) || onSegment(c, a, b) || onSegment(d, a, b)
}
const corners = (r: Rect): Point[] => [{ x: r.left, y: r.top }, { x: r.right, y: r.top }, { x: r.right, y: r.bottom }, { x: r.left, y: r.bottom }]
const edges = (pts: Point[]): Array<[Point, Point]> => pts.map((p, i) => [p, pts[(i + 1) % pts.length]] as [Point, Point])
/** The polygon touches the rect: a corner inside the polygon, a vertex inside the rect, or crossing edges. */
export function polygonTouchesRect(poly: Point[], r: Rect): boolean {
  if (poly.length < 3) return false
  if (corners(r).some((c) => pointInPolygon(c, poly))) return true
  if (poly.some((p) => p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom)) return true
  const re = edges(corners(r))
  return edges(poly).some(([a, b]) => re.some(([c, d]) => segmentsIntersect(a, b, c, d)))
}
/** The polygon contains the rect: every corner inside and no polygon edge cuts through it. */
export function polygonContainsRect(poly: Point[], r: Rect): boolean {
  if (poly.length < 3 || !corners(r).every((c) => pointInPolygon(c, poly))) return false
  const re = edges(corners(r))
  return !edges(poly).some(([a, b]) => re.some(([c, d]) => segmentsIntersect(a, b, c, d) && !(onSegment(c, a, b) && onSegment(d, a, b))))
}
export const polygonRegion = (poly: Point[]): Region => ({ contains: (r) => polygonContainsRect(poly, r), touches: (r) => polygonTouchesRect(poly, r) })
