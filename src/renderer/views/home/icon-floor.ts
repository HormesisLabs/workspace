/**
 * The icon floor (152 §11a, review R1), in the rep's OWN units since K12 ("everything scales down"): an icon slot is at
 * least ICON_FLOOR_PX where the rep is drawn at its design size (a card at zoom 1, a chip/label/dot at the Mid pack
 * zoom), and from there it scales with the camera like everything else. One rule for the SVG reps and the HTML card row
 * (`--tile-screen: 1` in home-layout.css), so both agree.
 *
 * `factor` is px per local unit at that design size, never the camera zoom: 1 for every caller on the map (1c for the
 * card row, 1d for the small reps). A camera factor here made the glyph a 10 px screen disc inside a chip that shrinks
 * with the camera: 22.5 units in a 20-unit chip at z .2.
 */
export const ICON_FLOOR_PX = 10

/** A slot's size in local units: its design size, or larger so it reads ICON_FLOOR_PX on screen. */
export function screenPx(size: number, factor: number): number {
  return Math.max(size, ICON_FLOOR_PX / Math.max(factor, 1e-3))
}

/** How far each state glyph reaches from its centre, as a multiple of its r (StateGlyph's shapes). */
export const GLYPH_EXTENT: Record<string, number> = { working: 1, 'needs-you': 1, waiting: 0.8, review: 1, accepted: 1, failed: 1, pending: 0.8, idle: 0.75 }
export const glyphExtent = (work: string): number => GLYPH_EXTENT[work] ?? 0.8

/** A state glyph's r so its drawn diameter holds the floor. */
export function glyphR(work: string, r: number, factor: number): number {
  return Math.max(r, ICON_FLOOR_PX / (2 * glyphExtent(work) * Math.max(factor, 1e-3)))
}

/** The inline state glyph (an 18-unit viewBox drawing r = 7): the CSS px its box needs for the drawn shape to hold the floor. */
export function inlineGlyphBoxPx(work: string): number {
  return Math.ceil((ICON_FLOOR_PX * 18) / (14 * glyphExtent(work)) * 10) / 10
}

/**
 * 281 (286 AUDIT #4): the status row's glyph is ONE box for every state, so the status word always starts at the same x.
 * Until 281 each state sized its own box to hold the floor (`inlineGlyphBoxPx`: 12.9 working · 16.1 starting · 17.2 idle),
 * and the word after it started at three x positions. Now the box is fixed and each shape is scaled to it instead
 * (`statusGlyphViewBox`): the viewBox is cut to the shape's own extent, so every state's ink is 14 × 14/18 = 10.9 px ≥ the floor.
 */
/* 332 (founder, 5 Oct: "icons are inconsistent in size"): the box is the ONE card row icon box, 12 (index.css `--card-icon`,
 * the 281 mock's glyph), the same as every counter's icon. To keep the §11a ink floor in the smaller box the viewBox is cut to
 * 7.7 × the extent (the shape's r 7 plus its stroke) instead of 9: ink 12 × 14/15.4 = 10.9 px, exactly what the 14 box drew. */
export const STATUS_GLYPH_BOX_PX = 12
export const STATUS_GLYPH_HALF_VIEW = 7.7
export function statusGlyphViewBox(work: string): string {
  const h = STATUS_GLYPH_HALF_VIEW * glyphExtent(work)
  return `${-h} ${-h} ${2 * h} ${2 * h}`
}

/** How much of its box an icon's drawing fills (the crown's shapes span .745 of the 24-unit viewBox), so the
 *  floor holds for what is drawn, not the empty box around it. */
export const ICON_INK: Record<string, number> = { lead: 0.745, surfaces: 16 / 24 }
/** An SVG icon's box size in local units so its drawn shape holds the floor. */
export function iconPx(id: string, size: number, factor: number): number {
  return Math.max(size, ICON_FLOOR_PX / ((ICON_INK[id] ?? 1) * Math.max(factor, 1e-3)))
}

/**
 * 273 (founder, 1 Oct 19:05: "circuits aren't getting rescaled properly"): an arrowhead keeps its proportion to the line
 * it ends at every zoom. Every connector line holds its screen weight (non-scaling stroke), so a head does too: 5 × the
 * painted line (links) or 6 px (traffic). It was a world size on a screen-weight line (K12 1d), so at 40 % a spawn head
 * painted 2 px on a 1-px line and at 140 % 14 px on a 2-px one.
 *
 * Measured in Chrome (fix-B/tools/marker-nss-probe.mjs): a `markerUnits="strokeWidth"` marker paints markerWidth × the
 * painted stroke, on a scaling or a `non-scaling-stroke` line alike, so its size is the design multiple at every zoom.
 * A `markerUnits="userSpaceOnUse"` marker is scaled by the camera, so it is given design ÷ zoom.
 */
export function arrowMarkerSize(design: number, zoom: number, units: 'strokeWidth' | 'userSpaceOnUse' = 'strokeWidth'): number {
  return units === 'userSpaceOnUse' ? design / Math.max(1e-3, zoom) : design
}
