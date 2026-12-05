import { editSignature, membershipSignature } from './home/geometry-document'
import { unionArea } from './home/void-metric'
import { GROUP_HUG_MIN_RIGHT, collapsedGroupBox, contentBox } from './home-traffic'
import { CARD_BASE_H, CARD_BASE_W } from './home/card-width'
import { arrangeHome, arrangeSaved, cardUrgency, emptyLayout, headerLayoutKey, nodeLayoutKey, settleLegacyProjection, slotCells, unpushed, type FitMode, type GroupSlot, type HomeLayout, type Point } from './home-layout'
import { TREE_GAPS } from './home-tree-metrics'
import { homeContainers, type HomeContainer } from './home-containers'
import { fitCardsOf, groupMembers, homeCompress, membersFloor } from './home-compress'
import { handPlacedProject } from './home/project-position'
import { compactProjects, placement, strictProjects, slotBox, slotCellWidth, slotFor, SLOT_ROW } from './home/group-slots'
export { COMPRESS_MIN_SCALE, compressLod, fitModeOf, homeCompress, type CompressLod, type HomeCompression } from './home-compress'
import type { HomeMapModel, HomeMapNode } from './home-map-model'
import { connectionOrder, flowGeometry, greedyPlace, layerOrder, liftEdges, linkWeight, routeOrthogonal, sweep, wireCost, wireMetrics, type GBox, type LayoutEdge, type LayoutRoute, type RouteRequest, type WireMetrics, spreadLanes } from './home-layout-graph'
export type { LayoutEdge, LayoutRoute, WireMetrics } from './home-layout-graph'

/** Pure Home layout engine: Auto-arrange, the two container fit modes, translation and
 * resize minimums. No DOM, clock or randomness: identical input gives identical output.
 * Geometry is world units; sizes of cards and text are never scaled, only positions and
 * container bounds change.
 *
 * Auto-arrange is connection-aware (a circuit layout) whenever the tree carries edges: cards
 * inside a group or run flow in layers (lead → workers → reviewers) with few crossings, idle and
 * unconnected cards go to a compact tray, groups/runs in a project and projects at the root are
 * placed to shorten weighted wires, and orthogonal routing hints are returned for every link.
 * Without edges it is exactly the size-only shelf packing. */

export type LayoutKind = 'project' | 'group' | 'run' | 'agent' | 'node'
export interface LayoutRect { left: number; top: number; right: number; bottom: number }
export interface LayoutItem {
  /** HomeLayout key (`header:[…]` / `node:[…]`); unique within a tree. */
  key: string
  /** 216b: an arrival drawn compressed in a held group; a write keeps its `arrival` flag. */
  keepArrival?: boolean
  kind: LayoutKind
  /** Current rendered rect: `contentBox` for cards, current bounds for containers. */
  rect: LayoutRect
  /** Containers: the header strip (project/group) or own card (run) the anchor belongs to. */
  head?: LayoutRect
  /** Displayed anchor (`HomeMapNode.x/y`, `HomeMapHeader.x/y`), when rendered. */
  anchor?: Point
  children?: LayoutItem[]
  /** Manual anchor: keeps its position relative to its parent's head (absolute at the root). */
  pinned?: boolean
  /** 266c: pinned by a hand placement only (no Inspector pin or lock; set when the caller passes `held`). An explicit arrange
   *  REFITS such a container where it stands instead of carrying it as a rigid block (`measure`). */
  hand?: boolean
  /** Children are not rendered; they move with the container and stay restorable. */
  collapsed?: boolean
  /** 331: a group's slot: a fixed-size block (its `rect`) that Arrange may move but never resizes or re-packs inside; its
   *  cards ride with it (they sit in the slot's cells). Unlike `pinned` it does not hold its place. */
  rigid?: boolean
  /** Not rendered (relevance-filtered, inside a collapsed ancestor, or a stale saved anchor).
   * Never contributes to bounds or packing; only follows its container's translation. */
  hidden?: boolean
  /** Leadership group, lead or coordinator card: first in its flow and anchored top-left among siblings. */
  lead?: boolean
  /** 266 B2: groups only — 2 a member needs the human, 1 one is working or waiting, else 0. An explicit tree arrange packs a
   *  project's groups most active first (then tallest first); incremental settling never reorders by it. */
  activity?: number
  /** How far display settling moved this item (drawn − saved anchor). A hidden member carries its container's,
   * so a write keeps it where it would be drawn relative to that container. */
  drift?: Point
}
/** `edges` connect keys at any depth; they are lifted to the level where their endpoints are siblings. */
export interface LayoutTree { items: LayoutItem[]; edges?: LayoutEdge[] }
/** Available canvas in screen pixels (dock and rails already excluded). */
export interface LayoutViewport { width: number; height: number
  /** A2: the part of it the camera frames after an Arrange: the map's HUD bands removed (the minimap's and the palette's,
   *  `chromeInsets`, as `frameArranged` gets them). The root rates its packings on this; the rest of the engine on the viewport. */
  frame?: { width: number; height: number } }
export interface LayoutOptions {
  /** Membership reconciliation can tidy automatically; it must not migrate the collision convention. */
  automatic?: boolean
  /** Which layout keys are anchored (manual positions, Inspector pins and locks); defaults to manual positions. */
  pinned?: (key: string) => boolean
  /** 266c (founder on release255: "auto arrange left the project containers huge, vertically"): the Inspector pins and locks.
   *  Given, an explicit arrange refits what only a HAND placement holds: a hand-placed container keeps its place, its hand-placed
   *  groups close up in their columns (x and order kept), its cards re-pack, and it hugs its visible content (a size the human
   *  resized it to before quiet agents folded no longer holds it). Unset: every pinned item is a rigid block, as before. */
  held?: (key: string) => boolean
  /** Preferred gap between siblings inside a container. */
  gap?: number
  /** Readable spacing floor used when content is fitted into a smaller container. */
  minGap?: number
  /** Gap between top-level items (projects). */
  rootGap?: number
  padding?: number
  /** Default head sizes when an item has no `head`. */
  head?: Partial<Record<LayoutKind, { width: number; height: number }>>
  /** Readable minimum footprint reserved per card. */
  minCard?: { width: number; height: number }
  /** Below this fit zoom the arrangement is reported as not readable on one screen. */
  minZoom?: number
  /** Aspect ratio (width / height) targeted inside containers. Defaults to the viewport's, clamped. */
  containerAspect?: number
  /** Top-left of the arranged root area. Defaults to the top-left of the visible roots' headers (less padding). */
  origin?: Point
  /** Incremental arrange: only items new since `previous` (a prior arrangement's snapshot), resized
   * cards, and keys in `changed` are placed; everything else keeps its position. A container that
   * grows stays put and pushes, or moves, whichever displaces fewer cards. */
  incremental?: { previous?: LayoutSnapshot; changed?: Iterable<string> }
  /** Orthogonal routing hints for the tree's edges (default true). */
  routes?: boolean
  /** L7 cad-arrange-tree (founder 17 Sep, GAPS 7/13/14): inside a project the arrangement reads as a hierarchy —
   *  leads band on top, then the groups side by side with equal top edges, then runs and loose agents — packed to the
   *  density targets (`TREE`). `circuit` is the 152 traffic-packed arrangement. */
  mode?: 'circuit' | 'tree'
  /** A2 (358, A1 finding 2): a RE-arrange (the map was arranged before): among the root arrangements that fill the view about as
   *  well as the best one (`ROOT_FIT_SLACK`), the one that moves the projects least from where they stand wins. */
  stay?: boolean
}
/** Density targets of the tree arrangement (GAPS 14): gutters in world px, void ratios as fractions. */
export const TREE = { ...TREE_GAPS, projectVoidMax: .25, groupVoidMax: .15, groupHeadMin: 224, projectHeadMin: 272,
  /** A lead card's slot in the tree: room for the Mid working card (160×63 px at the Mid pack zoom 0.45) so a lead is
   *  never demoted to a chip for want of room (GAPS 12) — the saved card is 258×104; the rest is the emphasis' room. */
  leadsPerRow: 4, midZoom: 0.6 } as const // = the canvas floors (home-containers GROUP_HEADER_MIN_RIGHT − 16, PROJECT_HEADER_MIN_WIDTH − 8)
/** `rigid` (240A): a move carries the item as it is (`translate`: a drag, a nudge, a push). Only a placement that re-packs takes a
 *  card's class box as its slot (209 r2); a rigid one keeps the card's saved reserve, so a move never resizes what it carries. */
export interface Placement { rect: LayoutRect; head?: LayoutRect; dx: number; dy: number; rigid?: true }
export type Placements = Record<string, Placement>
export interface LayoutSnapshot { version: 1; rects: Record<string, LayoutRect>; heads: Record<string, LayoutRect> }
export interface ArrangeResult {
  placements: Placements
  bounds: LayoutRect
  aspect: number
  /** Zoom that shows every visible root in the viewport; the caller decides whether to use it. */
  fitZoom: number
  readable: boolean
  /** Sibling pairs that still overlap; only possible between pinned items the user overlapped. */
  conflicts: Array<[string, string]>
  undo: LayoutSnapshot
  /** Orthogonal wires (port stub → gutter waypoints → port stub) between the drawn cards each edge resolves to. */
  routes: LayoutRoute[]
  /** Edges with no orthogonal route clear of cards; the renderer keeps its own fallback for them. */
  unrouted: Array<{ from: string; to: string }>
  metrics: WireMetrics
}
export interface ReflowResult {
  placements: Placements
  bounds: LayoutRect
  gap: number
  columns: number
  /** Direct children that do not fit inside the bounds; the caller shows a collapsed summary. */
  overflow: string[]
  fits: boolean
}

const DEFAULTS = { gap: 16, minGap: 6, rootGap: 48, padding: 12, minCard: { width: 200, height: 80 }, minZoom: .4 }
/** Score weight of mean weighted wire length (in card diagonals) against the shape terms. */
/** Aspect (width / height) targeted for a project's groups (§7, ≈ 16:10) and the landscape band it is held in. */
export const PROJECT_ASPECT = 1.6
export const PROJECT_ASPECT_BAND: readonly [number, number] = [1.2, 1.8]
/** 266 B5 (FIX-BRIEF B, mobile-first): a map area narrower than this (a phone, a very narrow window) is portrait, and a
 *  landscape project there is wider than the screen at a readable zoom. Its projects take the viewport's own shape instead,
 *  groups stacked. Desktop areas keep the landscape band (684: an Arrange with the dock open packs for the map plus the dock). */
export const NARROW_MAP_PX = 600
/** A2 fix 2 (shape first, void second): how much a project's box outside its aspect band (log distance) weighs against void
 *  above the density bound (GAPS 23), in one fault. At .25 a column 2.7 × too tall (log 1) weighs as 25 points of void. */
export const PROJECT_SHAPE_FAULT = .25
/** A2 fix 2: the most void over the density bound (TREE.projectVoidMax, 25 %) a project's shape may buy: a project stays at
 *  most 35 % void. Past it density ranks first again. */
export const PROJECT_VOID_TRADE = .1
/** How far (log distance) a framed aspect lies outside `band`; 0 inside it. */
const offBand = (framed: number, band: readonly [number, number]) => framed < band[0] ? Math.log(band[0] / framed) : framed > band[1] ? Math.log(framed / band[1]) : 0
/** A2 fix 2: a project's rank keys after `over` (lower is better, in order): void past the trade (a constraint), the one fault
 *  (void over the bound plus PROJECT_SHAPE_FAULT × the distance outside the band), then void, then shape. One rule for the
 *  candidate packings (`consider`) and for the child re-shapes `measure` tries. */
const projectRank = (excess: number, off: number) => [Math.max(0, excess - PROJECT_VOID_TRADE), excess + PROJECT_SHAPE_FAULT * off, excess, off]
/** Whether rank `a` is ahead of rank `b` (lexicographic, within 1e-9). */
const rankAhead = (a: number[], b: number[]): boolean => { for (let i = 0; i < a.length; i++) { if (a[i] < b[i] - 1e-9) return true; if (a[i] > b[i] + 1e-9) return false } return false }
/** A2 (358, A1 finding 6): a project that has the map to itself takes the view's shape (its aspect, within this factor). */
export const ALONE_BAND = 1.25
/** A2 (358, A1 finding 2): root arrangements that fit the view at no less than (1 − this) × the best one's zoom are as good:
 *  then the one nearest the current arrangement wins on a re-arrange (`LayoutOptions.stay`), else the old score. */
export const ROOT_FIT_SLACK = .12
/** A2: the weight of the root's pull up-left (holes) against its shape and density terms. */
const ROOT_GRAVITY = .15
/** A2: the extra weight of the root's density (log of its bounds over its boxes' area), beside `shape`'s own. */
const ROOT_FILL = 2
/** A2: the weight of the root's reading order (Needs you, then working, then the rest), a share of pairs in [0, 1]. */
const ROOT_ORDER = .25
/** A2: the weight of the room left between neighbouring projects (`holes`, per box, in mean box sides). */
const ROOT_HOLES = 2
/** A2: under the floor, candidates within this share of the most shown on the first frame count as showing as much. */
const ROOT_SHOWN_SLACK = .03
/** The aspect band a project is held in for `viewport`. */
export function projectAspectBand(viewport: LayoutViewport): readonly [number, number] {
  const aspect = viewport.width > 0 && viewport.height > 0 ? viewport.width / viewport.height : 16 / 9
  return viewport.width > 0 && viewport.width < NARROW_MAP_PX && aspect < PROJECT_ASPECT_BAND[0] ? [Math.max(.3, aspect / 1.5), 1] : PROJECT_ASPECT_BAND
}
/** How hard the group grid holds its aspect against area waste: a tall single column must lose to a wider grid. */
const PROJECT_SHAPE = 2
const WIRE = .5
/** The same weight when placing groups/runs in a project and projects at the root. */
const PLACE_WIRE = 1
/** Gap between flow layers: room for the wires' vertical channels. */
const LAYER_GAP = 3
/** Fallback heads match what the canvas always draws for a 640-wide tile (see `homeLayoutTree`). */
const HEADS: Record<LayoutKind, { width: number; height: number }> = { project: { width: 632, height: 86 }, group: { width: 616, height: 44 }, run: { width: 258, height: 148 }, agent: { width: 0, height: 0 }, node: { width: 0, height: 0 } }
const STRIP = new Set<LayoutKind>(['project', 'group'])

const width = (r: LayoutRect) => r.right - r.left
const height = (r: LayoutRect) => r.bottom - r.top
const at = (x: number, y: number, w: number, h: number): LayoutRect => ({ left: x, top: y, right: x + w, bottom: y + h })
/** A2 r2: no rect of `taken` meets the box `w` × `h` at (x, y) within `margin` (`rectsOverlap` of `at(x, y, w, h)`, without
 *  building the rect: the packing searches test thousands of spots per Arrange). */
const clear = (taken: readonly LayoutRect[], x: number, y: number, w: number, h: number, margin: number) => {
  const right = x + w, bottom = y + h
  for (const o of taken) if (x < o.right + margin && o.left < right + margin && y < o.bottom + margin && o.top < bottom + margin) return false
  return true
}
const shift = (r: LayoutRect, dx: number, dy: number): LayoutRect => ({ left: r.left + dx, top: r.top + dy, right: r.right + dx, bottom: r.bottom + dy })
const inflate = (r: LayoutRect, p: number): LayoutRect => ({ left: r.left - p, top: r.top - p, right: r.right + p, bottom: r.bottom + p })
const union = (rs: LayoutRect[]): LayoutRect | undefined => rs.length ? { left: Math.min(...rs.map(r => r.left)), top: Math.min(...rs.map(r => r.top)), right: Math.max(...rs.map(r => r.right)), bottom: Math.max(...rs.map(r => r.bottom)) } : undefined
export const rectsOverlap = (a: LayoutRect, b: LayoutRect, margin = 0) => a.left < b.right + margin && b.left < a.right + margin && a.top < b.bottom + margin && b.top < a.bottom + margin
const validRect = (r: LayoutRect | undefined): r is LayoutRect => !!r && [r.left, r.top, r.right, r.bottom].every(Number.isFinite) && r.right >= r.left && r.bottom >= r.top

const settings = (o: LayoutOptions = {}) => ({ ...DEFAULTS, ...(o.mode === 'tree' ? { gap: TREE.groupGap, rootGap: TREE.rootGap, padding: TREE.padding, minCard: { width: 0, height: 0 } } : {}), ...o, minCard: { ...DEFAULTS.minCard, ...(o.mode === 'tree' ? { width: 0, height: 0 } : {}), ...o.minCard }, heads: { ...HEADS, ...o.head } })
type Settings = ReturnType<typeof settings>

/** A run card that only holds hidden members (a collapsed run) still packs as a card. */
const isContainer = (item: LayoutItem) => item.kind === 'project' || item.kind === 'group' || !!item.children?.some(c => !c.hidden)
/** Only rendered children with real geometry count. Hidden and stale anchors never do. */
const visibleChildren = (item: LayoutItem) => item.collapsed ? [] : (item.children ?? []).filter(c => !c.hidden && validRect(c.rect))
const hiddenChildren = (item: LayoutItem) => { const shown = new Set(visibleChildren(item)); return (item.children ?? []).filter(c => !shown.has(c)) }
function headOf(item: LayoutItem, s: Settings): LayoutRect {
  if (validRect(item.head)) return item.head
  const size = s.heads[item.kind]
  return at(item.rect.left + s.padding, item.rect.top + s.padding, size.width, size.height)
}
function walk(items: LayoutItem[], visit: (item: LayoutItem) => void, seen = new Set<string>()) {
  for (const item of items) { if (seen.has(item.key)) continue; seen.add(item.key); visit(item); walk(item.children ?? [], visit, seen) }
}

// ---------------------------------------------------------------------------
// Packing

interface Box { key: string; width: number; height: number }
interface Packed { at: Map<string, Point>; rows: number[] }
/** Row packing inside `limit` width, stepping around fixed obstacles. Each box sits directly under the lowest
 * box already placed above its own span (skyline), so a short neighbour never leaves blank space below it — the
 * same rule the canvas settles by (`home-layout-settle`). Placed boxes never overlap each other or an obstacle
 * (with `gap` clearance). Input order is kept; `rows` counts boxes per left-to-right pass. */
/**
 * §11.3d (founder, 21 Sep): a new row starts under the TALLEST box of the row above, not under whatever happens to sit
 * in its own columns — the rule `bandShelf` already documents ("a row's boxes all start at the row's top; the next row
 * starts under the tallest"), which this function did not keep.
 *
 * It did not matter while a lead was SIZED at the fixed `LEAD_SLOT` (140 world), because then every box in a leads row
 * was the same height. With the reservation deleted a row holds a 108-tall card beside a 136-tall one, the next row
 * started under the 108 — and overlapped the 136. The canvas settle then pushed it clear, leaving 56 world of nothing
 * inside the group: measured on the founder's arranged fleet as HormesisWorkspace › Leadership at 21 % void against
 * the 15 % limit. The overlap was always latent here; the uniform reservation was hiding it.
 */
function shelf(boxes: Box[], limit: number, obstacles: LayoutRect[], gap: number, startY: number): Packed {
  const placed = new Map<string, Point>(), rows: number[] = [], drawn: LayoutRect[] = []
  let x = 0, count = 0, rowTop = startY, rowH = 0
  for (const box of boxes) {
    if (x > 0 && x + box.width > limit) { rows.push(count); x = 0; count = 0; rowTop += rowH + gap; rowH = 0 }
    let y = Math.max(rowTop, ...drawn.filter(r => r.left < x + box.width + gap && x < r.right + gap).map(r => r.bottom + gap))
    for (let guard = 0; guard <= obstacles.length; guard++) {
      const hits = obstacles.filter(o => rectsOverlap(at(x, y, box.width, box.height), o, gap))
      if (!hits.length) break
      y = Math.max(...hits.map(o => o.bottom)) + gap
    }
    placed.set(box.key, { x, y }); drawn.push(at(x, y, box.width, box.height)); x += box.width + gap; count++
    rowH = Math.max(rowH, y - rowTop + box.height)
  }
  if (count) rows.push(count)
  return { at: placed, rows }
}

/** 458: bottom-left fill around fixed obstacles. Each step places, of the boxes left, the one that can sit highest (then
 *  leftmost; ties go to the earlier, taller box) at a corner of what is already there: x at 0 or just right of a placed box or
 *  obstacle, y at `startY` or just under one, within `limit` (a box wider than it starts at 0). A box therefore ends higher
 *  only where nothing it could fit is left: no row is pushed below an obstacle that leaves room above or beside it. */
function freePack(boxes: Box[], limit: number, obstacles: LayoutRect[], gap: number, startY: number, bestFit = false): Map<string, Point> {
  const placed = new Map<string, Point>(), taken = [...obstacles], left = [...boxes]
  while (left.length) {
    // A2 (358, A1 finding 7: holes of 103–290 px between projects): best fit. At the highest, leftmost spot any box can take,
    // the box that fills the room there best (the free width up to the next box or the limit, then the tallest) takes it.
    if (bestFit && placed.size) {
      const fit = bestSpot(left, limit, taken, gap, startY)
      if (fit) { const b = left[fit.i]; placed.set(b.key, { x: fit.x, y: fit.y }); taken.push(at(fit.x, fit.y, b.width, b.height)); left.splice(fit.i, 1); continue }
    }
    const xs = [...new Set([0, ...taken.map(r => r.right + gap)])].filter(x => x >= 0).sort((a, b) => a - b)
    const ys = [...new Set([startY, ...taken.map(r => r.bottom + gap)])].filter(y => y >= startY).sort((a, b) => a - b)
    // A2 r2 (358, PM: Arrange on the release344 capture above base): spot by spot, highest then leftmost, the earliest box that
    // fits there (the pick the box-by-box search made). A spot where the smallest box (narrowest by lowest) meets something has
    // room for no box: `rectsOverlap` only grows with the box, so it is passed after one test instead of one per box.
    const small = { width: Math.min(...left.map(b => b.width)), height: Math.min(...left.map(b => b.height)) }
    let best: { i: number; x: number; y: number } | undefined
    spots: for (const y of ys) for (const x of xs) {
      if (x > 0 && x + small.width > limit) break
      if (!clear(taken, x, y, small.width, small.height, gap - 1e-9)) continue
      for (let i = 0; i < left.length; i++) { const b = left[i]
        if (x > 0 && x + b.width > limit || !clear(taken, x, y, b.width, b.height, gap - 1e-9)) continue
        best = { i, x, y }; break spots }
    }
    // Under everything is always free; the search above only fails to find it when every x is past the limit.
    const b = left[best?.i ?? 0], spot = best ?? { x: 0, y: Math.max(startY, ...taken.map(r => r.bottom + gap)) }
    placed.set(b.key, { x: spot.x, y: spot.y }); taken.push(at(spot.x, spot.y, b.width, b.height)); left.splice(best?.i ?? 0, 1)
  }
  return placed
}

/** `freePack`'s best fit: the highest, then leftmost, spot where any box of `left` fits; there the box whose width leaves the least
 *  of the free run (to the nearest box on that line, or `limit`), then the tallest, then the earliest. */
