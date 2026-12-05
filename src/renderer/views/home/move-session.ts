/**
 * One move model for everything on the map (BRIEF §13, Figma/tldraw semantics). Pure: no React, no stores.
 *
 *   pointer-down → past MOVE_THRESHOLD_PX → `startMove` snapshots the world rects of the moved entities (the
 *   selection, or the pressed entity; a key whose ancestor also moves is carried by it) and of their siblings.
 *   Every frame → `moveFrame`: the world Δ from the pointer, clamped to the parent's content edge, then snapped
 *   (edge/centre alignment to a sibling within MOVE_ALIGN_PX on screen, else the MOVE_GRID grid) unless ⌘ is held;
 *   returns guides and a readout. Nothing else re-lays out while dragging.
 *   Drop → `resolveOverlaps`: the moved set lands exactly at start + Δ; every sibling it (or a displaced sibling)
 *   now overlaps moves the shortest way out, never the moved ones. Projects are the exception (368): a dragged project
 *   never moves another; it lands at the nearest free spot instead (`clearOfProjects`).
 */

export interface MoveRect { left: number; top: number; right: number; bottom: number }
export type MoveKind = 'project' | 'group' | 'run' | 'agent' | 'node'
/** Minimal tree view the session needs (a `LayoutItem` satisfies it). */
export interface MoveItem { key: string; kind: MoveKind; rect: MoveRect; anchor?: { x: number; y: number }; children?: MoveItem[]; hidden?: boolean; collapsed?: boolean }

export const MOVE_THRESHOLD_PX = 3
export const MOVE_GRID = 8
export const MOVE_ALIGN_PX = 6
/** Clearance kept between siblings when the drop pushes one aside (the same gaps the map settles with). */
// r6 (founder, GAPS 16): the only spacing rule is no-overlap — containers and cards may touch. Kept as a single knob
// so a future 'breathing room' setting can opt back in; 0 means touching is allowed everywhere.
export const MOVE_GAP: Record<'root' | 'container' | 'card', number> = { root: 0, container: 0, card: 0 }

export interface MoveEntity { key: string; kind: MoveKind; rect: MoveRect; parent?: string }
/** `immovable`: pinned or locked — never pushed; a push into it stops the moved set at contact. */
/** `downOnly` (313): a hand-placed project keeps its x — what pushes it moves it down, never sideways (266c ruling). */
export interface MoveSibling { key: string; kind: MoveKind; rect: MoveRect; parent?: string; minLeft?: number; minTop?: number; immovable?: boolean; downOnly?: boolean }
export interface MoveSession {
  entities: MoveEntity[]
  /** Non-moved items that share a parent with a moved one: alignment targets and overlap candidates. */
  siblings: MoveSibling[]
  bbox: MoveRect
  /** The furthest left/up the moved set may LAND (its parent's content edge; settling would push it back otherwise).
   *  Not a wall: the set is drawn wherever the pointer is, and a drop past it bounces back to it, visibly. */
  minDelta: { x: number; y: number }
  /** GAPS 5: which parent's edge `minDelta` comes from, per axis — named in the readout when a drop would bounce. */
  edgeBy?: { left?: string; up?: string }
}
export interface MoveGuide { axis: 'x' | 'y'; at: number; from: number; to: number }
/** `delta`: where the set is drawn — the pointer, snapped; nothing invisible holds it back (GAPS 5).
 *  `landing`: where a drop puts it — `delta` clamped to the parent's content edge; `refused` names that parent when they differ. */
export interface MoveFrame { delta: { x: number; y: number }; landing: { x: number; y: number }; guides: MoveGuide[]; readout: string; snapped: 'align' | 'grid' | 'none'; refused?: string }

