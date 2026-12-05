import { LANE_GAP, spreadLanes } from './home-layout-graph'
import type { HomeMapNode, HomeMapLink } from './home-map-model'
import { workOwnerName } from './home-work-model'
import { CARD_BASE_H, cardWidth, legacyCardWidth } from './home/card-width'
import { isLeadCard } from './home/lead-card'
export type Rect = { left: number; top: number; right: number; bottom: number }
type Point = { x: number; y: number }
/** Distance along the actual polyline, including every bend. */
export function pointAlongRoute(points: Point[], fraction: number): Point {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y))
  let remaining = lengths.reduce((sum, n) => sum + n, 0) * Math.max(0, Math.min(1, fraction))
  for (let i = 0; i < lengths.length; i++) {
    if (remaining <= lengths[i] && lengths[i] > 0) { const t = remaining / lengths[i]; return { x: points[i].x + (points[i + 1].x - points[i].x) * t, y: points[i].y + (points[i + 1].y - points[i].y) * t } }
    remaining -= lengths[i]
  }
  return points.at(-1) ?? { x: 0, y: 0 }
}
/** Width of a collapsed group container, in world units: its header (chevron, grip, name, counts) and no body. */
export const COLLAPSED_GROUP_WIDTH = 296
/** §11b: a SIZED group's header strip needs this much (x-relative right edge) — its content, not its layout column. */
export const GROUP_HEADER_MIN_RIGHT = 16 + COLLAPSED_GROUP_WIDTH + 8
/** L7 r2: a group the arrangement sized (hug) may be as narrow as one card plus its 8 px padding (240 from the strip's
 *  left); the header name ellipsizes (§18.0). */
export const GROUP_HUG_MIN_RIGHT = 16 + 240
export const collapsedGroupBox = (x: number, y: number, width = 640): Rect => ({ left: x + 16, right: x + 16 + Math.min(COLLAPSED_GROUP_WIDTH, width - 24), top: y - 8, bottom: y + 36 })
/** A card's world width from the name it draws (the same `workOwnerName` the card prints). */
const ownerName = (n: HomeMapNode) => workOwnerName(n.agent ?? { paneId: n.node?.paneId, title: n.title })
/** 331: a card in a group's slot is drawn at its cell's width (a longer name truncates); the slot never widens for a name. */
export const cardWidthOf = (n: HomeMapNode, lead: boolean): number => n.cellWidth ?? cardWidth(ownerName(n), lead)
// 335 r5: a pair drawn in Leads is painted as the agent it is (r4: not prominent), so its slot is an agent's too (home/lead-card).
export { isLeadCard } from './home/lead-card'

/**
 * SAVED-CARD ANCHOR CONTRACT (209 r3; PM rulings 25 Sep, tmp/next191/209-type-ramp/RULING-REST.md + addendum): a saved
 * card's TOP-LEFT never changes at rest. Any width change (name size, a reserved glyph slot, a rename, new chrome) is a size
 * change, not a move: the left and top edges hold and only the right edge moves.
 *
 * A saved anchor stays the card's CENTRE, saved together with the width it was drawn at (`w` on the layout entry):
 * - `w` > 0: the card was `w` wide when saved;
 * - `w` unset: a legacy entry (founder ≤ 219): it was `legacyCardWidth` wide (frozen formula, no run glyph: r4, a legacy
 *   width is a constant of the entry, never live state, so a step starting or ending never moves its left edge);
 * - `w` = 0: placed before the card was ever drawn (`placeNewCard`): its centre is where it was put, at any width.
 * `anchoredCardX` is the one place that turns a saved centre into the drawn one. Every write that stores where a card is
 * DRAWN stores `w: anchorWidth(n)` with it; a translation (drag delta, push, drift) keeps the entry's `w`. Cards of kinds
 * whose width does not follow content (runs, group headers) have no `w` and are drawn at their saved centre.
 */
