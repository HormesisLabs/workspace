import type { WorkState } from '../home-overview-model'

/**
 * The minimap (cockpit addendum 2 §4): the whole fleet as dots in a fixed box, the containers as outlines, the
 * viewport as a rectangle; click = pan there; a pulse where an event lands. Pure geometry: world ↔ minimap.
 */
export interface Rect { left: number; top: number; right: number; bottom: number }
export interface MiniFit { scale: number; dx: number; dy: number }
export const MINI_W = 168
export const MINI_H = 112
const PAD = 6

/** The world box the minimap shows: every container and unit, padded; a fixed fallback for an empty map. */
export function worldBounds(rects: readonly Rect[], points: readonly { x: number; y: number }[]): Rect {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const r of rects) { left = Math.min(left, r.left); top = Math.min(top, r.top); right = Math.max(right, r.right); bottom = Math.max(bottom, r.bottom) }
  for (const p of points) { left = Math.min(left, p.x - 40); top = Math.min(top, p.y - 30); right = Math.max(right, p.x + 40); bottom = Math.max(bottom, p.y + 30) }
  if (!Number.isFinite(left)) return { left: 0, top: 0, right: 1000, bottom: 600 }
  return { left, top, right, bottom }
}
/** Fit the world box into the minimap, centred, aspect kept. */
export function miniFit(bounds: Rect, w = MINI_W, h = MINI_H): MiniFit {
  const bw = Math.max(1, bounds.right - bounds.left), bh = Math.max(1, bounds.bottom - bounds.top)
  const scale = Math.min((w - 2 * PAD) / bw, (h - 2 * PAD) / bh)
  return { scale, dx: (w - bw * scale) / 2 - bounds.left * scale, dy: (h - bh * scale) / 2 - bounds.top * scale }
}
export const toMini = (f: MiniFit, p: { x: number; y: number }) => ({ x: p.x * f.scale + f.dx, y: p.y * f.scale + f.dy })
export const toWorld = (f: MiniFit, p: { x: number; y: number }) => ({ x: (p.x - f.dx) / f.scale, y: (p.y - f.dy) / f.scale })
/** The camera's viewport (world) as a minimap rectangle, clamped to the box. */
export function viewportRect(f: MiniFit, view: { x: number; y: number; zoom: number }, size: { width: number; height: number }, w = MINI_W, h = MINI_H): { x: number; y: number; width: number; height: number } {
  const a = toMini(f, { x: view.x, y: view.y }), b = toMini(f, { x: view.x + size.width / view.zoom, y: view.y + size.height / view.zoom })
  const x = Math.max(0, Math.min(w, a.x)), y = Math.max(0, Math.min(h, a.y))
  return { x, y, width: Math.max(2, Math.min(w, b.x) - x), height: Math.max(2, Math.min(h, b.y) - y) }
}
/** A click on the minimap → the camera centred on that world point, same zoom. */
export function cameraAt(f: MiniFit, at: { x: number; y: number }, view: { zoom: number }, size: { width: number; height: number }): { x: number; y: number; zoom: number } {
  const p = toWorld(f, at)
  return { x: p.x - size.width / view.zoom / 2, y: p.y - size.height / view.zoom / 2, zoom: view.zoom }
}
/** Dot tone by work state: live (working), amber (waiting / needs you), red (failed), dim otherwise. */
export const dotTone = (work: WorkState): 'live' | 'amber' | 'red' | 'dim' => work === 'working' ? 'live' : work === 'needs-you' || work === 'waiting' ? 'amber' : work === 'failed' ? 'red' : 'dim'