function bestSpot(left: Box[], limit: number, taken: LayoutRect[], gap: number, startY: number): { i: number; x: number; y: number } | undefined {
  const xs = [...new Set([0, ...taken.map(r => r.right + gap)])].filter(x => x >= 0).sort((a, b) => a - b)
  const ys = [...new Set([startY, ...taken.map(r => r.bottom + gap)])].filter(y => y >= startY).sort((a, b) => a - b)
  const small = { width: Math.min(...left.map(b => b.width)), height: Math.min(...left.map(b => b.height)) }
  for (const y of ys) for (const x of xs) {
    // (A spot the smallest box cannot take has room for none: `freePack`.)
    if (x > 0 && x + small.width > limit) break
    if (!clear(taken, x, y, small.width, small.height, gap - 1e-9)) continue
    const fits = left.map((b, i) => ({ b, i })).filter(({ b }) => !(x > 0 && x + b.width > limit) && clear(taken, x, y, b.width, b.height, gap - 1e-9))
    if (!fits.length) continue
    const run = Math.min(limit, ...taken.filter(o => o.left >= x && o.top < y + 1 && o.bottom > y - 1 + gap).map(o => o.left - gap)) - x
    fits.sort((p, q) => (run - p.b.width) - (run - q.b.width) || q.b.height - p.b.height || p.i - q.i)
    const pick = fits.find(f => f.b.width <= run + 1e-6) ?? fits[0]
    return { i: pick.i, x, y }
  }
  return undefined
}
/** A2: masonry at the root: each box, in order, to the shortest of `k` columns (a column as wide as its widest box). */
function columnsPack(boxes: Box[], k: number, gap: number, startY: number): Map<string, Point> | undefined {
  const cols = Array.from({ length: k }, () => ({ items: [] as Box[], h: 0, w: 0 }))
  for (const b of boxes) { const c = cols.reduce((m, x) => x.h < m.h - 1e-6 ? x : m, cols[0]); c.h += (c.items.length ? gap : 0) + b.height; c.w = Math.max(c.w, b.width); c.items.push(b) }
  if (cols.some(c => !c.items.length)) return undefined
  const placed = new Map<string, Point>()
  let x = 0
  for (const c of cols) { let y = startY; for (const b of c.items) { placed.set(b.key, { x, y }); y += b.height + gap } x += c.w + gap }
  return placed
}

/** A2 (358, A1 finding 2: one new card and Arrange again moved 4 of 6 projects 594–1,283 px): the arrangement nearest `want` (each
 *  box's place now). In reading order of where they stand, each box takes the free spot nearest its own (its own when free; else
 *  beside or under what is placed, never past `limit` unless at x 0), then every box rises, and then moves left, as far as the
 *  boxes before it allow, so room a shrunk box left closes up without reshuffling. An arrangement that changed nothing comes
 *  back unchanged. */
function stayPack(boxes: Box[], want: Map<string, Point>, limit: number, obstacles: LayoutRect[], gap: number, startY: number): Map<string, Point> {
  const placed = new Map<string, Point>(), taken = [...obstacles]
  const free = (x: number, y: number, b: Box) => !taken.some(o => rectsOverlap(at(x, y, b.width, b.height), o, gap - 1e-9))
  const order = [...boxes].sort((a, b) => { const p = want.get(a.key)!, q = want.get(b.key)!; return p.y - q.y || p.x - q.x || (a.key < b.key ? -1 : 1) })
  for (const b of order) {
    const w = want.get(b.key)!, own = { x: Math.max(0, w.x), y: Math.max(startY, w.y) }
    const xs = [...new Set([0, own.x, ...taken.map(r => r.right + gap)])].filter(x => x >= 0 && (x === 0 || x + b.width <= limit + 1e-6))
    const ys = [...new Set([startY, own.y, ...taken.map(r => r.bottom + gap)])].filter(y => y >= startY)
    let spot: Point | undefined, d = Infinity
    for (const y of ys) for (const x of xs) { const e = Math.hypot(x - own.x, y - own.y); if (e < d - 1e-9 && free(x, y, b)) { spot = { x, y }; d = e } }
    spot ??= { x: 0, y: Math.max(startY, ...taken.map(r => r.bottom + gap)) }
    placed.set(b.key, spot); taken.push(at(spot.x, spot.y, b.width, b.height))
  }
  // Close up: in reading order each box rises, then moves left, to the nearest box before it (or the edge).
  const done: LayoutRect[] = [...obstacles]
  for (const b of [...order].sort((a, c) => { const p = placed.get(a.key)!, q = placed.get(c.key)!; return p.y - q.y || p.x - q.x })) {
    const p = placed.get(b.key)!, others = (r: LayoutRect) => r
    const above = done.filter(r => r.left < p.x + b.width + gap - 1e-9 && p.x < r.right + gap - 1e-9 && r.bottom <= p.y + 1e-9).map(others)
    const y = Math.max(startY, ...above.map(r => r.bottom + gap))
    const left = done.filter(r => r.top < y + b.height + gap - 1e-9 && y < r.bottom + gap - 1e-9 && r.right <= p.x + 1e-9)
    const x = Math.max(0, ...left.map(r => r.right + gap))
    const next = { x: Math.min(p.x, x), y: Math.min(p.y, y) }
    const ok = !done.some(r => rectsOverlap(at(next.x, next.y, b.width, b.height), r, gap - 1e-9))
    const q = ok ? next : p
    placed.set(b.key, q); done.push(at(q.x, q.y, b.width, b.height))
  }
  return placed
}

/** Tree packing (L7): bands top → down, each band a row shelf with EQUAL top edges per row (a row's boxes all start at
 * the row's top; the next row starts under the tallest), rows wrapping at `limit`, `bandGap` between bands. Pinned
 * obstacles are stepped over as in `shelf`. */
function bandShelf(bands: Box[][], limit: number, obstacles: LayoutRect[], gap: number, bandGap: number, startY: number): Map<string, Point> {
  const placed = new Map<string, Point>(), drawn: LayoutRect[] = []
  let y = startY
  for (const band of bands) {
    if (!band.length) continue
    let x = 0, rowTop = y, rowBottom = y
    for (const box of band) {
      if (x > 0 && x + box.width > limit) { x = 0; rowTop = rowBottom + gap }
      let top = rowTop
      for (let guard = 0; guard <= obstacles.length; guard++) {
        const hits = obstacles.filter(o => rectsOverlap(at(x, top, box.width, box.height), o, gap))
        if (!hits.length) break
        top = Math.max(...hits.map(o => o.bottom)) + gap
      }
      placed.set(box.key, { x, y: top }); drawn.push(at(x, top, box.width, box.height))
      rowBottom = Math.max(rowBottom, top + box.height); x += box.width + gap
    }
    y = rowBottom + bandGap
  }
  return placed
}

interface Local { item: LayoutItem; width: number; height: number; head?: Point; kids: Array<{ local: Local; x: number; y: number }> }
interface Content { origin: Point; head?: { width: number; height: number; strip: boolean } }
type Slot = { local: Local; x: number; y: number }
/** Arrangement context: settings, edges lifted per container key (`''` = roots), incremental change test. */
interface Ctx { s: Settings; lifted: Map<string, LayoutEdge[]>; changed?: (item: LayoutItem) => boolean; previous?: LayoutSnapshot
  /** 266c: `LayoutOptions.held` was given: hand-placed containers are refitted, not carried rigid. */
  refit?: boolean
  /** The band a project's aspect is held in (`projectAspectBand`); the landscape band when unset. */
  band?: readonly [number, number]
  /** 266 B r2 (Leo): a narrow map's hard width (world): what the screen shows at the readable floor, less the framing pad.
   *  Every candidate is ranked by how far it exceeds its share of it first, before density and shape. Unset on desktop. */
  maxWidth?: number
  /** A2 (358, A1 findings 2 and 4): in the tree, the root's width at the readable floor (the view's, less the framing pad), on
   *  every map: the root ranks first on how far it exceeds it. Projects and groups keep `maxWidth` (narrow maps only). */
  viewWidth?: number
  /** Tree mode: the root arrangement's preferred maximum width (world) — the viewport at the Mid pack zoom (GAPS 14:
   *  the whole fleet fits one screen at Mid); wider candidates are penalised, not forbidden. */
  rootMaxWidth?: number
  /** Cards placed in a layered flow; their order is the flow's and is never traded afterwards. */
  flowed: Set<string>
  /** A2: the viewport (px) the root arrangement is scored on: the zoom that shows it whole (`rootPick`). */
  view?: LayoutViewport
  /** A2: a re-arrange: least movement among the root arrangements that fit as well (`LayoutOptions.stay`). */
  stay?: boolean
  /** 458: per refitted root project, the width up to the nearest kept project on its right (less the root gap). */
  roomRight?: Map<string, number>
  /** Incremental mode: parent item per key and the visible roots, for neighbourhoods. */
  parent?: Map<string, LayoutItem>; roots?: LayoutItem[] }

