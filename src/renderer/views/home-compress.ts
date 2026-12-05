/** Resize compression (141; R-FLOOR and the PM ruling on 196), render-time only: a group drawn smaller than its content
 *  fits its cards, in this order: (1) they move as one block into the box; (2) the empty space between them closes,
 *  down to the card gap a fresh arrange uses (order, rows and columns kept); (3) only then do UNIMPORTANT members step
 *  down, one at a time, least relevant first: card → chip → dot. Important members are always full cards. A leaf module
 *  so the canvas settle (home-layout-settle) collides on the same drawn boxes the map shows (founder 19 Sep). */
import { homeContainers } from './home-containers'
import { headerLayoutKey, nodeLayoutKey, type FitMode, type HomeLayout } from './home-layout'
import type { HomeMapModel, HomeMapNode } from './home-map-model'
import { contentBox, restingSlot, type Rect } from './home-traffic'
import { TREE_GAPS } from './home-tree-metrics'
import { isPinnedByConstraint } from './home/constraints-store'

export const fitModeOf = (layout: HomeLayout, key: string): FitMode => layout.fit?.[key] ?? 'fit-content'

/** The rung an unimportant member steps down to (R-FLOOR): a chip, still carrying its full name. */
export const CHIP_SCALE = .45
/** The smallest display scale a compressed card reaches. 266 A2 (founder 30 Sep, "tiny cards"; PM ruling 26 Sep "never
 *  below chip"): one minimum readable size, the chip. There is no dot rung: a group that can't fit its members as chips grows
 *  (the floor is larger than the room), and its sleepers fold into the "+N asleep" chip instead of shrinking. */
export const COMPRESS_MIN_SCALE = CHIP_SCALE
/** A group's header strip (collapsed box height) plus the card pad: members sit this far below the box's top. */
export const GROUP_HEAD = 44 + TREE_GAPS.cardPad
/** Level of detail for a compressed card, by its display scale. Relevant cards (leads, needs-you, working, failed) stay a
 * chip down to a smaller scale before they become dots. */
export type CompressLod = 'full' | 'chip' | 'dot'
export const compressLod = (scale: number, relevant = false): CompressLod => scale >= .7 ? 'full' : scale >= (relevant ? .3 : .45) ? 'chip' : 'dot'
export interface HomeCompression { scale: number; lod: CompressLod; container: string }

export const groupMembers = (model: HomeMapModel) => {
  const byGroup = new Map<string, HomeMapNode[]>()
  for (const n of model.nodes) if (n.kind === 'agent') { const k = `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`; const list = byGroup.get(k); if (list) list.push(n); else byGroup.set(k, [n]) }
  return byGroup
}

const RESTING = new Set(['idle', 'asleep', 'suspended'])
/** R-FLOOR: only an idle or asleep worker may step below a full card. Leads, anything working, waiting, needing the
 *  human or failed, and anything the founder pinned, never do. */
export function importantMember(n: HomeMapNode): boolean {
  if (n.leadership || n.lead || n.reason === 'Pinned by you' || isPinnedByConstraint(nodeLayoutKey(n))) return true
  return !(n.work === 'idle' || ((n.work ?? 'unknown') === 'unknown' && RESTING.has(n.state)))
}

/** A member as the fit sees it: its full-size slot, and whether (and how soon) it may step down. */
export interface FitCard { key: string; rect: Rect; compressible: boolean; relevance: number; order: number }
// 209 r3 (PM: a saved card's top-left never changes at rest): a founder-resized group packs its members on the slots its saved
// layout was made with (`restingSlot`); members an arrange, a push or an arrival placed have no reserve, so theirs is the class box.
// 209 r4: only the saved HEIGHT: the width is the drawn one, so a group's resize floor is its members' drawn hug + padding
// (R1); the saved width (`restingSlot`) is settle's alone.
export const fitCardsOf = (nodes: HomeMapNode[]): FitCard[] => nodes.map((n, order) => ({ key: nodeLayoutKey(n), rect: { ...contentBox(n), bottom: restingSlot(n).bottom }, compressible: !importantMember(n), relevance: n.score ?? 0, order }))

const union = (rects: Rect[]): Rect => ({ left: Math.min(...rects.map(r => r.left)), top: Math.min(...rects.map(r => r.top)), right: Math.max(...rects.map(r => r.right)), bottom: Math.max(...rects.map(r => r.bottom)) })

