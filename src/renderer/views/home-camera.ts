/**
 * The Home map camera, as pure math (GAPS 22, cad-zoom-anchor; §30.9).
 *
 * A camera is { x, y, zoom }: the world point at the viewport's top-left and the screen px per world unit
 * (the SVG's viewBox is `x y width/zoom height/zoom`). Every zoom is *about an anchor*: the world point under
 * that screen point stays under it. Wheel / pinch / ⌘-scroll anchor at the pointer; keyboard and toolbar zoom
 * at the viewport centre; ⇧2 frames the selection. All of it is computed from the camera the next render will
 * use — never from what the DOM currently shows — so folding several wheel events into one frame cannot pair a
 * stale transform with a new scale (the sideways drift the founder saw on 169).
 */
import { NO_INSETS, safeRect, type Insets } from './home/chrome-insets'

export type { Insets }
export interface Camera { x: number; y: number; zoom: number }
export interface Size { width: number; height: number }
export interface Box { left: number; top: number; right: number; bottom: number }

export const ZOOM_MIN = .1
export const ZOOM_MAX = 3
/** 266 B3: the lowest zoom the map frames an arrangement at: the arrange engine's readable floor (`minZoom` .4), above the
 *  far level of detail (< .35), where cards become marks. A map that needs less is framed top-left at this zoom instead. */
export const ARRANGE_READABLE_ZOOM = .4
/** A2 r3 (founder, 5 Dec: "Leaving so much space? rearrange should also keep the same zoom as much as it can"; the PM's
 *  card asks him which): how an Arrange weighs the zoom the person had (`keep`) against filling the window.
 *  - keep: kept whenever the map fits at it, centred; out only as far as the map needs, never in.
 *  - fill: the whole map as large as fits, up to 1, in or out (the zoom is not kept).
 *  - near: kept when the map at that zoom already spans ARRANGE_NEAR of the window on its tighter side; else as `fill`.
 *    The span is measured against the safe window before fill's cap of 1 (Codex r3: a 600 x 400 map at .85 spans 45 %
 *    of a 1272 x 845 window, and was kept because the capped fit, 1, made .85 look like 85 %).
 *  The one switch: `mode`. */
export const arrangeFraming: { mode: 'keep' | 'fill' | 'near' } = { mode: 'near' }
export const ARRANGE_NEAR = .8
/** 266 B3: the camera after a map-wide arrange. The whole map when it reads at ARRANGE_READABLE_ZOOM or more; else its width,
 *  from the top (a tall map on a phone scrolls down, it is not shrunk), never below that floor, never zoomed past 1.
 *  A2 r3: `keep`, the zoom the person had, weighed by `arrangeFraming`; held, it is never zoomed in on, and zoomed out only
 *  as far as the map needs, never below the floor (or below `keep`, when they were already under it). No `keep` (a first
 *  open, no camera yet): the whole map, as before. */
export function frameArranged(box: Box, size: Size, insets?: Insets, keep?: number, mode = arrangeFraming.mode): Camera {
  // The zoom at which the padded map spans the safe window on its tighter side, uncapped: keep / span is its share of it.
  const span = fitBox(box, size, { pad: 24, max: Infinity, min: 0, insets }).zoom
  const held = keep === undefined || mode === 'fill' || (mode === 'near' && keep < span * ARRANGE_NEAR) ? undefined : keep
  const max = held ?? 1, floor = Math.min(ARRANGE_READABLE_ZOOM, max)
  const whole = fitBox(box, size, { pad: 24, max, min: ZOOM_MIN, insets })
  if (whole.zoom >= floor) return whole
  // The width alone decides the zoom (a flat box); 396: that flat box must not be centred down the screen, the map starts at the top.
  const across = fitBox({ ...box, bottom: box.top }, size, { pad: 24, max, min: floor, insets })
  return { ...across, y: box.top - 24 - safeRect(size, insets ?? NO_INSETS).y / across.zoom }
}
export const clampZoom = (zoom: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom))

/** The wheel's zoom factor: `deltaY` in px (deltaMode 0), lines (1 → 16 px) or pages (2 → the viewport height). */
export function wheelZoomFactor(deltaY: number, deltaMode: number, pageHeight: number): number {
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? pageHeight : 1
  return Math.exp(-deltaY * unit * .0015)
}

export const worldAt = (view: Camera, screen: { x: number; y: number }) => ({ x: view.x + screen.x / view.zoom, y: view.y + screen.y / view.zoom })
export const screenAt = (view: Camera, world: { x: number; y: number }) => ({ x: (world.x - view.x) * view.zoom, y: (world.y - view.y) * view.zoom })

/** Zoom to `zoom` about a screen point (px from the viewport's top-left): the world point under it stays under it. */
export function zoomAbout(view: Camera, zoom: number, anchor: { x: number; y: number }): Camera {
  const z = clampZoom(zoom)
  if (z === view.zoom) return view
  const world = worldAt(view, anchor)
  return { zoom: z, x: world.x - anchor.x / z, y: world.y - anchor.y / z }
}