export const anchorWidth = (n: HomeMapNode): number | undefined => n.kind === 'agent' || n.kind === 'node' ? cardWidthOf(n, isLeadCard(n)) : undefined
/** The width a saved card was drawn at when its anchor was saved; `undefined` for kinds that are not width-anchored. */
export function savedCardWidth(n: HomeMapNode, w: number | undefined): number | undefined {
  const now = anchorWidth(n)
  return now === undefined || w === 0 ? now : w ?? legacyCardWidth(ownerName(n), isLeadCard(n), false)
}
export function anchoredCardX(n: HomeMapNode, x: number, w: number | undefined): number {
  const now = anchorWidth(n), saved = savedCardWidth(n, w)
  return now === undefined || saved === undefined ? x : x + (now - saved) / 2
}
export function contentBox(n: HomeMapNode): Rect {
  // A collapsed group is the same container at header height (141, Addendum 9), compact rather than a full-width line.
  if (n.kind === 'group') return collapsedGroupBox(n.x, n.y, n.group?.width)
  if (n.kind === 'run') return { left: n.x - 34, right: n.x + 224, top: n.y - 74, bottom: n.y + 74 + (n.detailHeight ?? 0) }
  const lead = isLeadCard(n)
  // R-NAME: as wide as its full name at the card's text size, in world units (`card-width.ts`); 258 / 224 at least.
  // 209 r2 (K13; PM ruling (a) on D1): the slot a card takes in pack and hug is the box it is PAINTED at, its class box.
  // The inline-summary reserve below it (`detailHeight`) is not part of it: auto-sized boxes hug the smaller cards.
  const halfWidth = cardWidthOf(n, !!lead) / 2, halfHeight = (n.cardSlotHeight ?? (lead ? CARD_BASE_H.lead : CARD_BASE_H.worker)) / 2
  return { left: n.x - halfWidth, right: n.x + halfWidth, top: n.y - halfHeight, bottom: n.y + halfHeight }
}
/** The slot a card held on a SAVED layout (209 r2/r4): its class box plus the inline-summary reserve saved below it.
 *  Only the at-rest settle reads it (home-layout-settle.ts), so a founder's saved layout opens with every card where it
 *  was (PM ruling: no card moves at rest; box extents and fresh arranges follow the class box, `contentBox`). */
/** 209 r4 (PM ruling 25 Sep 23:50: settle never moves a saved card, whether it grows or shrinks): the slot is also as WIDE
 *  as the card was when saved (`savedWidth`, from its left edge), so no width change (type ramp, a reserved glyph slot, a
 *  rename) changes what settle stacks, pulls or pushes. Only the drawn box (`contentBox`) follows the new width. */
export function restingSlot(n: HomeMapNode): Rect {
  const b = contentBox(n)
  if (n.kind !== 'agent' && n.kind !== 'node') return b
  return { ...b, right: n.savedWidth === undefined ? b.right : b.left + n.savedWidth, bottom: b.bottom + (n.detailHeight ?? 0) }
}
export function crosses(a: Point, b: Point, r: Rect): boolean {
  return a.x === b.x ? a.x > r.left && a.x < r.right && Math.max(a.y, b.y) > r.top && Math.min(a.y, b.y) < r.bottom : a.y > r.top && a.y < r.bottom && Math.max(a.x, b.x) > r.left && Math.min(a.x, b.x) < r.right
}
export type Route = { d: string; points: Point[]; label: Point }

/** FNV-1a, 32-bit hex: a content key for geometry, not a security hash. */
function geometryHash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return `${text.length.toString(36)}-${(h >>> 0).toString(16)}`
}
const rectKey = (r: Rect) => `${r.left},${r.top},${r.right},${r.bottom}`
/** Routing is pure in (from, to, obstacles), and the Home map re-renders on
 * every 2 s poll while agents work — with the same geometry nearly every
 * time. Each route is remembered by the hash of the obstacles in its window
 * plus its two endpoints. Routes are shared objects: callers read them and
 * never mutate them. */