const width = (r: MoveRect) => r.right - r.left, height = (r: MoveRect) => r.bottom - r.top
const union = (rs: MoveRect[]): MoveRect => ({ left: Math.min(...rs.map(r => r.left)), top: Math.min(...rs.map(r => r.top)), right: Math.max(...rs.map(r => r.right)), bottom: Math.max(...rs.map(r => r.bottom)) })
const shift = (r: MoveRect, d: { x: number; y: number }): MoveRect => ({ left: r.left + d.x, right: r.right + d.x, top: r.top + d.y, bottom: r.bottom + d.y })
const overlaps = (a: MoveRect, b: MoveRect, gap = 0) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > -gap + .01 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > -gap + .01

/** Where a child may start inside its parent (map settling rules): a group/run never left of the project's
 *  header x − 20 or above its header floor y + 8; a card never left of its group's header x − 20 or above y + 36. */
export function contentEdge(parent: MoveItem | undefined): { minLeft?: number; minTop?: number } {
  if (!parent?.anchor) return {}
  if (parent.kind === 'project') return { minLeft: parent.anchor.x - 20, minTop: parent.anchor.y + 8 }
  if (parent.kind === 'group') return { minLeft: parent.anchor.x - 20, minTop: parent.anchor.y + 36 - 4 }
  return {}
}

/** Snapshot the move: `keys` resolved against the tree, descendants of a moved container dropped (they ride along). */
export function startMove(items: MoveItem[], keys: Iterable<string>): MoveSession | undefined {
  const wanted = new Set(keys), parentOf = new Map<string, MoveItem | undefined>(), byKey = new Map<string, MoveItem>()
  const visit = (list: MoveItem[], parent: MoveItem | undefined) => { for (const item of list) { parentOf.set(item.key, parent); byKey.set(item.key, item); if (item.children) visit(item.children, item) } }
  visit(items, undefined)
  const ancestorMoves = (key: string) => { for (let p = parentOf.get(key); p; p = parentOf.get(p.key)) if (wanted.has(p.key)) return true; return false }
  const entities: MoveEntity[] = [...wanted].map(k => byKey.get(k)).filter((i): i is MoveItem => !!i && !i.hidden && !ancestorMoves(i.key)).map(i => ({ key: i.key, kind: i.kind, rect: { ...i.rect }, parent: parentOf.get(i.key)?.key }))
  if (!entities.length) return undefined
  const moved = new Set(entities.map(e => e.key)), siblings: MoveSibling[] = [], seen = new Set<string>()
  let minX = -Infinity, minY = -Infinity
  const by: { left?: string; up?: string } = {}
  for (const e of entities) {
    const parent = parentOf.get(e.key), edge = contentEdge(parent)
    if (edge.minLeft !== undefined && edge.minLeft - e.rect.left > minX) { minX = edge.minLeft - e.rect.left; by.left = parent!.key }
    if (edge.minTop !== undefined && edge.minTop - e.rect.top > minY) { minY = edge.minTop - e.rect.top; by.up = parent!.key }
    for (const s of parent ? parent.children ?? [] : items) {
      if (moved.has(s.key) || s.hidden || seen.has(s.key)) continue
      seen.add(s.key); siblings.push({ key: s.key, kind: s.kind, rect: { ...s.rect }, parent: parent?.key, ...edge })
    }
  }
  return { entities, siblings, bbox: union(entities.map(e => e.rect)), minDelta: { x: minX, y: minY }, ...(Object.keys(by).length ? { edgeBy: by } : {}) }
}

/** GAPS 5 + founder rule: a parent grows to hold what lands in it, but not into a painted neighbour that is not moving —
 *  a tiny growth left or up would push that whole column away. So the landing stops where the parent would touch it
 *  (`gap` apart), and a drop past that bounces back, visibly. The same floor holds for the siblings a drop pushes (their
 *  `minLeft`/`minTop`), so a push cannot widen the parent either. `drawn`: container boxes as painted, by key. Only moved
 *  containers are not obstacles: a parent of other selected cards is (its near edge does not move toward this one). */
