/** Off-screen targets (founder, 21 Sep, `related-diagonal.png`: "weird line from Design directly to Lead group!?").
 *
 *  A connection whose other end is not on screen used to be drawn as a straight line running off toward it — a line to
 *  nowhere, crossing every card in between. A line can only be drawn to something that is there. When the target is
 *  outside the viewport we draw no line at all: a marker ON the viewport edge, in the target's direction, carrying its
 *  name, so the reader learns the same thing (there is a connection, it goes that way, to that unit) without a stroke
 *  being painted across unrelated work.
 *
 *  Pure, in world units, so the tests read the rule rather than a screenshot. */
export interface MarkerBox { left: number; top: number; right: number; bottom: number }
export interface MarkerPoint { x: number; y: number }

/** How far inside the viewport edge the marker sits, in screen px, so it is never half-clipped. */
export const EDGE_MARKER_INSET_PX = 18

export type EdgeDirection = 'left' | 'right' | 'up' | 'down'
export interface ViewportEdgeMarker {
  /** Where the marker is drawn, in world units: on the viewport edge nearest the target. */
  at: MarkerPoint
  /** Which way the target lies — the arrow's heading and the word a reader (or a screen reader) gets. */
  direction: EdgeDirection
  /** The arrow's rotation in degrees, 0 = pointing right. */
  angle: number
}

/** A box is off-screen when it does not overlap the viewport at all. Touching counts as on-screen. */
export function isOffScreen(box: MarkerBox, viewport: MarkerBox): boolean {
  return box.right <= viewport.left || box.left >= viewport.right || box.bottom <= viewport.top || box.top >= viewport.bottom
}

const centre = (b: MarkerBox): MarkerPoint => ({ x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 })

/**
 * The marker for an off-screen target: the point where the line from the viewport's centre toward the target crosses
 * the viewport's (inset) edge, plus the direction. Returns undefined when the target is on screen — there is a real
 * card to draw to, and the router draws to it.
 */
export function viewportEdgeMarker(target: MarkerBox, viewport: MarkerBox, zoom: number): ViewportEdgeMarker | undefined {
  if (!isOffScreen(target, viewport)) return undefined
  const inset = EDGE_MARKER_INSET_PX / Math.max(zoom, 1e-3)
  const halfW = Math.max(0, (viewport.right - viewport.left) / 2 - inset)
  const halfH = Math.max(0, (viewport.bottom - viewport.top) / 2 - inset)
  const o = centre(viewport), t = centre(target)
  const dx = t.x - o.x, dy = t.y - o.y
  if (!dx && !dy) return undefined
  // The scale at which the ray first meets the inset rectangle: the smaller of the two axis crossings.
  const sx = dx ? halfW / Math.abs(dx) : Infinity
  const sy = dy ? halfH / Math.abs(dy) : Infinity
  const s = Math.min(sx, sy)
  const at = { x: o.x + dx * s, y: o.y + dy * s }
  const direction: EdgeDirection = sx <= sy ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up')
  return { at, direction, angle: Math.round((Math.atan2(dy, dx) * 180) / Math.PI * 100) / 100 }
}

export const DIRECTION_WORD: Record<EdgeDirection, string> = { left: 'to the left', right: 'to the right', up: 'above', down: 'below' }
