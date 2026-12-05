/**
 * The map's CHROME INSETS — the surface edges that permanent overlays own (182, founder's z-order defect).
 *
 * The Home map draws its HUD *inside* its own surface: overlays at `z-index: 5` over a `z-index: auto` svg.
 * Nothing in the camera ever knew they were there, so every framing operation fitted content into the FULL
 * surface and the outermost content came to rest underneath them — silently, and in the minimap's case
 * unclickably too. `resetView` did it at every zoom the app allows (`24·z < 38` with the zoom capped at 1.3).
 *
 * A safe rect is the surface minus those edges. **Framing uses it; the CAMERA DOES NOT.** The viewBox still
 * covers the whole surface, so the map still draws under its own HUD and a pan can still put content there —
 * that is the user's own doing and one drag undoes it. What this stops is content coming to REST under chrome
 * without anyone asking for it.
 *
 * TWO CALLS ARE BAKED IN HERE AND BOTH ARE DELIBERATE. Lena ratified them on 22 Sep; do not "simplify" either.
 *
 *  1. A CORNER WIDGET RESERVES THE EDGE THAT COSTS THE LEAST, AND FOR THE MINIMAP THAT IS THE RIGHT, NOT THE
 *     BOTTOM. A rectangular safe area can only reserve whole BANDS, so the 168×112 minimap in the bottom-right
 *     reserves either a full-width 124 px band or a full-height 180 px column. On a 1488×756 surface that is
 *     78.6 % vs 95.0 % of the map's HEIGHT left to frame into. Same widget, same corner; only the aspect ratio
 *     decides, and nothing about the widget hints at it. `edgeCost` is where that choice lives.
 *
 *  2. A TRANSIENT OVERLAY IS NEVER RESERVED. The event feed lives ≤ 30 s (`FEED_TTL_MS`) and is
 *     `pointer-events: none` on its own box. Reserving it would cost 13.4 points of area AND would make the
 *     camera rearrange itself as events arrive and expire. ***A fit that moves under you is a worse defect than
 *     the occlusion it prevents*** — the founder's no-reflow-mid-gesture rule, applied to the camera. Callers
 *     pass only PERMANENT chrome.
 */
export interface Insets { top: number; right: number; bottom: number; left: number }
export interface Size { width: number; height: number }
export interface Rect { left: number; top: number; right: number; bottom: number }

export const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 }

/** The gap between a chrome widget and the surface edge it hugs. One source of truth: the CSS reads it back as a custom property, so the two cannot drift. */
export const CHROME_GAP_PX = 12

type Edge = 'top' | 'right' | 'bottom' | 'left'
const EDGES: readonly Edge[] = ['top', 'right', 'bottom', 'left']

/** How deep into the surface a rect reaches from one edge — the band that edge would have to reserve for it. */
export function edgeDepth(surface: Size, rect: Rect, edge: Edge): number {
  const depth = edge === 'top' ? rect.bottom
    : edge === 'bottom' ? surface.height - rect.top
    : edge === 'left' ? rect.right
    : surface.width - rect.left
  return Math.max(0, depth)
}

/**
 * The AREA a band on `edge` would cost. This, not the depth, is what picks a corner widget's edge: a 124 px
 * band across 1488 px costs more than a 180 px column down 756 px, which is why the minimap goes on the right.
 */
export function edgeCost(surface: Size, rect: Rect, edge: Edge): number {
  const depth = edgeDepth(surface, rect, edge)
  return depth * (edge === 'top' || edge === 'bottom' ? surface.width : surface.height)
}

/** The edge one rect reserves: the cheapest by area, ties broken by the fixed EDGES order so the result is stable. */
export function reservedEdge(surface: Size, rect: Rect): Edge {
  let best: Edge = EDGES[0], bestCost = Infinity
  for (const edge of EDGES) {
    const cost = edgeCost(surface, rect, edge)
    if (cost < bestCost) { best = edge; bestCost = cost }
  }
  return best
}