/** Arranges measured siblings in content coordinates (origin = the parent's head top-left). */
function pack(entries: Local[], content: Content, ctx: Ctx, gap: number, target: number, footprint: boolean, owner?: LayoutItem, cap = Infinity) {
  const s = ctx.s
  const place = (local: Local) => {
    const item = local.item
    if (local.head) { const head = headOf(item, s); return { x: head.left - content.origin.x - local.head.x, y: head.top - content.origin.y - local.head.y } }
    return { x: item.rect.left - content.origin.x, y: item.rect.top - content.origin.y }
  }
  // 266c: inside a refitted (hand-placed) container a hand-placed CARD re-packs: its anchor was made for the content as it was.
  const kept = (e: Local) => !!e.item.pinned && !(owner?.hand && e.item.hand && !isContainer(e.item)) || !!ctx.changed && !ctx.changed(e.item)
  const startY0 = content.head?.strip ? content.head.height + gap : 0
  const pinned = closeUp(entries.filter(kept).map(local => ({ local, ...place(local) })), !!ctx.refit && !ctx.changed, gap, owner ? startY0 : undefined, cap)
  const free = entries.filter(e => !kept(e))
  const head = content.head
  const obstacles = pinned.filter(p => p.local.item.pinned).map(p => at(p.x, p.y, p.local.width, p.local.height))
  if (head && !head.strip) obstacles.push(at(0, 0, head.width, head.height))
  const startY = startY0
  // §11.3d (founder, 21 Sep): a lead used to be SIZED here at `TREE.leadSlot` (356×140) — the room its MID card needs,
  // reserved inside the NEAR layout. The arranger then placed leads at that pitch while the canvas drew 258-wide cards
  // in them, and the ~100 world left over was the void the founder's "tight by default" rule forbids (measured on his
  // own arranged fleet: BirdBite's Leadership group 18 % against a 15 % limit, with the slot counted as content). Each
  // stop now sizes its own boxes (`stop-layout`), so the arrangement reserves exactly the card it places.
  const sized = (local: Local) => ({ key: local.item.key, width: footprint && !local.head ? Math.max(local.width, s.minCard.width) : local.width, height: footprint && !local.head ? Math.max(local.height, s.minCard.height) : local.height, lead: local.item.lead })
  const edges = ctx.lifted.get(owner?.key ?? '') ?? []
  // A strip header (project / group) is drawn at whatever width the arrangement ends up with, so its CURRENT
  // width is an output, not a constraint: for shaping and width limits it counts no wider than the widest
  // child (else a wide saved header made a tall stack look landscape, and nothing could ever narrow).
  const headWidth = head ? (head.strip ? Math.min(head.width, Math.max(0, ...free.map(l => l.width))) : head.width) : 0
  const headRect = head ? [at(0, 0, headWidth, head.height)] : []
  if (ctx.changed) return settle(entries, pinned, free, obstacles, place, sized, edges, ctx, gap, startY, target, { frame: headRect[0], avoid: owner ? neighbourhood(owner, content.origin, ctx) : [] })
  const boxes: GBox[] = free.map(sized)
  const keys = new Set(boxes.map(b => b.key))
  const internal = edges.filter(e => keys.has(e.from) && keys.has(e.to))
  const itemArea = boxes.reduce((sum, b) => sum + b.width * b.height, 0) || 1
  const unit = Math.max(1, boxes.reduce((sum, b) => sum + Math.hypot(b.width, b.height), 0) / Math.max(1, boxes.length))
  /** Width limits worth trying for a shelf of `list` that starts at `offset`. */
  const limits = (list: GBox[], offset = 0) => {
    const floor = Math.max(headWidth, offset, ...list.map(b => offset + b.width))
    const candidates = new Set<number>([floor])
    const widest = Math.max(0, ...list.map(b => b.width))
    let run = offset - gap
    list.forEach((b, i) => { run += b.width + gap; candidates.add(Math.max(floor, run)); candidates.add(Math.max(floor, offset + (i + 1) * widest + i * gap)) })
    return [...candidates].sort((a, b) => a - b)
  }
  // The tree holds the viewport's shape harder still: a narrower map area (a narrow window) must give a narrower project.
  // (684: the docked terminal no longer narrows it; Arrange packs for the Home view, `homeArrangeArea`.)
  const shapeWeight = owner?.kind === 'project' ? (s.mode === 'tree' ? PROJECT_SHAPE * 2 : PROJECT_SHAPE) : 1
  // 209 r2: a worker group's landscape target was tuned when a worker slot was 120 tall (88 card + the 32 inline-summary
  // reserve). The slot is now the 88 card, which made every group a column (Backend: row 1.27 vs column 0.97, was 1.03 vs
  // 1.20). Scaling the target by the old slot over the new keeps the row/column choice release210 made, only tighter.
  const LEGACY_SLOT_RATIO = (CARD_BASE_H.worker + 32) / CARD_BASE_H.worker
  const shape = (rects: LayoutRect[]) => {
    const bounds = union([...rects, ...obstacles, ...headRect])
    return bounds ? shapeWeight * Math.abs(Math.log(Math.max(1, width(bounds)) / Math.max(1, height(bounds)) / (s.mode === 'tree' && owner?.kind === 'group' && !owner.lead ? target * LEGACY_SLOT_RATIO : target))) + .35 * Math.log(Math.max(1, width(bounds) * height(bounds)) / itemArea) : 0
  }
  const wireWeight = owner && (owner.kind === 'group' || owner.kind === 'run') ? WIRE : PLACE_WIRE
  // 266c r4 (PM ruling on VERDICT-266c-r3 F2): a refitted hand-placed project never gets wider than its old rect; like the narrow
  // map's width it ranks before density and shape, so the refit re-packs its groups within the old width and only grows downward.
  // r5: `cap` is the owner's own `refitWidthCap` or the room its refitted parent leaves it, whichever is less (`measure`).
  const handCap = cap
  let best: { at: Map<string, Point>; score: number; excess: number; over: number; off: number; flow?: string[] } | undefined
  const consider = (positions: Map<string, Point>, bias = 0, flow?: string[]) => {
    const rects = new Map(boxes.map(b => { const p = positions.get(b.key)!; return [b.key, at(p.x, p.y, b.width, b.height)] }))
    const score = shape([...rects.values()]) + (internal.length ? wireWeight * wireCost(rects, internal) / unit : 0) + bias
    // Density is a constraint, before shape/wire preferences. Human pins remain
    // obstacles; if none of the candidates can meet the bound, choose the least
    // excess rather than silently choosing a sparse but attractive aspect ratio.
    const targetVoid = s.mode === 'tree' && owner ? owner.kind === 'project' ? TREE.projectVoidMax : owner.kind === 'group' ? TREE.groupVoidMax : undefined : undefined
    const occupied = [...rects.values(), ...obstacles]
    const body = union(occupied)
    const floor = owner?.kind === 'project' ? TREE.projectHeadMin : TREE.groupHeadMin
    const innerWidth = body ? Math.max(body.right, Math.min(head?.width ?? 0, floor)) - Math.min(0, body.left) : 0
    // The emitted header anchor adds one cardPad below the body when the
    // canvas measures the saved rectangle. Score that actual inner extent.
    const area = body ? innerWidth * (height(body) + TREE.cardPad) : 0
    const voidRatio = area > 0 ? 1 - unionArea(occupied) / area : 0
    const excess = targetVoid == null ? 0 : Math.max(0, voidRatio - targetVoid)
    // A container's share of the narrow width: the map's, less its own and its parents' padding (a group sits in a project).
    const share = Math.min(ctx.maxWidth === undefined ? Infinity : ctx.maxWidth - (!owner ? 0 : owner.kind === 'project' ? 2 * s.padding : 4 * s.padding + 16), handCap)
    const over = body && share < Infinity ? Math.max(0, innerWidth - share) : 0
    // A2 (358, A1 findings 2 and 6; was the known gap at docs/agents/frontend/home-map.md:104): after density (the void bound
    // stays a constraint: GAPS 23), a project's SHAPE ranks before the old score: how far its box (as drawn, padding included)
    // lies outside its aspect band (the view's own for a project alone on the map). Slots now take a shape by room rather than
    // two columns each, so a dense candidate in the band exists where a tall column used to be the only dense one. (A project
    // alone on the map gets the view's band, `autoArrange`; density still ranks first there: GAPS 23.)
    const band = ctx.band ?? PROJECT_ASPECT_BAND, framed = s.mode === 'tree' && owner?.kind === 'project' && body ? (Math.max(1, width(body)) + 2 * s.padding) / (Math.max(1, height(body)) + 2 * s.padding + TREE.cardPad) : undefined
    const off = framed === undefined ? 0 : offBand(framed, band)
    // A2 fix 2 (brief: "score shape first, void second"; the known gap at home-map.md:104; founder on card c1b1da0b, 4 Dec: a
    // huge vertical project "should almost never end up arranged like that"): density and shape are one fault. Void-first
    // ranked a 540 × 2516 column (void .10) over a 1644 × 1140 project in its band (void .35); with a several-lead band alone
    // on its row (266c r4) the column was the only candidate under .25. Shape may buy void up to PROJECT_VOID_TRADE over the
    // bound (GAPS 23); past that, density is a constraint again (`projectRank`). The same rank picks the child re-shapes in
    // `measure`.
    if (!best || rankAhead([over, ...projectRank(excess, off), score], [best.over, ...projectRank(best.excess, best.off), best.score])) best = { at: positions, score, excess, over, off, flow }
  }
  if (s.mode === 'tree' && owner?.kind === 'group' && owner.lead) {
    // The leads group is a row block (GAPS 7: "leads on top"): ⌈√n⌉ across (4 leads → 2×2, 3 → 2+1), never a column,
    // never a strip so wide it drags the project out of the landscape band.
    const perRow = Math.max(1, Math.min(boxes.length, TREE.leadsPerRow, Math.ceil(Math.sqrt(boxes.length))))
    const limit = boxes.slice(0, perRow).reduce((w, b) => w + b.width, 0) + (perRow - 1) * gap
    consider(shelf(boxes, limit, obstacles, gap, startY).at)
    // The former forced square left the final partial row empty. Prefer its
    // shape when dense, but let a complete row/column satisfy the density rule.
    // 209 r2: only rows at least ⌈√n⌉ wide. With 104-tall leads a narrower candidate (a column) out-scored the row, which
    // stacked two leads and halved the R1 floor (540 → 274).
    // 266c r5: in a refitted project too narrow for that row (`cap`), narrower rows compete as well (`over` ranks first).
    for (const candidate of limits(boxes)) if (candidate >= limit - 1e-6 || limit > cap + 1e-6) consider(shelf(boxes, candidate, obstacles, gap, startY).at)
  } else if (s.mode === 'tree' && owner?.kind === 'project') {
    // L7 tree: leads (the leadership group / lead cards) on top, then the groups side by side, then runs and loose
    // agents; every candidate row width is scored on the project's landscape shape and area waste.
    const itemOf = (b: GBox) => free.find(l => l.item.key === b.key)!.item
    const leads = boxes.filter(b => b.lead), groups = boxes.filter(b => !b.lead && itemOf(b).kind === 'group'), rest = boxes.filter(b => !leads.includes(b) && !groups.includes(b))
    // Open groups tallest first so each row is even; collapsed groups are chips and get their own row (GAPS 14).
    // 266 B2 (FIX-BRIEF B): most active first (needs you, then working), tallest first within each.
    const open = groups.filter(b => !itemOf(b).collapsed).sort((a, c) => (itemOf(c).activity ?? 0) - (itemOf(a).activity ?? 0) || sizeOrder(a, c)), chips = groups.filter(b => itemOf(b).collapsed)
    const bands = [leads, open, chips, rest].filter(b => b.length)
    // A2 (358, A1 finding 7, §34; brief fix 7): a Leads box of ONE lead is one card wide; on a band of its own it left the rest
    // of its row empty in every project. It may also share its row with the groups (first in it: the lead still reads first).
    // The void and shape ranking picks between the two. Two leads or more keep their band on top (GAPS 7, 266c r4).
    const oneLead = leads.length === 1 && (itemOf(leads[0]).children ?? []).filter(c => !c.hidden).length <= 1
    const shared = oneLead ? [[...leads, ...open], chips, rest].filter(b => b.length) : undefined
    // Every row width is tried; a project outside the landscape band (1.2–1.8) only wins when nothing inside it exists.
    // (With the lead in the row, also exactly the lead and one group across: a one-card group beside it, a wider one under both.)
    const besideLead = shared ? open.map(b => leads[0].width + gap + b.width).filter(w => w > Math.max(headWidth, ...boxes.map(b => b.width))) : []
    for (const limit of [...new Set([...limits(boxes), ...besideLead])].sort((a, b) => a - b)) for (const variant of shared ? [bands, shared] : [bands]) {
      const positions = bandShelf(variant, limit, obstacles, gap, TREE.bandGap, startY)
      const rects = boxes.map(b => { const q = positions.get(b.key)!; return at(q.x, q.y, b.width, b.height) })
      const bounds = union([...rects, ...headRect])!, aspect = (width(bounds) + 2 * s.padding) / (height(bounds) + 2 * s.padding)
      const band = ctx.band ?? PROJECT_ASPECT_BAND
      consider(positions, aspect < band[0] || aspect > band[1] ? 5 : 0)
      // (The shared row filled bottom-left too: a one-card group may stand beside the lead and a wide one under both.)
      // (Not with chips: a chip keeps its own row, never the lead's, GAPS 14; in the lead's row the canvas floors it 4 px lower
      // than packed, home-layout-actions "Content collapsed".)
      if (variant === shared) { if (!chips.length) consider(fillAround([...leads, ...open, ...rest], { x: 0, y: startY }, limit, obstacles.map(r => ({ ...r, clearance: gap })), { x: gap, y: gap })); continue }
      // Also fill the shorter neighbours' free space. A tall group must not
      // reserve a whole empty row beside it merely to preserve a shelf shape.
      const leadAt = shelf(leads, limit, obstacles, gap, startY).at
      const leadRects = leads.map(b => { const p = leadAt.get(b.key)!; return at(p.x, p.y, b.width, b.height) })
      const bodyY = leadRects.length ? Math.max(...leadRects.map(r => r.bottom)) + TREE.bandGap : startY
      const bodyAt = fillAround([...open, ...chips, ...rest], { x: 0, y: bodyY }, limit, obstacles.map(r => ({ ...r, clearance: gap })), { x: gap, y: gap })
      consider(new Map([...leadAt, ...bodyAt]))
    }
    // s2 (founder on card v2: "even projects should be more properly packed"): masonry. Under the leads band the groups go, in
    // their order (most active first), each into the SHORTEST of k columns, so the columns end at near-equal heights: a 3-card
    // group never leaves a column of empty space beside a 7-card one, and nothing floats alone below a gap. Every k competes on
    // the same density and shape score; only without kept (hand-placed) groups, which a column cannot move.
    // The leads band stays on top (GAPS 7); the groups go under it.
    // A2: with one lead, also as the first box of the first column (its Leads box beside the groups, §34); not with chips (above).
    for (const [top, body] of [[leads, [...open, ...chips, ...rest]], ...(oneLead && !chips.length ? [[[], [...leads, ...open, ...rest]]] : [])] as Array<[GBox[], GBox[]]>)
    if (!obstacles.length) for (let k = 1; k <= Math.min(6, body.length); k++) {
      const cols = Array.from({ length: k }, () => ({ items: [] as GBox[], h: 0, w: 0 }))
      for (const b of body) { const c = cols.reduce((m, x) => x.h < m.h - 1e-6 ? x : m, cols[0]); c.h += (c.items.length ? gap : 0) + b.height; c.w = Math.max(c.w, b.width); c.items.push(b) }
      if (cols.some(c => !c.items.length)) continue
      const across = cols.reduce((n, c) => n + c.w, 0) + (k - 1) * gap
      const leads = top
      const leadAt = shelf(leads, Math.max(across, ...leads.map(b => b.width)), obstacles, gap, startY).at
      const leadRects = leads.map(b => { const p = leadAt.get(b.key)!; return at(p.x, p.y, b.width, b.height) })
      const bodyY = leadRects.length ? Math.max(...leadRects.map(r => r.bottom)) + TREE.bandGap : startY
      const placed = new Map(leadAt)
      let x = 0
      for (const c of cols) { let y = bodyY; for (const b of c.items) { placed.set(b.key, { x, y }); y += b.height + gap } x += c.w + gap }
      // Only within the landscape band: density ranks before shape, so a 5-column masonry won as a 4,000 px strip (Workspace).
      const bounds = union([...boxes.map(b => { const q = placed.get(b.key)!; return at(q.x, q.y, b.width, b.height) }), ...headRect])!, band = ctx.band ?? PROJECT_ASPECT_BAND
      const aspect = (width(bounds) + 2 * s.padding) / (height(bounds) + 2 * s.padding)
      // (A2: a project alone on the map has the view's band; the landscape band's candidates still compete, `off` ranks them.)
      if (aspect >= Math.min(band[0], PROJECT_ASPECT_BAND[0]) && aspect <= Math.max(band[1], PROJECT_ASPECT_BAND[1])) consider(placed)
    }
  } else if (!owner && (obstacles.length || s.mode === 'tree')) {
    // 458 (founder 22 Oct: "Arranging still sucks", a kept project left an 800 px band empty; PM ruling: never a gap larger
    // than one row): the projects are packed by a free-rectangle search (`freePack`), not a shelf, and what Arrange keeps is an
    // obstacle they are packed AROUND. A shelf moved a box that met an obstacle straight below it and started every later row
    // there, and started each row under the tallest box of the last (860 px empty under BirdBite beside Workspace).
    // Cross-project wires still rank the candidates (`consider`), they never open a hole.
    // A2 (358, A1 finding 5, on an explicit Arrange only: this full pack never runs for a membership change, which settles
    // incrementally): projects that need the human first, then working ones, then the rest; biggest first within each.
    const rootActivity = (b: Box) => free.find(l => l.item.key === b.key)?.item.activity ?? 0
    const ordered = [...boxes].sort((a, b) => s.mode === 'tree' ? rootActivity(b) - rootActivity(a) || sizeOrder(a, b) : sizeOrder(a, b))
    // At most 16 row widths, spread over the candidates (a free-rect pack per width costs more than a shelf on a large map).
    // A2: plus the widths nearest the one that fills the view's shape (the boxes' area at the view's aspect) and the widest
    // allowed, so the pick below always has those to choose from.
    const widths = [...new Set([...limits(ordered), ...obstacles.map(o => o.right)])].sort((a, b) => a - b)
    // A2: rated on what the camera frames (`LayoutViewport.frame`): with the minimap's band at the bottom, two projects stacked
    // (850 × 924, "zoom 1" on the whole surface) drew at .88, below the .94 the pair side by side would have had.
    const view = s.mode === 'tree' && ctx.view && ctx.view.width > 0 && ctx.view.height > 0 ? ctx.view.frame && ctx.view.frame.width > 0 && ctx.view.frame.height > 0 ? ctx.view.frame : ctx.view : undefined
    const ideal = view ? Math.sqrt(itemArea / .7 * view.width / view.height) : 0
    const near = (t: number) => [widths.filter(w => w <= t).at(-1), widths.find(w => w >= t)].filter((w): w is number => w !== undefined)
    const tried = [...new Set([...(widths.length <= 16 ? widths : Array.from({ length: 16 }, (_, i) => widths[Math.round(i * (widths.length - 1) / 15)])),
      ...(view ? [.8, 1, 1.25].flatMap(f => [...near(ideal * f), ideal * f]) : []),
      // (and the widths themselves: a pack bounded by a width is as wide as fits under it, and the row breaks of the shelf order
      // can lie far below it: twenty-two projects at 1280 had none between 1800 and 2332, and the best frame was 76 px over)
      ...(view && ctx.viewWidth !== undefined ? [...near(ctx.viewWidth), ctx.viewWidth, (view.width - 48) / s.minZoom] : [])])].filter(w => w > 0).sort((a, b) => a - b)
    if (view) {
      // A2 (358, A1 findings 2 and 4): the arrangement that fills the view. First never wider than the view at the readable floor
      // (`viewWidth`: what is not shown is not arranged), then the zoom that shows it whole, as high as it goes (capped at 1, the
      // camera's own cap); within ROOT_FIT_SLACK of that, a re-arrange keeps the projects nearest where they stand (`stayPack`:
      // one new card does not flip the map), else the old score (shape, density, wires). This replaces the Mid-width bound
      // (`rootMaxWidth`), whose on/off switch was the flip A1 measured at 1280.
      const want = new Map(free.map(l => [l.item.key, place(l)]))
      // Candidates in the Needs-you order (`first`) and, so that order never costs the fit, by size alone; each as a bottom-left
      // fill, a best-fit fill and (without kept projects) as k columns.
      const bySize = [...boxes].sort(sizeOrder), urgentFirst = ordered.some((b, i) => b !== bySize[i])
      const activity = boxes.map(rootActivity)
      // A2 r2 (358, PM: Arrange on the release344 capture above base): within one Arrange (its pack and the settle pass that
      // checks it, `arrangeHomeLayout`) the root packs the same projects twice. The candidates and their ratings, all but the
      // movement (it depends on where the projects stand), are computed once, keyed on everything they read.
      const memoKey = rootMemo && JSON.stringify([boxes.map((b, i) => [b.key, b.width, b.height, b.lead, activity[i]]), ordered.map(b => b.key), obstacles, headRect, headWidth, gap, startY, view, ctx.viewWidth, s.minZoom, target, shapeWeight, wireWeight, unit, internal])
      const memoized = memoKey === undefined ? undefined : rootMemo!.get(memoKey)
      const cands: Array<{ at: Map<string, Point>; first: boolean }> = []
      // A2 r2 (358, Codex r1: 176 `freePack` calls per click, base 32). A free pack bounded by a width L is the same pack for
      // every bound from the width it used up to L: each step's pick is still feasible under the tighter bound, and still the
      // best. So each list is packed widest bound first and a bound inside the last pack's span reuses it: the same candidates,
      // in the same order, each once.
      const packs = (list: Box[], fit: boolean) => {
        const out = new Map<number, Map<string, Point>>()
        let last: { used: number; at: Map<string, Point> } | undefined
        for (const limit of tried.toReversed()) {
          if (last && limit >= last.used - 1e-9) { out.set(limit, last.at); continue }
          const at = freePack(list, limit, obstacles, gap, startY, fit)
          last = { used: Math.max(...list.map(b => at.get(b.key)!.x + b.width)), at }; out.set(limit, at)
        }
        return tried.map(limit => out.get(limit)!)
      }
      if (!memoized) for (const [list, first] of [[ordered, true], ...(urgentFirst ? [[bySize, false]] : [])] as Array<[Box[], boolean]>) {
        const fills = [packs(list, false), packs(list, true)], seen = new Set<Map<string, Point>>()
        tried.forEach((limit, i) => { for (const at of fills.map(f => f[i])) if (!seen.has(at)) { seen.add(at); cands.push({ at, first }) } cands.push({ at: shelf(list, limit, obstacles, gap, startY).at, first }) })
        if (!obstacles.length) for (let k = 1; k <= Math.min(12, list.length); k++) { const at = columnsPack(list, k, gap, startY); if (at) cands.push({ at, first }) }
      }
      const rate = ({ at: positions, first }: (typeof cands)[number]) => {
        const rects = boxes.map(b => { const p = positions.get(b.key)!; return at(p.x, p.y, b.width, b.height) }), bounds = union([...rects, ...obstacles])!
        const over = ctx.viewWidth === undefined ? 0 : Math.max(0, width(bounds) - ctx.viewWidth)
        const whole = Math.min(1, Math.max(1, view.width - 48) / Math.max(1, width(bounds)), Math.max(1, view.height - 48) / Math.max(1, height(bounds)))
        // What the first frame shows (`frameArranged`): the whole map when it reads at the floor, else the width from the top at no
        // less than the floor. `shown` is the share of the projects' area inside that frame: under the floor every candidate leaves
        // some below the fold, and the one that leaves least wins (A1 finding 1: 12 of 30 cards off screen).
        const zoom = whole >= s.minZoom - 1e-9 ? whole : Math.min(1, Math.max(s.minZoom, Math.max(1, view.width - 48) / Math.max(1, width(bounds))))
        const frame = at(bounds.left, bounds.top, Math.max(1, view.width - 48) / zoom, Math.max(1, view.height - 24) / zoom)
        const shown = whole >= s.minZoom - 1e-9 ? 1 : rects.reduce((n, r) => n + Math.max(0, Math.min(r.right, frame.right) - Math.max(r.left, frame.left)) * Math.max(0, Math.min(r.bottom, frame.bottom) - Math.max(r.top, frame.top)), 0) / itemArea
        // A2 r2 (PM: Arrange on the release344 capture above base): the score below decides only among the packings left after
        // over, shown and zoom, so it is worked out for those alone, once (`score()`).
        let score: number | undefined
        const scoreOf = () => score ??= (() => {
          // A2 (A1 finding 7): holes count. With the same bounds, the boxes pulled up and left (the area-weighted mean of x + y, in
          // units of a mean box) leave one free corner instead of a hole beside a small project.
          const gravity = boxes.reduce((n, b, i) => n + b.width * b.height * (rects[i].left + rects[i].top), 0) / itemArea / Math.sqrt(itemArea / boxes.length)
          // A2 (A1 finding 5): reading order. The share of project pairs read in the wrong order (a calmer one before one that needs
          // the human, or before a working one), reading rows top to bottom (a row: tops within a third of the shorter box), then left
          // to right.
          const before = (i: number, j: number) => { const a = rects[i], b = rects[j], band = Math.min(height(a), height(b)) / 3; return Math.abs(a.top - b.top) <= band ? a.left < b.left : a.top < b.top }
          let wrong = 0, pairs = 0
          for (let i = 0; i < boxes.length; i++) for (let j = 0; j < boxes.length; j++) { const d = activity[i] - activity[j]; if (d > 0) { pairs++; if (before(j, i)) wrong++ } }
          // A2 (A1 finding 7, §34 one spacing): the room between neighbours past the gap (a box's nearest neighbour on its right, and
          // below, that faces it with nothing between), in units of a mean box side: what A1 measured as 103–290 px holes.
          let holes = 0
          for (let i = 0; i < rects.length; i++) {
            const a = rects[i]
            let right = Infinity, below = Infinity
            for (let j = 0; j < rects.length; j++) { if (i === j) continue; const b = rects[j]
              if (b.left >= a.right - 1e-6 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) right = Math.min(right, b.left - a.right)
              if (b.top >= a.bottom - 1e-6 && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1) below = Math.min(below, b.top - a.bottom) }
            for (const d of [right, below]) if (d < Infinity) holes += Math.max(0, d - gap)
          }
          holes /= Math.sqrt(itemArea / boxes.length) * boxes.length
          // (458 s2, PM ruling: the projects fill their bounding box; the density term of `shape` weighs .35, too little against
          // the hole and order terms: ROOT_FILL more.) The box measured is the one the camera frames: the bounds widened (or
          // deepened) to the view's shape. Beside a project taller than the view, the sides are empty however the others stack,
          // so stacking them into a narrow block buys nothing (684 fleet: a 1530 × 2570 column at the same zoom as a landscape
          // map); the shape term then spreads them across the view.
          const viewAspect = Math.max(1, view.width - 48) / Math.max(1, view.height - 48)
          const framed = Math.max(width(bounds), height(bounds) * viewAspect) * Math.max(height(bounds), width(bounds) / viewAspect)
          const fill = ROOT_FILL * Math.log(Math.max(1, framed) / itemArea)
          return shape(rects) + fill + ROOT_GRAVITY * gravity + ROOT_HOLES * holes + ROOT_ORDER * (pairs ? wrong / pairs : 0) + (internal.length ? wireWeight * wireCost(new Map(boxes.map((b, i) => [b.key, rects[i]])), internal) / unit : 0)
        })()
        return { positions, over, zoom, shown, first, score: scoreOf }
      }
      // (The same arrangement often comes from several widths and orders: rated once. A tie keeps the earlier candidate, so the
      // later copies could never be picked.)
      const unique = new Set<string>()
      const fresh = memoized ?? cands.filter(c => { const sig = boxes.map(b => { const p = c.at.get(b.key)!; return `${p.x},${p.y}` }).join(';'); return !unique.has(sig) && !!unique.add(sig) }).map(rate)
      if (memoKey !== undefined && !memoized) rootMemo!.set(memoKey, fresh)
      const rated = [...fresh, ...(ctx.stay ? [rate({ at: stayPack(ordered, want, ctx.viewWidth ?? Infinity, obstacles, gap, startY), first: false })] : [])]
        .map(r => ({ ...r, moved: ctx.stay ? boxes.reduce((n, b) => { const p = r.positions.get(b.key)!, q = want.get(b.key)!; return n + Math.hypot(p.x - q.x, p.y - q.y) }, 0) : 0 }))
      // Least over the width the floor allows; then the most shown on the first frame (all of it, where any candidate shows it
      // whole at the floor: never one that drops below it, the flip in reverse); then the camera's zoom, within the slack.
      const least = Math.min(...rated.map(r => r.over)), fit0 = rated.filter(r => r.over <= least + 1e-6)
      // A2 r2 (358, Codex r1: one Fir worker and Arrange again at 1280 swapped Elm and Fir, 1,176 px each, to keep Fir's new row
      // of cards above the fold): a RE-arrange (`stay`) may show up to one card row less across the first frame than the best
      // packing does, so the projects stay where they stand; a fresh Arrange still takes the most shown.
      const most = Math.max(...fit0.map(r => r.shown)), row = (r: (typeof rated)[number]) => ctx.stay ? SLOT_ROW * Math.max(1, view.width - 48) / r.zoom / itemArea : 0
      const fit = fit0.filter(r => r.shown >= most - Math.max(most < 1 ? ROOT_SHOWN_SLACK : 1e-9, row(r))), top = Math.max(...fit.map(r => r.zoom))
      // Then least movement (a re-arrange), then the score (shape, density, holes, reading order, wires).
      const pick = fit.filter(r => r.zoom >= Math.max(top * (1 - ROOT_FIT_SLACK), Math.min(top, s.minZoom)) - 1e-9).reduce((a, b) => b.moved < a.moved - .5 || Math.abs(b.moved - a.moved) <= .5 && b.score() < a.score() - 1e-9 ? b : a)
      best = { at: pick.positions, score: pick.score(), excess: 0, over: pick.over, off: 0 }
    } else for (const limit of tried) {
      const positions = freePack(ordered, limit, obstacles, gap, startY)
      // s2 (founder on card v2, his real layout drawn 1656 × 2810 on a landscape screen): the Mid-width bound only counts when the
      // fleet could fit one screen at Mid at all. His projects alone are wider than that bound, so it forced one column of
      // projects; past it, the viewport's shape decides (`consider`), and the map fills the screen's width.
      const over = ctx.rootMaxWidth && itemArea <= ctx.rootMaxWidth * ctx.rootMaxWidth / Math.max(.1, target) ? Math.max(0, Math.max(...boxes.map(b => positions.get(b.key)!.x + b.width)) - ctx.rootMaxWidth) : 0
      consider(positions, over > 0 ? 2 + over / ctx.rootMaxWidth! : 0)
    }
  } else if (!internal.length) {
    // Size-only shelf packing (no relationships to honour): the 138 arrangement. Tree mode, roots: a fleet wider than one
    // Mid viewport is penalised so the projects wrap into the screen (GAPS 14).
    // Roots in tree mode go tallest first, so the big projects share a row and the small ones fill the rows below.
    const ordered = !owner && s.mode === 'tree' ? [...boxes].sort(sizeOrder) : boxes
    for (const limit of limits(ordered)) {
      const positions = shelf(ordered, limit, obstacles, gap, startY).at
      const over = !owner && ctx.rootMaxWidth ? Math.max(0, Math.max(...boxes.map(b => positions.get(b.key)!.x + b.width)) - ctx.rootMaxWidth) : 0
      consider(positions, over > 0 ? 2 + over / ctx.rootMaxWidth! : 0)
    }
  } else if (owner && (owner.kind === 'group' || owner.kind === 'run')) {
    // Layered flow for the connected cards, then a compact tray for the rest.
    const connected = new Set(internal.flatMap(e => [e.from, e.to]))
    const flow = boxes.filter(b => connected.has(b.key)), tray = boxes.filter(b => !connected.has(b.key))
    // In a group a sparse flow can waste more room than it saves in wire, so the connection-ordered
    // shelf competes. A run's dependencies always read as a flow.
    if (owner.kind === 'group') { const ordered = connectionOrder(boxes, internal); for (const limit of limits(ordered)) consider(shelf(ordered, limit, obstacles, gap, startY).at) }
    const { layers } = layerOrder(flow, internal)
    const longest = Math.max(...layers.map(l => l.length))
    const wraps = [...new Set([longest, ...[2, 3, 4, 5].map(d => Math.ceil(longest / d)), Math.ceil(Math.sqrt(longest))])].filter(w => w >= 1)
    for (const direction of ['right', 'down'] as const) for (const wrap of wraps) {
      const geometry = flowGeometry(flow, layers, internal, direction, wrap, gap, gap * LAYER_GAP)
      for (const spot of spots(geometry.width, geometry.height, obstacles, gap, startY)) {
        const block = at(spot.x, spot.y, geometry.width, geometry.height)
        const positions = new Map([...geometry.at].map(([k, p]) => [k, { x: spot.x + p.x, y: spot.y + p.y }]))
        // Left→right reads first; top→bottom has to earn it.
        const bias = direction === 'down' ? .02 : 0
        const members = flow.map(b => b.key)
        if (!tray.length) { consider(positions, bias, members); continue }
        for (const limit of new Set([...limits(tray), ...limits(tray, block.right + gap)])) {
          const packed = shelf(tray, limit, [...obstacles, block], gap, startY)
          consider(new Map([...positions, ...packed.at]), bias, members)
        }
      }
    }
  } else {
    // Mixed-size siblings: connection order in shelves, or greedy slots next to their neighbours.
    const ordered = connectionOrder(boxes, internal)
    for (const limit of limits(ordered)) consider(shelf(ordered, limit, obstacles, gap, startY).at)
    // Greedy slots can leave a column starting below the header; the canvas pulls such a first unit up to the
    // header (home-layout-settle), so settle here too or the written layout would not be a fixed point.
    for (const wire of [.08, .25, .6]) consider(pullFirstRow(greedyPlace(ordered, internal, { gap, startY, obstacles, target, wire, frame: headRect[0] }), boxes, obstacles, gap, startY))
  }
  for (const key of best?.flow ?? []) ctx.flowed.add(key)
  // 266c r4 (PM ruling on VERDICT-266c-r3 F1, "(a) HUG"): a leads group fits its cards like every other group. The band is no
  // longer widened to its project's row (that stored 56-440 px of empty band as the group's size: "containers left huge"). The
  // canvas still counts a leads group as spanning the whole row (home-layout-settle `wide`), so nothing is pulled up beside it.
  const placed = [...pinned, ...free.map(local => ({ local, ...best!.at.get(local.item.key)! }))]
  return { placed }
}

/** 266c: hand-placed containers kept by an arrange that refits close up in their columns: in reading order each rises to `gap`
 *  under the nearest box above it that it overlaps horizontally (or to `startY`), so the room a shrunk or folded sibling left is
 *  gone while x and order stay the human's. Inspector-held items (not `hand`) stay where they are, as obstacles. Inside a
 *  container one a refitted sibling now covers moves right or down, whichever is shorter. At the root (`startY` undefined) a
 *  hand-placed project never moves sideways (r4, PM ruling on VERDICT-266c-r3 F2): it keeps its x and its y, and moves only
 *  DOWN, only when a refitted neighbour grew into it. A refitted project cannot grow wider than its old rect (`refitWidthCap`:
 *  `pack` ranks it first, and a hand-placed group inside never escapes right past it, `maxRight`), so it grows only downward. */
function closeUp(slots: Slot[], on: boolean, gap: number, startY: number | undefined, maxRight = Infinity): Slot[] {
  if (!on || !slots.some(s => s.local.item.hand && isContainer(s.local.item))) return slots
  const moves = (s: Slot) => !!s.local.item.hand && isContainer(s.local.item)
  const rect = (s: Slot) => at(s.x, s.y, s.local.width, s.local.height)
  const fixed = slots.filter(s => !moves(s)), done: Slot[] = []
  for (const s of slots.filter(moves).sort((a, b) => a.y - b.y || a.x - b.x)) {
    const r = rect(s), w = width(r), h = height(r)
    // Inside a container: rise to `gap` under the nearest box above in its column. At the root: stay where it is.
    const above = [...done, ...fixed.filter(f => f.y <= s.y)].map(rect).filter(o => o.left < r.right + gap && r.left < o.right + gap)
    const y0 = startY === undefined ? s.y : Math.max(startY, ...above.map(o => o.bottom + gap))
    // A refitted neighbour can be wider or taller than the box it replaced: inside a container what it now hits moves right or
    // down, whichever is the shorter way out (36 px of extra width must not drop a group a screen lower); at the root, down only.
    // r5: at the root only a real overlap moves it: hand-placed projects the human left closer than the root gap stay put (seed
    // 133: two projects 22 px apart pushed one 160 px down although nothing grew into it). Inside a container, the gap holds.
    // r6 (VERDICT-266c-r5 F2): that is for pairs the human left closer only. A pair at least the gap apart before the Arrange keeps
    // it (a refit grew down to 1 px beside a project it had been 48 px from).
    const before = (o: Slot) => validRect(s.local.item.rect) && validRect(o.local.item.rect) && !rectsOverlap(s.local.item.rect, o.local.item.rect, gap - 1e-9)
    const others = [...done, ...fixed].map(o => ({ r: rect(o), margin: startY === undefined && !before(o) ? 0 : gap - 1e-9 }))
    const hits = (x: number, y: number) => others.find(o => rectsOverlap(at(x, y, w, h), o.r, o.margin))?.r
    const escape = (dir: 'right' | 'down') => { let x = s.x, y = y0; for (let hit = hits(x, y), n = 0; hit && n <= others.length; n++) { if (dir === 'right') x = hit.right + gap; else y = hit.bottom + gap; hit = hits(x, y) } return { x, y } }
    const right = escape('right'), down = escape('down')
    // r4: never right past the refitted project's old width (`maxRight`, its `refitWidthCap`): then down.
    done.push({ ...s, ...(startY !== undefined && right.x - s.x < down.y - y0 && right.x + w <= maxRight + 1e-6 ? right : down) })
  }
  return slots.map(s => moves(s) ? done.find(d => d.local === s.local)! : s)
}