/** Split spans into runs that overlap (transitively) along one axis, in order along it. */
function runs<T>(items: T[], lo: (t: T) => number, hi: (t: T) => number): T[][] {
  const out: T[][] = []; let end = -Infinity
  for (const t of [...items].sort((a, b) => lo(a) - lo(b))) {
    if (out.length && lo(t) < end - .5) out.at(-1)!.push(t); else out.push([t])
    end = out.at(-1)!.length === 1 ? hi(t) : Math.max(end, hi(t))
  }
  return out
}

/** The members closed up at `gap`, as offsets from the packed top-left, each drawn at `scale(key)` (default 1). Rows are
 *  the members that overlap vertically, top to bottom; a row's columns are those that overlap horizontally, left to
 *  right; a column stacks top to bottom. When the members form a grid (every row's columns fall one-to-one into the
 *  columns all rows share), the columns are the shared ones, so a grid stays a grid however its rows compress
 *  (founder.141: "columns never change"); a staggered layout packs row by row instead. The structure is read from the
 *  full-size slots, so every pair of members is separated along the same axis packed as where they stand: easing
 *  between the two (per axis, any amount) never overlaps two cards. */
export function packMembers(cards: Array<{ key: string; rect: Rect }>, gap: number, scale: (key: string) => number = () => 1): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  const w = (c: { key: string; rect: Rect }) => (c.rect.right - c.rect.left) * scale(c.key), h = (c: { key: string; rect: Rect }) => (c.rect.bottom - c.rect.top) * scale(c.key)
  const rows = runs(cards, c => c.rect.top, c => c.rect.bottom)
  const shared = runs(cards, c => c.rect.left, c => c.rect.right), colOf = new Map(shared.flatMap((col, i) => col.map(c => [c.key, i] as const)))
  const grid = rows.every(row => {
    const cols = runs(row, c => c.rect.left, c => c.rect.right).map(col => new Set(col.map(c => colOf.get(c.key))))
    return cols.every(ids => ids.size === 1) && new Set(cols.map(ids => [...ids][0])).size === cols.length
  })
  // Grid: one x per shared column, as wide as its widest stack in any row.
  const gridX: number[] = []
  if (grid) {
    const width = shared.map((_, i) => Math.max(...rows.map(row => Math.max(0, ...row.filter(c => colOf.get(c.key) === i).map(w)))))
    width.reduce((x, cw, i) => { gridX[i] = x; return x + cw + gap }, 0)
  }
  let y = 0
  for (const row of rows) {
    let x = 0, rowH = 0
    for (const col of runs(row, c => c.rect.left, c => c.rect.right)) {
      if (grid) x = gridX[colOf.get(col[0].key)!]
      let cy = y, colW = 0
      for (const c of [...col].sort((p, q) => p.rect.top - q.rect.top)) { out.set(c.key, { x, y: cy }); cy += h(c) + gap; colW = Math.max(colW, w(c)) }
      x += colW + gap; rowH = Math.max(rowH, cy - gap - y)
    }
    y += rowH + gap
  }
  return out
}
/** The room the members need: every FULL-SIZE slot inside it. A compressed card is drawn scaled about its slot's top-left,
 *  but the map's hit model, collisions and project regions all read the slot, so the slot, not the drawing, must fit. */
const extentOf = (cards: FitCard[], at: Map<string, { x: number; y: number }>) => ({
  width: Math.max(...cards.map(c => at.get(c.key)!.x + c.rect.right - c.rect.left)),
  height: Math.max(...cards.map(c => at.get(c.key)!.y + c.rect.bottom - c.rect.top)),
})

/** Every rung an unimportant member steps, in the order they are taken: to chip, the least relevant (then the last placed)
 *  first. 266 A2: chip is the last rung (there is no dot). */
function rungs(cards: FitCard[]): Array<[string, number]> {
  const order = cards.filter(c => c.compressible).sort((a, b) => a.relevance - b.relevance || b.order - a.order)
  return order.map(c => [c.key, CHIP_SCALE] as [string, number])
}
const scaleOf = (steps: Array<[string, number]>) => { const m = new Map(steps); return (key: string) => m.get(key) ?? 1 }

