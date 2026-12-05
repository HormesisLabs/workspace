import { insetRect, NO_INSETS, type Insets, type Rect } from './chrome-insets'

export const CARD_CONTENT_INSETS: Insets = { left: 10, top: 8, right: 10, bottom: 8 }
/** 332 r4 (founder, 6 Oct, on release272 at 59 %: "asleep and non asleep cards don't show the icon and name of agent in the same
 *  place"; "too much padding on top of active agents"): a card's rows hang from ONE top padding, the same for every state
 *  (working, idle, needs you, asleep) and every variant (lead or worker, with or without a subject), so the project tile, the
 *  LEAD tag and the name sit at the same y in any row of cards and nothing moves when a state changes. 10 is the card's side
 *  inset (`CARD_CONTENT_INSETS.left`), and it is the most the fullest card allows: a lead with tile, name, subject and status
 *  fills its painted height under 10 with the 8 bottom inset left (the mockup's 12 would push those rows 2 px into it, so
 *  they started higher than the rest). The spare height goes to the bottom. */
export const CARD_TOP_PAD = 10
/** 317 r2: the selected card's "···" pill. It is centred on the card's bottom edge, so its inner half is exactly the bottom
 *  inset every card keeps and it can never cover a row; the outer half sits in the gap below (`.home-card-actions`). */
export const CARD_MORE = { w: 28, h: 2 * CARD_CONTENT_INSETS.bottom }
export const CARD_CHROME_INSET_PX = 4
/** Includes the surfaces glyph's hit/open circle, not only its visible window. */
export const CARD_CHROME_HEIGHT_PX = 17
export const relationGlyphPx = (height: number): number => Math.round(Math.max(10, Math.min(16, height * .6)))
/** The actual relation disc is 18 units in a 16-unit icon. Tiny reps retain their relation tooltip/outline. */
/** Screen-space bands occupied by independently painted edge controls. */
export function cardEdgeInsets(sides: readonly (keyof Insets)[], depth: number): Insets {
  const insets = { ...NO_INSETS }
  for (const side of sides) insets[side] = depth
  return insets
}
export function relationInsetPx(box: Rect, zoom: number, edges: Insets = NO_INSETS): number {
  const size = relationGlyphPx((box.bottom - box.top) * zoom)
  return (box.bottom - box.top) * zoom - edges.top - edges.bottom >= size * 18 / 16 + 4 && (box.right - box.left) * zoom - edges.left - edges.right >= size + 40
    ? size * 17 / 16 + 7 : 0
}
export function cardInterior(box: Rect, screen: number, relation = 0, edges: Insets = NO_INSETS): Rect {
  const f = Math.max(screen, .001)
  return insetRect(box, {
    left: Math.max(CARD_CONTENT_INSETS.left, (edges.left + relation) / f),
    top: Math.max(CARD_CONTENT_INSETS.top, edges.top / f),
    right: Math.max(CARD_CONTENT_INSETS.right, edges.right / f),
    bottom: Math.max(CARD_CONTENT_INSETS.bottom, edges.bottom / f),
  })
}
/**
 * 191 — THE ICON ROW. A full card paints its identity glyphs (project, crown, provider tag), its relation mark and
 * its dependency/surfaces badges on ONE row inside the card's interior: the row's left edge is the title's left edge
 * and every glyph is centred on the row's centre line, so nothing in the row reaches the card edge or the selection
 * ring. Sizes are the founder-approved mock's (`tmp/next137/tasks-in-lead/mock.html` `.l-head`: a 22 px row holding a
 * 22 px project tile and a 16 px provider tag, 7 px apart). The mock is silent on the crown, the relation mark and
 * the badges; the glyphs take the secondary size. No glyph exceeds 40 % of its card's height (DESIGN-card-sizing).
 */