/** Top-left slots for a block among obstacles: the highest, and the leftmost. */
function spots(w: number, h: number, obstacles: LayoutRect[], gap: number, startY: number): Point[] {
  const xs = [0, ...obstacles.map(o => o.right + gap)], ys = [startY, ...obstacles.map(o => o.bottom + gap)]
  const free = xs.flatMap(x => ys.map(y => ({ x, y }))).filter(p => p.y >= startY && !obstacles.some(o => rectsOverlap(at(p.x, p.y, w, h), o, gap - 1e-9)))
  const high = [...free].sort((a, b) => a.y - b.y || a.x - b.x)[0], left = [...free].sort((a, b) => a.x - b.x || a.y - b.y)[0]
  if (!high) return [] // every candidate slot is blocked: the caller grows instead
  return high === left ? [high] : [high, left]
}

/** Incremental mode: what currently surrounds `owner` and each of its ancestors (their visible
 * siblings), in `owner`'s content coordinates, so growth prefers directions that push nothing. */
function neighbourhood(owner: LayoutItem, origin: Point, ctx: Ctx): Array<LayoutRect & { weight: number; span: LayoutRect }> {
  const out: Array<LayoutRect & { weight: number; span: LayoutRect }> = []
  const count = (item: LayoutItem): number => { const kids = visibleChildren(item); return kids.length ? kids.reduce((n, k) => n + count(k), 0) : 1 }
  for (let item: LayoutItem | undefined = owner; item; item = ctx.parent?.get(item.key)) {
    const parent = ctx.parent?.get(item.key)
    const siblings = parent ? visibleChildren(parent) : ctx.roots ?? []
    const span = shift(item.rect, -origin.x, -origin.y)
    for (const sibling of siblings) if (sibling !== item) out.push({ ...shift(sibling.rect, -origin.x, -origin.y), weight: count(sibling), span })
  }
  return out
}

/** Visible cards a local stands for (a collapsed container counts once). */
const cards = (local: Local): number => local.kids.length ? local.kids.reduce((n, k) => n + cards(k.local), 0) : 1

/** Incremental placement: unchanged siblings stay; each changed one keeps its slot when that is still
 * free, else pushes its unchanged neighbours or moves to the nearest good slot, whichever displaces
 * fewer cards; new ones take the slot that best balances wire length and growth. */
function settle(entries: Local[], kept: Slot[], free: Local[], obstacles: LayoutRect[], place: (l: Local) => Point, sized: (l: Local) => GBox, edges: LayoutEdge[], ctx: Ctx, gap: number, startY: number, target: number, room: { frame?: LayoutRect; avoid: Array<LayoutRect & { weight: number; span: LayoutRect }> }) {
  const slots = new Map<string, Slot>(kept.map(k => [k.local.item.key, { ...k }]))
  const rectOf = (slot: Slot) => at(slot.x, slot.y, slot.local.width, slot.local.height)
  const keys = new Set(entries.map(e => e.item.key))
  const internal = edges.filter(e => keys.has(e.from) && keys.has(e.to))
  const existing = (l: Local) => !!ctx.previous?.rects[l.item.key]
  const order = [...free.filter(existing), ...connectionOrder(free.filter(l => !existing(l)).map(sized), internal).map(b => free.find(l => l.item.key === b.key)!)]
  const blocked = (r: LayoutRect, except?: string) => obstacles.some(o => rectsOverlap(r, o, gap - 1e-9)) || [...slots.values()].some(o => o.local.item.key !== except && rectsOverlap(r, rectOf(o), gap - 1e-9))
  for (const local of order) {
    const key = local.item.key, box = sized(local)
    const origin = existing(local) ? place(local) : undefined
    if (origin && !blocked(at(origin.x, origin.y, box.width, box.height))) { slots.set(key, { local, ...origin }); continue }
    const fixed = new Map([...slots].map(([k, slot]) => [k, rectOf(slot)]))
    const spot = greedyPlace([box], internal, { gap, startY, obstacles, target, wire: .25, fixed, frame: room.frame, avoid: room.avoid, avoidMargin: ctx.s.padding + ctx.s.gap, ...(origin ? { previous: new Map([[key, origin]]), stay: 1 } : {}) }).get(key)!
    const moved = { slot: { local, ...spot }, cost: (origin ? cards(local) : 0) + spill(key, { local, ...spot }, new Map()), travel: origin ? Math.abs(spot.x - origin.x) + Math.abs(spot.y - origin.y) : 0, pushed: new Map<string, Point>() }
    let choice = moved
    if (origin) for (const sideways of [false, true]) {
      const pushed = push(at(origin.x, origin.y, box.width, box.height), sideways)
      if (!pushed) continue
      const cost = [...pushed.keys()].reduce((n, k) => n + cards(slots.get(k)!.local), 0) + spill(key, { local, ...origin }, pushed)
      const travel = [...pushed].reduce((n, [k, p]) => n + Math.abs(p.x - slots.get(k)!.x) + Math.abs(p.y - slots.get(k)!.y), 0)
      if (cost < choice.cost || cost === choice.cost && travel < choice.travel) choice = { slot: { local, ...origin }, cost, travel, pushed }
    }
    for (const [k, p] of choice.pushed) slots.set(k, { ...slots.get(k)!, ...p })
    slots.set(key, choice.slot)
  }
  return { placed: entries.map(e => slots.get(e.item.key)!) }

  /** Cards outside this container that an option would displace by growing it (see `neighbourhood`). */
  function spill(key: string, slot: Slot, pushed: Map<string, Point>): number {
    const rects = [...slots].filter(([k]) => k !== key).map(([k, s]) => rectOf({ ...s, ...pushed.get(k) }))
    const bounds = union([...rects, rectOf(slot), ...(room.frame ? [room.frame] : [])])!
    return room.avoid.reduce((n, q) => n + (rectsOverlap(sweep(bounds, ctx.s.padding, q.span), q) ? q.weight : 0), 0)
  }

  /** Pushes unpinned siblings out of `grown` (down, or right when `sideways`), cascading; undefined when a pinned item or obstacle is in the way. */
  function push(grown: LayoutRect, sideways: boolean): Map<string, Point> | undefined {
    const next = new Map<string, Point>(), queue: Array<{ key?: string; rect: LayoutRect }> = [{ rect: grown }]
    if (obstacles.some(o => rectsOverlap(grown, o, gap - 1e-9))) return undefined
    for (let guard = 0; queue.length; guard++) {
      if (guard > 4 * entries.length + 8) return undefined
      const { key: source, rect: r } = queue.shift()!
      for (const [k, slot] of slots) {
        if (k === source) continue
        const p = next.get(k) ?? slot, q = at(p.x, p.y, slot.local.width, slot.local.height)
        if (!rectsOverlap(r, q, gap - 1e-9)) continue
        if (slot.local.item.pinned) return undefined
        const shifted = sideways ? { x: r.right + gap, y: p.y } : { x: p.x, y: r.bottom + gap }
        const moved = at(shifted.x, shifted.y, slot.local.width, slot.local.height)
        if (obstacles.some(o => rectsOverlap(moved, o, gap - 1e-9))) return undefined
        next.set(k, shifted)
        queue.push({ key: k, rect: moved })
      }
    }
    return next
  }
}

/** The canvas rule for containers (home-layout-settle `anchorFirst`): a unit with nothing above it in its own
 * column sits directly under the header. Applied to a candidate placement so Auto-arrange's output is what the
 * canvas will draw — re-arranging a written layout then moves nothing. Deterministic; positions in `at` are in
 * content coordinates (`startY` = just under the header). */
function pullFirstRow(positions: Map<string, Point>, boxes: GBox[], obstacles: LayoutRect[], gap: number, startY: number): Map<string, Point> {
  const out = new Map(positions)
  const rect = (b: GBox) => { const p = out.get(b.key)!; return at(p.x, p.y, b.width, b.height) }
  for (const b of [...boxes].sort((x, y) => out.get(x.key)!.y - out.get(y.key)!.y || out.get(x.key)!.x - out.get(y.key)!.x)) {
    const r = rect(b)
    const above = [...boxes.filter(o => o !== b).map(rect), ...obstacles].filter(o => o.left < r.right + gap && r.left < o.right + gap && o.top < r.top)
    if (!above.length && r.top > startY) out.set(b.key, { x: r.left, y: startY })
  }
  return out
}

/** 266c r4 capped a refitted hand-placed container at its old width (it grew only downward). 458 (PM ruling, Codex F5: a moved
 *  narrow project re-packed into a 264 × 3050 column): a width is never an implicit constraint. A hand placement keeps a
 *  container's place, not its width; only a human-sized box holds a size (`sizes`), and a kept project to its right its room. */
function refitWidthCap(item: LayoutItem, ctx: Ctx): number {
  // What does hold it: a kept neighbour on its right (its room, `roomRight`), so a refit never pushes another kept project.
  const room = ctx.refit && !ctx.changed && item.hand && item.kind === 'project' && validRect(item.rect) ? ctx.roomRight?.get(item.key) : undefined
  return room === undefined || room === Infinity ? Infinity : Math.max(room, width(item.rect)) - 2 * ctx.s.padding
}
/** Bottom-up: arranges a container's visible children, then sizes it to them. `outer`: the widest box a refitted parent has room
 *  for (266c r5); Infinity elsewhere. */
function measure(item: LayoutItem, ctx: Ctx, target: number, outer = Infinity): Local {
  const s = ctx.s
  if (!isContainer(item)) return { item, width: width(item.rect), height: height(item.rect), kids: [] }
  // A pinned container is a rigid block: "Arrange leaves it here" (§4.1) means its size and interior too.
  // 266c: …unless only a hand placement holds it and this arrange refits (`LayoutOptions.held`): then it is measured like any
  // container (it hugs its content) and `pack` keeps it where it stands.
  if (item.pinned && !(ctx.refit && item.hand) || item.rigid) return { item, width: width(item.rect), height: height(item.rect), kids: [] }
  const head = headOf(item, s)
  // GAPS 23: in the tree a collapsed group is exactly its drawn strip (296 × 44) — the chip rows pack at the group gap,
  // as the canvas compacts them; the legacy grid keeps its padded chips.
  if (item.collapsed) { const pad = s.mode === 'tree' ? 0 : s.padding; return { item, width: Math.max(width(item.rect), width(head) + 2 * pad), height: Math.max(height(item.rect), height(head) + 2 * pad), head: { x: head.left - item.rect.left, y: head.top - item.rect.top }, kids: [] } }
  // 266c r5 (VERDICT-266c-r4 Finding 1): a refitted hand-placed project's width cap holds for EVERY group in it, not only the
  // hand-placed ones: a free group (Testing, 240 wide) re-packed its cards into one 704 px row and widened its project 164 px.
  // Each child gets the room the cap leaves right of its column: a free child's column is the header's (`pack` places it from
  // there), a hand-kept one's is where it stands (`closeUp` keeps it there). The cap counts from the leftmost of them: a leads
  // group kept 28 px out left of the header takes that much from everyone else. A group too narrow for its cards overflows.
  const cap = Math.min(refitWidthCap(item, ctx), outer - 2 * (s.mode === 'tree' && item.kind === 'group' ? TREE.cardPad : s.padding))
  const column = (child: LayoutItem) => child.pinned && isContainer(child) ? headOf(child, s).left - (s.mode === 'tree' && child.kind === 'group' ? TREE.cardPad : s.padding) - head.left : 0
  const reach = cap === Infinity ? 0 : Math.max(0, ...visibleChildren(item).map(child => -column(child)))
  const room = (child: LayoutItem) => cap === Infinity ? cap : cap - reach - column(child)
  const locals = visibleChildren(item).map(child => measure(child, ctx, target, room(child)))
  // A2 r2 (358, PM: Arrange on the release344 capture 1369 ms, base 844): the re-shapes below pack the same children again and
  // again (480 of 600 project packs there: most groups keep their shape at most aspects). `pack` reads of a child only its item
  // (the same object here), key, size and header offset, so the same list gets the same places: each list is packed once per
  // `measure`, and a repeat takes those places for its own children. (Its one side effect, `ctx.flowed`, the first pack made.)
  const packed = new Map<string, ReturnType<typeof pack>['placed']>()
  const packChildren = (children: Local[]) => {
    const sig = children.map(l => `${l.item.key}\u0000${l.width}\u0000${l.height}\u0000${l.head ? `${l.head.x},${l.head.y}` : ''}`).join('\u0001')
    const again = packed.get(sig)
    if (again) { const of = new Map(children.map(l => [l.item.key, l])); return again.map(p => ({ ...p, local: of.get(p.local.item.key)! })) }
    const placed = pack(children, { origin: { x: head.left, y: head.top }, head: { width: width(head), height: height(head), strip: STRIP.has(item.kind) } }, ctx, s.mode === 'tree' && item.kind !== 'project' ? TREE.cardGap : s.gap, target, true, item, cap).placed
    packed.set(sig, placed)
    return placed
  }
  let placed = packChildren(locals)
  if (s.mode === 'tree' && item.kind === 'project') {
    const density = (children: typeof placed) => {
      const rects = children.map(p => at(p.x, p.y, p.local.width, p.local.height)), body = union(rects)
      if (!body) return 0
      const innerWidth = Math.max(body.right, Math.min(width(head), TREE.projectHeadMin)) - Math.min(0, body.left)
      // 266c r4 counted the leads band's whole row as used (nothing sat beside it). s2: groups may stand beside it (masonry, in
      // `pack`), so the room beside it is room, measured as such: the leads count at their own size.
      return 1 - unionArea(rects) / (innerWidth * (height(body) + TREE.cardPad))
    }
    const overCap = (children: typeof placed) => { const b = union(children.map(p => at(p.x, p.y, p.local.width, p.local.height))); return b ? Math.max(0, Math.max(b.right, 0) - Math.min(0, b.left) - cap) : 0 }
    // A2 fix 2: a re-shape is kept when it ranks ahead on `projectRank` (void and shape as one fault, as `consider` ranks the
    // packings), no longer when it only lowers void: a lone project's six cards went from 3 × 2 under the lead (in its band,
    // void .28) to one 1384 px row beside it (8.4 × as wide as tall, void .13). Its shape is the box `consider` frames.
    const band = ctx.band ?? PROJECT_ASPECT_BAND
    const rankOf = (children: typeof placed, v: number) => {
      const b = union(children.map(p => at(p.x, p.y, p.local.width, p.local.height)))
      const off = b ? offBand((Math.max(1, width(b)) + 2 * s.padding) / (Math.max(1, height(b)) + 2 * s.padding + TREE.cardPad), band) : 0
      return projectRank(Math.max(0, v - TREE.projectVoidMax), off)
    }
    let voidRatio = density(placed), rank = rankOf(placed, voidRatio)
    let over = overCap(placed)
    // Independently dense groups can still leave a sparse project: unequal row
    // widths/heights need alternative child shapes, not just another root shelf.
    // 266c r4/r5: a refitted hand-placed project keeps within its old width (`refitWidthCap`). Over it, the child shapes are
    // retried whatever the density, and any candidate within the cap (or nearer to it) wins before density.
    // s2: a child re-shaped for the project keeps its own density (GAPS 14: a group ≤ 15 % void), else its natural shape stays.
    const natural = new Map(locals.map(l => [l.item.key, l]))
    // and its width follows its card count: from 5 cards never fewer than ⌈√n⌉ columns (a 6-card group stays 3 across, never
    // 2 × 3); a small group (≤ 4) may stand as one column, which is what lets the masonry's columns end level.
    const columnsOf = (l: Local) => new Set(l.kids.map(k => Math.round(k.x))).size
    const minColumns = (n: number) => n <= 4 ? 1 : Math.ceil(Math.sqrt(n))
    const wideEnough = (l: Local) => l.item.kind !== 'group' || l.item.lead || !l.kids.length || columnsOf(l) >= Math.min(columnsOf(natural.get(l.item.key) ?? l), minColumns(l.kids.length))
    const dense = (l: Local) => { if (l.item.kind !== 'group' || !l.kids.length) return true; const rs = l.kids.map(k => at(k.x, k.y, k.local.width, k.local.height)), b = union(rs)!; return 1 - rs.reduce((n, r) => n + width(r) * height(r), 0) / Math.max(1, width(b) * height(b)) <= TREE.groupVoidMax + 1e-6 }
    const shaped = (child: LayoutItem, aspect: number, outer: number) => { const l = measure(child, ctx, aspect, outer); return wideEnough(l) && (dense(l) || !dense(natural.get(child.key) ?? l)) ? l : natural.get(child.key)! }
    // Re-shapes are tried as before, only for a project over the void bound or the cap (trying them for a dense project out of
    // its band re-shaped dense groups too: a 2-card group stacked, GAPS 14 broken at .175).
    if (voidRatio > TREE.projectVoidMax || over > 1e-6) for (const aspect of [.1, .25, .5, 1, 2, 4, 8, 16]) {
      const candidate = packChildren(visibleChildren(item).map(child => shaped(child, aspect, room(child))))
      const nextVoid = density(candidate), nextOver = overCap(candidate), nextRank = rankOf(candidate, nextVoid)
      if (nextOver < over - 1e-6 || nextOver <= over + 1e-6 && rankAhead(nextRank, rank)) { placed = candidate; voidRatio = nextVoid; over = nextOver; rank = nextRank }
      if (over <= 1e-6 && voidRatio <= TREE.projectVoidMax) break
    }
    // s2 (founder on card v2): one shared aspect re-shapes every group alike (Backend's 7 cards in one row beside one-card groups).
    // Columns of one width fill better: each worker group at most `m` cards across (its width follows its card count up to m),
    // so the masonry in `pack` can stack them into near-equal columns. Each m competes on the same density rule.
    if (voidRatio > TREE.projectVoidMax) for (const m of [1, 2, 3, 4]) {
      // A group's own density holds (GAPS 14: ≤ 15 % void): it takes the most columns ≤ m whose last row leaves at most that.
      const columns = (n: number) => { for (let c = Math.min(m, n); c >= (n <= 4 ? 1 : Math.ceil(Math.sqrt(n))); c--) { const cells = Math.ceil(n / c) * c; if ((cells - n) / cells <= TREE.groupVoidMax) return c } return 0 }
      const across = (child: LayoutItem) => { const n = visibleChildren(child).length, c = child.kind === 'group' && !child.lead && !child.collapsed && !child.rigid && n > 0 ? columns(n) : 0
        return c ? Math.min(room(child), c * CARD_BASE_W.worker + (c - 1) * TREE.cardGap + 2 * TREE.cardPad) : room(child) }
      const candidate = packChildren(visibleChildren(item).map(child => across(child) < room(child) ? shaped(child, 16, across(child)) : natural.get(child.key) ?? measure(child, ctx, target, room(child))))
      const nextVoid = density(candidate), nextOver = overCap(candidate), nextRank = rankOf(candidate, nextVoid)
      if (nextOver <= over + 1e-6 && rankAhead(nextRank, rank)) { placed = candidate; voidRatio = nextVoid; over = nextOver; rank = nextRank }
      if (voidRatio <= TREE.projectVoidMax) break
    }
  }
  // L7 tree: a strip header's width is an output — the container hugs its content (floor: the strip's own minimum), so
  // a one-card group is not drawn a column wide (GAPS 13c/14).
  const headW = s.mode === 'tree' && STRIP.has(item.kind) ? Math.min(width(head), Math.max(item.kind === 'project' ? TREE.projectHeadMin : TREE.groupHeadMin, ...placed.map(p => p.x + p.local.width))) : width(head)
  // Cards sit 8 px inside their group (GAPS 14: card padding 8, group padding 12).
  // 266c r5: a refitted hand-placed project is framed as the canvas draws it (home-containers): its left edge is its header's, or
  // its content's less the padding when that reaches further left. Padded left of a kept header, its stored width drew 12 px
  // too wide on the right (seen when its groups start right of its header: 693 → 705 with no group changed).
  // r6 (VERDICT-266c-r5 F1), the same on the right: the header strip's minimum width never takes it past its old right edge; only
  // content (plus padding) can (a lone leads group left of its header: the strip's floor drew 298 → 319 with nothing grown).
  const refit = s.mode === 'tree' && item.kind === 'project' && !!ctx.refit && !ctx.changed && !!item.hand
  return frame(item, placed, at(0, 0, headW, height(head)), s.mode === 'tree' && item.kind === 'group' ? TREE.cardPad : s.padding, refit, refit ? item.rect.right - head.left : Infinity)
}
function frame(item: LayoutItem, placed: Array<{ local: Local; x: number; y: number }>, head: LayoutRect, padding: number, headLeft = false, oldRight = Infinity): Local {
  const content = union(placed.map(p => at(p.x, p.y, p.local.width, p.local.height)))
  const padded = inflate(union([head, ...(content ? [content] : [])])!, padding)
  const box = headLeft && content ? { ...padded, left: Math.min(head.left, content.left - padding), right: Math.max(content.right + padding, Math.min(padded.right, oldRight)) } : padded
  return { item, width: width(box), height: height(box), head: { x: -box.left, y: -box.top }, kids: placed.map(p => ({ local: p.local, x: p.x - box.left, y: p.y - box.top })) }
}
function emit(local: Local, left: number, top: number, s: Settings, out: Placements) {
  const item = local.item, rect = at(left, top, local.width, local.height)
  if (!local.head) {
    const dx = left - item.rect.left, dy = top - item.rect.top
    out[item.key] = { rect, ...(validRect(item.head) ? { head: shift(item.head, dx, dy) } : {}), dx, dy }
    // A rigid (pinned) container carries every child with it; a leaf only its hidden ones.
    for (const child of (item.pinned || item.rigid) && isContainer(item) ? item.children ?? [] : hiddenChildren(item)) follow(child, dx, dy, out)
    return
  }
  const old = headOf(item, s), head = at(left + local.head.x, top + local.head.y, width(old), height(old))
  const dx = head.left - old.left, dy = head.top - old.top
  out[item.key] = { rect, head, dx, dy }
  for (const kid of local.kids) emit(kid.local, left + kid.x, top + kid.y, s, out)
  for (const hidden of hiddenChildren(item)) follow(hidden, dx, dy, out)
}
/** Rigid translation of a subtree, each key once. */
function follow(item: LayoutItem, dx: number, dy: number, out: Placements, seen = new Set<string>()) {
  if (seen.has(item.key)) return
  seen.add(item.key)
  out[item.key] = { rect: shift(item.rect, dx, dy), ...(validRect(item.head) ? { head: shift(item.head, dx, dy) } : {}), dx, dy }
  for (const child of item.children ?? []) follow(child, dx, dy, out, seen)
}
function conflicts(items: LayoutItem[], out: Placements): Array<[string, string]> {
  const found: Array<[string, string]> = []
  const check = (siblings: LayoutItem[]) => {
    for (let i = 0; i < siblings.length; i++) for (let j = i + 1; j < siblings.length; j++) if (rectsOverlap(out[siblings[i].key].rect, out[siblings[j].key].rect)) found.push([siblings[i].key, siblings[j].key])
    for (const item of siblings) check(visibleChildren(item))
  }
  check(items.filter(i => !i.hidden && validRect(i.rect)))
  return found
}

// ---------------------------------------------------------------------------
// Public API

/** Explicit, user-triggered arrangement of every visible root and container.
 * Membership, collapsed state and pinned anchors are preserved; hidden members follow
 * their container; the camera is untouched (`fitZoom` is advice only). */
