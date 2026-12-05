/** 334 (founder, 5 Oct: "the graph and the whole Workspace freeze"): the map draws only the cards near the camera.
 *
 *  Measured on the founder's fleet (772 panes, tmp/next191/334-perf/TOP5.md): every card was a DOM subtree (37 k nodes), so a
 *  single status change cost ~1.3 s of style/layout/paint, a pan frame re-derived all 772 card bodies (98 renders in 10 s),
 *  and the first layout after mount was a 2.1 s long task. World geometry, the LOD scene, collisions, selection and the
 *  minimap still use every card: only the card ELEMENTS outside the camera (plus a margin, so a pan reveals cards that are
 *  already drawn) are left out. A small map is never culled, and neither is an unmeasured surface (tests, first frame). */
import type { Rect } from '../home-traffic'

/** Below this many cards the whole map is drawn (nothing to gain, and every existing small-map test keeps its DOM). */
export const CULL_MIN_CARDS = 150
/** How far beyond the visible area cards stay drawn, as a fraction of the visible size on each side. */
export const CULL_MARGIN = 0.5
/** A card's furthest drawn extent from its centre, world units: wider than any card class plus its badges and detail
 *  reserve, so a card whose centre is outside the culled box can never paint inside the visible area. */
export const CARD_REACH = { x: 420, y: 320 } as const

export interface CullView { x: number; y: number; zoom: number }

/** The world box whose cards are drawn, or undefined = draw everything. */
export function cullBox(view: CullView, size: { width: number; height: number }, cards: number): Rect | undefined {
  if (cards < CULL_MIN_CARDS || !(size.width > 0) || !(size.height > 0) || !(view.zoom > 0)) return undefined
  const w = size.width / view.zoom, h = size.height / view.zoom
  const mx = w * CULL_MARGIN + CARD_REACH.x, my = h * CULL_MARGIN + CARD_REACH.y
  return { left: view.x - mx, top: view.y - my, right: view.x + w + mx, bottom: view.y + h + my }
}

/** Whether a card centred at (x, y) is drawn. */
export const drawnInCull = (box: Rect | undefined, x: number, y: number): boolean =>
  !box || (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
