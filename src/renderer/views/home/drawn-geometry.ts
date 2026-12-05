import { HOME_LOD, STOP_NEAR, type LodPlace, type LodStop } from '../../lib/home-lod'
import { cardLift, lodCardScale } from './LodAgent'

export interface Rect { left: number; top: number; right: number; bottom: number }
export interface Squeeze { scale: number }

/**
 * ONE geometry source for everything drawn around a card: the selection ring, the related outline, badges and
 * hit tests read the rect the card is actually drawn at (founder.150 live finding: the ring used the saved rect
 * while hr-lod drew the Mid lead card moved and scaled).
 *
 * Mirrors `LodAgent` exactly: at Near (or without a place) the saved slot; otherwise the card is translated to its
 * pack point and scaled about its centre by `lodCardScale` (`stop`/`zoom` are the RENDER stop and zoom, as LodAgent receives them); small reps (chip, micro, sliver, dot, label, mass) are
 * screen-sized around the pack point. The 141 resize compression (`squeeze`) is applied last, about the saved
 * slot's top-left, the same order as the SVG transforms.
 */
export function drawnCardRect({ cx, cy, cardW, cardH, place, stop, zoom, squeeze }: {
  cx: number; cy: number; cardW: number; cardH: number
  place?: LodPlace; stop: LodStop; zoom: number; squeeze?: Squeeze
}): Rect {
  // 209 (K13): the card is its class box at every stop. The inline-summary reserve below it (`detailHeight`) is
  // neighbour-derived, so it stays layout spacing (`contentBox`) and is never part of the drawn card.
  const saved: Rect = { left: cx - cardW / 2, top: cy - cardH / 2, right: cx + cardW / 2, bottom: cy + cardH / 2 }
  let box = saved
  if (stop === STOP_NEAR && place?.hold) {
    // Held at its Mid width (L2): scaled about the saved slot's centre, exactly as LodAgent draws it.
    const s = lodCardScale({ place, stop, zoom, cardW, cardH }), lift = cardLift(cardH, s)
    box = { left: cx - (cardW / 2) * s, top: cy + lift - (cardH / 2) * s, right: cx + (cardW / 2) * s, bottom: cy + lift + (cardH / 2) * s }
  }
  if (stop !== STOP_NEAR && place) {
    const px = (n: number) => n / zoom
    if (place.rep === 'card') {
      // Mirrors `LodAgent`: at a packed stop the card is centred on the cell the packer gave it (no lift — see §11.3c),
      // and its box is its CLASS box. The inline summary reserve is neighbour-derived (`min(32, room below)` on the
      // SAVED layout), so it is not part of a packed card's size — it belongs to the saved slot, which Near draws.
      const s = lodCardScale({ place, stop, zoom, cardW, cardH })
      box = { left: place.x - (cardW / 2) * s, top: place.y - (cardH / 2) * s, right: place.x + (cardW / 2) * s, bottom: place.y + (cardH / 2) * s }
    } else if (place.rep === 'chip' || place.rep === 'micro') {
      const fallback = place.rep === 'micro' ? HOME_LOD.compress.microChip : HOME_LOD.px.midChip
      const w = px(place.wPx ?? fallback.w), h = px(place.hPx ?? fallback.h)
      box = { left: place.x - w / 2, top: place.y - h / 2, right: place.x + w / 2, bottom: place.y + h / 2 }
    } else if (place.rep === 'mass') {
      const w = px(HOME_LOD.farPolish.mass.w), h = px(HOME_LOD.farPolish.mass.h)
      box = { left: place.x - w / 2, top: place.y - h / 2, right: place.x + w / 2, bottom: place.y + h / 2 }
    } else if (place.rep === 'label') {
      const h = px(24), w = px(place.wPx ?? 160)
      box = place.left ? { left: place.x - w / 2, top: place.y - h / 2, right: place.x + w / 2, bottom: place.y + h / 2 } : { left: place.x - w / 2, top: place.y - h / 2, right: place.x + w / 2, bottom: place.y + h / 2 }
    } else {
      const d = px(place.wPx ?? (place.rep === 'dotbig' ? HOME_LOD.px.farDotBig.d : place.rep === 'sliver' ? HOME_LOD.compress.sliver.d : HOME_LOD.compress.dot.d))
      box = { left: place.x - d / 2, top: place.y - d / 2, right: place.x + d / 2, bottom: place.y + d / 2 }
    }
  }
  if (squeeze && squeeze.scale !== 1) {
    // translate(saved.left, saved.top) scale(k) translate(-saved.left, -saved.top)
    const k = squeeze.scale, ax = saved.left, ay = saved.top
    box = { left: ax + (box.left - ax) * k, top: ay + (box.top - ay) * k, right: ax + (box.right - ax) * k, bottom: ay + (box.bottom - ay) * k }
  }
  return box
}