export const ICON_ROW_WORLD = { lead: 22, worker: 17 } as const
export const ICON_ROW_GAP = 7
export const ICON_SECONDARY_OF_PRIMARY = 16 / 22
export const ICON_MAX_OF_CARD = .4
/** The relation disc paints 18 units of its 16-unit icon box (SelectionLayer `circle r=9`). */
export const RELATION_DISC_OF_ICON = 18 / 16
/** Glyph sizes in the card's own units: primary = the project glyph; secondary = crown, provider tag, relation mark. */
export function iconRowSizes(prominent: boolean, cardH: number): { row: number; primary: number; secondary: number } {
  const row = ICON_ROW_WORLD[prominent ? 'lead' : 'worker']
  const primary = Math.min(row, cardH * ICON_MAX_OF_CARD)
  return { row, primary, secondary: Math.round(primary * ICON_SECONDARY_OF_PRIMARY * 2) / 2 }
}
/**
 * Whether a full card draws its icon row, and how tall (own units; 0 = the compact title/status form). Decided from
 * the CARD, never from its edge overlays: a port band is reserved from `cardInterior(…, edges)` afterwards and the row
 * budget sheds lower rows to fit it. Before 191 the port bands were subtracted first, and a single bottom port removed
 * a lead's whole identity row — project, crown, provider tag, waits and surfaces badges (measured z .6: 63 < 68). The
 * 68 px / 100 px thresholds are unchanged from 190.
 */
export function iconRowHeight(box: Rect, screen: number, prominent: boolean, relation = 0): number {
  const inner = cardInterior(box, screen, relation)
  return (inner.bottom - inner.top) * screen >= 68 && (box.right - box.left) * screen >= 100 ? Math.max(ICON_ROW_WORLD[prominent ? 'lead' : 'worker'], 17 / Math.max(screen, .001)) : 0
}
/**
 * The relation mark on a card that draws the icon row takes the row's LEADING slot: at the title's left edge, on the
 * row's centre line. Returns its centre in the card's own units, its painted disc in screen px (the icon floor holds),
 * and the room the rest of the row leaves for it (`reserve`, own units). Before 191 the mark sat in the card's
 * top-left CORNER — 2 screen px from both edges, 8 px above the row, which it pushed 14 px right of the title.
 */
export function relationRowSlot(interior: Rect, rowH: number, screen: number, secondary: number): { cx: number; cy: number; px: number; reserve: number } {
  const f = Math.max(screen, .001), px = Math.max(10, secondary * f)
  return { cx: interior.left + px / 2 / f, cy: interior.top + rowH / 2, px, reserve: px / f + ICON_ROW_GAP }
}

/**
 * 192 (Lena: "merge, don't reserve and don't hide"): a WORKER card has no icon row of its own — a row whose only
 * possible contents come and go would either sit empty (18 px charged to nothing) or resize the card with activity.
 * Its provider tag rides the name row's trailing end (mock `.a-top`) and its badges and relation mark ride the STATUS
 * row's trailing end. This is the relation mark's slot there: immediately left of `afterPx` screen px of badges,
 * centred on the row. `reservePx` is what the status row's trailing padding must add for it.
 */
export function relationTrailingSlot(interior: Rect, cy: number, screen: number, secondary: number, afterPx: number): { cx: number; cy: number; px: number; reservePx: number } {
  const f = Math.max(screen, .001), px = Math.max(10, secondary * f)
  return { cx: interior.right - (afterPx + px / 2) / f, cy, px, reservePx: px + CARD_CHROME_INSET_PX }
}

/** Full-card chrome owns a top-right slot; the title/lead row reserves its width. */
export function cardChromeY(top: number, screen: number): number {
  return top + (CARD_CHROME_INSET_PX + CARD_CHROME_HEIGHT_PX / 2) / Math.max(screen, .001)
}

/** Compact identity has priority over optional counters. Space is in the rep's units;
 * chrome dimensions are screen px, as are their paint/hit floors. */
export function compactChrome(room: number, screen: number, height: number, cornerPx: number, tailPx: number) {
  const f = Math.max(screen, .001), name = 5 * 6.2
  const corner = cornerPx > 0 && height >= 14 && room >= name + (cornerPx + 4) / f
  const tail = tailPx > 0 && height >= 17 && room >= name + (tailPx + (corner ? cornerPx : 0) + 4) / f
  return { corner, tail, reserve: ((corner ? cornerPx : 0) + (tail ? tailPx : 0) + (corner || tail ? 4 : 0)) / f }
}
