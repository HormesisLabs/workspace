/** Founder 24 Sep (194): "Shrinking should stop at cards and only push them inward somehow if I insist."
 *  One plan per resize frame of a GROUP: by default the dragged edges stop at the members' current extent (nothing
 *  moves, nothing compresses); insisting — an overdrag past the stop or ⌥ — plans a push: the members move inward as one
 *  rigid set and, when the box is still smaller, close up (PM ruling 195: "pack them together" — the empty space between
 *  cards goes, order and rows kept, down to the card gap a fresh arrange uses). Only a push past that packed size
 *  compresses, and only unimportant members (R-FLOOR, `home-compress`), down to the hard floor. The plan is pure: the
 *  gesture shows it, and commits `layout` once on release. */
import { arrangeHome, headerLayoutKey, nodeLayoutKey, unpushed, type HomeLayout } from '../home-layout'
import { applyToHomeLayout, type LayoutTree, type ResizeHandle } from '../home-layout-engine'
import { GROUP_HEAD, fitCardsOf, groupMembers, homeCompress, membersFloor, packMembers, type FitCard } from '../home-compress'
import { homeContainers } from '../home-containers'
import { GROUP_HUG_MIN_RIGHT, contentBox, type Rect } from '../home-traffic'
import { TREE_GAPS } from '../home-tree-metrics'
import type { HomeMapModel, HomeMapNode } from '../home-map-model'

/** How far (screen px) the pointer must go past the stop before the resize turns into a push. */
export const PUSH_OVERDRAG_PX = 24
const HEAD = GROUP_HEAD
export { packMembers }

export interface GroupResizePlan {
  /** What the release commits. Stop: the box only. Push: the box and the members' new anchors. */
  layout: HomeLayout
  mode: 'stop' | 'push'
  /** The box `layout` draws. */
  box: Rect
  /** Per axis: the request was held at the cards (stop) or at the packed floor (push). */
  held: { width: boolean; height: boolean }
  /** Stop: the cards the held edges rest on (layout keys). */
  blocking: string[]
  /** World units the request reaches past the stop (0 when not held). The gesture compares it, ×zoom, to PUSH_OVERDRAG_PX. */
  overdrag: number
  /** Push: where every member will be drawn after the release (layout key → drawn slot). */
  ghosts: Array<{ key: string; rect: Rect }>
  /** Push: members whose anchor the release moves. */
  moved: number
  /** Push: the packed floor (width × height) the request is held at, for the readout. */
  min?: { width: number; height: number }
  /** Per axis: a left/top edge stopped at the project's content edge (settling keeps a group inside its project). */
  edge: { width: boolean; height: boolean }
}

const union = (rects: Rect[]): Rect => ({ left: Math.min(...rects.map(r => r.left)), top: Math.min(...rects.map(r => r.top)), right: Math.max(...rects.map(r => r.right)), bottom: Math.max(...rects.map(r => r.bottom)) })

/** A member as drawn: its slot, compressed about its top-left (the same order as the SVG transforms). World units, so
 *  the stop is the same at every zoom (K2). */
function drawnMembers(raw: HomeMapModel, layout: HomeLayout, groupKey: string): Array<{ key: string; rect: Rect }> {
  const shown = homeCompress(arrangeHome(raw, structuredClone(layout)), layout)
  return (groupMembers(shown.model).get(groupKey) ?? []).map((n: HomeMapNode) => {
    const b = contentBox(n), s = shown.compression.get(nodeLayoutKey(n))?.scale ?? 1
    return { key: nodeLayoutKey(n), rect: { left: b.left, top: b.top, right: b.left + (b.right - b.left) * s, bottom: b.top + (b.bottom - b.top) * s } }
  })
}
/** R1: a group's resize floor. Its members packed at the card gap, important ones full size and every other one a dot
 *  (`membersFloor`), from the card pad, under the header, never narrower than the header's own width. It never includes
 *  where the arrangement placed them (a header anchor left of the cards, a spread row), and it is never more than the
 *  members already take, since packing only closes space. The push stops here, and the grip, the readout and the
 *  Inspector show this same number. */
export function groupResizeFloor(g: { width?: number }, cards: FitCard[]): { width: number; height: number } {
  const pad = TREE_GAPS.cardPad, headW = Math.min((g.width ?? 320) - 24, GROUP_HUG_MIN_RIGHT - 16)
  const floor = membersFloor(cards), E = union(cards.map(c => c.rect))
  return { width: Math.max(headW, pad + Math.min(floor.width, E.right - E.left) + pad), height: HEAD + Math.min(floor.height, E.bottom - E.top) + pad }
}