export function autoArrange(tree: LayoutTree, viewport: LayoutViewport, options: LayoutOptions = {}): ArrangeResult {
  const s = settings(options)
  const aspect = viewport.width > 0 && viewport.height > 0 ? viewport.width / viewport.height : 16 / 9
  // Inside a project the groups fill a landscape box (§7: wider, not taller — fill rows before columns): the
  // window's shape, held inside the landscape band around 16:10, so a narrow dock still narrows the grid but a
  // project never becomes a tall column.
  const roots = tree.items.filter(i => !i.hidden && validRect(i.rect))
  // A2 (358, A1 finding 6): a project that has the map to itself is shaped like the view (it was held in the landscape band
  // and left two-thirds of the screen empty); several keep the band, the root fills the view (`pack`).
  const alone = options.mode === 'tree' && !options.containerAspect && roots.filter(r => r.kind === 'project').length === 1 && viewport.width > 0 && viewport.height > 0
  const band = alone ? [aspect / ALONE_BAND, aspect * ALONE_BAND] as const : projectAspectBand(viewport)
  const inner = options.containerAspect ?? (alone ? aspect : Math.min(band[1], Math.max(band[0], aspect)))
  const narrow = viewport.width > 0 && viewport.width < NARROW_MAP_PX
  // A2 (358, A1 findings 2 and 4): in the tree, every map's root is held to the view's width at the readable floor (`viewWidth`;
  // was: narrow maps only, `maxWidth`), and scored on the view itself (`view`).
  const tree2 = options.mode === 'tree' && viewport.width > 0 && viewport.height > 0
  const ctx: Ctx = { s, band, refit: !!options.held, ...(narrow ? { maxWidth: viewport.width / s.minZoom - 48 } : {}), ...(tree2 ? { viewWidth: viewport.width / s.minZoom - 48 } : {}), lifted: liftEdges(tree.edges ?? [], parents(tree)), flowed: new Set(), ...incremental(tree, options.incremental), ...(options.mode === 'tree' && viewport.width > 0 ? { rootMaxWidth: viewport.width / TREE.midZoom } : {}), ...(tree2 ? { view: viewport, stay: !!options.stay } : {}) }
  if (ctx.changed) { ctx.parent = new Map(); ctx.roots = roots; walk(tree.items, item => { for (const child of item.children ?? []) ctx.parent!.set(child.key, item) }) }
  // 458: a refitted project may grow wider (no implicit width), up to a kept project standing beside it on its right.
  if (ctx.refit) ctx.roomRight = new Map(roots.filter(r => r.hand && r.kind === 'project').map(r => [r.key, Math.min(Infinity, ...roots.filter(o => o !== r && o.pinned && o.rect.left >= r.rect.right - .5 && o.rect.top < r.rect.bottom && r.rect.top < o.rect.bottom).map(o => o.rect.left - s.rootGap - r.rect.left))]))
  const locals = roots.map(root => measure(root, ctx, inner))
  // Origin from headers, not drawn bounds: renderers pad boxes differently, and re-arranging must not creep.
  // 266c r3 (VERDICT-266c-r2 F1, +28 px per Arrange): a measured container's box starts `local.head` before its header, which is
  // more than `padding` when content reaches out past the header's left/top (a hand-kept group, a wide leads row). The frame is
  // that measured box, so the root packed first lands with its header where it is and a second Arrange starts from the same origin.
  const frames = union(roots.map((r, i) => {
    const head = locals[i].head
    if (!isContainer(r)) return r.rect
    const h = headOf(r, s)
    return head ? at(h.left - head.x, h.top - head.y, 0, 0) : inflate(h, s.padding)
  }))
  const origin = options.origin ?? (frames ? { x: frames.left, y: frames.top } : { x: 0, y: 0 })
  const { placed } = pack(locals, { origin }, ctx, s.rootGap, aspect, true)
  const placements: Placements = {}
  for (const p of placed) emit(p.local, origin.x + p.x, origin.y + p.y, s, placements)
  for (const hidden of tree.items.filter(i => !roots.includes(i))) follow(hidden, 0, 0, placements)
  if (!ctx.changed && tree.edges?.length) swapSlots(tree, placements, s, ctx.flowed)
  const bounds = union(roots.map(r => placements[r.key].rect)) ?? at(origin.x, origin.y, 0, 0)
  const fitZoom = width(bounds) && height(bounds) ? Math.min(viewport.width / width(bounds), viewport.height / height(bounds)) : 1
  const wiring = arrangementWiring(tree, placements, options.routes !== false, s)
  return { placements, bounds, aspect: height(bounds) ? width(bounds) / height(bounds) : 0, fitZoom, readable: fitZoom >= s.minZoom, conflicts: conflicts(roots, placements), undo: snapshot(tree), ...wiring }
}

function parents(tree: LayoutTree): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>()
  const visit = (items: LayoutItem[], parent?: string) => { for (const item of items) { if (out.has(item.key)) continue; out.set(item.key, parent); visit(item.children ?? [], item.key) } }
  visit(tree.items)
  return out
}

function incremental(tree: LayoutTree, mode: LayoutOptions['incremental']): Pick<Ctx, 'changed' | 'previous'> {
  if (!mode) return {}
  const previous = mode.previous, explicit = new Set(mode.changed ?? []), memo = new Map<string, boolean>()
  const changed = (item: LayoutItem): boolean => {
    const known = memo.get(item.key)
    if (known !== undefined) return known
    const before = previous?.rects[item.key]
    const result = explicit.has(item.key) || !!previous && !before
      || (!isContainer(item) && !!before && (width(before) !== width(item.rect) || height(before) !== height(item.rect)))
      || visibleChildren(item).some(changed)
    memo.set(item.key, result)
    return result
  }
  walk(tree.items, changed)
  return { changed, previous }
}

/** Refinement with every container placed: same-size, unpinned sibling cards trade slots while that
 * shortens total weighted wire length, now that cross-group and cross-project neighbours have
 * positions. Slots are unchanged, so no container resizes and nothing can start to overlap. */
function swapSlots(tree: LayoutTree, placements: Placements, s: Settings, flowed: Set<string>) {
  const { drawn, edges } = drawnEdges(tree, placements, s)
  const neighbours = new Map<string, Array<{ key: string; w: number }>>()
  for (const e of edges) for (const [a, b] of [[e.from, e.to], [e.to, e.from]]) { const list = neighbours.get(a) ?? []; list.push({ key: b, w: e.weight }); neighbours.set(a, list) }
  const mid = (r: LayoutRect) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 })
  const cost = (key: string, r: LayoutRect, other?: string) => (neighbours.get(key) ?? []).reduce((sum, n) => {
    if (n.key === other) return sum
    const a = mid(r), b = mid(drawn.get(n.key)!)
    return sum + n.w * (Math.abs(a.x - b.x) + Math.abs(a.y - b.y))
  }, 0)
  const containers: LayoutItem[] = []
  walk(tree.items, item => { if (isContainer(item) && !item.collapsed && !item.hidden) containers.push(item) })
  for (const container of containers) {
    // A card-like run that owns hidden members is not swappable: a swap would leave them behind.
    const swappable = visibleChildren(container).filter(c => !isContainer(c) && !c.children?.length && !c.pinned && !flowed.has(c.key) && neighbours.has(c.key) && placements[c.key])
    const bySize = new Map<string, LayoutItem[]>()
    for (const c of swappable) { const r = placements[c.key].rect, id = `${width(r)}x${height(r)}`; bySize.set(id, [...(bySize.get(id) ?? []), c]) }
    const peers = visibleChildren(container).filter(c => !isContainer(c) && !c.pinned && !flowed.has(c.key) && placements[c.key])
    for (const same of bySize.values()) {
      // Unconnected cards of the same size are free slots too.
      const pool = peers.filter(c => { const r = placements[c.key].rect, q = placements[same[0].key].rect; return width(r) === width(q) && height(r) === height(q) })
      if (pool.length < 2) continue
      for (let pass = 0, improved = true; improved && pass < 8; pass++) {
        improved = false
        for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) {
          const a = pool[i], b = pool[j], ra = placements[a.key].rect, rb = placements[b.key].rect
          if (!neighbours.has(a.key) && !neighbours.has(b.key)) continue
          const before = cost(a.key, ra, b.key) + cost(b.key, rb, a.key), after = cost(a.key, rb, b.key) + cost(b.key, ra, a.key)
          if (after >= before - 1e-6) continue
          placements[a.key] = { rect: rb, dx: rb.left - a.rect.left, dy: rb.top - a.rect.top }
          placements[b.key] = { rect: ra, dx: ra.left - b.rect.left, dy: ra.top - b.rect.top }
          drawn.set(a.key, rb); drawn.set(b.key, ra)
          improved = true
        }
      }
    }
  }
}

/** Drawn endpoint rects, card obstacles, and the tree's edges resolved to drawn items (merged). */
function drawnEdges(tree: LayoutTree, placements: Placements, s: Settings) {
  const up = parents(tree), drawn = new Map<string, LayoutRect>(), obstacles: LayoutRect[] = []
  const visit = (items: LayoutItem[]) => {
    for (const item of items) {
      const p = placements[item.key]
      if (!p) continue
      if (!isContainer(item)) { drawn.set(item.key, p.rect); obstacles.push(p.rect); continue }
      if (item.collapsed) { drawn.set(item.key, p.rect); obstacles.push(p.rect); continue }
      // A run's own card is a card. Group and project header strips are obstacles too (§7: no wire runs under
      // a container header); a wire to the container itself docks on its strip's outside.
      const head = p.head ?? headOf(item, s)
      drawn.set(item.key, head)
      obstacles.push(head)
      visit(visibleChildren(item))
    }
  }
  visit(tree.items.filter(i => !i.hidden && validRect(i.rect)))
  const resolve = (key: string) => { for (let k: string | undefined = key, n = 0; k !== undefined && n < 64; k = up.get(k), n++) if (drawn.has(k)) return k; return undefined }
  const ancestor = (a: string, b: string) => { for (let k = up.get(b); k !== undefined; k = up.get(k)) if (k === a) return true; return false }
  const merged = new Map<string, LayoutEdge>()
  for (const e of tree.edges ?? []) {
    const from = resolve(e.from), to = resolve(e.to)
    if (!from || !to || from === to || ancestor(from, to) || ancestor(to, from)) continue
    const id = JSON.stringify([from, to]), prev = merged.get(id)
    if (prev) prev.weight += e.weight; else merged.set(id, { from, to, weight: e.weight, kind: e.kind })
  }
  return { drawn, obstacles, edges: [...merged.values()] }
}

/** Routes and metrics for the tree's edges under `placements`. */
function arrangementWiring(tree: LayoutTree, placements: Placements, route: boolean, s: Settings): Pick<ArrangeResult, 'routes' | 'unrouted' | 'metrics'> {
  const { drawn, obstacles, edges } = drawnEdges(tree, placements, s)
  const metrics = wireMetrics(drawn, edges)
  if (!route) return { routes: [], unrouted: [], metrics }
  const requests: RouteRequest[] = edges.map(e => ({ ...e, a: drawn.get(e.from)!, b: drawn.get(e.to)! }))
  const routed = routeOrthogonal(requests, obstacles, s.gap / 2)
  // Parallel wires get their own lanes (§7): no two segments share a corridor.
  const spread = spreadLanes(routed.routes.map((r, i) => ({ ...r, key: `${i}` })), undefined, obstacles)
  return { routes: spread.map(({ key: _k, ...r }) => r), unrouted: routed.unrouted, metrics }
}

/** Wire metrics of any placement of `tree` (e.g. the size-only baseline), resolved like Auto-arrange. */
export function arrangementMetrics(tree: LayoutTree, placements: Placements, options: LayoutOptions = {}): ArrangeResult['metrics'] & { routeCrossings?: number } {
  return arrangementWiring(tree, placements, false, settings(options)).metrics
}
/** Orthogonal routes for any placement of `tree`, e.g. to compare the baseline's wiring. */
export function arrangementRoutes(tree: LayoutTree, placements: Placements, options: LayoutOptions = {}): Pick<ArrangeResult, 'routes' | 'unrouted'> {
  const { routes, unrouted } = arrangementWiring(tree, placements, true, settings(options))
  return { routes, unrouted }
}

/** Fit to content: the smallest bounds holding the head and visible children, plus padding. */
export function fitToContent(container: LayoutItem, options: LayoutOptions = {}): LayoutRect {
  const s = settings(options)
  return inflate(union([headOf(container, s), ...visibleChildren(container).map(c => c.rect)])!, s.padding)
}

/** Resize minimum for a container anchored at its top-left, from visible children's current rects only. */
export function minBounds(container: LayoutItem, options: LayoutOptions = {}): { width: number; height: number } {
  const s = settings(options), head = headOf(container, s), boxes = [head, ...visibleChildren(container).map(c => c.rect)]
  return { width: Math.max(...boxes.map(b => b.right)) + s.padding - container.rect.left, height: Math.max(...boxes.map(b => b.bottom)) + s.padding - container.rect.top }
}

/** Fit content to container: reflows direct visible children into as many columns as the
 * bounds allow, shrinking gaps from `gap` to `minGap`. Children keep their sizes (nested
 * containers move rigidly); what still cannot fit is reported as overflow. */
export function fitContentToContainer(container: LayoutItem, bounds: LayoutRect, options: LayoutOptions = {}): ReflowResult {
  const s = settings(options), old = headOf(container, s)
  const box = at(bounds.left, bounds.top, Math.max(width(bounds), width(old) + 2 * s.padding), Math.max(height(bounds), height(old) + 2 * s.padding))
  const head = at(box.left + s.padding, box.top + s.padding, width(old), height(old))
  const dx = head.left - old.left, dy = head.top - old.top
  const limit = width(box) - 2 * s.padding, room = height(box) - 2 * s.padding
  const children = visibleChildren(container)
  // Pinned children keep their offset from the head; everything else flows around them.
  const pinned = children.filter(c => c.pinned).map(item => ({ item, x: item.rect.left - old.left, y: item.rect.top - old.top }))
  const free = children.filter(c => !c.pinned)
  const strip = STRIP.has(container.kind)
  const obstacles = [...pinned.map(p => at(p.x, p.y, width(p.item.rect), height(p.item.rect))), ...(strip ? [] : [at(0, 0, width(old), height(old))])]
  // Content area in head coordinates is [0, limit] × [0, room]; a pinned child can sit left of or above it.
  const outside = (p: { item: LayoutItem; x: number; y: number }) => p.x < 0 || p.y < 0 || p.x + width(p.item.rect) > limit || p.y + height(p.item.rect) > room
  const gaps: number[] = []
  for (let g = s.gap; g > s.minGap; g -= 2) gaps.push(g)
  gaps.push(s.minGap)
  let chosen!: { gap: number; placed: Array<{ item: LayoutItem; x: number; y: number }>; rows: number[] }
  for (const gap of gaps) {
    const packed = shelf(free.map(item => ({ key: item.key, width: width(item.rect), height: height(item.rect) })), limit, obstacles, gap, strip ? height(old) + gap : 0)
    chosen = { gap, rows: packed.rows, placed: [...pinned, ...free.map(item => ({ item, ...packed.at.get(item.key)! }))] }
    // Pinned children cannot be helped by a smaller gap, so only free children drive the search.
    if (!chosen.placed.some(p => !p.item.pinned && outside(p))) break
  }
  const overflow = chosen.placed.filter(outside).map(p => p.item.key)
  const placements: Placements = { [container.key]: { rect: box, head, dx, dy } }
  for (const p of chosen.placed) follow(p.item, head.left + p.x - p.item.rect.left, head.top + p.y - p.item.rect.top, placements)
  for (const hidden of hiddenChildren(container)) follow(hidden, dx, dy, placements)
  return { placements, bounds: box, gap: chosen.gap, columns: Math.max(0, ...chosen.rows), overflow, fits: !overflow.length }
}

/** Pure translation of the selected items and all their descendants (hidden included).
 * Sizes never change and a key selected together with an ancestor moves once. */
export function translate(selection: LayoutItem[], dx: number, dy: number): Placements {
  const out: Placements = {}, seen = new Set<string>()
  for (const item of selection) follow(item, dx, dy, out, seen)
  for (const key of Object.keys(out)) out[key].rigid = true
  return out
}

/** Resolves selected keys (any kind, any depth) to tree items, in tree order. */
export function selectItems(tree: LayoutTree, keys: Iterable<string>): LayoutItem[] {
  const wanted = new Set(keys), found: LayoutItem[] = []
  walk(tree.items, item => { if (wanted.has(item.key)) found.push(item) })
  return found
}

export function snapshot(tree: LayoutTree): LayoutSnapshot {
  const snap: LayoutSnapshot = { version: 1, rects: {}, heads: {} }
  walk(tree.items, item => { snap.rects[item.key] = { ...item.rect }; if (item.head) snap.heads[item.key] = { ...item.head } })
  return snap
}
/** Applies placements to a tree (e.g. a preview). Unplaced items are unchanged. */
export function applyPlacements(tree: LayoutTree, placements: Placements): LayoutTree {
  const map = (item: LayoutItem): LayoutItem => {
    const p = placements[item.key], next: LayoutItem = { ...item, ...(p ? { rect: { ...p.rect } } : {}), ...(item.children ? { children: item.children.map(map) } : {}) }
    if (p?.head) next.head = { ...p.head }
    if (p && item.anchor) next.anchor = { x: item.anchor.x + p.dx, y: item.anchor.y + p.dy }
    return next
  }
  return { ...tree, items: tree.items.map(map) }
}
/** Undo: restores exactly the geometry captured before the arrangement. */
export function restoreSnapshot(tree: LayoutTree, snap: LayoutSnapshot, anchors?: LayoutTree): LayoutTree {
  const original = new Map<string, Point | undefined>()
  if (anchors) walk(anchors.items, item => original.set(item.key, item.anchor))
  const map = (item: LayoutItem): LayoutItem => {
    const next: LayoutItem = { ...item, rect: snap.rects[item.key] ? { ...snap.rects[item.key] } : item.rect, ...(item.children ? { children: item.children.map(map) } : {}) }
    if (snap.heads[item.key]) next.head = { ...snap.heads[item.key] }; else if (snap.rects[item.key]) delete next.head
    if (original.has(item.key)) { const a = original.get(item.key); if (a) next.anchor = { ...a }; else delete next.anchor }
    return next
  }
  return { ...tree, items: tree.items.map(map) }
}

// ---------------------------------------------------------------------------
// Home adapter: HomeMapModel + HomeLayout ⇄ LayoutTree

const kindOf = (n: HomeMapNode): LayoutKind => n.kind === 'run' ? 'run' : n.kind === 'node' ? 'node' : 'agent'

/** The relationships the map already draws, as weighted layout edges: coordinator ("manages") links,
 * run dependencies and verifications, and message traffic (delegations, reviews, cross-project)
 * weighted by volume and recency. Containment is structure, not a wire. */
export function homeLayoutEdges(model: HomeMapModel): LayoutEdge[] {
  const keyOf = new Map(model.nodes.map(n => [n.id, nodeLayoutKey(n)]))
  return model.links.flatMap(link => {
    const from = keyOf.get(link.from), to = keyOf.get(link.to)
    return link.kind !== 'contains' && from && to && from !== to ? [{ from, to, weight: linkWeight(link), kind: link.kind }] : []
  })
}

/** Builds the engine tree from the raw `homeMapModel` output and the saved layout, arranging a
 * copy exactly as the canvas does (the caller's layout is not mutated). Heads are the minimum extents
 * `homeContainers`/`homeProjectRegions` always draw around a header (a group spans its
 * header width, a project its tile width), so a packed box is never narrower than what the
 * canvas renders. Its padding covers their 4–8 unit content margins. Rendered items carry their
 * displayed anchor; saved anchors that are not rendered become hidden members of their
 * nearest rendered container. Pinned defaults to `manual: true`. */
export function homeLayoutTree(raw: HomeMapModel, layout: HomeLayout, pinned: (key: string) => boolean = key => layout.positions[key]?.manual === true, held?: (key: string) => boolean): LayoutTree {
  // 266c: with `held` (an explicit arrange that refits), what is pinned but not held is pinned by a hand placement only.
  const hand = (key: string) => held && pinned(key) && !held(key) ? { hand: true } : {}
  const model = arrangeHome(raw, structuredClone(layout)), saved = arrangeSaved(raw, structuredClone(layout))
  const recorded = new Map<string, Point>([...saved.nodes.map(n => [nodeLayoutKey(n), { x: n.x, y: n.y }] as [string, Point]), ...saved.groups.map(g => [headerLayoutKey(g.kind, g.key), { x: g.x ?? 0, y: g.y }] as [string, Point])])
  const drift = (key: string, at: Point): Point | undefined => { const r = recorded.get(key); return r && (r.x !== at.x || r.y !== at.y) ? { x: at.x - r.x, y: at.y - r.y } : undefined }
  // Founder 19 Sep ("can't move projects into empty space", "a project gets moved by moving another"): container bounds
  // are the DRAWN boxes — after resize compression — so moves, pushes and resize minimums collide with what is on screen,
  // not with the uncompressed content a compressed group no longer shows.
  const bounds = new Map(homeContainers(homeCompress(model, layout).model, layout.sizes).map(c => [c.key, { left: c.left, top: c.top, right: c.right, bottom: c.bottom }]))
  const items = new Map<string, LayoutItem>()
  const leaf = (n: HomeMapNode): LayoutItem => {
    const key = nodeLayoutKey(n), children = model.nodes.filter(c => c.kind === 'run' && c.parentCard === n.id || n.kind === 'run' && c.kind === 'node' && c.run?.runId === n.run?.runId).map(leaf)
    const item: LayoutItem = { key, kind: kindOf(n), rect: contentBox(n), ...(n.heldArrival ? { keepArrival: true } : {}), anchor: { x: n.x, y: n.y }, pinned: pinned(key), ...hand(key), drift: drift(key, n), ...(n.leadership || n.lead?.roles.some(r => r.kind === 'lead-group' || r.kind === 'coordinator') ? { lead: true } : {}) }
    if (children.length) Object.assign(item, { rect: bounds.get(key) ?? contentBox(n), head: contentBox(n), children })
    items.set(key, item)
    return item
  }
  const groupKeyOf = (n: HomeMapNode) => `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`
  const urgency = cardUrgency(raw)
  const tree: LayoutTree = { edges: homeLayoutEdges(raw), items: model.groups.filter(g => g.kind === 'project').map(p => {
    const key = headerLayoutKey('project', p.key), x = p.x ?? 0
    const groups = model.groups.filter(g => g.kind === 'group' && g.projectKey === p.key).map(g => {
      const gKey = headerLayoutKey('group', g.key), gx = g.x ?? 0
      const members = g.collapsed ? [] : model.nodes.filter(n => n.kind === 'agent' && groupKeyOf(n) === g.key).map(leaf)
      // A collapsed group is a compact container at header height (141): plan with the shape that is drawn.
      // L7: a hugged group's strip ends at its drawn box, not the model column, so minimum bounds and resizes agree.
      const drawn = bounds.get(gKey)
      const head = g.collapsed ? collapsedGroupBox(gx, g.y, g.width ?? 320) : { left: gx + 16, top: g.y - 8, right: Math.min(gx + (g.width ?? 320) - 8, drawn ? drawn.right - 8 : Infinity), bottom: g.y + 36 }
      // L7: the leads band is the leadership group, or a plain group whose members are all leads (a "Lead"/"Leads" group).
      // 331: a group with a slot is planned as its slot box, rigid (Arrange moves it whole, never resizes it).
      const slot = layout.slots?.[gKey]
      const item: LayoutItem = { key: gKey, kind: 'group', rect: slot && !g.collapsed ? slotBox(gx, g.y, slot) : bounds.get(gKey) ?? { ...head, bottom: g.y + 82 }, head, ...(slot && !g.collapsed ? { rigid: true } : {}), anchor: { x: gx, y: g.y }, pinned: pinned(gKey), ...hand(gKey), collapsed: !!g.collapsed, children: members, drift: drift(gKey, { x: gx, y: g.y }), ...(g.needs ? { activity: 2 } : g.working || g.waiting ? { activity: 1 } : {}), ...(g.leadership || (members.length > 0 && members.every(m => m.lead)) ? { lead: true } : {}) }
      items.set(gKey, item)
      return item
    })
    const runs = model.nodes.filter(n => n.kind === 'run' && n.projectKey === p.key && !model.nodes.some(c => c.id === n.parentCard)).map(leaf)
    const loose = model.nodes.filter(n => n.kind === 'agent' && n.projectKey === p.key && !items.has(nodeLayoutKey(n))).map(leaf)
    // The project's header band ends where its first child starts (settle floor p.y + 8, less the packing gap).
    const drawn = bounds.get(key)
    const head = { left: x + 8, top: p.y - 26, right: Math.min(x + (p.width ?? model.width), drawn ? drawn.right - 8 : Infinity), bottom: p.y - 8 }
    // A2 (358, A1 finding 5): a project's activity, as a group's: 2 one of its agents needs the human, 1 one is working (Arrange
    // packs the projects in that order; `pack`, the root).
    const urgent = Math.min(3, ...model.nodes.filter(n => n.kind === 'agent' && n.projectKey === p.key).map(urgency), ...model.groups.filter(g => g.kind === 'group' && g.projectKey === p.key && g.overflow?.needs).map(() => 0))
    const item: LayoutItem = { key, kind: 'project', rect: bounds.get(key) ?? head, head, anchor: { x, y: p.y }, pinned: pinned(key), ...hand(key), children: [...groups, ...runs, ...loose], drift: drift(key, { x, y: p.y }), ...(urgent === 0 ? { activity: 2 } : urgent === 1 ? { activity: 1 } : {}) }
    items.set(key, item)
    return item
  }) }
  // Shallowest first, so a hidden run card exists before the hidden entries it owns.
  const orphans = Object.entries(layout.positions).filter(([key]) => (key.startsWith('node:') || key.startsWith('header:["group"')) && !items.has(key)).sort((a, b) => a[1].parents.length - b[1].parents.length)
  for (const [key, entry] of orphans) {
    const header = key.startsWith('header:["group"')
    // The deepest recorded container wins: parents are [project, group | parent card, …ancestors].
    // A run card owns its recorded nodes and subgraph cards even while collapsed or hidden.
    const owner = [...entry.parents.slice(1), ...entry.parents.slice(0, 1)].map(k => items.get(k)).find(i => i?.children || i?.kind === 'run')
    if (!owner) continue
    owner.children ??= []
    const kind: LayoutKind = header ? 'group' : key.startsWith('node:["run-node"') ? 'node' : key.startsWith('node:["run"') ? 'run' : 'agent'
    // Same shape offsets as contentBox / the group header strip; a hidden rect never contributes to bounds, it only follows.
    const rect = header ? { left: entry.x + 16, top: entry.y - 8, right: entry.x + 632, bottom: entry.y + 36 } : kind === 'run' ? { left: entry.x - 34, top: entry.y - 74, right: entry.x + 224, bottom: entry.y + 74 + (entry.detailHeight ?? 0) } : { left: entry.x - 112, top: entry.y - 44, right: entry.x + 112, bottom: entry.y + 44 + (entry.detailHeight ?? 0) }
    const hidden: LayoutItem = { key, kind, hidden: true, rect, pinned: entry.manual === true, ...(owner.drift ? { drift: owner.drift } : {}) }
    owner.children!.push(hidden); items.set(key, hidden)
  }
  // A collapsed container occupies its header only (founder.140); hidden members follow it and are
  // placed below the header again when it is expanded.
  return tree
}

