/**
 * 477 Find on map (DESIGN-477 §1.6–1.8): the order ↵ walks, the hints at the map's edges and which matches carry a
 * readable label. Pure: world rects in, keys out. No rendering, no layout writes.
 */

export interface FindRect { left: number; top: number; right: number; bottom: number }

/** One match. `card`: drawn on the map. `held`: a full slot or a project chip holds it back (its box is its group's).
 *  `header`: a collapsed group whose members match (its box is the header). */
export interface FindEntry {
  key: string
  kind: 'card' | 'held' | 'header'
  /** The project and group container keys (`header:["project",…]`, `header:["group",…]`). */
  project?: string
  group?: string
  /** World rect where it is drawn now (cards), or where it is held (its group, else its project). */
  box?: FindRect
  /** Stable order inside its group for held agents (the group's roster). */
  rank?: number
}

const centre = (r: FindRect) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 })

/** §1.6: reading order. Project columns left to right (then top to bottom), groups top to bottom inside a project, cards
 *  in cell order (rows, then columns); a group's held matches follow its drawn ones; collapsed headers come after their
 *  project's groups. A match whose project or group is not drawn sorts last, by key, so the order is total. */
export function findOrder(entries: readonly FindEntry[], containerBox: (key: string) => FindRect | undefined): string[] {
  const BIG = Number.MAX_SAFE_INTEGER
  const keyOf = (e: FindEntry) => {
    const p = e.project ? containerBox(e.project) : undefined, g = e.group ? containerBox(e.group) : undefined
    const kind = e.kind === 'card' ? 0 : e.kind === 'held' ? 1 : 2
    return [p?.left ?? BIG, p?.top ?? BIG, e.kind === 'header' ? BIG : g?.top ?? BIG, e.kind === 'header' ? e.box?.top ?? BIG : g?.left ?? BIG, kind,
      e.kind === 'card' ? e.box?.top ?? BIG : e.rank ?? BIG, e.kind === 'card' ? e.box?.left ?? BIG : 0]
  }
  const keyed = entries.map(e => ({ e, k: keyOf(e) }))
  keyed.sort((a, b) => { for (let i = 0; i < a.k.length; i++) if (a.k[i] !== b.k[i]) return a.k[i] - b.k[i]; return a.e.key < b.e.key ? -1 : a.e.key > b.e.key ? 1 : 0 })
  return keyed.map(x => x.e.key)
}

export interface FindCamera { x: number; y: number; zoom: number }
export interface FindViewport { left: number; top: number; right: number; bottom: number }
export type FindEdge = 'top' | 'right' | 'bottom' | 'left'
export interface FindEdgeHint { edge: FindEdge; n: number; /** Along the edge, 0–100 (%). */ at: number; /** The off-screen match nearest the viewport in that direction. */ nearest: string }

/** §1.7: one hint per edge for the matches whose centre is beyond it. A match beyond two edges (a corner) counts once, on
 *  the edge it is furthest beyond, so the hints add up to the off-screen total. `viewport` is the visible area in screen
 *  px (the map minus its chrome), `size` the map's. */
export function findEdgeHints(boxes: ReadonlyArray<{ key: string; box: FindRect }>, camera: FindCamera, viewport: FindViewport): FindEdgeHint[] {
  const by = new Map<FindEdge, Array<{ key: string; along: number; dist: number }>>()
  const w = viewport.right - viewport.left, h = viewport.bottom - viewport.top
  for (const { key, box } of boxes) {
    const c = centre(box), sx = (c.x - camera.x) * camera.zoom, sy = (c.y - camera.y) * camera.zoom
    const over: Array<[FindEdge, number]> = [['top', viewport.top - sy], ['bottom', sy - viewport.bottom], ['left', viewport.left - sx], ['right', sx - viewport.right]]
    const [edge, dist] = over.reduce((a, b) => (b[1] > a[1] ? b : a))
    if (dist <= 0) continue
    const along = edge === 'top' || edge === 'bottom' ? (sx - viewport.left) / w : (sy - viewport.top) / h
    by.set(edge, [...(by.get(edge) ?? []), { key, along, dist }])
  }
  const order: FindEdge[] = ['top', 'right', 'bottom', 'left']
  return order.filter(e => by.has(e)).map(edge => {
    const list = by.get(edge)!, mean = list.reduce((s, m) => s + m.along, 0) / list.length
    const nearest = list.reduce((a, b) => (b.dist < a.dist || (b.dist === a.dist && b.key < a.key) ? b : a))
    return { edge, n: list.length, at: Math.round(Math.min(.9, Math.max(.1, mean)) * 100), nearest: nearest.key }
  })
}

