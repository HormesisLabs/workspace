/**
 * 343 (founder, 5 Oct: a tall board.png in a large judge card was squeezed to the card's height, unreadable, with no way to
 * zoom, pan or open it): the zoom contract of every picture a judge card shows. Pure: no React, no DOM.
 *
 * A picture opens at a READABLE fit: a tall one fits the view's WIDTH and scrolls vertically, any other fits WHOLE. Fits never
 * enlarge past 100 %. Zooming leaves the fit for a free scale, anchored at the pointer (or the view's centre), and Esc, the
 * level button or ⌘0 return to the fit.
 */

export interface Size { w: number; h: number }
export type FitMode = 'width' | 'whole'
/** `fit` set: the scale follows the view (resizes keep the fit); 'auto' is the readable default (defaultFit), decided per
 *  picture, so two pictures zoomed together each open readable. `fit` null: a free scale the human chose. */
export interface ZoomState { fit: FitMode | 'auto' | null; scale: number }

export const MIN_SCALE = 0.05
export const MAX_SCALE = 8
/** A picture is TALL when fitting it whole would draw it at less than this share of its fit-to-width scale. */
export const TALL_RATIO = 0.5
/** ⌘+ / ⌘− and the toolbar step through these. */
export const ZOOM_STOPS = [0.05, 0.1, 0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8]
/** Arrow keys pan by this many px (Shift: most of a view). */
export const PAN_STEP = 80

export const AUTO: ZoomState = { fit: 'auto', scale: 1 }

const ok = (s: Size | null | undefined): s is Size => !!s && s.w > 0 && s.h > 0
export const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s))

/** The scale a fit draws the picture at; never above 100 % (a small picture stays sharp). */
export function fitScale(mode: FitMode, natural: Size | null, view: Size | null): number {
  if (!ok(natural) || !ok(view)) return 1
  const byWidth = Math.min(1, view.w / natural.w)
  return mode === 'width' ? byWidth : Math.min(byWidth, view.h / natural.h)
}

/** The scale CSS object-fit:contain draws a picture at in a view: whole, enlarging a small one. A view that FILLS at its fit
 *  (the slider, whose box is the media area since 271) reads its level from this. */
export function fillScale(natural: Size | null, view: Size | null): number {
  if (!ok(natural) || !ok(view)) return 1
  return Math.min(view.w / natural.w, view.h / natural.h)
}

/** 343-r2 (Codex verifier F1): a view that fills at its fit (the slider, whose box is the media area since 271) fills only at a
 *  WHOLE fit. A tall pair resolves to the readable width fit and is sized like any picture, so it scrolls instead of shrinking. */
export function fillsAtFit(state: ZoomState, natural: Size | null, view: Size | null): boolean {
  return state.fit !== null && resolvedFit(state, natural, view) === 'whole'
}

/** The readable default: fit to WIDTH for a tall picture (whole would leave it a strip), fit WHOLE otherwise. */
export function defaultFit(natural: Size | null, view: Size | null): FitMode {
  if (!ok(natural) || !ok(view)) return 'whole'
  return fitScale('whole', natural, view) < fitScale('width', natural, view) * TALL_RATIO ? 'width' : 'whole'
}

/** The fit a state resolves to for one picture; null for a free scale. */
export function resolvedFit(state: ZoomState, natural: Size | null, view: Size | null): FitMode | null {
  return state.fit === 'auto' ? defaultFit(natural, view) : state.fit
}

export function effectiveScale(state: ZoomState, natural: Size | null, view: Size | null): number {
  const fit = resolvedFit(state, natural, view)
  return fit ? fitScale(fit, natural, view) : state.scale
}

/** The picture's drawn size at a state; null until both sizes are known. */
export function contentSize(state: ZoomState, natural: Size | null, view: Size | null): Size | null {
  if (!ok(natural)) return null
  const s = effectiveScale(state, natural, view)
  return { w: Math.round(natural.w * s), h: Math.round(natural.h * s) }
}

/** The next stop up (dir 1) or down (-1) from `scale`. */
export function stepScale(scale: number, dir: 1 | -1): number {
  const eps = 1e-3
  if (dir > 0) return ZOOM_STOPS.find(s => s > scale + eps) ?? MAX_SCALE
  return [...ZOOM_STOPS].reverse().find(s => s < scale - eps) ?? MIN_SCALE
}