const LIMIT = 1_000_000
const clamp = (v: number) => Math.max(-LIMIT, Math.min(LIMIT, v))
export type SizeMode = { sizes: 'keep'; resize?: true } | { sizes: 'fit' } | { sizes: 'set'; key: string } | { sizes: 'hug' }
/** Writes placements back to a HomeLayout so the next render draws each rendered item at its
 * displayed anchor + delta (collapse no longer projects anchors, so displayed = saved). Only
 * `markManual` keys become manual; every other anchor keeps its flag. Hidden anchors move from
 * their saved position. `fit` clears arranged containers' saved sizes (Fit to content); `set`
 * stores one container's bounds (Fit content to container). */
export function applyToHomeLayout(layout: HomeLayout, tree: LayoutTree, placements: Placements, mode: SizeMode, markManual: Iterable<string> = [], humanEdit = true): HomeLayout {
  const positions = { ...layout.positions }, sizes = { ...layout.sizes }, manual = new Set(markManual)
  walk(tree.items, item => {
    const p = placements[item.key], saved = positions[item.key]
    if (!saved) return
    // Any explicit write stores where everything is drawn: a moved card must not keep a container whose saved anchor
    // still sits where settling no longer draws it.
    // 216: a rendered anchor written where it is drawn (drift materialised, or placed) is no longer an arrival.
    const placedCard = (e: typeof saved) => !item.hidden && !item.keepArrival ? (({ arrival: _arrival, ...rest }) => rest)(e) : e
    if (!p) { if (item.drift) positions[item.key] = { ...placedCard(settleLegacyProjection(saved)), x: clamp(saved.x + item.drift.x), y: clamp(saved.y + item.drift.y) }; return }
    const from = item.hidden ? { x: saved.x + (item.drift?.x ?? 0), y: saved.y + (item.drift?.y ?? 0) } : item.anchor ?? saved, x = clamp(from.x + p.dx), y = clamp(from.y + p.dy)
    // 209 r2: a card the arrange places takes its class box (`contentBox`) as its slot from now on; the legacy reserve saved
    // below it (`restingSlot`) is dropped, so the arrangement is a fixed point of the settle. 240A: not on a rigid move (a drag,
    // a nudge, a push carries its cards as they are): dropping the reserve there shrank the moved group, and with it its project.
    // 209 r3 (anchor contract, `anchoredCardX`): a card written where it is DRAWN stores the width it is drawn at; a hidden one
    // moves from its saved anchor and keeps its saved `w`.
    const drawnW = !item.hidden && item.anchor && (item.kind === 'agent' || item.kind === 'node') ? { w: item.rect.right - item.rect.left } : {}
    const fresh = { ...(!p.rigid && item.key.startsWith('node:') && saved.detailHeight ? { detailHeight: 0 } : {}), ...drawnW }
    const base = item.anchor ? placedCard(settleLegacyProjection(saved)) : settleLegacyProjection(saved)
    // 235c r4: made manual, or re-packed by an arrange, an entry is no longer `pushed`; a rigid carry (a parent dragged) keeps it.
    if (manual.has(item.key)) positions[item.key] = { ...unpushed(base), x, y, manual: true, ...fresh }
    else positions[item.key] = { ...(mode.sizes === 'hug' || mode.sizes === 'fit' ? unpushed(base) : base), x, y, ...fresh }
    if (!p.head) return
    const sizeKey = `${item.key}:${item.collapsed ? 'collapsed' : 'expanded'}`
    // A pinned container keeps its size: "Arrange leaves it here" is position and size (§4.1).
    // 266c: a refitted hand-placed container (`hand`) hugs like an arranged one; only Inspector-held ones keep theirs.
    if (mode.sizes === 'fit' && (!item.pinned || item.hand)) delete sizes[sizeKey]
    if (mode.sizes === 'set' && mode.key === item.key) sizes[sizeKey] = { width: width(p.rect), height: height(p.rect) }
    // L7 tree: every arranged container is stored at content + padding, so groups and projects hug (a saved size is what
    // lets a group be narrower than its column and a project narrower than the model's). GAPS 23: it is a hint, not a
    // pin — it holds only while the content still fits it (home-containers), so a retired card never leaves a void.
    if (mode.sizes === 'hug' && (!item.pinned || item.hand) && !item.collapsed) sizes[sizeKey] = { width: width(p.rect), height: height(p.rect) }
  })
  // 216c: an ARRANGE (it re-packs: sizes hug / fit) ends the ghosts of what departed, so their room is reclaimed. A drag or a
  // push keeps them: moving one card must not release every departed space on the map.
  const { ghosts: _ghosts, ...geometry } = layout.geometry ?? ({} as NonNullable<HomeLayout['geometry']>)
  const arrange = mode.sizes === 'hug' || mode.sizes === 'fit'
  // 245-r2: a move back to an ignored saved anchor can leave every coordinate byte unchanged.
  // It is still an explicit move from the DRAWN position. Mark the collision convention at this
  // write boundary and invalidate its old cache once; later arrivals retain the new convention.
  let hasReserve = false
  walk(tree.items, item => { if (!item.hidden && (positions[item.key]?.detailHeight ?? 0) > 0) hasReserve = true })
  const migrate = humanEdit && !!layout.geometry && !layout.geometry.paintedCollisions && hasReserve && (mode.sizes === 'keep' && mode.resize || Object.values(placements).some(p => Math.abs(p.dx) > 1e-9 || Math.abs(p.dy) > 1e-9))
  // 313 r2: an Arrange also ends the size floor of each project it re-packed (a project shrinks only when Arrange is pressed).
  const unfloored = (g: NonNullable<HomeLayout['geometry']>) => { if (!g.floors) return g; const floors = { ...g.floors }; walk(tree.items, item => { if (item.key.startsWith('header:["project"') && placements[item.key]) delete floors[item.key] }); return { ...g, floors } }
  const nextGeometry = arrange ? unfloored(geometry as NonNullable<HomeLayout['geometry']>) : layout.geometry
  return { ...layout, positions, ...(layout.sizes || Object.keys(sizes).length ? { sizes } : {}),
    ...(layout.geometry && (arrange || migrate) ? { geometry: { ...nextGeometry!, ...(migrate ? { paintedCollisions: true as const, edits: '' } : {}) } } : {}) }
}

// ---------------------------------------------------------------------------
// Home actions: each returns the next HomeLayout for exactly one write by the caller.

/** Auto-arrange: every visible project and container is packed for `viewport` (the visible map
 * area in px), and arranged containers are fitted to their content again. */
/** A2 r2: the root's rated candidates within one `arrangeHomeLayout` (see the root pack); none outside one. */
let rootMemo: Map<string, Array<{ positions: Map<string, Point>; over: number; zoom: number; shown: number; first: boolean; score: () => number }>> | undefined
export function arrangeHomeLayout(raw: HomeMapModel, layout: HomeLayout, viewport: LayoutViewport, options?: LayoutOptions): { layout: HomeLayout; result: ArrangeResult } {
  const outer = rootMemo === undefined
  if (outer) rootMemo = new Map()
  try { return arrangeHomeLayoutSettled(raw, layout, viewport, options) } finally { if (outer) rootMemo = undefined }
}
function arrangeHomeLayoutSettled(raw: HomeMapModel, layout: HomeLayout, viewport: LayoutViewport, options?: LayoutOptions): { layout: HomeLayout; result: ArrangeResult } {
  const first = arrangeHomeLayoutOnce(raw, layout, viewport, options)
  // 266c r2 (verifier, VERDICT-266c: the founder's real layout wrote again on the SECOND Arrange, 656 positions, HW reshaped
  // 903×1346 → 1344×810): a refitted hand-placed container is measured from its drawn rect, and the rect the first pack
  // leaves (after the render's settle) packs differently once more. As 235b does for a selection, the write is the settled
  // result re-arranged until another Arrange of what the map draws writes nothing: still one write, one undo entry.
  if (!options?.held) return first
  return { layout: settleArrangement('arrange', raw, layout, viewport, options, first.layout, settled => arrangeHomeLayoutOnce(raw, settled, viewport, options).layout), result: first.result }
}
/** 266c r3 backstop (PM ruling on VERDICT-266c-r2 F1): an arrangement that does not reach its fixed point within
 *  ARRANGE_SETTLE_PASSES writes its last SETTLED pass and remembers what that write looks like (`arrangedMark`). The next click on
 *  exactly that input (same document, same arrange tree: membership, sizes, states, holds, viewport) is then no write, so a
 *  repeated click never moves the map again even where the passes would not converge. Any other change makes a new input and
 *  arranges normally. In memory only: what it guards is the repeated click. */
const unsettled = new Map<'arrange' | 'rearrangeAll', string>()
/** Tests: forget the backstop's marks, so a repeated click shows the arrangement's own fixed point, not the backstop's. */
export const forgetUnsettledArrangements = () => unsettled.clear()
/** A deterministic fingerprint of an arrangement's whole input: the saved document and the tree the arrange packs (rounded to
 *  1/100 px), for this viewport and these options. Equal fingerprints arrange identically. */
function arrangedMark(kind: 'arrange' | 'rearrangeAll', raw: HomeMapModel, layout: HomeLayout, viewport: LayoutViewport, options: LayoutOptions | undefined): string {
  const drawn = structuredClone(layout)
  arrangeHome(raw, drawn)
  const tree = homeLayoutTree(raw, drawn, options?.pinned, options?.held)
  const text = JSON.stringify([kind, viewport.width, viewport.height, options?.mode ?? '', drawn.positions, drawn.sizes ?? {}, drawn.fit ?? {}, tree], (_key, v) => typeof v === 'number' ? Math.round(v * 100) / 100 : typeof v === 'function' ? undefined : v)
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677) }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `${text.length}:${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16)}`
}
/** 266c r2/r3: the arrangement as the map will draw it (`arrangeHome`, the render's own settle), re-arranged until one more
 *  arrange of what is drawn writes nothing (`layoutWriteChanges`, manual flags included). An arrangement that writes nothing
 *  hands back the caller's layout itself, so a repeated click is byte-identical (no last-bit float drift, no dropped `arrival`
 *  marker), not merely equal within tolerance. Exported for the backstop's test (`again` stands in for one arrange pass). */
export function settleArrangement(kind: 'arrange' | 'rearrangeAll', raw: HomeMapModel, layout: HomeLayout, viewport: LayoutViewport, options: LayoutOptions | undefined, first: HomeLayout, again: (settled: HomeLayout) => HomeLayout): HomeLayout {
  const mark = unsettled.get(kind)
  if (mark !== undefined && mark === arrangedMark(kind, raw, layout, viewport, options)) return layout
  let next = first, converged = false
  for (let pass = 0; pass < ARRANGE_SETTLE_PASSES && !converged; pass++) {
    const settled = structuredClone(next)
    arrangeHome(raw, settled)
    const after = again(settled)
    converged = !layoutWriteChanges(settled, after, { manual: true })
    next = converged ? settled : after
  }
  if (converged) unsettled.delete(kind)
  else { next = structuredClone(next); arrangeHome(raw, next); unsettled.set(kind, arrangedMark(kind, raw, next, viewport, options)) }
  return layoutWriteChanges(layout, next, { manual: true }) ? next : layout
}
function arrangeHomeLayoutOnce(raw: HomeMapModel, layout: HomeLayout, viewport: LayoutViewport, options?: LayoutOptions): { layout: HomeLayout; result: ArrangeResult } {
  const tree = homeLayoutTree(raw, layout, options?.pinned, options?.held)
  const result = autoArrange(tree, viewport, options)
  const next = applyToHomeLayout(layout, tree, result.placements, { sizes: options?.mode === 'tree' ? 'hug' : 'fit' })
  if (next.fit) {
    const keep = new Set<string>()
    // 266c: a refitted hand-placed container drops its fit mode with its size ("content-to-container" pinned the old size).
    walk(tree.items, item => { if (item.pinned && !item.hand) keep.add(item.key) })
    const fit = { ...next.fit }
    for (const [key, p] of Object.entries(result.placements)) if (p.head && !keep.has(key)) delete fit[key]
    next.fit = fit
  }
  return { layout: next, result }
}

/** 266 B1 (HEIGHT.md): "Re-arrange all". Arrange keeps a hand-placed container as a rigid block (it never re-flows the
 *  founder's one-column project); this re-flows it too. Only `pinned` (Inspector pins and locks) holds an item. Every other
 *  hand placement is released: its anchor is re-packed and its `manual` flag dropped, so a later Arrange keeps flowing it.
 *  Unlike Reset it keeps what is not placement: the pins and locks, and the saved anchors of hidden members (they follow
 *  their container). One write; the caller's undo restores the hand placement. */
export function rearrangeAllHomeLayout(raw: HomeMapModel, layout: HomeLayout, viewport: LayoutViewport, options: LayoutOptions & { pinned: (key: string) => boolean }): { layout: HomeLayout; result: ArrangeResult } {
  const release = (arranged: HomeLayout): HomeLayout => ({ ...arranged, positions: Object.fromEntries(Object.entries(arranged.positions).map(([key, e]) => [key, e?.manual === true && !options.pinned(key) ? (({ manual: _manual, ...rest }) => rest)(e) : e])) })
  const { layout: arranged, result } = arrangeHomeLayout(raw, layout, viewport, options)
  // 266c r3 (VERDICT-266c-r2 F2: a second Re-arrange all moved up to 56 px): written at its settled fixed point, as Arrange is.
  return { layout: settleArrangement('rearrangeAll', raw, layout, viewport, options, release(arranged), settled => release(arrangeHomeLayout(raw, settled, viewport, options).layout)), result }
}

/** Reset layout: every saved anchor, size and fit mode is dropped; visible work gets its authored default and is
 * then Auto-arranged for `viewport` when one is known. The camera is kept. */
export function resetHomeLayout(raw: HomeMapModel, viewport: HomeLayout['viewport'], area?: LayoutViewport, options?: LayoutOptions): HomeLayout {
  const fresh: HomeLayout = { ...emptyLayout(), ...(viewport ? { viewport } : {}) }
  arrangeHome(raw, fresh)
  if (!area || area.width <= 0 || area.height <= 0) return fresh
  return arrangeHomeLayout(raw, fresh, area, options).layout
}

/** Rigid move of the selected keys and every descendant (hidden ones included), each exactly once, from displayed anchors. */
export function translateHomeLayout(layout: HomeLayout, tree: LayoutTree, keys: Iterable<string>, delta: Point): HomeLayout {
  const selected = [...keys]
  return applyToHomeLayout(layout, tree, translate(selectItems(tree, selected), delta.x, delta.y), { sizes: 'keep' }, selected)
}


/** Why a resize stopped, in plain words, per axis. Present only while the requested size is below the minimum. */
export interface ResizeLimit { width?: string; height?: string }
/** `min`: the container's smallest size (world units), for the resize readout (§11b: never the current size). */
/** 201: the narrowest a collapsed group's header row is drawn — its default strip, which fits the header's content. */
export function collapsedFloorWidth(raw: HomeMapModel, key: string): number {
  const g = raw.groups.find(v => v.kind === 'group' && headerLayoutKey('group', v.key) === key)
  const strip = collapsedGroupBox(0, 0, g?.width ?? 320)
  return strip.right - strip.left
}
/** 201: the handles a collapsed group shows — its left and right edges (width) and its bottom edge (drag down: expand).
 *  The top edge is the header's and has nothing to change. */
export const COLLAPSED_RESIZE_HANDLES: readonly ResizeHandle[] = ['se', 'e', 's', 'sw', 'w']
/** 458: a project's first child box starts this far below its header anchor (where Arrange and settle put the first row). */
const PROJECT_CHILD_TOP = 12
export interface HomeReflow { layout: HomeLayout; overflow: string[]; fits: boolean; columns: number; limit?: ResizeLimit; min?: { width: number; height: number } }

/** Content to container: the container's drawn bottom-right moves to `target` and its header stays. Only the size is
 * stored (with the drawn anchors, as every write does): children are never reflowed or hidden. A group drawn smaller than its content
 * compresses its cards in place when displayed (`homeCompress`). Width and height limits are independent, with no
 * maximum. A group can shrink until its cards reach the smallest compression; a project or run can't be drawn
 * smaller than its content. Switches the container to `content-to-container`. A collapsed container is its header:
 * only its width changes (201). */
export function reflowHomeContainer(raw: HomeMapModel, layout: HomeLayout, tree: LayoutTree, key: string, target: { right: number; bottom: number }, _options: LayoutOptions = {}, lift = true): HomeReflow {
  const item = selectItems(tree, [key])[0]
  if (!item) return { layout, overflow: [], fits: true, columns: 0 }
  // 201 (PM ruling): a collapsed group is its header row — its WIDTH is the human's to set (never narrower than the strip
  // it is drawn at by default, so the header's own content always fits); its height is the header's. Expanding is the
  // bottom handle's job (the caller), never a taller strip.
  if (item.collapsed) {
    const sizeKey = `${key}:collapsed`, floor = collapsedFloorWidth(raw, key), height = item.rect.bottom - item.rect.top
    const width = Math.min(LIMIT, Math.max(floor, target.right - item.rect.left))
    const drawnAnchors = applyToHomeLayout(layout, tree, {}, { sizes: 'keep', resize: true })
    return { layout: { ...drawnAnchors, sizes: { ...layout.sizes, [sizeKey]: { width, height, pinned: true } } }, overflow: [], fits: true, columns: 0, min: { width: floor, height },
      ...(target.right - item.rect.left < floor - .5 ? { limit: { width: 'Minimum width: the header.' } } : {}) }
  }
  if (!item.head || !isContainer(item)) {
    const sizeKey = `${key}:expanded`
    return { layout: { ...layout, sizes: { ...layout.sizes, [sizeKey]: { width: Math.min(LIMIT, Math.max(40, target.right - item.rect.left)), height: Math.min(LIMIT, Math.max(32, target.bottom - item.rect.top)) } } }, overflow: [], fits: true, columns: 0 }
  }
  // 458 (PM ruling; Codex F3: a lone group 1,600 below its header made a 1,786 px minimum): a project shrinks to its content
  // PACKED under its header, not to wherever that content was left. Shrinking past the content's bottom first lifts all of it,
  // rigidly (its own layout kept), so the topmost child sits where a fresh Arrange puts a first row; then the floor applies.
  if (item.kind === 'project') {
    const kids = visibleChildren(item), top = Math.min(...kids.map(k => k.rect.top)), bottom = Math.max(...kids.map(k => k.rect.bottom))
    const firstRow = (item.anchor?.y ?? item.head.bottom + 8) + PROJECT_CHILD_TOP
    if (lift && kids.length && target.bottom < bottom + TREE_GAPS.padding - .5 && top > firstRow + .5) {
      const lifted = applyToHomeLayout(layout, tree, translate(kids, 0, firstRow - top), { sizes: 'keep' })
      return reflowHomeContainer(raw, lifted, homeLayoutTree(raw, lifted), key, target, _options, false)
    }
  }
  const model = arrangeHome(raw, structuredClone(layout)), bounds = compressBounds(model, key, layout.sizes, layout)
  if (!bounds) return { layout, overflow: [], fits: true, columns: 0 }
  const right = Math.max(target.right, bounds.minRight), bottom = Math.max(target.bottom, bounds.minBottom)
  const limit: ResizeLimit = {}
  if (target.right < bounds.minRight - .5) limit.width = bounds.compresses ? 'Minimum width: the header, and every card at its smallest.' : `Minimum width: everything in this ${bounds.kind} has to fit. Resize a group inside it to compress its cards.`
  if (target.bottom < bounds.minBottom - .5) limit.height = bounds.compresses ? 'Minimum height: the header, and every card at its smallest. Collapse the group to go smaller.' : `Minimum height: everything in this ${bounds.kind} has to fit. Resize a group inside it to compress its cards.`
  // Like every explicit write, store where everything is drawn (settled drift materialised; nothing moves). A sized
  // container keeps its place in settling, so its saved anchor must be the drawn one, not a stale legacy offset.
  const drawnAnchors = applyToHomeLayout(layout, tree, {}, { sizes: 'keep', resize: true })
  const next: HomeLayout = { ...drawnAnchors, sizes: { ...layout.sizes, [bounds.sizeKey]: { width: Math.min(LIMIT, right - bounds.left), height: Math.min(LIMIT, bottom - bounds.top), pinned: true } }, fit: { ...layout.fit, [key]: 'content-to-container' } }
  return { layout: next, overflow: [], fits: !bounds.compresses || (right >= bounds.naturalRight - .5 && bottom >= bounds.naturalBottom - .5), columns: 0, min: { width: bounds.minRight - bounds.left, height: bounds.minBottom - bounds.top }, ...(limit.width || limit.height ? { limit } : {}) }
}

