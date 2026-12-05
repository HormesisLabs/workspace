import type { Camera } from '../home-camera'

/**
 * 419: where the human has LOOKED on the map — the camera's own back/forward, so the mouse's side buttons (and ⌘⌥← / ⌘⌥→,
 * ⌘[ / ⌘]) walk the map instead of leaving Home for a terminal. Pure; HomeActivityMap holds one per mount.
 *
 * One entry per deliberate view: a Fit, a go-to, a frame, a zoom key, an agent's frame, a wheel or drag once it has
 * settled. Session-only, never persisted (the saved camera stays the one "where I left it" record, as the tab visit
 * stack does for tabs). Back/forward move the cursor; a new view after a back drops the forward branch (browser rule).
 * Selection is never an entry: back means "where I was looking", and selection already has Esc.
 */
export interface MapHistory { readonly entries: readonly Camera[]; readonly index: number }

export const MAX_MAP_VIEWS = 50

export const startMapHistory = (camera: Camera): MapHistory => ({ entries: [camera], index: 0 })

export const currentMapView = (h: MapHistory): Camera => h.entries[h.index]

/** Two cameras show the same view: under half a world unit apart and the same zoom to 0.1 %. */
export const sameView = (a: Camera, b: Camera): boolean =>
  Math.abs(a.x - b.x) < .5 && Math.abs(a.y - b.y) < .5 && Math.abs(a.zoom / b.zoom - 1) < 1e-3

/** A new view. Unchanged view → the same history; otherwise the forward branch is dropped and the oldest views fall off at the cap. */
export function pushMapView(h: MapHistory, camera: Camera): MapHistory {
  if (sameView(currentMapView(h), camera)) return h
  const entries = [...h.entries.slice(0, h.index + 1), camera].slice(-MAX_MAP_VIEWS)
  return { entries, index: entries.length - 1 }
}

/** One step back / forward; at either end the same history is returned (nothing happens: never a jump elsewhere). */
export const mapBack = (h: MapHistory): MapHistory => (h.index > 0 ? { ...h, index: h.index - 1 } : h)
export const mapForward = (h: MapHistory): MapHistory => (h.index < h.entries.length - 1 ? { ...h, index: h.index + 1 } : h)

/** Quiet time after the last camera write before a continuous gesture (wheel, pinch, drag-pan) counts as one view. */
export const MAP_VIEW_SETTLE_MS = 400
/** The back/forward camera move: short, eased; 0 under reduced motion (runTween jumps). */
export const MAP_STEP_MS = 250

/**
 * The map that is mounted registers how to step it; App's back/forward routing asks. One map at a time (Home is one view).
 * `step` returns true when the press belonged to the map — even at the start of its history, where nothing moves.
 */
type Stepper = (dir: 'back' | 'forward') => void
let stepper: Stepper | undefined
export function registerMapStepper(fn: Stepper): () => void {
  stepper = fn
  return () => { if (stepper === fn) stepper = undefined }
}
export function stepMap(dir: 'back' | 'forward'): boolean {
  if (!stepper) return false
  stepper(dir)
  return true
}