/** A wheel/pinch delta as a scale factor. A trackpad pinch arrives as a wheel event with ctrlKey and small deltas. */
export function wheelFactor(deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY
  return Math.exp(-Math.max(-200, Math.min(200, px)) * 0.01)
}

/** A wheel event zooms only with a modifier (a pinch carries ctrlKey); a plain wheel or two-finger scroll pans. */
export function wheelZooms(ev: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): boolean {
  return !!(ev.ctrlKey || ev.metaKey || ev.altKey)
}

export function zoomLabel(scale: number): string {
  return `${Math.round(scale * 100)} %`
}

/** True when the picture sits away from its fit (the level button and Esc have something to undo). */
export function isZoomed(state: ZoomState): boolean {
  return state.fit === null
}

/** Double-click: 100 % ⇄ the readable fit. */
export function toggleActual(state: ZoomState): ZoomState {
  return state.fit === null && Math.abs(state.scale - 1) < 1e-3 ? AUTO : { fit: null, scale: 1 }
}

/** A zoom step or factor from the scale on screen: leaves the fit for a free, clamped scale. */
export function zoomTo(scale: number): ZoomState {
  return { fit: null, scale: clampScale(scale) }
}

export interface Scroll { left: number; top: number }
/**
 * Where to scroll after a scale change so the picture point under `anchor` (px in the view) stays under it. A picture
 * smaller than the view is centred (CSS), so its offset is part of the mapping. Clamped to the scrollable range.
 */
export function anchoredScroll(scroll: Scroll, view: Size, before: Size, after: Size, anchor: { x: number; y: number }): Scroll {
  const off = (v: number, c: number) => Math.max(0, (v - c) / 2)
  const axis = (s: number, v: number, cb: number, ca: number, a: number) => {
    const f = cb > 0 ? (s + a - off(v, cb)) / cb : 0.5
    const next = f * ca + off(v, ca) - a
    return Math.round(Math.max(0, Math.min(Math.max(0, ca - v), next)))
  }
  return { left: axis(scroll.left, view.w, before.w, after.w, anchor.x), top: axis(scroll.top, view.h, before.h, after.h, anchor.y) }
}

export type ZoomKey =
  | { kind: 'in' } | { kind: 'out' } | { kind: 'reset' }
  | { kind: 'pan'; dx: number; dy: number }
  | { kind: 'preview' }
  | { kind: 'none' }

/**
 * The picture keys, read before the card's: ⌘/Ctrl + / − zoom, ⌘/Ctrl 0 returns to the fit, P opens the picture in Preview,
 * arrows pan (Shift: a view at a time). Whether an arrow is taken is the viewer's call (only when the picture can move on
 * that axis; otherwise ← / → still step the deck).
 */
export function zoomKey(ev: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean }, view: Size | null = null): ZoomKey {
  const cmd = !!(ev.metaKey || ev.ctrlKey)
  if (cmd && !ev.altKey) {
    if (ev.key === '=' || ev.key === '+') return { kind: 'in' }
    if (ev.key === '-' || ev.key === '_') return { kind: 'out' }
    if (ev.key === '0') return { kind: 'reset' }
    return { kind: 'none' }
  }
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return { kind: 'none' }
  if (ev.key === 'p' || ev.key === 'P') return { kind: 'preview' }
  const step = ev.shiftKey && view ? Math.max(PAN_STEP, Math.round(Math.min(view.w, view.h) * 0.8)) : PAN_STEP
  switch (ev.key) {
    case 'ArrowLeft': return { kind: 'pan', dx: -step, dy: 0 }
    case 'ArrowRight': return { kind: 'pan', dx: step, dy: 0 }
    case 'ArrowUp': return { kind: 'pan', dx: 0, dy: -step }
    case 'ArrowDown': return { kind: 'pan', dx: 0, dy: step }
    default: return { kind: 'none' }
  }
}

/** Esc order (343): a zoomed picture returns to its fit first, then the enlarged view closes, and only then the card. */
export function escStep(s: { enlarged: boolean; zoomed: boolean }): 'reset-zoom' | 'close-enlarged' | 'close-card' {
  if (s.zoomed) return 'reset-zoom'
  if (s.enlarged) return 'close-enlarged'
  return 'close-card'
}