/** 240B: containers a write holds or pushes aside on the human's behalf (a drop's displaced and grown containers) are `pushed`, not
 *  manual pins: the render holds them, an explicit Arrange may re-pack them (235c r4). Only automatic entries (`manual: false`) are
 *  marked; a hand-placed one stays manual, and a legacy one (no flag) is already held. Same layout when nothing changes. */
export function markPushed(layout: HomeLayout, keys: Iterable<string>): HomeLayout {
  let positions: HomeLayout['positions'] | undefined
  for (const key of keys) {
    const e = layout.positions[key]
    if (!e || e.manual !== false || e.pushed) continue
    positions ??= { ...layout.positions }
    positions[key] = { ...e, pushed: true }
  }
  return positions ? { ...layout, positions } : layout
}

/** 235c r4: a container the human resizes is theirs: a Reset's `pushed` hold becomes a normal manual anchor. Same layout when not pushed. */
export function pinPushed(layout: HomeLayout, key: string): HomeLayout {
  const entry = layout.positions[key]
  return entry?.pushed ? { ...layout, positions: { ...layout.positions, [key]: { ...unpushed(entry), manual: true } } } : layout
}

/** Persisted per-container fit mode. `fit-content` drops the saved bounds, so the container is drawn
 * around its visible children; `content-to-container` keeps the current bounds and compresses cards into them. */
export function setHomeFitMode(raw: HomeMapModel, layout: HomeLayout, key: string, mode: FitMode, pinned?: (key: string) => boolean, locked?: (key: string) => boolean): HomeLayout {
  // Locked: no geometry change at all (§4.1), Fit included. The caller says why.
  if (locked?.(key)) return layout
  if (mode === 'fit-content') {
    const sizes = { ...layout.sizes }
    delete sizes[`${key}:expanded`]; delete sizes[`${key}:collapsed`]
    return { ...layout, sizes, fit: { ...layout.fit, [key]: mode } }
  }
  const tree = homeLayoutTree(raw, layout, pinned), item = selectItems(tree, [key])[0]
  return item ? reflowHomeContainer(raw, layout, tree, key, { right: item.rect.right, bottom: item.rect.bottom }).layout : layout
}

interface CompressBounds { key: string; sizeKey: string; kind: HomeContainer['kind']; left: number; top: number; naturalRight: number; naturalBottom: number; minRight: number; minBottom: number; compresses: boolean }

/** A container's natural bounds and resize minimum. A group's is its header, or its members at the hard floor (R1 with
 * R-FLOOR: packed at the card gap, important members full size, every other one a dot). Projects and runs are never
 * drawn smaller than their content. */
export function compressBounds(model: HomeMapModel, key: string, sizes?: HomeLayout['sizes'], layout?: HomeLayout): CompressBounds | undefined {
  // The container's natural bounds: its own saved size dropped (that is what is being resized), the others kept, and a
  // project that hugged stays on the hug floor (L7) — else a resize snapped it back to the model column.
  const rest = { ...sizes }; const own = `${key}:expanded`; const hugged = !!rest[own]; delete rest[own]
  // 458 (founder 22 Oct: "I can't resize it smaller"): nor its size FLOOR (313 r2: a project is drawn at least as big as it was
  // last drawn, until Arrange or a human resize). Measured with it, the minimum of a resize was the frame's own current size.
  model = { ...model, groups: model.groups.map(g => g.floorSize && headerLayoutKey(g.kind, g.key) === key ? { ...g, floorSize: undefined } : g) }
  const restSizes = Object.keys(rest).length ? rest : undefined, hug = (k: string) => hugged && headerLayoutKey('project', k) === key
  const found = homeContainers(model, restSizes, hug).find(v => v.key === key)
  // Founder 19 Sep ("resizing projects works poorly"): a project's or run's minimum is its content AS DRAWN — a group
  // inside it that the human shrank is compressed, so the project may shrink to the compressed box, not the old one.
  const c = found && found.kind !== 'group' && layout ? homeContainers(homeCompress(model, layout).model, restSizes, hug).find(v => v.key === key) ?? found : found
  if (!c) return undefined
  const base = { key, sizeKey: c.sizeKey, kind: c.kind, left: c.left, top: c.top, naturalRight: c.right, naturalBottom: c.bottom }
  const g = c.kind === 'group' ? model.groups.find(v => v.kind === 'group' && headerLayoutKey('group', v.key) === key) : undefined
  const members = g && !g.collapsed ? groupMembers(model).get(g.key) ?? [] : []
  if (!g || !members.length) return { ...base, minRight: c.right, minBottom: c.bottom, compresses: false }
  const T = Math.min(...members.map(contentBox).map(b => b.top))
  // R1: the floor is packed from the padding — never where the arrange placed the members inside the box (the tree's
  // lead spread put the founder's first lead 164 px in).
  const floor = membersFloor(fitCardsOf(members))
  // §11b: the header needs room for its own content — the collapsed strip's width — not its layout column: a group
  // placed in a 622-wide column could otherwise never be made narrower than 622, however small its cards get.
  const headerRight = c.left + Math.min((g.width ?? 320) - 24, GROUP_HUG_MIN_RIGHT - 16), headerBottom = g.y + 36
  return { ...base, compresses: true,
    minRight: Math.max(headerRight, c.left + TREE_GAPS.cardPad + floor.width + TREE_GAPS.cardPad),
    minBottom: Math.max(headerBottom, T + floor.height + TREE_GAPS.cardPad) }
}

/** A container's bottom-right as drawn (after compression), the origin of a grip drag. */
export function homeContainerCorner(raw: HomeMapModel, layout: HomeLayout, key: string): { right: number; bottom: number } | undefined {
  const c = homeContainerBox(raw, layout, key)
  return c && { right: c.right, bottom: c.bottom }
}
/** The container's drawn box (compressed model + saved sizes), for edge and corner handles. */
export function homeContainerBox(raw: HomeMapModel, layout: HomeLayout, key: string): { left: number; top: number; right: number; bottom: number } | undefined {
  return homeContainerBoxes(raw, layout).get(key)
}
/** Every container's drawn box for one layout, by key (the first container with a key, as `find` had it). One arrange for
 *  all of them: 228 measured a card drag asking `homeContainerBox` once per container per pointer frame, each one a whole
 *  arrange + compress (≈43 ms a frame on the founder layout). */
export function homeContainerBoxes(raw: HomeMapModel, layout: HomeLayout): Map<string, { left: number; top: number; right: number; bottom: number }> {
  const out = new Map<string, { left: number; top: number; right: number; bottom: number }>()
  for (const c of homeContainers(homeCompress(arrangeHome(raw, structuredClone(layout)), layout).model, layout.sizes)) if (!out.has(c.key)) out.set(c.key, { left: c.left, top: c.top, right: c.right, bottom: c.bottom })
  return out
}

/** Which edges a resize handle moves. `se` is the classic bottom-right grip. */
export type ResizeHandle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw'
export const RESIZE_HANDLES: readonly ResizeHandle[] = ['se', 'e', 's', 'ne', 'sw', 'n', 'w', 'nw']
/** The box a handle drag asks for: the opposite edges stay put, the dragged edges follow the pointer. Left/top handles
 *  therefore change the size AND the anchor; the caller reflows to the new size, then translates by the anchor delta. */
export function resizeRequest(box: { left: number; top: number; right: number; bottom: number }, handle: ResizeHandle, delta: Point): { left: number; top: number; right: number; bottom: number } {
  const west = handle.includes('w'), east = handle.includes('e'), north = handle.includes('n'), south = handle.includes('s')
  return { left: west ? box.left + delta.x : box.left, right: east ? box.right + delta.x : box.right, top: north ? box.top + delta.y : box.top, bottom: south ? box.bottom + delta.y : box.bottom }
}


// ---------------------------------------------------------------------------
// Selection actions (hr-multiselect): arrange or tidy a chosen set of items, nothing else moves.

export type SelectionArrangeMode = 'arrange' | 'tidy'
export interface SelectionArrangeResult {
  placements: Placements
  /** Union of the selected items after the action (undefined when nothing was selected). */
  bounds?: LayoutRect
  /** Selected keys whose anchor changed. */
  moved: string[]
  /** Whether any placement (selected items or, for tidy, their members) changed: false means nothing to write. */
  changed: boolean
  /** How many selected items the action addressed (an ancestor counts once; its members ride along). */
  count: number
}

/** Bottom-left fill around fixed obstacles: each box takes the first free cell (lowest top, then leftmost) at or
 * after `origin`, inside `limit` width, `gap.x` / `gap.y` clear of every box already placed and each obstacle's
 * own `clearance` clear of it (what is already drawn may sit closer than the packing gap). Boxes are placed in the order
 * given; a grid whose pitch matches the gaps reproduces itself exactly. A box wider than the limit still goes at
 * the origin column, below everything. */
function fillAround(boxes: Box[], origin: Point, limit: number, obstacles: Array<LayoutRect & { clearance: number }>, gap: Point): Map<string, Point> {
  type Taken = LayoutRect & { mx: number; my: number }
  const placed = new Map<string, Point>(), taken: Taken[] = obstacles.map(r => ({ ...r, mx: r.clearance, my: r.clearance }))
  const clear = (r: LayoutRect, t: Taken) => !(r.left < t.right + t.mx - 1e-6 && t.left < r.right + t.mx - 1e-6 && r.top < t.bottom + t.my - 1e-6 && t.top < r.bottom + t.my - 1e-6)
  const fits = (r: LayoutRect) => taken.every(t => clear(r, t))
  for (const box of boxes) {
    const xs = new Set<number>([origin.x]), ys = new Set<number>([origin.y])
    for (const t of taken) { if (t.right + t.mx >= origin.x) xs.add(Math.max(origin.x, t.right + t.mx)); if (t.bottom + t.my >= origin.y) ys.add(Math.max(origin.y, t.bottom + t.my)) }
    let best: Point | undefined
    for (const y of [...ys].sort((a, b) => a - b)) {
      for (const x of [...xs].sort((a, b) => a - b)) {
        if (x + box.width > origin.x + limit + 1e-6 && x > origin.x) continue
        if (!fits(at(x, y, box.width, box.height))) continue
        best = { x, y }; break
      }
      if (best) break
    }
    best ??= { x: origin.x, y: Math.max(origin.y, ...taken.map(t => t.bottom + t.my)) }
    placed.set(box.key, best); taken.push({ ...at(best.x, best.y, box.width, box.height), mx: gap.x, my: gap.y })
  }
  return placed
}

/** The grid pitch a set of rects already has: the smallest positive spacing between neighbours that share a row
 * (x, they overlap vertically) or a column (y, they overlap horizontally), never below `floor`. A regular grid
 * arranged with these gaps comes back unchanged, rows of unequal card heights included. */
function gridGaps(rects: LayoutRect[], floor: number): Point {
  let gx = Infinity, gy = Infinity
  for (const a of rects) for (const b of rects) {
    if (a === b) continue
    if (a.top < b.bottom && b.top < a.bottom && b.left >= a.right) gx = Math.min(gx, b.left - a.right)
    if (a.left < b.right && b.left < a.right && b.top >= a.bottom) gy = Math.min(gy, b.top - a.bottom)
  }
  return { x: Number.isFinite(gx) ? Math.max(floor, gx) : floor, y: Number.isFinite(gy) ? Math.max(floor, gy) : floor }
}

/** Arranges only the selected items. Siblings that share a parent are packed together into the free cells of
 * that parent, starting at the selection's own top-left and filling bottom-left first; every non-selected
 * sibling and the parent's head are true obstacles, so nothing outside the selection moves and nothing lands
 * on it. Inside a container the rows wrap at the container's interior right edge (the container never grows in
 * width); at the root the width comes from the aspect target. `arrange` keeps each selected item rigid (a
 * selected container carries its interior) and packs with the pitch the selection already has, so a regular grid
 * is a no-op and a mess becomes that grid; `tidy` compacts with the standard gap and re-packs the interior of
 * selected containers. A
 * selected item whose ancestor is also selected rides with the ancestor; a pinned selected item is an obstacle
 * too ("Arrange leaves it here", §4.1). A selection that is already tight is a no-op (every dx/dy 0). */
export function arrangeSelection(tree: LayoutTree, keys: Iterable<string>, mode: SelectionArrangeMode = 'arrange', options: LayoutOptions & { aspect?: number } = {}): SelectionArrangeResult {
  const s = settings(options)
  const ctx: Ctx = { s, lifted: new Map(), flowed: new Set(), refit: !!options.held }
  const wanted = new Set(keys)
  const parents = new Map<string, LayoutItem | undefined>()
  const index = (items: LayoutItem[], parent?: LayoutItem) => { for (const item of items) { if (parents.has(item.key)) continue; parents.set(item.key, parent); index(item.children ?? [], item) } }
  index(tree.items)
  const covered = (item: LayoutItem): boolean => { let p = parents.get(item.key); while (p) { if (wanted.has(p.key)) return true; p = parents.get(p.key) } return false }
  const selected = selectItems(tree, wanted).filter(item => !item.hidden && validRect(item.rect) && !covered(item))
  const placements: Placements = {}
  if (!selected.length) return { placements, moved: [], changed: false, count: 0 }
  const byParent = new Map<string | undefined, LayoutItem[]>()
  for (const item of selected) { const k = parents.get(item.key)?.key; byParent.set(k, [...byParent.get(k) ?? [], item]) }
  for (const [parentKey, items] of byParent) {
    const parent = parentKey ? selectItems(tree, [parentKey])[0] : undefined
    const siblings = parent ? visibleChildren(parent) : tree.items.filter(i => !i.hidden && validRect(i.rect))
    const chosen = new Set(items.map(i => i.key))
    const gap = parent ? s.gap : s.rootGap
    // Rigid selected items are blocks of their drawn size (their interior follows below); tidy re-packs containers.
    const rigid = (item: LayoutItem): Local => ({ item, width: width(item.rect), height: height(item.rect), kids: [] })
    const locals = new Map(items.map(item => [item.key, mode === 'tidy' && isContainer(item) && !item.pinned ? measure(item, ctx, options.aspect ?? 16 / 10) : rigid(item)]))
    // 235: where each item is now, as it is drawn. A re-measured container's padded box holds its header `local.head` inside
    // it, but the canvas draws the container from the header's top (no padding above the strip), and its tree rect starts
    // there. Emitting the padded box AT that top put the header one padding lower on every Tidy: a selected project crept
    // down 12 px per Arrange click. It is placed by its drawn extent (header top down) and emitted `head.y` above that.
    const lift = (l: Local) => l.head?.y ?? 0
    const anchor = (item: LayoutItem): LayoutRect => { const l = locals.get(item.key)!; if (!l.head) return item.rect; const head = headOf(item, s); return at(head.left - l.head.x, head.top, l.width, l.height - lift(l)) }
    const current = union(items.map(anchor))!
    const origin = { x: current.left, y: current.top }
    // Obstacles: unselected siblings and pinned selected items (a small clearance) and the parent's head, which the
    // first row may touch (the canvas draws the first row right under the strip).
    const obstacles = [...siblings.filter(i => !chosen.has(i.key)).map(i => ({ ...i.rect, clearance: s.minGap })), ...items.filter(i => i.pinned).map(i => ({ ...i.rect, clearance: s.minGap })), ...(parent ? [{ ...headOf(parent, s), clearance: 0 }] : [])]
    // Free items in reading order of their current place, so an already tight grid comes back unchanged.
    const free = items.filter(i => !i.pinned).sort((a, b) => anchor(a).top - anchor(b).top || anchor(a).left - anchor(b).left)
    const boxes: Box[] = free.map(i => { const l = locals.get(i.key)!; return { key: i.key, width: l.width, height: l.height - lift(l) } })
    // The pitch comes from every sibling's current place (unselected ones included): a card dropped far away
    // cannot widen it, only the grid the others still form decides.
    const gaps = mode === 'arrange' ? gridGaps(siblings.map(i => i.rect), gap) : { x: gap, y: gap }
    const widest = Math.max(0, ...boxes.map(b => b.width))
    let limit: number
    if (parent) {
      // Never wider than the container's interior from the origin; a lone wider box still fits by the fallback rule.
      limit = Math.max(widest, parent.rect.right - s.padding - origin.x)
    } else {
      // Root: the aspect target decides the width, as Auto-arrange does; never narrower than the selection is now.
      const area = boxes.reduce((sum, b) => sum + (b.width + gap) * (b.height + gap), 0)
      limit = Math.max(widest, width(current), Math.sqrt(area * (options.aspect ?? 16 / 10)))
    }
    const at_ = fillAround(boxes, origin, limit, obstacles, gaps)
    for (const item of items) {
      const local = locals.get(item.key)!
      const p = item.pinned ? { x: item.rect.left, y: item.rect.top } : at_.get(item.key)!
      // Sub-pixel arithmetic on a settled layout is not a move.
      const was = anchor(item)
      if (Math.abs(p.x - was.left) < .5 && Math.abs(p.y - was.top) < .5) { p.x = was.left; p.y = was.top }
      emit(local, p.x, p.y - lift(local), s, placements)
      // A rigid container carries its whole interior with it, each member once.
      if (!local.head) { const { dx, dy } = placements[item.key]; for (const child of item.children ?? []) follow(child, dx, dy, placements) }
    }
  }
  // 235 r2: a sub-pixel delta (float noise on a settled layout, 181.39999… → 181.4) is not a move, as the header snap above.
  const moves = (p: Placements[string]) => Math.abs(p.dx) >= SUBPIXEL || Math.abs(p.dy) >= SUBPIXEL
  const moved = selected.map(i => i.key).filter(k => placements[k] && moves(placements[k]))
  const changed = Object.values(placements).some(moves)
  return { placements, bounds: union(selected.map(i => placements[i.key]?.rect ?? i.rect)), moved, changed, count: selected.length }
}

/** 235 r2: below this a position or size difference is float noise, never a move or a write. */
const SUBPIXEL = .5
/** Taller first, then wider. 235 r2: sizes within SUBPIXEL tie (the sort is stable, so the tree's order decides). Two equal
 *  groups measured 156 and 155.99999999999997 swapped on every Tidy, the noise flipping with each write (verifier F). */
const sizeOrder = (a: { width: number; height: number }, b: { width: number; height: number }) => { const dh = b.height - a.height, dw = b.width - a.width; return Math.abs(dh) >= SUBPIXEL ? dh : Math.abs(dw) >= SUBPIXEL ? dw : 0 }
/** 235 r2: whether writing `next` over `layout` would change anything drawn: a saved anchor or size moved by SUBPIXEL or
 *  more, one appeared or went, or a fit mode changed. The `manual` flag alone draws nothing; `manual: true` counts it too
 *  (235c: Reset's point is to drop manual anchors, which changes what later Arranges may move), and so does `pushed` (r4). */
export function layoutWriteChanges(layout: HomeLayout, next: HomeLayout, options: { manual?: boolean } = {}): boolean {
  if (!!layout.geometry?.paintedCollisions !== !!next.geometry?.paintedCollisions) return true
  const far = (a?: number, b?: number) => (a === undefined) !== (b === undefined) || (a !== undefined && b !== undefined && Math.abs(a - b) >= SUBPIXEL)
  for (const key of new Set([...Object.keys(layout.positions), ...Object.keys(next.positions)])) {
    const a = layout.positions[key], b = next.positions[key]
    if (!a !== !b || (a && b && (far(a.x, b.x) || far(a.y, b.y) || (options.manual && (!!a.manual !== !!b.manual || !!a.pushed !== !!b.pushed))))) return true
  }
  const sa = layout.sizes ?? {}, sb = next.sizes ?? {}
  for (const key of new Set([...Object.keys(sa), ...Object.keys(sb)])) {
    const a = sa[key], b = sb[key]
    if (!a !== !b || (a && b && (far(a.width, b.width) || far(a.height, b.height)))) return true
  }
  const fa = layout.fit ?? {}, fb = next.fit ?? {}
  for (const key of new Set([...Object.keys(fa), ...Object.keys(fb)])) if (fa[key] !== fb[key]) return true
  // 331 r2 (r1 verifier): a slot is geometry too; an Arrange whose only change is a slot (a cell width included) is a write.
  const la = layout.slots ?? {}, lb = next.slots ?? {}
  for (const key of new Set([...Object.keys(la), ...Object.keys(lb)])) {
    const a = la[key], b = lb[key]
    if (!a !== !b || (a && b && (a.cols !== b.cols || a.rows !== b.rows || far(a.cellW, b.cellW) || JSON.stringify(a.cells ?? null) !== JSON.stringify(b.cells ?? null)))) return true
  }
  return false
}
/** 235b: how many settle-and-repack passes a multi-item Arrange may take to reach its fixed point (the founder capture needs 3). */
const ARRANGE_SETTLE_PASSES = 6
/** Arrange or tidy the selected layout keys and write the result: one HomeLayout for exactly one write. Selected
 * items become manual anchors (they were placed on purpose); tidied containers are fitted to their content. */
export function arrangeHomeSelection(raw: HomeMapModel, layout: HomeLayout, keys: Iterable<string>, mode: SelectionArrangeMode, area?: LayoutViewport, options?: LayoutOptions): { layout: HomeLayout; result: SelectionArrangeResult } {
  const tree = homeLayoutTree(raw, layout, options?.pinned, options?.held)
  const aspect = area && area.width > 0 && area.height > 0 ? Math.min(1.8, Math.max(.8, area.width / area.height)) : undefined
  const result = arrangeSelection(tree, keys, mode, { ...options, aspect })
  const selected = [...keys]
  let next = applyToHomeLayout(layout, tree, result.placements, mode === 'tidy' ? { sizes: options?.mode === 'tree' ? 'hug' : 'fit' } : { sizes: 'keep' }, selected, !options?.automatic)
  if (mode === 'tidy' && next.fit) {
    const fit = { ...next.fit }
    const refit = new Set<string>(); walk(tree.items, item => { if (item.hand) refit.add(item.key) })
    for (const [key, p] of Object.entries(result.placements)) if (p.head && (selected.includes(key) && (options?.held ? !options.held(key) : !layout.positions[key]?.manual) || refit.has(key))) delete fit[key]
    next.fit = fit
  }
  // 235b: packing SEVERAL items is not by itself a fixed point of the render. The packer keeps a small clearance from the
  // unselected neighbours; the render's settle (arrangeHome: root band compaction at the root gap, make-way) then moves
  // things, and the next Arrange click re-packed from there: a selection of projects took ~4 clicks to come to rest. The
  // write is the settled result, re-packed until another pack moves nothing — still one write, one undo entry (§30).
  // Root items only (projects): that is where the render's band compaction differs from the pack. Cards and groups arranged
  // inside a container already rest where they are packed, and there nothing but the selection may move (HomeMultiSelect).
  const roots = new Set(tree.items.map(i => i.key))
  if (mode === 'arrange' && result.changed && selected.every(key => roots.has(key))) {
    for (let pass = 0; pass < ARRANGE_SETTLE_PASSES; pass++) {
      const settled = structuredClone(next)
      arrangeHome(raw, settled)
      const settledTree = homeLayoutTree(raw, settled, options?.pinned, options?.held)
      const again = arrangeSelection(settledTree, selected, mode, { ...options, aspect })
      if (!again.changed) { next = settled; break }
      next = applyToHomeLayout(settled, settledTree, again.placements, { sizes: 'keep' }, selected, !options?.automatic)
    }
  }
  // 235 r2: decided on what would be written. A pack whose only effect is float noise is no write and no undo entry (the
  // hook's rule); the caller gets the layout it passed in.
  if (result.changed && !layoutWriteChanges(layout, next)) return { layout, result: { ...result, changed: false, moved: [] } }
  return { layout: next, result }
}