export function boundByNeighbours(s: MoveSession, items: MoveItem[], drawn: Map<string, MoveRect>, gap = MOVE_GAP.container): MoveSession {
  const parentOf = new Map<string, MoveItem | undefined>(), byKey = new Map<string, MoveItem>()
  const visit = (list: MoveItem[], parent: MoveItem | undefined) => { for (const item of list) { parentOf.set(item.key, parent); byKey.set(item.key, item); if (item.children) visit(item.children, item) } }
  visit(items, undefined)
  const moving = new Set(s.entities.map(e => e.key))
  // Per parent: the leftmost/topmost a child may stand without the parent touching a neighbour on that side.
  const floors = new Map<string, { minLeft?: number; minTop?: number }>()
  const floorOf = (key: string) => {
    if (floors.has(key)) return floors.get(key)!
    const parent = byKey.get(key), box = drawn.get(key), out: { minLeft?: number; minTop?: number } = {}
    const kids = (parent?.children ?? []).filter(c => !c.hidden)
    if (parent && box && kids.length) {
      const padLeft = Math.max(0, Math.min(...kids.map(c => c.rect.left)) - box.left), padTop = Math.max(0, Math.min(...kids.map(c => c.rect.top)) - box.top)
      const grand = parentOf.get(key)
      for (const q of grand ? grand.children ?? [] : items) {
        const r = drawn.get(q.key)
        if (!r || q.key === key || q.hidden || moving.has(q.key)) continue
        const rowsMeet = r.top < box.bottom && box.top < r.bottom, colsMeet = r.left < box.right && box.left < r.right
        if (rowsMeet && r.right <= box.left + .01) out.minLeft = Math.max(out.minLeft ?? -Infinity, r.right + gap + padLeft)
        if (colsMeet && r.bottom <= box.top + .01) out.minTop = Math.max(out.minTop ?? -Infinity, r.bottom + gap + padTop)
      }
    }
    floors.set(key, out); return out
  }
  let minX = s.minDelta.x, minY = s.minDelta.y
  const by = { ...s.edgeBy }
  for (const e of s.entities) {
    if (!e.parent) continue
    const f = floorOf(e.parent)
    // Never tighter than where the child already stands (Δ ≤ 0): the bound stops growth, it does not push anything.
    if (f.minLeft !== undefined) { const d = Math.min(0, f.minLeft - e.rect.left); if (d > minX) { minX = d; by.left = e.parent } }
    if (f.minTop !== undefined) { const d = Math.min(0, f.minTop - e.rect.top); if (d > minY) { minY = d; by.up = e.parent } }
  }
  const siblings = s.siblings.map(x => { if (!x.parent) return x; const f = floorOf(x.parent); return { ...x, ...(f.minLeft !== undefined ? { minLeft: Math.min(x.rect.left, Math.max(x.minLeft ?? -Infinity, f.minLeft)) } : {}), ...(f.minTop !== undefined ? { minTop: Math.min(x.rect.top, Math.max(x.minTop ?? -Infinity, f.minTop)) } : {}) } })
  return { ...s, siblings, minDelta: { x: minX, y: minY }, ...(Object.keys(by).length ? { edgeBy: by } : {}) }
}