/** §1.8 + Focus: below this zoom a found card's name is under 10 px on screen even lifted ×1.2 (12 px at 100 %), so the
 *  match is drawn as its own small card (a chip) instead. */
export const FIND_LABEL_BELOW_ZOOM = 0.5
/** §1.8: at most this many labels (the nearest to the viewport's centre); the current match always has one. */
export const FIND_LABELS_MAX = 40

export function findLabelKeys(boxes: ReadonlyArray<{ key: string; box: FindRect }>, camera: FindCamera, viewport: FindViewport, current?: string, max = FIND_LABELS_MAX): Set<string> {
  if (camera.zoom >= FIND_LABEL_BELOW_ZOOM) return new Set()
  const cx = camera.x + (viewport.left + viewport.right) / 2 / camera.zoom, cy = camera.y + (viewport.top + viewport.bottom) / 2 / camera.zoom
  const ranked = boxes.map(({ key, box }) => { const c = centre(box); return { key, d: (c.x - cx) ** 2 + (c.y - cy) ** 2 } }).sort((a, b) => a.d - b.d || (a.key < b.key ? -1 : 1))
  const out = new Set(ranked.slice(0, max).map(r => r.key))
  if (current && boxes.some(b => b.key === current)) out.add(current)
  return out
}

/** 477 r2: the selection ring wins. Each match may grow only until it would reach a selected card's ring (`rings`: the
 *  ring boxes, the card plus the ring's outset); the selected card itself never lifts (its ring is drawn at its resting
 *  box). Returns the cap per match, `max` where nothing is in the way. */
export function findLiftKeep(boxes: ReadonlyArray<{ key: string; box: FindRect }>, rings: ReadonlyArray<{ key: string; box: FindRect }>, max: number): Map<string, number> {
  const out = new Map(boxes.map(b => [b.key, max]))
  for (const { key, box: a } of boxes) for (const r of rings) {
    if (r.key === key) { out.set(key, 1); continue }
    const o = r.box, gapX = Math.max(o.left - a.right, a.left - o.right), gapY = Math.max(o.top - a.bottom, a.top - o.bottom)
    if (gapX >= 0 && gapY >= 0) continue
    const room = gapX >= 0 ? 1 + (2 * gapX) / (a.right - a.left) : gapY >= 0 ? 1 + (2 * gapY) / (a.bottom - a.top) : 1
    out.set(key, Math.min(out.get(key)!, room))
  }
  return out
}

/** r3 (LOOK-FABLE §1): matches of one group, or that would touch when lifted by up to `max`, scale as ONE plate about the
 *  plate's origin, so grid neighbours grow together and keep their gap, scaled, never touching. Union-find over every pair that would
 *  meet, then plates that would overlap one another merge, until none do. Returns each match's plate (centre and box). */
