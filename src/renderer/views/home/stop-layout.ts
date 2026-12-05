/**
 * GUIDELINES §11.3d — one ORDERING, one arrangement per zoom stop.
 *
 * Founder, 21 Sep (`DESIGN-card-sizing.md`, "per-stop layout, no cross-stop reservation"): ONE world layout used to
 * serve every zoom, so a lead's slot had to be big enough for its MID card (462 world = 208 screen ÷ the 0.45 pack
 * zoom) even at Near, where the card is 258 world. The leftover was visible emptiness — the arranged fleet grew
 * 1408 → 2598 world tall and BirdBite's project void went 22 % → 31 %, past his own 25 % "tight by default" rule.
 * "Tight by default" and "a lead is big at Mid" cannot both hold in a single layout.
 *
 * So each stop derives its own arrangement from the ordering, and **its boxes hug what it is actually drawing**. That
 * is the half that was missing: members already re-packed per stop, but the box stayed at its Near size, which is
 * precisely what forced the reservation. No stop reserves room for a form it is not drawing, so `LEAD_SLOT` and
 * `place.hold` both go.
 *
 * NEAR IS THE REFERENCE, not a derived stop: at Near every card keeps the exact rect the saved layout gave it, and
 * this module returns nothing for it — `home-containers` hugs the saved boxes as it always did, minus the lead-slot
 * padding. What is derived is the PACKED stops, where the sizes differ and the old layout had to choose whose size to
 * reserve.
 *
 * Because a packed stop's cards are ~1.8× their Near world size, a box that hugs GROWS, and the saved neighbour
 * positions no longer clear it. A packed stop therefore also re-places the groups inside their project and the
 * projects on the map, from the same ordering. On SCREEN that is a contraction rather than a jump (a lead is 258 screen
 * at Near and 208 at Mid, so the crossing scales the drawn map by ≈0.81), and it is the existing animated stop
 * threshold that carries it.
 *
 * Measured on the founder's captured fleet at Mid (`stop-layout.test.ts`): every one of the 83 members is drawn at its
 * CLASS — nothing steps down for want of room — and the hugged box is a FIXED POINT, i.e. packing again inside it
 * reproduces it, which is what makes "the container adapts to its cards" a property rather than a coincidence.
 */
import { HOME_LOD, LOD_FAR_STYLE_DEFAULT, STOP_NEAR, packBounds, type LodFarStyle, type LodGroup, type LodStop } from '../../lib/home-lod'
import { TREE_GAPS } from '../home-tree-metrics'
import type { Rect } from '../home-traffic'
import type { Ordering } from './card-ordering'
import type { HeaderOrdering } from './card-ordering'

/** The project header strip the canvas draws above its content (`homeProjectRegions`: y − 26 to y + 60). */
const PROJECT_HEAD = 86
/** A group's own header strip, world (`GROUP_HEADER_STRIP` in `lod-fit`, from the container top). */
const GROUP_HEAD = 38

export interface StopBoxes {
  /** Group container key → its world box at this stop. Empty at Near (the saved layout IS the arrangement). */
  groups: Map<string, Rect>
  /** Project key → its world box at this stop. Empty at Near. */
  projects: Map<string, Rect>
}

const EMPTY: StopBoxes = { groups: new Map(), projects: new Map() }

/** Columns the ordering gives a group — the arrangement's shape, which every stop keeps. */
const colsOf = (ordering: Ordering, key: string) => ordering.groups.find((g) => g.key === key)?.cols ?? 1

/**
 * The boxes a stop needs. Pure in (groups, ordering, stop): the same inputs give the same boxes, which is what makes
 * "selection, hover, polls and arrivals never move a rect" true WITHIN a stop (§11.3b) — only crossing a stop re-packs.
 */