const routes = new Map<string, Route | undefined>()
const ROUTE_CACHE_MAX = 2048
/** World px past the two cards' bounding box that a route may use (gutter detours). */
export const ROUTE_WINDOW = 480
/** Test hook. */
export function __resetRouteCache(): void { routes.clear() }
/** 355 test hook: the route cache's size and bound. */
export const __routeCacheSize = () => routes.size
export { ROUTE_CACHE_MAX }

/** Orthogonal routes through free gutters. If no safe simple route exists, the
 * recorded connection stays accessible in the inspector instead of crossing content. */
export function routeOutside(from: Rect, to: Rect, obstacles: Rect[]): Route | undefined {
  // HW#110: a route depends only on the obstacles inside its window (the two cards' bounding box, ROUTE_WINDOW out),
  // so a card moved elsewhere leaves this wire's cached route valid — only the traces its window touches re-route.
  const w = { left: Math.min(from.left, to.left) - ROUTE_WINDOW, top: Math.min(from.top, to.top) - ROUTE_WINDOW, right: Math.max(from.right, to.right) + ROUTE_WINDOW, bottom: Math.max(from.bottom, to.bottom) + ROUTE_WINDOW }
  const local = obstacles.filter(r => r.right > w.left && r.left < w.right && r.bottom > w.top && r.top < w.bottom)
  const key = `${geometryHash(local.map(rectKey).join(';'))}|${rectKey(from)}|${rectKey(to)}`
  if (routes.has(key)) return routes.get(key)
  const route = computeRoute(from, to, local)
  if (routes.size >= ROUTE_CACHE_MAX) routes.delete(routes.keys().next().value!)
  routes.set(key, route)
  return route
}

function computeRoute(from: Rect, to: Rect, obstacles: Rect[]): Route | undefined {
  const ports = (r: Rect): Point[] => [{ x: r.left, y: (r.top + r.bottom) / 2 }, { x: r.right, y: (r.top + r.bottom) / 2 }, { x: (r.left + r.right) / 2, y: r.top }, { x: (r.left + r.right) / 2, y: r.bottom }]
  const xs = obstacles.length > 160 ? [Math.min(...obstacles.map(r => r.left)) - 14, Math.max(...obstacles.map(r => r.right)) + 14] : [...new Set(obstacles.flatMap(r => [r.left - 14, r.right + 14]))]
  const ys = obstacles.length > 160 ? [Math.min(...obstacles.map(r => r.top)) - 14, Math.max(...obstacles.map(r => r.bottom)) + 14] : [...new Set(obstacles.flatMap(r => [r.top - 14, r.bottom + 14]))]
  const candidates: Point[][] = []
  for (const a of ports(from)) for (const b of ports(to)) {
    candidates.push([a, { x: a.x, y: b.y }, b], [a, { x: b.x, y: a.y }, b])
    for (const x of xs) candidates.push([a, { x, y: a.y }, { x, y: b.y }, b])
    for (const y of ys) candidates.push([a, { x: a.x, y }, { x: b.x, y }, b])
  }
  const length = (p: Point[]) => p.slice(1).reduce((n, b, i) => n + Math.abs(b.x - p[i].x) + Math.abs(b.y - p[i].y), 0)
  // A wire leaves and enters its card at a right angle to the edge (hr-live-2 §4): a first or last segment that
  // runs ALONG the edge would be lane-shifted off the painted rect later (§7 lanes), and hugs the card besides.
  // Side ports (index 0, 1) leave horizontally, top/bottom ports vertically; a zero-length port segment is fine.
  const sidePort = (r: Rect, p: Point) => p.y === (r.top + r.bottom) / 2 && (p.x === r.left || p.x === r.right)
  const leavesSquare = (p: Point[]) => {
    const a = p[0], a2 = p[1], b = p[p.length - 1], b2 = p[p.length - 2]
    const okA = sidePort(from, a) ? Math.abs(a2.y - a.y) < 1e-6 : Math.abs(a2.x - a.x) < 1e-6
    const okB = sidePort(to, b) ? Math.abs(b2.y - b.y) < 1e-6 : Math.abs(b2.x - b.x) < 1e-6
    return okA && okB
  }
  // Length once per candidate, not once per comparison (a sort compares each
  // candidate ~log2(640) times).
  const ranked = candidates.map(p => ({ p, length: length(p), square: leavesSquare(p) })).sort((a, b) => Number(b.square) - Number(a.square) || a.length - b.length)
  const clear = ({ p }: { p: Point[] }) => p.slice(1).every((b, i) => !obstacles.some(r => crosses(p[i], b, r)))
  const points = (ranked.find(c => c.square && clear(c)) ?? ranked.find(clear))?.p
  if (!points) return undefined
  const segments = points.slice(1).map((b, i) => ({ a: points[i], b, length: Math.abs(b.x - points[i].x) + Math.abs(b.y - points[i].y) })).sort((a, b) => b.length - a.length)
  const longest = segments[0]
  return { points, d: points.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' '), label: { x: (longest.a.x + longest.b.x) / 2, y: (longest.a.y + longest.b.y) / 2 } }
}
export function projectTraffic(nodes: HomeMapNode[], links: HomeMapLink[]) {
  const pairs = new Map<string, { key: string; from: string; to: string; count: number; unresolved: number; links: HomeMapLink[] }>()
  for (const link of links) {
    if (link.kind !== 'message') continue
    const from = nodes.find(n => n.id === link.from)?.projectKey, to = nodes.find(n => n.id === link.to)?.projectKey
    if (!from || !to || from === to) continue
    const [left,right]=[from,to].sort()
    const key = JSON.stringify([left,right]), pair = pairs.get(key) ?? { key, from:left, to:right, count: 0, unresolved: 0, links: [] }
    pair.count += link.count ?? 0; pair.unresolved += link.unresolved ?? 0; pair.links.push(link); pairs.set(key, pair)
  }
  return [...pairs.values()]
}