/** Keyboard / toolbar zoom: about the viewport centre. */
export function zoomAtCentre(view: Camera, zoom: number, size: Size): Camera {
  return zoomAbout(view, zoom, { x: size.width / 2, y: size.height / 2 })
}

/**
 * Frame a world box: centred in the SAFE rect, with `pad` px of screen margin, zoom within [min, max].
 *
 * `insets` are the surface edges permanent chrome owns (`chrome-insets.ts`). They shrink where content may come
 * to REST; they never shrink what the camera SHOWS, so the viewBox still covers the whole surface and the map
 * still draws under its own HUD.
 *
 * **`pad` used to be the only thing here that looked like chrome clearance, and it was one uniform number.** It
 * cleared the 38 px resource strip (48 > 38) by coincidence and could not clear the 124 px minimap band
 * (48 < 124), so ⇧2 framed content 76 px INTO the minimap — deliberately, every time. The same literal was
 * hand-inlined twice more in `HomeActivityMap.tsx` in WORLD px, where its clearance was `48·z` and it failed
 * below z = 0.79. ***A uniform pad is not a safe area; a constant right on one edge is the most convincing way
 * to be wrong on the other three.*** `pad` now means only "breathing room inside the safe rect".
 */
export function frameBox(box: Box, size: Size, opts: { pad?: number; min?: number; max?: number; insets?: Insets } = {}): Camera {
  const pad = opts.pad ?? 48, min = opts.min ?? ZOOM_MIN, max = opts.max ?? ZOOM_MAX
  const safe = safeRect(size, opts.insets ?? NO_INSETS)
  const width = Math.max(1, box.right - box.left), height = Math.max(1, box.bottom - box.top)
  const room = (span: number) => Math.max(1, span - 2 * pad)
  const zoom = Math.min(max, Math.max(min, Math.min(room(safe.width) / width, room(safe.height) / height)))
  return centreOn(box, size, zoom, opts.insets ?? NO_INSETS)
}

/** The camera that puts `box`'s centre at the SAFE rect's centre, at `zoom`. The camera is still the surface's top-left. */
export function centreOn(box: Box, size: Size, zoom: number, insets: Insets = NO_INSETS): Camera {
  const safe = safeRect(size, insets)
  return {
    zoom,
    x: (box.left + box.right) / 2 - (safe.x + safe.width / 2) / zoom,
    y: (box.top + box.bottom) / 2 - (safe.y + safe.height / 2) / zoom,
  }
}

/**
 * Fit a world box into the SAFE rect — `resetView`'s shape. 396: on an axis where the padded box is smaller than the
 * safe rect it is CENTRED there (it used to sit at the top-left, so a wide map left its slack on one side and a small map
 * sat in a corner); on an axis it fills or overflows (a tall arranged map on a phone) it starts at the safe rect's
 * top / left, as before.
 *
 * The bug this replaces: `resetView` padded the world by 24 WORLD px and anchored at the SURFACE's top-left, so
 * content was hidden under the strip whenever `24·z < 38`. The zoom is capped at 1.3, so that was **every zoom
 * the app allows** — 71 world px swallowed at the Mid stop.
 */
export function fitBox(box: Box, size: Size, opts: { pad?: number; min?: number; max?: number; insets?: Insets } = {}): Camera {
  const pad = opts.pad ?? 0, min = opts.min ?? ZOOM_MIN, max = opts.max ?? ZOOM_MAX
  const insets = opts.insets ?? NO_INSETS
  const safe = safeRect(size, insets)
  const width = Math.max(1, box.right - box.left + 2 * pad), height = Math.max(1, box.bottom - box.top + 2 * pad)
  const zoom = Math.min(max, Math.max(min, Math.min(safe.width / width, safe.height / height)))
  const axis = (start: number, end: number, span: number, safeStart: number, safeSpan: number) =>
    safeSpan - span * zoom > 1e-6 ? (start + end) / 2 - (safeStart + safeSpan / 2) / zoom : start - pad - safeStart / zoom
  return { zoom, x: axis(box.left, box.right, width, safe.x, safe.width), y: axis(box.top, box.bottom, height, safe.y, safe.height) }
}

/**
 * 283: is `box` entirely outside the SAFE rect at camera `view`? The one condition under which a "go to that agent"
 * gesture (not an explicit navigation like Find or Show on map) may move the camera: if any of it shows, the human can
 * already see where it is, and the map stays put.
 */
export function fullyOffscreen(box: Box, view: Camera, size: Size, insets: Insets = NO_INSETS): boolean {
  const safe = safeRect(size, insets)
  const left = view.x + safe.x / view.zoom, top = view.y + safe.y / view.zoom
  const right = left + safe.width / view.zoom, bottom = top + safe.height / view.zoom
  return box.right <= left || box.left >= right || box.bottom <= top || box.top >= bottom
}

export const unionBox = (boxes: readonly Box[]): Box | null => boxes.length
  ? { left: Math.min(...boxes.map((b) => b.left)), top: Math.min(...boxes.map((b) => b.top)), right: Math.max(...boxes.map((b) => b.right)), bottom: Math.max(...boxes.map((b) => b.bottom)) }
  : null