export function findClusters(boxes: ReadonlyArray<{ key: string; box: FindRect; group?: string }>, max: number): Map<string, { cx: number; cy: number; box: FindRect }> {
  const parent = boxes.map((_, i) => i), root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])))
  // Focus polish: the found cards of one group are one plate even where rows would not touch, so the grid's columns stay
  // aligned as it lifts (separate rows lifted about their own centres drifted apart).
  const firstOf = new Map<string, number>()
  boxes.forEach((b, i) => { if (!b.group) return; const f = firstOf.get(b.group); if (f === undefined) firstOf.set(b.group, i); else parent[root(i)] = root(f) })
  // The growth the map draws (findPlateFit): down from the top edge, sideways about the centre.
  const grow = (r: FindRect, s: number): FindRect => { const cx = (r.left + r.right) / 2, hw = (r.right - r.left) / 2 * s; return { left: cx - hw, top: r.top, right: cx + hw, bottom: r.top + (r.bottom - r.top) * s } }
  const meet = (a: FindRect, b: FindRect) => Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (meet(grow(boxes[i].box, max), grow(boxes[j].box, max))) parent[root(i)] = root(j)
  const plates = () => { const m = new Map<number, FindRect>(); boxes.forEach((b, i) => { const r = root(i), p = m.get(r); m.set(r, p ? { left: Math.min(p.left, b.box.left), top: Math.min(p.top, b.box.top), right: Math.max(p.right, b.box.right), bottom: Math.max(p.bottom, b.box.bottom) } : { ...b.box }) }); return m }
  for (let changed = true; changed;) {
    changed = false
    const ps = [...plates()]
    for (let a = 0; a < ps.length && !changed; a++) for (let b = a + 1; b < ps.length && !changed; b++) if (meet(grow(ps[a][1], max), grow(ps[b][1], max))) { parent[root(ps[a][0])] = root(ps[b][0]); changed = true }
  }
  const ps = plates(), out = new Map<string, { cx: number; cy: number; box: FindRect }>()
  boxes.forEach((b, i) => { const box = ps.get(root(i))!; out.set(b.key, { cx: (box.left + box.right) / 2, cy: (box.top + box.bottom) / 2, box }) })
  return out
}

/** Focus polish (the agent (2)): a plate stays on screen and off its own group's header. It grows down from its top edge
 *  (the header and its "+N more · N found" chip above stay clear; up from its bottom only where down would leave the
 *  screen), and sideways about its centre unless that would cross an edge of the visible area (`visible`, world units:
 *  the map minus its chrome, minus the results list where it covers the plate's columns), then from the edge it would
 *  cross; no further than the room the area leaves (`smax`). A side already past the area does not limit it. */
export function findPlateFit(box: FindRect, visible: FindRect, lift: number): { ox: number; oy: number; smax: number } {
  const cx = (box.left + box.right) / 2
  const pin = (lo: number, hi: number, c: number, vlo: number, vhi: number) =>
    c - (c - lo) * lift < vlo && lo >= vlo ? lo : c + (hi - c) * lift > vhi && hi <= vhi ? hi : c
  const ox = pin(box.left, box.right, cx, visible.left, visible.right)
  const oy = box.top + (box.bottom - box.top) * lift > visible.bottom && box.bottom <= visible.bottom && box.top - (box.bottom - box.top) * (lift - 1) >= visible.top ? box.bottom : box.top
  const room = (lo: number, hi: number, o: number, vlo: number, vhi: number) => Math.min(
    lo < o && lo >= vlo ? (o - vlo) / (o - lo) : Infinity, hi > o && hi <= vhi ? (vhi - o) / (hi - o) : Infinity)
  return { ox, oy, smax: Math.max(1, Math.min(room(box.left, box.right, ox, visible.left, visible.right), room(box.top, box.bottom, oy, visible.top, visible.bottom))) }
}

/** §1.4–1.6: the next current match. Before the first ↵ (`current` absent or gone) ↵ takes the first and ⇧↵ the last. */
export function findStep(order: readonly string[], current: string | undefined, dir: 1 | -1): string | undefined {
  if (!order.length) return undefined
  const i = current ? order.indexOf(current) : -1
  if (i < 0) return dir > 0 ? order[0] : order[order.length - 1]
  return order[(i + dir + order.length) % order.length]
}

/** §1.5: ↵ zooms to a readable card and never out. */
export const findZoom = (zoom: number) => Math.max(zoom, 1)
/** Focus (LOOK-FABLE §2): the camera's move to a match. */
export const FIND_CAMERA_MS = 420