/** One pointer frame. `pointer` is the world Δ since the press; `zoom` converts the screen snap distance. */
export function moveFrame(s: MoveSession, pointer: { x: number; y: number }, opts: { zoom: number; free?: boolean }): MoveFrame {
  let dx = pointer.x, dy = pointer.y
  const guides: MoveGuide[] = []
  let snapped: MoveFrame['snapped'] = 'none'
  if (!opts.free) {
    const reach = MOVE_ALIGN_PX / Math.max(opts.zoom, 1e-6)
    const box = shift(s.bbox, { x: dx, y: dy })
    const nearest = (mine: number[], theirs: (r: MoveRect) => number[]) => {
      let best: { d: number; at: number; other: MoveRect } | undefined
      for (const sib of s.siblings) for (const t of theirs(sib.rect)) for (const m of mine) {
        const d = t - m
        if (Math.abs(d) <= reach && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: t, other: sib.rect }
      }
      return best
    }
    const xs = (r: MoveRect) => [r.left, (r.left + r.right) / 2, r.right], ys = (r: MoveRect) => [r.top, (r.top + r.bottom) / 2, r.bottom]
    const bx = nearest(xs(box), xs), by = nearest(ys(box), ys)
    // Alignment wins per axis; an axis with nothing to align to snaps the set's top-left to the grid.
    const grid = (v: number, origin: number) => Math.round((origin + v) / MOVE_GRID) * MOVE_GRID - origin
    const nx = bx ? dx + bx.d : grid(dx, s.bbox.left), ny = by ? dy + by.d : grid(dy, s.bbox.top)
    snapped = bx || by ? 'align' : 'grid'
    dx = nx; dy = ny
    const final = shift(s.bbox, { x: dx, y: dy })
    if (bx) guides.push({ axis: 'x', at: bx.at, from: Math.min(final.top, bx.other.top), to: Math.max(final.bottom, bx.other.bottom) })
    if (by) guides.push({ axis: 'y', at: by.at, from: Math.min(final.left, by.other.left), to: Math.max(final.right, by.other.right) })
  }
  const sign = (v: number) => `${v < 0 ? '−' : v > 0 ? '+' : ''}${Math.abs(Math.round(v))}`
  // FOUNDER, 22 Sep: "there shouldn't be any space limit it should be infinite" / "no limits to where we can move
  // shit". The landing used to be clamped to `minDelta` -- the parent's painted content edge -- so a drag past it
  // bounced back and named the parent as `refused`. On a packed map the content edge IS the card's own edge (see
  // home-containers: a container was never allowed to be wider than its contents plus two paddings), so the clamp
  // had no slack to work in and every move left or up was refused. The canvas is infinite; a drop lands where the
  // human put it and the parent grows to hold it. Nothing is refused for want of room.
  const landing = { x: dx, y: dy }
  return { delta: { x: dx, y: dy }, landing, guides, readout: `Δ ${sign(dx)}, ${sign(dy)}`, snapped }
}

/**
 * After the drop: the moved rects are fixed; each sibling that overlaps something fixed moves the shortest distance
 * that clears every fixed rect it overlaps (right, down, left or up, left/up only when its content edge allows),
 * then becomes fixed itself, so a displaced sibling can push the next one. Moved entities never move. Returns the
 * offset of each displaced sibling.
 */
/** Founder rule (157): the directions of a drag — what it pushes goes along it, never back against it. */
export const dragDirections = (delta: { x: number; y: number }): Array<'right' | 'down' | 'left' | 'up'> => [...(delta.x > 0 ? ['right' as const] : delta.x < 0 ? ['left' as const] : []), ...(delta.y > 0 ? ['down' as const] : delta.y < 0 ? ['up' as const] : [])]

