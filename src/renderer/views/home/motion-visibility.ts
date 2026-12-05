/**
 * Which map nodes are allowed to animate (`data-motion-visible`).
 *
 * The map's ambient motion — a working card's ring pulse (`working.css`), the lead/working glow's breathe
 * (`lod.css`), the run card's wash (`home-layout.css`) — is paused off-screen by
 * `[data-motion-visible='false'] … { animation-play-state: paused }`. That pause is the only thing standing
 * between a 95-agent fleet and N full-tile repaints per frame for tiles nobody can see, because the animated
 * properties (`fill-opacity`, and an `opacity` under a `drop-shadow`) are PAINT properties: Blink cannot hand
 * them to the compositor, so every animating tile repaints every frame whether or not it is in the viewport.
 *
 * It is split out here, pure and DOM-free, because the version that lived inline in HomeActivityMap read the
 * box off the wrong attributes and silently answered "visible" for every agent card ever drawn — see
 * `motion-visibility.test.ts`, which pins exactly that. A predicate this load-bearing needs to be testable
 * without a browser.
 */

/** A node's box in WORLD units (the same space the camera is expressed in). */
export interface MotionBox { left: number; top: number; right: number; bottom: number }
/** The camera's world rectangle: `view.x/y` plus the viewport scaled by zoom. */
export interface MotionCamera { left: number; top: number; right: number; bottom: number }

/**
 * Motion resumes this far (world units) outside the camera, so a card is already breathing by the time it is
 * scrolled into view rather than visibly starting once it lands. Half a card pitch.
 */
export const MOTION_MARGIN_WORLD = 140

/**
 * A node's world box from its attributes alone — never `getBoundingClientRect`, which would force layout on
 * every node on every zoom tick (149 ms per sweep, which is why this is attribute-only).
 *
 * Two shapes of node carry a box, and they spell it differently:
 *  - `foreignObject` headers and `rect`s carry real SVG `x`/`y`/`width`/`height` — a top-left box;
 *  - agent cards are `<g>` elements, which have NO geometry attributes at all. They carry `data-world-x` /
 *    `data-world-y` (the card's CENTRE) and `data-world-w` / `data-world-h` (its drawn size).
 *
 * Returns `null` when the node reports no box it can be judged on — the caller must treat that as visible.
 */
export function motionBoxOf(attr: (name: string) => string | null): MotionBox | null {
  const num = (name: string): number | null => {
    const raw = attr(name)
    if (raw == null || raw === '') return null
    const n = Number(raw)
    return Number.isFinite(n) ? n : null
  }
  const x = num('x'), y = num('y')
  if (x != null && y != null) {
    const w = num('width') ?? 0, h = num('height') ?? 0
    return { left: x, top: y, right: x + w, bottom: y + h }
  }
  const cx = num('data-world-x'), cy = num('data-world-y')
  if (cx != null && cy != null) {
    // A centre with no size is still a point on the map: judge it as a zero-size box at the centre rather
    // than giving up, so a card whose size attributes are missing is not made permanently visible.
    const w = num('data-world-w') ?? 0, h = num('data-world-h') ?? 0
    return { left: cx - w / 2, top: cy - h / 2, right: cx + w / 2, bottom: cy + h / 2 }
  }
  return null
}

/**
 * Whether a node may animate. Fail-open by design: a node whose box cannot be read at all keeps moving, so a
 * future node shape that this function does not know about degrades to "too much motion", never to a map that
 * silently stops breathing. The counting guard in the test suite is what stops that failing open forever.
 */
export function isMotionVisible(box: MotionBox | null, camera: MotionCamera, documentHidden: boolean, margin = MOTION_MARGIN_WORLD): boolean {
  if (documentHidden) return false
  if (!box) return true
  return box.right > camera.left - margin && box.left < camera.right + margin
    && box.bottom > camera.top - margin && box.top < camera.bottom + margin
}