/** The insets a set of PERMANENT chrome rects imposes on a surface. Deepest wins per edge; an empty list is NO_INSETS. */
export function chromeInsets(surface: Size, rects: readonly Rect[]): Insets {
  if (surface.width <= 0 || surface.height <= 0) return NO_INSETS
  const out: Insets = { ...NO_INSETS }
  for (const rect of rects) {
    if (rect.right <= rect.left || rect.bottom <= rect.top) continue
    const edge = reservedEdge(surface, rect)
    out[edge] = Math.max(out[edge], edgeDepth(surface, rect, edge))
  }
  return clampInsets(surface, out)
}

/**
 * Chrome may never eat the whole surface. If the bands would leave less than `MIN_SAFE` on an axis the insets on
 * that axis are dropped to zero: framing into a sliver is worse than framing under a HUD, and a safe rect that
 * can go to zero would make `frameBox` divide by it.
 */
export const MIN_SAFE_PX = 80
export function clampInsets(surface: Size, insets: Insets): Insets {
  const out = { ...insets }
  if (surface.width - out.left - out.right < MIN_SAFE_PX) { out.left = 0; out.right = 0 }
  if (surface.height - out.top - out.bottom < MIN_SAFE_PX) { out.top = 0; out.bottom = 0 }
  return out
}

/** The safe rect in SCREEN px, relative to the surface's own top-left. */
export function safeRect(surface: Size, insets: Insets): { x: number; y: number; width: number; height: number } {
  const safe = clampInsets(surface, insets)
  return { x: safe.left, y: safe.top, width: surface.width - safe.left - safe.right, height: surface.height - safe.top - safe.bottom }
}

/** The minimap's rect in surface px, from its own constants and the one gap. `null` when it is not drawn. */
export function minimapRect(surface: Size, mini: Size | null, gap = CHROME_GAP_PX): Rect | null {
  if (!mini || mini.width <= 0 || mini.height <= 0) return null
  return { left: surface.width - gap - mini.width, top: surface.height - gap - mini.height, right: surface.width - gap, bottom: surface.height - gap }
}

/** 396: the map tool palette is permanent chrome too: bottom-centre, 14 px above the surface's bottom edge, 48 px high
 *  (map-tools.css: 34 px tools + 6 px padding + the hairline). Its width only has to be wider than it is tall for the
 *  bottom to be its cheapest edge; 350 is what it draws (fit-safe-area.396.test measures the drawn palette against this). */
export const PALETTE_BOTTOM_PX = 14
export const PALETTE_SIZE: Size = { width: 350, height: 48 }
/** The palette's rect in surface px. It reserves the bottom band (`reservedEdge`): a centred widget has no cheaper edge. */
export function paletteRect(surface: Size, palette: Size | null = PALETTE_SIZE, bottom = PALETTE_BOTTOM_PX): Rect | null {
  if (!palette || palette.width <= 0 || palette.height <= 0) return null
  return { left: (surface.width - palette.width) / 2, right: (surface.width + palette.width) / 2, top: surface.height - bottom - palette.height, bottom: surface.height - bottom }
}

/**
 * How many painted member boxes lie under a chrome rect — the answer to *"and nothing says so"*. Members are in
 * WORLD coordinates; the chrome rect is in surface px, so it is converted through the same camera the viewBox uses.
 */
export function membersUnder(chrome: Rect, camera: { x: number; y: number; zoom: number }, members: readonly Rect[]): number {
  if (camera.zoom <= 0) return 0
  const world: Rect = {
    left: camera.x + chrome.left / camera.zoom, top: camera.y + chrome.top / camera.zoom,
    right: camera.x + chrome.right / camera.zoom, bottom: camera.y + chrome.bottom / camera.zoom,
  }
  let n = 0
  for (const m of members) if (m.left < world.right && m.right > world.left && m.top < world.bottom && m.bottom > world.top) n++
  return n
}

/** Geometric inset in the rect's own units. Unlike the HUD policy, never discard a small owner's reservation. */
export function insetRect(rect: Rect, insets: Insets): Rect {
  const left = Math.min(rect.right, rect.left + Math.max(0, insets.left))
  const top = Math.min(rect.bottom, rect.top + Math.max(0, insets.top))
  return { left, top, right: Math.max(left, rect.right - Math.max(0, insets.right)), bottom: Math.max(top, rect.bottom - Math.max(0, insets.bottom)) }
}
