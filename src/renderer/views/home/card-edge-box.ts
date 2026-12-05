import type { Rect } from '../home-traffic'
import { CARD_CONTENT_INSETS } from './card-interior'

/** The packet halo is screen-sized; the chip's bottom inset scales with its card.
 * Extend only the bottom connection edge enough to leave 2 screen px between them.
 * The router and its obstacle list use this same envelope, so every marker follows the wire. */
export function cardEdgeBox(box: Rect, chip: boolean, zoom: number, scale: number, haloPx: number): Rect {
  if (!chip) return box
  const outward = Math.max(0, (haloPx + 2) / Math.max(zoom, .001) - CARD_CONTENT_INSETS.bottom * scale)
  return outward ? { ...box, bottom: box.bottom + outward } : box
}
