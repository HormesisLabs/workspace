import { WIRE_QUIET_MS } from '../../../shared/wire-quiet'
import type { HomeMapLink } from '../home-map-model'

/**
 * 580 (founder, 5 Nov: "too many connections showing ... we need to decay them"): what stays on the map at rest. Only drawing
 * changes: the links, their records and every count stay in the model. Age and state decide, never a number of wires.
 *
 * Measured on his ledger (tmp/next191/580-wire-decay/DELIVERY.md): 139 of the 143 wires at rest were creator lines, so the
 * rule has to cover them; message wires alone were 4.
 */

/** One switch for creator → created lines: true, they follow the quiet rule; false, they stay for good (GAPS 10, 17 Sep). */
export const CREATOR_LINES_DECAY = true

type Rect = { left: number; top: number; right: number; bottom: number }

/** The newest message on a pair, either direction; 0 with none in the map's data. */
export const lastTrafficAt = (l: HomeMapLink): number =>
  (l.connections ?? (l.connection ? [l.connection] : [])).reduce((at, c) => Math.max(at, c.lastAt), 0)

/** Does this wire stay at rest? (A selected or hovered card shows its own wires whatever this says.) */
export function wireStays(l: HomeMapLink, now: number, creatorLinesDecay = CREATOR_LINES_DECAY): boolean {
  // Run structure is state: it lasts as long as its run does.
  if (l.planned?.some(p => p.kind !== 'spawned')) return true
  // `waited`: main's rule for who still waits on whom (shared/handoff-wait.ts), not `unresolved`: the ledger holds thousands of
  // month-old opens that nobody waits on (PM ruling, 5 Nov).
  if (l.waiting || l.waited) return true
  if (now - lastTrafficAt(l) <= WIRE_QUIET_MS) return true
  return !!l.planned?.length && !creatorLinesDecay
}

/** Could this wire show in `view`? Judged on the box around its two cards, so a line crossing the view with both ends off it counts. */
export function wireInView(a: Rect, b: Rect, view: Rect | undefined): boolean {
  if (!view) return true
  return Math.min(a.left, b.left) < view.right && Math.max(a.right, b.right) > view.left && Math.min(a.top, b.top) < view.bottom && Math.max(a.bottom, b.bottom) > view.top
}

/** The area wires are routed for: the view plus one view on every side. It holds still until the camera leaves it, because all
 *  wires share lanes: a set that followed the camera would re-route and shift the wires on screen at every step of a pan. */
export function nextRouteView(current: Rect | undefined, viewport: Rect): Rect | undefined {
  const width = viewport.right - viewport.left, height = viewport.bottom - viewport.top
  if (!(width > 0 && height > 0)) return undefined
  if (current && viewport.left >= current.left && viewport.right <= current.right && viewport.top >= current.top && viewport.bottom <= current.bottom) return current
  return { left: viewport.left - width, top: viewport.top - height, right: viewport.right + width, bottom: viewport.bottom + height }
}