export function stopBoxes(
  groups: readonly LodGroup[],
  ordering: Ordering,
  headers: HeaderOrdering,
  stop: LodStop,
  farStyle: LodFarStyle = LOD_FAR_STYLE_DEFAULT,
  /**
   * The COLLAPSED groups and the world size each is drawn at (key → w/h). They have to be passed in because they are
   * invisible to the LOD: `lodScene` builds a `LodGroup` per EXPANDED container, since a collapsed group has no
   * members to pack — so a stop that placed only `groups` would leave every collapsed group sitting at its saved Near
   * rect while the project around it moved, which is a collapsed group overlapping its own project. A collapsed group
   * is a header strip: the stop RELOCATES it and never resizes it, so its size is the caller's to state.
   */
  collapsed: ReadonlyMap<string, { w: number; h: number }> = new Map(),
): StopBoxes {
  if (stop === STOP_NEAR) return EMPTY
  const size = new Map(groups.map((g) => [g.key, packBounds(g, stop, colsOf(ordering, g.key), farStyle)]))
  for (const [key, wh] of collapsed) size.set(key, wh)
  const out: StopBoxes = { groups: new Map(), projects: new Map() }
  // Groups inside their project, then projects on the map: the same row-major placement at both levels, so a row of
  // the ordering stays a row whatever its members grew to.
  const flow = <T,>(rows: T[][], widthOf: (k: T) => number, heightOf: (k: T) => number, gap: number, left: number, top: number, place: (k: T, x: number, y: number) => void) => {
    let y = top, right = left
    for (const row of rows) {
      let x = left, tallest = 0
      for (const k of row) {
        place(k, x, y)
        x += widthOf(k) + gap
        tallest = Math.max(tallest, heightOf(k))
      }
      right = Math.max(right, x - gap)
      y += tallest + gap
    }
    return { right, bottom: y - gap }
  }
  // A project's own size has to be known before the projects can be flowed, and its size is its groups flowed — so the
  // groups are laid out twice: once at the origin to MEASURE, once at the project's real corner to place. Two cheap
  // passes over the same pure function, rather than one pass that has to guess.
  const rowsOf = (projectKey: string) => (headers.groups.get(projectKey) ?? []).map((row) => row.filter((k) => size.has(k))).filter((row) => row.length)
  const measure = (projectKey: string) => {
    const rows = rowsOf(projectKey)
    if (!rows.length) return undefined
    const box = flow(rows, (k) => size.get(k)!.w, (k) => size.get(k)!.h, TREE_GAPS.groupGap, TREE_GAPS.padding, PROJECT_HEAD, () => {})
    return { w: box.right + TREE_GAPS.padding, h: box.bottom + TREE_GAPS.padding }
  }
  const projectSize = new Map<string, { w: number; h: number }>()
  for (const row of headers.projects) for (const key of row) { const m = measure(key); if (m) projectSize.set(key, m) }
  const projectRows = headers.projects.map((row) => row.filter((k) => projectSize.has(k))).filter((row) => row.length)
  flow(projectRows, (k) => projectSize.get(k)!.w, (k) => projectSize.get(k)!.h, TREE_GAPS.rootGap, 0, 0, (projectKey, px, py) => {
    out.projects.set(projectKey, { left: px, top: py, right: px + projectSize.get(projectKey)!.w, bottom: py + projectSize.get(projectKey)!.h })
    flow(rowsOf(projectKey), (k) => size.get(k)!.w, (k) => size.get(k)!.h, TREE_GAPS.groupGap, px + TREE_GAPS.padding, py + PROJECT_HEAD,
      (k, x, y) => out.groups.set(k, { left: x, top: y, right: x + size.get(k)!.w, bottom: y + size.get(k)!.h }))
  })
  return out
}

/** A group's body at this stop (below its header strip): what `fitGroup` bounds its members to. */
export const groupBodyAt = (box: Rect): Rect => ({ ...box, top: box.top + GROUP_HEAD })

/** The world height a stop's header band takes above a group's members, for callers sizing a box by hand. */
export const stopHeaderBand = (stop: LodStop) => Math.max(HOME_LOD.group.headerBand, HOME_LOD.px.headerMid / HOME_LOD.packZoom[stop])