/** Reserve inline summary space for every card, independently of selection.
 * Existing anchors and neighboring shapes bound the reserve; selection only
 * changes which content occupies it, never any card/container geometry.
 * 209 r2: the reserve is no longer painted (K13) nor part of any slot (`contentBox`). It survives only as a SAVED value on
 * layouts made before, where `restingSlot` keeps their containers stacked where they were. A card without one gets 0. */
export function inlineSelectionModel<T extends { nodes: HomeMapNode[]; groups: Array<{x?:number;y:number;width?:number}> }>(model:T, _selected?:string):T {
 return {...model,nodes:model.nodes.map(node=>node.kind==='group'||node.detailHeight!==undefined?node:{...node,detailHeight:0})}
}

/** Circuit traces (§7): every drawn wire routed as today (orthogonal, around cards and headers), then
 *  the set is spread into lanes so parallel wires sit side by side instead of on top of each other.
 *  Pure over the requests; the per-wire routing stays cached. */
export function traceRoutes(requests: Array<{ key: string; from: Rect; to: Rect; obstacles: Rect[] }>, laneGap = LANE_GAP): Map<string, Route> {
  const routed = requests.flatMap(r => { const route = routeOutside(r.from, r.to, r.obstacles); return route ? [{ key: r.key, points: route.points }] : [] })
  const out = new Map<string, Route>()
  const obstacles = [...new Set(requests.flatMap(r => r.obstacles))]
  for (const r of spreadLanes(routed, laneGap, obstacles)) out.set(r.key, fromPoints(r.points))
  return out
}
function fromPoints(points: Point[]): Route {
  const segments = points.slice(1).map((b, i) => ({ a: points[i], b, length: Math.abs(b.x - points[i].x) + Math.abs(b.y - points[i].y) })).sort((a, b) => b.length - a.length)
  const longest = segments[0] ?? { a: points[0], b: points[0] }
  return { points, d: points.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' '), label: { x: (longest.a.x + longest.b.x) / 2, y: (longest.a.y + longest.b.y) / 2 } }
}
