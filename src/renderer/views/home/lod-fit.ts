/**
 * L2 r2 / GAPS 19 (§30.1, the founder's zero-overlap rule): an emphasised rep is drawn at its pack point at the pack's
 * size, but never over a neighbour's painted rep, outside its group's body, or over the group's header strip. Each rep is shrunk (about the same anchor) to the largest size that fits its free space.
 *
 * Order is importance: more relevant members claim room first; what a less relevant member paints inside its own saved
 * slot is always kept free for it (settled slots never overlap), so every member keeps its own footprint — an emphasised
 * rep grows into whatever its neighbours leave, and nothing ever overlaps. Pure and per render zoom: the free space in world units grows
 * as a screen-constant neighbour shrinks with zoom, so on-screen size stays monotonic in zoom.
 */
import { HOME_LOD, type LodGroup, type LodPlace, type LodRep, type LodStop } from '../../lib/home-lod'
import { classByName, classRank, type ClassName } from '../../lib/card-class'
import { drawnCardRect, type Rect } from './drawn-geometry'

export interface FitMember { id: string; cx: number; cy: number; cardW: number; cardH: number; squeeze?: number }

/** World units of a group's header strip: HomeActivityMap draws it from the group's y − 4 to y + 30, the container top is y − 8. */
export const GROUP_HEADER_STRIP = 38
const EPS = 0.01
// Strict: two reps may touch, never share a sliver.
const hits = (a: Rect, b: Rect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0
const inside = (a: Rect, b: Rect) => a.left >= b.left - EPS && a.right <= b.right + EPS && a.top >= b.top - EPS && a.bottom <= b.bottom + EPS

/** `place` with its drawn size scaled by `f` (the same anchor). */
export function scalePlace(place: LodPlace, f: number): LodPlace {
  if (f >= 1) return place
  const s = (v?: number) => (v === undefined ? undefined : v * f)
  const next: LodPlace = { ...place }
  if (place.wpx !== undefined) next.wpx = s(place.wpx)
  if (place.hPx !== undefined) next.hPx = s(place.hPx)
  if (place.wPx !== undefined) next.wPx = s(place.wPx)
  if (place.hold !== undefined) next.hold = s(place.hold)
  // A card without explicit sizes draws at the Mid card default: make the scale explicit.
  if (place.rep === 'card' && place.wpx === undefined && place.hold === undefined) { next.wpx = HOME_LOD.px.midCard.w * f; next.hPx = HOME_LOD.px.midCard.h * f }
  if ((place.rep === 'chip' || place.rep === 'micro') && place.wPx === undefined) {
    const d = place.rep === 'micro' ? HOME_LOD.compress.microChip : HOME_LOD.px.midChip
    next.wPx = d.w * f; next.hPx = d.h * f
  }
  if ((place.rep === 'dot' || place.rep === 'dotbig' || place.rep === 'sliver') && place.wPx === undefined) {
    next.wPx = (place.rep === 'dotbig' ? HOME_LOD.px.farDotBig.d : place.rep === 'sliver' ? HOME_LOD.compress.sliver.d : HOME_LOD.compress.dot.d) * f
  }
  return next
}

/** The classes this place may step down to, in order — the tail of its band's ladder (`card-class.ts`) below the class
 *  it is drawn at. Empty for the reps that have no class ladder (Far labels, the count glyph). */
function stepsBelow(p: LodPlace): ClassName[] {
  if (!p.steps?.length) return []
  const at = p.cls ? classRank(p.cls) : -1
  return p.steps.filter((n) => classRank(n) > at)
}

/** `place` redrawn at a named class: a card at its class width, a small rep at its class box. The anchor is unchanged. */
function placeAt(p: LodPlace, name: ClassName): LodPlace {
  const c = classByName(name)
  const { wpx: _wpx, ...rest } = p
  return c.card
    ? { ...rest, rep: 'card', wpx: c.w, wPx: c.w, hPx: c.h, cls: name }
    : { ...rest, rep: name as LodRep, wPx: c.w, hPx: c.h, cls: name }
}

/** One group's places fitted to their free space at `zoom` (the render zoom). Unchanged places keep their identity. */
export function fitGroup(group: LodGroup, members: Map<string, FitMember>, place: (id: string) => LodPlace | undefined, stop: LodStop, zoom: number, relevance: (id: string) => number, leads: ReadonlySet<string> = new Set()): Map<string, LodPlace> {
  const out = new Map<string, LodPlace>()
  const body: Rect = { left: group.x, top: group.y + GROUP_HEADER_STRIP, right: group.x + group.w, bottom: group.y + group.h }
  const rectOf = (m: FitMember, p?: LodPlace) => drawnCardRect({ cx: m.cx, cy: m.cy, cardW: m.cardW, cardH: m.cardH, place: p, stop, zoom, squeeze: m.squeeze ? { scale: m.squeeze } : undefined })
  // Leads claim room first (GAPS 12: the lead is the biggest thing in its project), then by relevance.
  const order = group.members.filter((m) => members.has(m.id) && place(m.id) && !place(m.id)!.mass).sort((a, b) => Number(leads.has(b.id)) - Number(leads.has(a.id)) || relevance(b.id) - relevance(a.id) || (a.id < b.id ? -1 : 1))
  const placed: Rect[] = []
  // A less relevant member reserves what it will paint inside its own slot (its rep ∩ slot), not the whole slot: an idle
  // chip leaves the rest of its slot to an emphasised neighbour, and still always gets its own footprint.
  // What a member reserves is what it will PAINT: its drawn rect at its packed place. It used to reserve its SAVED slot
  // whenever the two did not meet — and a Mid re-flow moves every member out of its saved slot, so the group filled up
  // with phantom 258-world boxes nobody was drawing in. Measured: four leads packed 2×2 with room to spare, and the
  // second was cut to 0.07 px because it "overlapped" a sibling's empty slot; that is the second half of the founder's
  // 93 px lead. The pack already places members without overlaps, so reserving exactly their rects is both enough and
  // the least it can be: every member keeps its own footprint and nothing is ever drawn over.
  const reserve = (m: FitMember, p: LodPlace): Rect => rectOf(m, p)
  const pending = new Map(order.map((m) => [m.id, reserve(members.get(m.id)!, place(m.id)!)]))
  for (const lm of order) {
    const m = members.get(lm.id)!, p = place(lm.id)!
    pending.delete(lm.id)
    const obstacles = [...placed, ...pending.values()]
    const ok = (r: Rect) => inside(r, body) && !obstacles.some((o) => hits(r, o))
    let best = rectOf(m, p), fitted = p
    if (!ok(best)) {
      // §11.3c: step to the next NAMED class, never to a fraction of one. The 16-step continuous binary search that
      // used to live here is what drew one lead at 198 px, its sibling at 122 px and a third at 93 px — smaller than
      // the 102 px idle chip beside them — because the scale it found was whatever its neighbours happened to leave.
      const down = stepsBelow(p)
      const found = down.map((n) => placeAt(p, n)).find((q) => ok(rectOf(m, q)))
      if (found) { fitted = found; best = rectOf(m, found) }
      else {
        // Nothing named fits, not even a dot: the group is smaller than the smallest form its members have. The hard
        // zero-overlap rule (founder, 15 Sep) outranks the naming rule, so the smallest named form is shrunk to its
        // free space — the existing compression ladder, which is what Q2 decided a too-small group does. A group with
        // room for its classes never reaches this line, and `card-size-consistency` asserts that.
        const floor = down.length ? placeAt(p, down[down.length - 1]) : p
        let lo = 0, hi = 1
        for (let i = 0; i < 16; i++) { const mid = (lo + hi) / 2; if (ok(rectOf(m, scalePlace(floor, mid)))) lo = mid; else hi = mid }
        fitted = lo < 1 ? scalePlace(floor, Math.max(lo, 1e-3)) : floor
        best = rectOf(m, fitted)
      }
    }
    out.set(lm.id, fitted)
    placed.push(best)
  }
  return out
}