export function resolveOverlaps(moved: MoveRect[], siblings: MoveSibling[], gapOf: (s: MoveSibling) => number = s => s.kind === 'project' ? MOVE_GAP.root : s.kind === 'agent' || s.kind === 'node' ? MOVE_GAP.card : MOVE_GAP.container, directions?: Array<'right' | 'down' | 'left' | 'up'>): Map<string, { x: number; y: number }> {
  const fixed = moved.map(r => ({ ...r })), out = new Map<string, { x: number; y: number }>()
  const pending = siblings.map(s => ({ ...s, rect: { ...s.rect } }))
  for (let guard = 0; guard < siblings.length * 4 + 4; guard++) {
    const i = pending.findIndex(s => fixed.some(f => overlaps(f, s.rect)))
    if (i < 0) break
    const s = pending[i], gap = gapOf(s)
    // Each direction sweeps until the sibling overlaps nothing fixed (a spot a displaced sibling already took is not
    // free), then the shortest clear option wins; left/up only while the content edge allows.
    const sweep = (dir: 'right' | 'down' | 'left' | 'up'): { x: number; y: number } | undefined => {
      let r = s.rect
      for (let n = 0; n <= fixed.length; n++) {
        const hits = fixed.filter(f => overlaps(f, r))
        if (!hits.length) return { x: r.left - s.rect.left, y: r.top - s.rect.top }
        const step = dir === 'right' ? { x: Math.max(...hits.map(f => f.right + gap - r.left)), y: 0 }
          : dir === 'down' ? { x: 0, y: Math.max(...hits.map(f => f.bottom + gap - r.top)) }
          : dir === 'left' ? { x: -Math.max(...hits.map(f => r.right + gap - f.left)), y: 0 }
          : { x: 0, y: -Math.max(...hits.map(f => r.bottom + gap - f.top)) }
        r = shift(r, step)
        if ((s.minLeft !== undefined && r.left < s.minLeft - .01) || (s.minTop !== undefined && r.top < s.minTop - .01)) return undefined
      }
      return undefined
    }
    // `directions`: the drag's own; only when none of them fits (a content edge) does any other way count.
    const shortest = (dirs: ReadonlyArray<'right' | 'down' | 'left' | 'up'>) => dirs.map(sweep).filter((o): o is { x: number; y: number } => !!o).toSorted((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))[0]
    const best = s.downOnly ? sweep('down') ?? { x: 0, y: 0 } : (directions?.length ? shortest(directions) : undefined) ?? shortest(['right', 'down', 'left', 'up']) ?? sweep('down') ?? { x: 0, y: 0 }
    s.rect = shift(s.rect, best)
    const prev = out.get(s.key) ?? { x: 0, y: 0 }
    out.set(s.key, { x: prev.x + best.x, y: prev.y + best.y })
    pending.splice(i, 1); fixed.push(s.rect)
  }
  return out
}

/**
 * 368 (founder, 8 Oct: "And once again I moved one project and another moved on its own"). A dragged project never moves
 * another one. Where the moved set would overlap a project it does not move, the SET goes to the nearest free spot: the
 * smallest change to the wanted Δ that leaves every moved rect clear of every other rect (touching is allowed, as
 * everywhere: MOVE_GAP 0). Replaces the 17 Sep push rule (`pushProjects`: what the drop overlapped was pushed along the drag by
 * the overlap and saved there — the neighbour "moved on its own").
 *
 * The nearest free Δ is the wanted one, or lies on the edge of a forbidden region (an obstacle grown by a moved rect); its
 * coordinates are then each either the wanted one or flush against an obstacle's side, so trying every pair of those, nearest
 * first, finds it exactly. `clearOf`: the obstacles the wanted Δ overlapped (the readout names them). Pinned and locked
 * projects are obstacles like any other: nothing is pushed, so nothing is refused.
 */
export function clearOfProjects(moved: MoveRect[], others: ReadonlyArray<{ key: string; rect: MoveRect }>, delta: { x: number; y: number }): { delta: { x: number; y: number }; clearOf: string[] } {
  const hitsAt = (d: { x: number; y: number }) => others.filter(o => moved.some(m => overlaps(shift(m, d), o.rect)))
  const clearOf = hitsAt(delta).map(o => o.key)
  if (!clearOf.length) return { delta, clearOf }
  const xs = new Set([delta.x]), ys = new Set([delta.y])
  for (const m of moved) for (const { rect: o } of others) { xs.add(o.left - m.right); xs.add(o.right - m.left); ys.add(o.top - m.bottom); ys.add(o.bottom - m.top) }
  const candidates: Array<{ x: number; y: number; d: number }> = []
  for (const x of xs) for (const y of ys) candidates.push({ x, y, d: Math.hypot(x - delta.x, y - delta.y) })
  // Nearest first; a tie goes to the smaller sideways change, then the smaller vertical one (deterministic, stays in its row).
  candidates.sort((a, b) => a.d - b.d || Math.abs(a.x - delta.x) - Math.abs(b.x - delta.x) || a.y - b.y || a.x - b.x)
  for (const c of candidates) if (!hitsAt(c).length) return { delta: { x: c.x, y: c.y }, clearOf }
  return { delta, clearOf } // unreachable: a Δ flush past every obstacle is always clear
}

export { overlaps as moveRectsOverlap, width as moveRectWidth, height as moveRectHeight }
