/**
 * P-V1: the eased camera move. Pure math plus a small rAF driver, so the map (and a test with a fake clock) can run it.
 *
 * The in-between cameras are not a lerp of { x, y, zoom }. Lerping the top-left while the zoom changes makes the
 * subject swing across the screen and overshoot (the top-left is a function of the zoom). Instead the zoom moves
 * geometrically (equal ratios per equal time: a 0.3 → 1.0 dive feels the same speed all the way in) and the world
 * point at the screen centre moves with `1/zoom`, which is exactly a zoom about one fixed screen point when such a
 * point exists — the move reads as "the camera leans into that spot", never as a pan plus a separate zoom.
 */
import type { FrameEasing } from '../../../shared/map-frame'
import type { Camera, Size } from '../home-camera'

/** CSS's own cubic-bezier curves, so the camera eases like the rest of the UI. */
const CURVES: Record<FrameEasing, [number, number, number, number]> = {
  'ease-in-out': [0.42, 0, 0.58, 1],
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  linear: [0, 0, 1, 1],
}

/** cubic-bezier(x1, y1, x2, y2) at progress `t` (0..1), solved for x by Newton then bisection. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number, t: number): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  const bx = (s: number) => 3 * x1 * s * (1 - s) ** 2 + 3 * x2 * s * s * (1 - s) + s ** 3
  const by = (s: number) => 3 * y1 * s * (1 - s) ** 2 + 3 * y2 * s * s * (1 - s) + s ** 3
  const dx = (s: number) => 3 * x1 * (1 - s) ** 2 + 6 * (x2 - x1) * s * (1 - s) + 3 * (1 - x2) * s * s
  let s = t
  for (let i = 0; i < 8; i++) { const e = bx(s) - t; if (Math.abs(e) < 1e-6) return by(s); const d = dx(s); if (Math.abs(d) < 1e-6) break; s -= e / d }
  let lo = 0, hi = 1; s = t
  for (let i = 0; i < 40; i++) { const x = bx(s); if (Math.abs(x - t) < 1e-6) break; if (x < t) lo = s; else hi = s; s = (lo + hi) / 2 }
  return by(s)
}

export const ease = (easing: FrameEasing, t: number): number => cubicBezier(...CURVES[easing], t)

const centreOf = (c: Camera, size: Size) => ({ x: c.x + size.width / 2 / c.zoom, y: c.y + size.height / 2 / c.zoom })

/** The camera at eased progress `e` (0..1) from `from` to `to`. e = 0 and e = 1 return the endpoints exactly. */
export function cameraAt(from: Camera, to: Camera, size: Size, e: number): Camera {
  if (e <= 0) return from
  if (e >= 1) return to
  const zoom = from.zoom * (to.zoom / from.zoom) ** e
  // How far along the centre is: by 1/zoom when the zoom changes (a zoom about a fixed point), else by time.
  const inv0 = 1 / from.zoom, inv1 = 1 / to.zoom
  const k = Math.abs(inv1 - inv0) > 1e-9 * inv0 ? (1 / zoom - inv0) / (inv1 - inv0) : e
  const a = centreOf(from, size), b = centreOf(to, size)
  const cx = a.x + (b.x - a.x) * k, cy = a.y + (b.y - a.y) * k
  return { zoom, x: cx - size.width / 2 / zoom, y: cy - size.height / 2 / zoom }
}

export interface Tween { cancel(): void; readonly done: boolean }

/**
 * Run a move: `onFrame` gets every in-between camera, `onDone` the final one (exactly `to`), once.
 * `durationMs` 0 or `reducedMotion` jumps straight to `to` — synchronously, so a reduced-motion viewer never sees a
 * frame of motion. `cancel()` stops it where it is and `onDone` never fires (the user took the camera).
 */
export function runTween(opts: {
  from: Camera; to: Camera; size: Size; durationMs: number; easing: FrameEasing; reducedMotion: boolean
  onFrame: (c: Camera) => void; onDone: (c: Camera) => void
  raf?: (cb: (t: number) => void) => number; caf?: (id: number) => void; now?: () => number
}): Tween {
  const raf = opts.raf ?? ((cb) => requestAnimationFrame(cb)), caf = opts.caf ?? ((id) => cancelAnimationFrame(id))
  const now = opts.now ?? (() => performance.now())
  let done = false, handle = 0
  const finish = () => { done = true; opts.onDone(opts.to) }
  if (opts.reducedMotion || opts.durationMs <= 0) { finish(); return { cancel() {}, get done() { return true } } }
  const start = now()
  const step = () => {
    if (done) return
    const t = Math.min(1, (now() - start) / opts.durationMs)
    if (t >= 1) { finish(); return }
    opts.onFrame(cameraAt(opts.from, opts.to, opts.size, ease(opts.easing, t)))
    handle = raf(step)
  }
  handle = raf(step)
  return { cancel() { if (!done) { done = true; caf(handle) } }, get done() { return done } }
}