/** A genuine join/leave is an authorized geometry transaction. Repack only its
 * projects; pinned/manual children retain their geometry. Activity and polling
 * return the SAME layout, before constructing an engine tree. */
/** 331 r3: the layout with each slot's occupancy as this model draws it (`slotCells`), or the same object when no slot's cells
 *  changed. Positions are untouched: a card's cell is the only thing saved, so the next render and a restart draw it there. */
export function withSlotOccupancy(raw: HomeMapModel, layout: HomeLayout, byUrgency = false): HomeLayout {
  if (!layout.slots) return layout
  let slots: HomeLayout['slots'] | undefined
  // 368: a full slot showing another page keeps the cells of its first page (paging is a view, never a write).
  const paged = new Set(raw.groups.filter(g => g.kind === 'group' && g.overflow?.page).map(g => g.key))
  // A2: `byUrgency` (an explicit Arrange only): the cards are seated most urgent first (`cardUrgency`).
  for (const [group, cells] of slotCells(raw, layout, byUrgency ? cardUrgency(raw) : undefined)) {
    const key = headerLayoutKey('group', group), had = layout.slots[key]
    if (!had || paged.has(group)) continue
    const next = cells.some(Boolean) ? cells : undefined
    // 707: a Leads box saves the compact rows it draws (the leads and Secretaries beyond its cells), and drops them when they go.
    const compact = raw.groups.find(g => g.kind === 'group' && g.key === group && g.leadership)?.slot?.compact ?? 0
    if ((had.compact ?? 0) === compact && JSON.stringify(had.cells ?? null) === JSON.stringify(next ?? null)) continue
    slots ??= { ...layout.slots }
    const rest = { ...had }; delete rest.cells; delete rest.compact
    slots[key] = { ...rest, ...(compact ? { compact } : {}), ...(next ? { cells: next } : {}) }
  }
  return slots ? { ...layout, slots } : layout
}
/** 368 (PM ruling 9 Oct, strict: no automatic membership change moves or resizes a box). In a project arranged under 368, a
 *  live group that has no slot is given one where there is FREE ROOM INSIDE the project as it stands: at its own saved place
 *  when that is clear (a group that was collapsed at the Arrange), else beside or under one of the project's groups, the
 *  topmost then leftmost spot, clear of every sibling by the group gap and inside the project's drawn box. Nothing makes way.
 *  With no room inside, the project's box grows at its edge into empty map space (`placement.grow`, on since A2 r2: the PM
 *  ruled a new agent visible at once); boxed in, the group stays in the project's "+N" chip until the next Arrange. As big
 *  as fits: its members' slot, else one column, else one cell (the rest page in place). */
/** Where an Arrange draws a project's first group, below the project box's top (its header strip). */
const PROJECT_FIRST_ROW = 30
export function withPlacedGroups(raw: HomeMapModel, layout: HomeLayout): HomeLayout {
  const drawn = layout.geometry?.containers
  if (!layout.slots || !drawn) return layout
  let slots: HomeLayout['slots'] | undefined, positions: HomeLayout['positions'] | undefined
  const gap = TREE_GAPS.groupGap
  // 368b r2 (the agent, REVIEW b1): the boxes projects grew to earlier in THIS pass; a later project grows clear of them too
  // (checked against the drawn boxes only, two projects growing at once overlapped by 126 × 82 px).
  const grownBoxes = new Map<string, LayoutRect>()
  for (const p of raw.groups) {
    if (p.kind !== 'project' || !p.unplaced?.length) continue
    const projectKey = headerLayoutKey('project', p.key), box = drawn.find(c => c.kind === 'project' && c.key === projectKey)
    if (!box) continue
    const now = slots ?? layout.slots, at = positions ?? layout.positions
    // The project's groups as they stand: a slot at its saved anchor, any other drawn group (a collapsed header) as drawn.
    const taken: LayoutRect[] = []
    for (const [key, slot] of Object.entries(now)) { const e = at[key]; if (e?.parents[0] === projectKey) taken.push(slotBox(e.x, e.y, slot)) }
    // (Not a group being placed now: a collapsed group that is expanded was drawn as its strip, and its slot takes the strip's
    // place rather than leaving the strip's room empty above it. A2 r2, 358.)
    const placing = new Set(p.unplaced.map(u => headerLayoutKey('group', u.key)))
    for (const c of drawn) if (c.kind === 'group' && c.projectKey === p.key && !now[c.key] && !placing.has(c.key)) taken.push({ left: c.left, top: c.top, right: c.right, bottom: c.bottom })
    // (A project that draws no group yet: its first group goes where an Arrange puts a first group, under the header.)
    const origin = { left: box.left + TREE_GAPS.padding, top: box.top + PROJECT_FIRST_ROW }
    const inner = { left: Math.min(origin.left, ...taken.map(t => t.left)), top: Math.min(origin.top, ...taken.map(t => t.top)), right: box.right - TREE_GAPS.padding, bottom: box.bottom - TREE_GAPS.padding }
    const cellW = Math.max(CARD_BASE_W.lead, ...Object.entries(now).filter(([key]) => at[key]?.parents[0] === projectKey).map(([, s]) => slotCellWidth(s)))
    let seq = Math.max(0, ...Object.values(at).map(e => e.seq ?? 0)), grownTo = { right: box.right, bottom: box.bottom }
    for (const u of p.unplaced) {
      const key = headerLayoutKey('group', u.key), leadership = u.key.endsWith('::@leadership'), full = slotFor(u.awake, leadership, cellW)
      const sizes = [full, ...(full.cols > 1 ? [{ ...full, cols: 1 }] : []), ...(full.rows > 1 ? [{ ...full, cols: 1, rows: 1 }] : [])]
      const fits = (left: number, top: number, slot: GroupSlot) => { const b = slotBox(left - 16, top + 8, slot)
        return b.left >= inner.left - .5 && b.top >= inner.top - .5 && b.right <= inner.right + .5 && b.bottom <= inner.bottom + .5 && !taken.some(t => t.left < b.right + gap - .5 && b.left - gap + .5 < t.right && t.top < b.bottom + gap - .5 && b.top - gap + .5 < t.bottom) }
      const own = at[key], spots = [...(own ? [{ left: own.x + 16, top: own.y - 8 }] : []), ...(taken.length ? [] : [origin]), ...taken.flatMap(t => [{ left: t.right + gap, top: t.top }, { left: t.left, top: t.bottom + gap }]).toSorted((a, b) => a.top - b.top || a.left - b.left)]
      let found = sizes.flatMap(slot => spots.map(s => ({ slot, s }))).find(({ slot, s }) => fits(s.left, s.top, slot))
      // 368b (`placement.grow`): no room inside: the project's box may grow down, else right, into EMPTY map space. The grown
      // box (the group plus the project's padding) must stay clear of every other project by the root gap (what an Arrange leaves between projects); nothing else moves.
      if (!found && placement.grow) {
        // (A2 r2: and clear of the room a project that emptied since the last explicit write still holds (its ghost box): it
        // returns to that place, and a neighbour grown into it was pushed below it, 988 px in 368 night seed 3.)
        const ghosts = Object.entries(layout.geometry?.ghosts?.containers ?? {}).filter(([k, c]) => c.kind === 'project' && k !== projectKey && !drawn.some(d => d.key === k)).map(([, c]) => c)
        const others = [...drawn.filter(c => c.kind === 'project' && c.key !== projectKey).map(c => grownBoxes.get(c.key) ?? c), ...ghosts], clear = TREE_GAPS.rootGap - .5
        const grows = (left: number, top: number, slot: GroupSlot) => { const b = slotBox(left - 16, top + 8, slot), g = { left: box.left, top: box.top, right: Math.max(grownTo.right, b.right + TREE_GAPS.padding), bottom: Math.max(grownTo.bottom, b.bottom + TREE_GAPS.padding) }
          return b.left >= inner.left - .5 && b.top >= inner.top - .5 && !taken.some(t => t.left < b.right + gap - .5 && b.left - gap + .5 < t.right && t.top < b.bottom + gap - .5 && b.top - gap + .5 < t.bottom) && !others.some(o => o.left < g.right + clear && g.left - clear < o.right && o.top < g.bottom + clear && g.top - clear < o.bottom) ? g : undefined }
        const down = taken.length ? [{ left: Math.min(...taken.map(t => t.left)), top: Math.max(...taken.map(t => t.bottom)) + gap }] : [origin], right = taken.length ? [{ left: Math.max(...taken.map(t => t.right)) + gap, top: inner.top }] : []
        // A2 r2 (358, PM ruling: a new agent is visible at once): its own saved place first (an expanded strip grows where it
        // was), and where the whole slot has no room, one column, then one card (the rest page in place) before the chip.
        const ownSpot = own ? [{ left: own.x + 16, top: own.y - 8 }] : []
        grow: for (const slot of sizes) for (const s of [...ownSpot, ...down, ...right]) { const g = grows(s.left, s.top, slot); if (g) { found = { slot, s }; grownTo = g; grownBoxes.set(projectKey, g); break grow } }
      }
      if (!found) continue
      slots ??= { ...layout.slots }; positions ??= { ...layout.positions }
      slots[key] = found.slot
      const { arrival: _arrival, ...kept } = own ?? { parents: [projectKey], manual: false, seq: ++seq }
      positions[key] = { ...kept, x: found.s.left - 16, y: found.s.top + 8, parents: [projectKey] }
      taken.push(slotBox(found.s.left - 16, found.s.top + 8, found.slot))
    }
  }
  return slots && positions ? { ...layout, slots, positions } : layout
}
/** 425 (founder, 13 Oct: "DOCS APPEARED ... at the bottom of the project, can't move it up, can't resize"). In a project
 *  arranged under 368 a COLLAPSED group that has no slot (it was collapsed at the Arrange, or it arrives collapsed: the
 *  collapsed choice is saved per group key) is a header strip with a saved place: the topmost then leftmost free room beside
 *  or under one of the project's groups, inside the project's drawn box, clear of every sibling by the group gap; with no
 *  room inside, directly under the project's lowest group (the project grows by the strip and one gap, nothing else moves).
 *  A place it already has is kept while it is the human's (`manual`) or still clear and adjacent. It had no anchor at all:
 *  it was drawn at its raw default, far from the packed groups, and neither a drag nor an Arrange could move it. */
export function withCollapsedPlaced(raw: HomeMapModel, layout: HomeLayout): HomeLayout {
  const drawn = layout.geometry?.containers
  if (!layout.slots || !drawn) return layout
  const compact = compactProjects(layout), gap = TREE_GAPS.groupGap
  let positions: HomeLayout['positions'] | undefined
  for (const g of raw.groups) {
    if (g.kind !== 'group' || !g.collapsed || !g.projectKey || !compact(g.projectKey)) continue
    const key = headerLayoutKey('group', g.key)
    // (With a slot its expanded twin is drawn in the slot, and the strip sits at that slot's place.)
    if (layout.slots[key]) continue
    const projectKey = headerLayoutKey('project', g.projectKey), box = drawn.find(c => c.kind === 'project' && c.key === projectKey)
    if (!box) continue
    const at = positions ?? layout.positions, own = at[key]
    if (own?.manual === true) continue
    const pinned = layout.sizes?.[`${key}:collapsed`]
    const strip = (x: number, y: number): LayoutRect => { const b = collapsedGroupBox(x, y, g.width ?? 320); return pinned?.pinned ? { ...b, right: b.left + pinned.width } : b }
    const taken: LayoutRect[] = []
    for (const [k, slot] of Object.entries(layout.slots)) { const e = at[k]; if (k !== key && e?.parents[0] === projectKey) taken.push(slotBox(e.x, e.y, slot)) }
    for (const h of raw.groups) if (h.kind === 'group' && h.collapsed && h.projectKey === g.projectKey && h.key !== g.key) { const hk = headerLayoutKey('group', h.key), e = at[hk]; if (e && !layout.slots[hk]) taken.push(collapsedGroupBox(e.x, e.y, h.width ?? 320)) }
    const origin = { left: box.left + TREE_GAPS.padding, top: box.top + PROJECT_FIRST_ROW }
    const inner = { left: Math.min(origin.left, ...taken.map(t => t.left)), top: Math.min(origin.top, ...taken.map(t => t.top)), right: box.right - TREE_GAPS.padding, bottom: box.bottom - TREE_GAPS.padding }
    const lowest = taken.length ? Math.max(...taken.map(t => t.bottom)) : origin.top - gap, widest = Math.max(inner.right, ...taken.map(t => t.right))
    const clear = (b: LayoutRect) => !taken.some(t => t.left < b.right + gap - .5 && b.left - gap + .5 < t.right && t.top < b.bottom + gap - .5 && b.top - gap + .5 < t.bottom)
    // Where it stands is fine: clear of its siblings, inside the project's columns, no lower than directly under the lowest group.
    if (own) { const b = strip(own.x, own.y); if (clear(b) && b.left >= inner.left - .5 && b.top >= inner.top - .5 && b.right <= widest + .5 && b.top <= lowest + gap + .5) continue }
    const fits = (left: number, top: number) => { const b = strip(left - 16, top + 8); return b.left >= inner.left - .5 && b.top >= inner.top - .5 && b.right <= inner.right + .5 && b.bottom <= inner.bottom + .5 && clear(b) }
    const spots = [...(taken.length ? [] : [origin]), ...taken.flatMap(t => [{ left: t.right + gap, top: t.top }, { left: t.left, top: t.bottom + gap }]).toSorted((a, b) => a.top - b.top || a.left - b.left)]
    const spot = spots.find(s => fits(s.left, s.top)) ?? { left: taken.length ? Math.min(...taken.map(t => t.left)) : origin.left, top: lowest + gap }
    positions ??= { ...layout.positions }
    const { arrival: _arrival, ...kept } = own ?? { parents: [projectKey], manual: false, seq: Math.max(0, ...Object.values(at).map(e => e.seq ?? 0)) + 1 }
    positions[key] = { ...kept, x: spot.left - 16, y: spot.top + 8, parents: [projectKey], manual: false }
  }
  return positions ? { ...layout, positions } : layout
}
/** 368b r2 (the agent, REVIEW b1 P1-3). In a project arranged BEFORE 368 (held, with its reserved cell), an all-asleep group
 *  that has a slot and a saved anchor but was never in the drawn picture (hidden when the map was last drawn) and whose
 *  saved place is not free room inside the project as drawn (a stale anchor 3,000 px below it) is the ONLY thing that
 *  changes: it is put in free room inside the project's drawn box (beside or under a sibling, topmost then leftmost, clear
 *  by the group gap), or, with no room, loses its slot and waits in the project's reserved cell until the next Arrange.
 *  No box that was drawn moves or resizes. (r1 let the whole project settle the old way for it: BirdBite grew 164 px and
 *  two visible groups moved 176 px.) */
export function withStaleGroupsPlaced(raw: HomeMapModel | undefined, layout: HomeLayout): HomeLayout {
  const g = layout.geometry
  if (!layout.slots || !g) return layout
  const strict = strictProjects(layout), marked = compactProjects(layout), gap = TREE_GAPS.groupGap, current = g.edits === editSignature(layout)
  // Drawn in the stored picture, or a GHOST of it: a group that was drawn and left (r4, the agent REVIEW b3 P1). A ghost is its
  // recorded box and comes back to exactly that: its slot and anchor are never touched here, whether or not the picture's
  // signature is current (r5, REVIEW b4 P1-2: r4 protected ghosts only while it was; a project born in the same pass adds
  // slots, which changes the signature, and Backend, returning asleep, was moved 2,096 px with 13 other saved boxes).
  const pictured = new Set([...g.containers.map(c => c.key), ...Object.keys(g.ghosts?.containers ?? {}), ...Object.keys(g.ghosts?.headers ?? {})])
  let slots: HomeLayout['slots'] | undefined, positions: HomeLayout['positions'] | undefined
  // The membership pass asks about the all-asleep groups it draws. The store, when it LOADS the document (r3, the agent REVIEW
  // b2 P1-2: before any frame, so not even the first unmeasured commit draws the group at its stale anchor), has no model:
  // it asks about every slotted group of a held pre-368 project (the same tests below decide; a group that left and has
  // its room is clear at its own place and is left alone).
  const idOf = (key: string) => { try { return String(JSON.parse(key.slice('header:'.length))[1]) } catch { return '' } }
  const candidates = raw ? raw.groups.filter(h => h.kind === 'group' && !!h.asleepOnly && !!h.projectKey).map(h => ({ key: h.key, projectKey: h.projectKey! }))
    : Object.keys(layout.slots).filter(k => k.startsWith('header:["group"') && !k.endsWith('::@reserve"]') && !k.endsWith('::@arranged"]')).map(k => ({ key: idOf(k), projectKey: idOf(k).split('::')[0] }))
  for (const h of candidates) {
    if (!strict(h.projectKey) || marked(h.projectKey)) continue
    const key = headerLayoutKey('group', h.key), now = slots ?? layout.slots, at = positions ?? layout.positions, slot = now[key], own = at[key]
    if (!slot || !own || own.arrival === 1 || pictured.has(key)) continue
    const projectKey = headerLayoutKey('project', h.projectKey), box = g.containers.find(c => c.kind === 'project' && c.key === projectKey)
    if (!box) continue
    const taken: LayoutRect[] = []
    for (const [k, v] of Object.entries(now)) { const e = at[k]; if (k !== key && e?.parents[0] === projectKey && !k.endsWith('::@reserve"]')) taken.push(slotBox(e.x, e.y, v)) }
    for (const c of g.containers) if (c.kind === 'group' && c.projectKey === h.projectKey && c.key !== key) taken.push({ left: c.left, top: c.top, right: c.right, bottom: c.bottom })
    const inner = { left: box.left + TREE_GAPS.padding, top: box.top + PROJECT_FIRST_ROW, right: box.right - TREE_GAPS.padding, bottom: box.bottom - TREE_GAPS.padding }
    const fits = (x: number, y: number) => { const b = slotBox(x, y, slot)
      return b.left >= inner.left - .5 && b.top >= inner.top - .5 && b.right <= inner.right + .5 && b.bottom <= inner.bottom + .5 && !taken.some(t => t.left < b.right + gap - .5 && b.left - gap + .5 < t.right && t.top < b.bottom + gap - .5 && b.top - gap + .5 < t.bottom) }
    if (fits(own.x, own.y)) continue
    const spot = taken.flatMap(t => [{ left: t.right + gap, top: t.top }, { left: t.left, top: t.bottom + gap }]).toSorted((a, b) => a.top - b.top || a.left - b.left).find(s => fits(s.left - 16, s.top + 8))
    if (spot) { positions ??= { ...layout.positions }; positions[key] = { ...own, x: spot.left - 16, y: spot.top + 8 } }
    // No room. While the picture is current nothing may change: it loses its slot and waits. After a human edit (the picture
    // is being redrawn: an Arrange before 368 was just pressed, group-slots.331.test) it goes under the project's lowest group.
    else if (current) { slots ??= { ...layout.slots }; delete slots[key] }
    else if (taken.length) { positions ??= { ...layout.positions }; positions[key] = { ...own, x: Math.min(...taken.map(t => t.left)) - 16, y: Math.max(...taken.map(t => t.bottom)) + gap + 8 } }
  }
  if (!slots && !positions) return layout
  const next = { ...layout, ...(slots ? { slots } : {}), ...(positions ? { positions } : {}) }
  // Not an edit of the picture: while it was current it stays signed, so the next render still starts from where everything is drawn.
  // A group put into free room is not an edit of the picture: while it was current it stays signed, so the next render still
  // starts from where everything is drawn. A group that lost its slot is drawn in the project's reserved cell from now on
  // (331 r3: a group without a slot never vanishes from its project; the cell is room the project kept, no drawn box
  // changes), which the stored picture does not have: it is not signed, so the very next frame is laid out (held, from the
  // anchors) and shows it there, with or without another membership change in the same pass.
  return current && !slots ? { ...next, geometry: { ...g, edits: editSignature(next) } } : next
}
export function reconcileHomeMembership(raw: HomeMapModel, layout: HomeLayout, pinned: (key: string) => boolean = () => false): HomeLayout {
  // 331 r3: every membership pass also saves where the slotted cards sit (arrivals take a free cell, departures leave a hole).
  layout = withStaleGroupsPlaced(raw, withCollapsedPlaced(raw, withPlacedGroups(raw, withSlotOccupancy(raw, layout))))
  const previous = layout.geometry
  if (!previous || previous.edits !== editSignature(layout)) return layout
  const signature = membershipSignature(raw)
  if (signature === previous.membership) return layout
  type Member = [string, string | null, string, string]
  const compact = strictProjects(layout)
  const before = new Map((JSON.parse(previous.membership) as Member[]).map(m => [m[0], m]))
  const after = new Map((JSON.parse(signature) as Member[]).map(m => [m[0], m]))
  const projects = new Set<string>()
  // 216 r3: only a REGROUP (a member still here that changed project, group or parent) re-tidies its projects. Arrivals and
  // departures are not transactions: an arrival takes the newcomer ladder in settleHome (free space → held in place →
  // 219's make-way) and a departure leaves its room as a ghost (216c), so no saved container moves at rest.
  for (const [key, b] of before) {
    const a = after.get(key)
    if (!a || JSON.stringify(a) === JSON.stringify(b)) continue
    // 368: not a project arranged under 368: there a regroup is a card leaving one cell and taking another (the occupancy
    // above), and nothing is re-tidied.
    for (const m of [b, a]) if (m[1] && !compact(m[1])) projects.add(headerLayoutKey('project', m[1]))
  }
  if (!projects.size) return layout
  const working = structuredClone(layout)
  // Materialize new anchors before applyToHomeLayout, which intentionally ignores
  // placements with no saved identity. Otherwise the arrival lands twice.
  arrangeHome(raw, working)
  // 313: a HAND-PLACED project in the transaction stays where the human put it (pinned); only its free children are re-tidied
  // in its frame. release266 tidied the whole project as a selection, which re-packed it elsewhere on the map (an account
  // move relocated two hand-placed projects by ~1200 px). Its anchor, and every other project's, goes through the
  // project-position guard as well (useHomeLayout.writeLayout).
  const handProject = (key: string) => projects.has(key) && handPlacedProject(layout, key)
  const fixed = (key: string) => pinned(key) || layout.fit?.[key] === 'content-to-container' || handProject(key) || !projects.has(key) && (layout.positions[key]?.manual === true || layout.positions[key]?.pushed === true)
  const tree = homeLayoutTree(raw, working, fixed), targets = new Set(projects)
  const hasPin = (item: LayoutItem): boolean => !!item.pinned || !!item.children?.some(hasPin)
  // Packing a parent translates even its pinned descendants with the parent's
  // head. With a human obstacle, arrange only its free siblings in that frame.
  for (const project of tree.items) if (projects.has(project.key) && hasPin(project)) {
    targets.delete(project.key)
    if (!project.pinned || handProject(project.key) && !pinned(project.key)) for (const child of project.children ?? []) if (!hasPin(child)) targets.add(child.key)
  }
  const next = arrangeHomeSelection(raw, working, targets, 'tidy', undefined, { mode: 'tree', pinned: fixed, automatic: true }).layout
  // An automatic transaction must not impersonate a human placement.
  for (const key of projects) if (next.positions[key]) next.positions[key] = { ...next.positions[key], manual: layout.positions[key]?.manual ?? false }
  return next
}