/** The hard floor (R1 with R-FLOOR): the members packed at `gap`, important ones full size, every other one a chip. */
export function membersFloor(cards: FitCard[], gap = TREE_GAPS.cardGap): { width: number; height: number } {
  return extentOf(cards, packMembers(cards, gap, scaleOf(rungs(cards))))
}

/** Where every member goes to fit `room` (the offset from where it stands) and its display scale, in the order the
 *  header states. When even the hard floor is larger than `room`, the members are drawn at that floor (the box grows). */
export function fitMembers(cards: FitCard[], room: Rect, gap = TREE_GAPS.cardGap): Map<string, { dx: number; dy: number; scale: number }> {
  const A = union(cards.map(c => c.rect)), W = room.right - room.left, H = room.bottom - room.top
  const full = packMembers(cards, gap), P = extentOf(cards, full)
  let at: Map<string, { x: number; y: number }>, scale: (key: string) => number = () => 1
  if (P.width <= W + 1e-6 && P.height <= H + 1e-6) {
    // Close the gaps only as far as the room needs, per axis: eased by the share that fits (the span is convex in it).
    const share = (room: number, span: number, tight: number) => room >= span || span <= tight ? 0 : Math.min(1, (span - room) / (span - tight))
    const k = { x: share(W, A.right - A.left, P.width), y: share(H, A.bottom - A.top, P.height) }
    at = new Map(cards.map(c => { const p = full.get(c.key)!; return [c.key, { x: (c.rect.left - A.left) * (1 - k.x) + p.x * k.x, y: (c.rect.top - A.top) * (1 - k.y) + p.y * k.y }] }))
  } else {
    // Packed full size still doesn't fit: the fewest rungs that do (the packed extent only shrinks as rungs are taken).
    // On an axis even the hard floor can't meet, the target is that floor. Then every rung that makes no room (the last
    // slot of a row, say, which needs its full width whatever it draws) is given back: it is never taken for nothing.
    const steps = rungs(cards), extent = (taken: Array<[string, number]>) => extentOf(cards, packMembers(cards, gap, scaleOf(taken)))
    const floor = extent(steps), target = { width: Math.max(W, floor.width), height: Math.max(H, floor.height) }
    const fits = (taken: Array<[string, number]>) => { const e = extent(taken); return e.width <= target.width + 1e-6 && e.height <= target.height + 1e-6 }
    let lo = 0, hi = steps.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (fits(steps.slice(0, mid))) hi = mid; else lo = mid + 1 }
    const taken = steps.slice(0, lo)
    for (let i = taken.length - 1; i >= 0; i--) { const without = taken.filter((_, j) => j !== i); if (fits(without)) taken.splice(i, 1) }
    scale = scaleOf(taken); at = packMembers(cards, gap, scale)
  }
  // Then one rigid step, just enough to be inside (none when they already are; top-left when they can't be).
  const placed = cards.map(c => { const p = at.get(c.key)!; return { left: A.left + p.x, top: A.top + p.y, right: A.left + p.x + c.rect.right - c.rect.left, bottom: A.top + p.y + c.rect.bottom - c.rect.top } })
  const S = union(placed), step = (lo: number, hi: number) => hi >= lo ? Math.min(Math.max(0, lo), hi) : lo
  const t = { x: step(room.left - S.left, room.right - S.right), y: step(room.top - S.top, room.bottom - S.bottom) }
  return new Map(cards.map((c, i) => [c.key, { dx: placed[i].left + t.x - c.rect.left, dy: placed[i].top + t.y - c.rect.top, scale: scale(c.key) }]))
}

/** 216b: whether `homeCompress` can fit these members' full-size slots inside `box` (a group's box, header included), by the
 *  same room and the same `fitMembers` it will use, with every member at chip size or larger (its name still paints). False
 *  when even the hard floor overflows (important or working members stay full size) or a member would need a dot. */