function drawnBox(raw: HomeMapModel, layout: HomeLayout, key: string): Rect | undefined {
  const c = homeContainers(homeCompress(arrangeHome(raw, structuredClone(layout)), layout).model, layout.sizes).find(v => v.key === key)
  return c && { left: c.left, top: c.top, right: c.right, bottom: c.bottom }
}

/** `want` is the box the handle asks for (`resizeRequest`). Undefined for anything but an expanded group with members. */
export function planGroupResize(raw: HomeMapModel, base: HomeLayout, tree: LayoutTree, key: string, want: Rect, handle: ResizeHandle, push: boolean): GroupResizePlan | undefined {
  const arranged = arrangeHome(raw, structuredClone(base))
  const g = arranged.groups.find(v => v.kind === 'group' && headerLayoutKey('group', v.key) === key)
  if (!g || g.collapsed) return undefined
  const cards = drawnMembers(raw, base, g.key), box = drawnBox(raw, base, key)
  if (!cards.length || !box) return undefined
  const pad = TREE_GAPS.cardPad, headW = Math.min((g.width ?? 320) - 24, GROUP_HUG_MIN_RIGHT - 16)
  const west = handle.includes('w'), east = handle.includes('e'), north = handle.includes('n'), south = handle.includes('s')
  // Like every explicit write, store where everything is drawn (settled drift materialised; nothing moves).
  const drawn = applyToHomeLayout(base, tree, {}, { sizes: 'keep', resize: true })
  /** The box `r` written: the header anchor follows a moved left/top edge, the size is the human's (pinned). */
  const withBox = (from: HomeLayout, r: Rect): HomeLayout => {
    const at = from.positions[key] ?? { x: g.x ?? 0, y: g.y }
    const positions = west || north ? { ...from.positions, [key]: { ...unpushed(at), ...(west ? { x: r.left - 16 } : {}), ...(north ? { y: r.top + 8 } : {}), manual: true } } : from.positions
    return { ...from, positions, sizes: { ...from.sizes, [`${key}:expanded`]: { width: r.right - r.left, height: r.bottom - r.top, pinned: true } }, fit: { ...from.fit, [key]: 'content-to-container' } }
  }

  /** Write `r`; when settling keeps the header inside its project, the left/top edge stops where it was placed and the
   *  size is cut to match, so the opposite edge never moves instead (§11b). */
  const place = (from: HomeLayout, r: Rect) => {
    let layout = withBox(from, r)
    const d = drawnBox(raw, layout, key), edge = { width: !!d && west && d.left > r.left + .5, height: !!d && north && d.top > r.top + .5 }
    if (d && (edge.width || edge.height)) { r = { ...r, ...(edge.width ? { left: d.left } : {}), ...(edge.height ? { top: d.top } : {}) }; layout = withBox(from, r) }
    return { layout, r, edge }
  }

  // Stop: the dragged edges rest on the cards as drawn (plus the card pad, the header strip above them, the header's own
  // width). A box already tighter than that stays where it is — the stop never grows it.
  const E = union(cards.map(c => c.rect)), stop = { ...want }
  if (west) stop.left = Math.min(want.left, Math.max(Math.min(E.left - pad, want.right - headW), box.left))
  if (east) stop.right = Math.max(want.right, Math.min(Math.max(E.right + pad, stop.left + headW), box.right))
  if (north) stop.top = Math.min(want.top, Math.max(E.top - HEAD, box.top))
  if (south) stop.bottom = Math.max(want.bottom, Math.min(Math.max(E.bottom + pad, stop.top + HEAD), box.bottom))
  const heldW = Math.abs(stop.left - want.left) > 1e-6 || Math.abs(stop.right - want.right) > 1e-6
  const heldH = Math.abs(stop.top - want.top) > 1e-6 || Math.abs(stop.bottom - want.bottom) > 1e-6
  const overdrag = Math.max(Math.abs(stop.left - want.left), Math.abs(stop.right - want.right), Math.abs(stop.top - want.top), Math.abs(stop.bottom - want.bottom))
  const on = (edge: 'left' | 'right' | 'top' | 'bottom') => cards.filter(c => Math.abs(c.rect[edge] - E[edge]) < .5).map(c => c.key)
  const blocking = [...new Set([...(west && stop.left !== want.left ? on('left') : []), ...(east && stop.right !== want.right ? on('right') : []), ...(north && stop.top !== want.top ? on('top') : []), ...(south && stop.bottom !== want.bottom ? on('bottom') : [])])]
  const at = place(drawn, stop)
  const stopPlan: GroupResizePlan = { layout: at.layout, mode: 'stop', box: at.r, held: { width: heldW, height: heldH }, blocking, overdrag, ghosts: [], moved: 0, edge: at.edge }
  if (!push) return stopPlan

  // Push: full-size slots (the anchors), so a group compressed earlier re-packs from its cards, not from its current
  // squeeze. The members close up to the card gap at full size (`fw` × `fh`); past that the box may go down to the hard
  // floor (R1 with R-FLOOR), where the render compresses the unimportant ones (home-compress).
  const full = fitCardsOf(groupMembers(arranged).get(g.key) ?? []), A = union(full.map(c => c.rect))
  const packed = packMembers(full, TREE_GAPS.cardGap), slot = (c: { key: string; rect: Rect }) => packed.get(c.key)!
  const fw = Math.max(...full.map(c => slot(c).x + c.rect.right - c.rect.left))
  const fh = Math.max(...full.map(c => slot(c).y + c.rect.bottom - c.rect.top))
  const { width: minW, height: minH } = groupResizeFloor(g, full), r = { ...want }
  if (west) r.left = Math.min(want.left, want.right - minW)
  if (east) r.right = Math.max(want.right, r.left + minW)
  if (north) r.top = Math.min(want.top, want.bottom - minH)
  if (south) r.bottom = Math.max(want.bottom, r.top + minH)
  // Inside means within the insets the cards already had (never more than the card pad / header): a push never nudges a
  // card that already fits.
  const inset = { left: Math.max(0, Math.min(pad, A.left - box.left)), right: Math.max(0, Math.min(pad, box.right - A.right)), top: Math.max(0, Math.min(HEAD, A.top - box.top)), bottom: Math.max(0, Math.min(pad, box.bottom - A.bottom)) }
  // Per axis, when the room left is narrower than the members' span, the gaps close by the share that makes it fit
  // (eased from where they stand to packed; the span is convex in that share, so the chord's share always fits).
  const share = (room: number, span: number, tight: number) => room >= span || span <= tight ? 0 : Math.min(1, (span - room) / (span - tight))
  const k = { x: share(r.right - inset.right - r.left - inset.left, A.right - A.left, fw), y: share(r.bottom - inset.bottom - r.top - inset.top, A.bottom - A.top, fh) }
  const closed = full.map(c => {
    const p = slot(c), x = A.left + (c.rect.left - A.left) * (1 - k.x) + p.x * k.x, y = A.top + (c.rect.top - A.top) * (1 - k.y) + p.y * k.y
    return { key: c.key, d: { x: x - c.rect.left, y: y - c.rect.top }, rect: { left: x, top: y, right: x + c.rect.right - c.rect.left, bottom: y + c.rect.bottom - c.rect.top } }
  })
  // Then one rigid step inward, just enough to be inside (none when they already are).
  const S = union(closed.map(c => c.rect))
  const step = (lo: number, hi: number) => hi >= lo ? Math.min(Math.max(0, lo), hi) : lo
  const t = { x: step(r.left + inset.left - S.left, r.right - inset.right - S.right), y: step(r.top + inset.top - S.top, r.bottom - inset.bottom - S.bottom) }
  const shift = closed.map(c => ({ key: c.key, x: c.d.x + t.x, y: c.d.y + t.y })).filter(c => Math.abs(c.x) > 1e-9 || Math.abs(c.y) > 1e-9)
  const moved = shift.length
  const positions = { ...drawn.positions }
  // 209 r2: a packed member takes its class box as its slot (the legacy reserve below it is dropped, see `restingSlot`).
  for (const c of shift) { const p = positions[c.key]; if (p) positions[c.key] = { ...p, x: p.x + c.x, y: p.y + c.y, manual: true, ...(p.detailHeight ? { detailHeight: 0 } : {}) } }
  const pushed = place({ ...drawn, positions }, r)
  return { layout: pushed.layout, mode: 'push', box: drawnBox(raw, pushed.layout, key) ?? pushed.r, held: { width: r.left !== want.left || r.right !== want.right, height: r.top !== want.top || r.bottom !== want.bottom }, blocking: [], overdrag, ghosts: drawnMembers(raw, pushed.layout, g.key), moved, min: { width: minW, height: minH }, edge: pushed.edge }
}