export function fitsInside(nodes: HomeMapNode[], box: Rect): boolean {
  const fit = fitCardsOf(nodes), A = union(fit.map(f => f.rect)), pad = TREE_GAPS.cardPad
  const room = { left: box.left + Math.max(0, Math.min(pad, A.left - box.left)), top: box.top + Math.max(0, Math.min(GROUP_HEAD, A.top - box.top)), right: box.right - pad, bottom: box.bottom - pad }
  const placed = fitMembers(fit, room)
  // PM ruling 26 Sep 04:25: never below chip (a dot paints no name; names are never dropped).
  return fit.every(f => { const p = placed.get(f.key)!, l = f.rect.left + p.dx, t = f.rect.top + p.dy; return p.scale >= CHIP_SCALE - 1e-9 && l >= room.left - 1e-6 && t >= room.top - 1e-6 && l + f.rect.right - f.rect.left <= room.right + 1e-6 && t + f.rect.bottom - f.rect.top <= room.bottom + 1e-6 })
}

/** Render-time only (nothing is written): every expanded group whose saved size is smaller than its content fits its
 *  cards into it (`fitMembers`). Each card keeps its full-size slot, inside the box; a compressed one is drawn scaled
 *  about the slot's top-left. Nothing is dropped and no saved anchor changes.
 *  Returns the input model untouched when nothing moves. */
export function homeCompress(model: HomeMapModel, layout: HomeLayout): { model: HomeMapModel; compression: Map<string, HomeCompression> } {
  const compression = new Map<string, HomeCompression>()
  // GAPS 19 (founder 18 Sep, "zooming in a lot messes up how groups look"): only a box the human sized (fit mode
  // content-to-container: a resize, or "Fit content to container") compresses its cards; a box sized by the arrangement
  // (the tree's hug) or by arrivals grows around its content instead — at Near the members are full cards, never chips.
  const pins = new Map(Object.keys(layout.sizes ?? {}).filter(k => k.startsWith('header:["group"') && k.endsWith(':expanded') && fitModeOf(layout, k.replace(/:expanded$/, '')) === 'content-to-container').map(k => [k, layout.sizes![k]]))
  // 216b: a group settle HELD at its saved box (an arrival with no free space) compresses like one the human sized.
  for (const g of model.groups) if (g.kind === 'group' && !g.collapsed && g.holdSize) { const k = `${headerLayoutKey('group', g.key)}:expanded`; if (!pins.has(k)) pins.set(k, { ...g.holdSize, pinned: true }) }
  const saved = [...pins.keys()]
  if (!saved.length) return { model, compression }
  // The NATURAL box ignores holds (216b) and the cached document boxes (which already carry them), so a held group whose
  // content outgrew its hold compresses.
  const natural = new Map(homeContainers({ ...model, containerGeometry: undefined, groups: model.groups.map(({ holdSize: _hold, ...g }) => g) }, undefined).map(c => [c.sizeKey, c])), members = groupMembers(model)
  const moved = new Map<string, { dx: number; dy: number; scale: number }>()
  for (const sizeKey of saved) {
    const c = natural.get(sizeKey), size = pins.get(sizeKey)!
    if (!c || c.kind !== 'group') continue
    const g = model.groups.find(v => v.kind === 'group' && headerLayoutKey('group', v.key) === c.key)
    const cards = g && !g.collapsed ? members.get(g.key) ?? [] : []
    if (!cards.length || size.width >= c.right - c.left - .5 && size.height >= c.bottom - c.top - .5) continue
    const fit = fitCardsOf(cards), A = union(fit.map(f => f.rect)), pad = TREE_GAPS.cardPad
    // The room: the saved box less the card pad, and the header above (the inset the cards already had, never more). A
    // member drawn outside the box (dragged past its edge while the box kept its size) is brought inside (§4).
    const room = { left: c.left + Math.max(0, Math.min(pad, A.left - c.left)), top: c.top + Math.max(0, Math.min(GROUP_HEAD, A.top - c.top)), right: c.left + size.width - pad, bottom: c.top + size.height - pad }
    const placed = fitMembers(fit, room)
    cards.forEach((n, i) => {
      const p = placed.get(fit[i].key)!
      if (Math.abs(p.dx) < 1e-9 && Math.abs(p.dy) < 1e-9 && p.scale >= 1) return
      moved.set(n.id, p)
      if (p.scale < 1) compression.set(fit[i].key, { scale: p.scale, lod: compressLod(p.scale), container: c.key })
    })
  }
  if (!moved.size) return { model, compression }
  return { model: { ...model, nodes: model.nodes.map(n => { const m = moved.get(n.id); return m ? { ...n, x: n.x + m.dx, y: n.y + m.dy } : n }) }, compression }
}
