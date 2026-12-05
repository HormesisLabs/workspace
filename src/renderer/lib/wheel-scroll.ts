/**
 * How far a wheel event scrolls a terminal, in lines, for every device.
 *
 * Lane 454, "we don't seem to be properly applying scaling of scroll on mouse
 * vs touchpad like general mac does". macOS already measures both devices in
 * one unit and accelerates both: a LINE is 10 points of trackpad travel, and a
 * notched wheel sends 0.1 line for a slow notch, more as it spins faster
 * (System Settings → Mouse → Scrolling speed sets that curve). iTerm2 scrolls
 * exactly that many lines, at least one per notch, and sends an app that holds
 * the mouse the same number of wheel reports. That is the rule here:
 *
 *  - a trackpad: one line per 10 points, the remainder carried (lane 423's
 *    unit, unchanged);
 *  - a notched wheel: macOS's own accelerated line count, at least one line
 *    per physical notch. Chromium hands a notch over as 40 px per macOS line
 *    (4.000244 px for a slow one) with `wheelDeltaY` = 120 per physical notch,
 *    so this undoes the 40 and nothing is added. Lane 423 multiplied every
 *    notch by 8 on top of macOS's acceleration: 18 lines per macOS line at the
 *    default font, so a fast spin flew while a slow notch moved two lines.
 *
 * The pane delivers the count itself (TerminalPane): its own scrollback, that
 * many wheel reports to an app holding the mouse (xterm 5.5 sends at most one
 * per event, which threw macOS's acceleration away in Claude panes), or that
 * many arrow keys on a bare alternate screen.
 *
 * The device is read from each event, never from the user agent.
 */

export type WheelSource = 'precise' | 'notched'

/** What the model needs of a WheelEvent (a recorded event satisfies it). */
export interface WheelSample {
  deltaY: number
  deltaMode: number
  timeStamp: number
  altKey: boolean
  /** Legacy `wheelDeltaY`; absent in old recordings and test doubles. */
  wheelDeltaY?: number
}

/** A pause this long ends a gesture: momentum events arrive far closer. */
export const WHEEL_GESTURE_GAP_MS = 250

/** Pixel-precise device: points of finger travel per line, in the buffer and
 *  per wheel report to an app that holds the mouse. AppKit's own line (its
 *  coarse delta is a tenth of the point delta) and iTerm2's default. */
export const TRACKPAD_POINTS_PER_LINE = 10
/** Chromium on macOS: a notch arrives as NSEvent's accelerated line count × 40 px. */
export const CHROMIUM_PX_PER_MAC_LINE = 40
/** Chromium: `wheelDeltaY` is 120 per physical notch, and 3 × the pixel delta for a pixel-precise device. */
export const WHEEL_DELTA_PER_NOTCH = 120
/** Alt held: xterm's own fast factor, for both devices. */
export const FAST_SCROLL_FACTOR = 5
/** Wheel reports one event may send to an app that holds the mouse (iTerm2's cap). */
export const MAX_REPORTS_PER_EVENT = 32

export interface WheelState {
  lastAt: number
  source: WheelSource
  /** Points of a precise gesture not yet turned into a line. */
  carryPoints: number
}

export function newWheelState(): WheelState {
  return { lastAt: Number.NEGATIVE_INFINITY, source: 'notched', carryPoints: 0 }
}

// Tight on purpose: one slow macOS notch is 4.000244 px, 0.000244 from whole.
const whole = (n: number) => Math.abs(n - Math.round(n)) < 1e-6

/** macOS sends a notch as tenths of a line in 16.16 fixed point (0.1 is
 *  6554 / 65536) and Chromium multiplies by 40: n tenths arrive as 4n px plus
 *  a rounding crumb of at most 0.000244 px per tenth, and not a whole pixel.
 *  A second witness: the 120 step below is the one real notches carry. */
const MAC_NOTCH_TENTH_PX = 4
const MAC_NOTCH_CRUMB_PX = 0.0004
function macNotchSignature(px: number): boolean {
  if (whole(px)) return false
  const tenths = Math.round(px / MAC_NOTCH_TENTH_PX)
  return tenths >= 1 && Math.abs(px - tenths * MAC_NOTCH_TENTH_PX) <= MAC_NOTCH_CRUMB_PX * tenths
}

const zoomOf = (zoom: number) => (zoom > 0 && Number.isFinite(zoom) ? zoom : 1)

/** Physical notches in this event (Chromium coalesces), or 0 when its
 *  `wheelDeltaY` is not a whole 120 step. Zoom divides it and truncates, so
 *  it is compared within one zoom unit. */
function notchesIn(e: WheelSample, zoom: number): number {
  const w = Math.abs(e.wheelDeltaY ?? 0) * zoom
  const k = Math.round(w / WHEEL_DELTA_PER_NOTCH)
  return k >= 1 && Math.abs(w - k * WHEEL_DELTA_PER_NOTCH) < zoom + 1e-6 ? k : 0
}

type Proof = 'notched' | 'precise' | 'ambiguous' | 'none'

/**
 * What this one event proves, with the window's zoom undone (Chromium divides
 * `deltaY` and `wheelDeltaY` by it). A pixel-precise device carries
 * `wheelDeltaY` = 3 × `deltaY`; a notch carries 120 per physical notch,
 * whatever macOS made of its speed. The 16.16 signature is a notch whatever
 * the legacy delta says (a trackpad's pixels are whole). The only event that
 * fits both devices is a notch whose accelerated line count equals its notch
 * count exactly (40 px, 120).
 */
function proofOf(e: WheelSample, zoom: number): Proof {
  if (e.deltaMode !== 0) return 'notched'
  const px = Math.abs(e.deltaY) * zoom
  const notchLike = notchesIn(e, zoom) > 0
  const padLike = !!e.wheelDeltaY && Math.abs(Math.abs(e.wheelDeltaY) * zoom - 3 * px) < zoom + 1e-6
  if (notchLike && !padLike) return 'notched'
  if (macNotchSignature(px)) return 'notched'
  if (notchLike) return 'ambiguous'
  return padLike ? 'precise' : 'none'
}

/**
 * Which device this event comes from. Each event proves its own device; the
 * gesture (no pause over 250 ms) decides only an event that proves nothing.
 * An ambiguous event that starts a gesture is a notch: under this rule that is
 * the slower reading (1 line, not 4), and a wrong guess must scroll slowly.
 */
export function classifyWheel(state: WheelState, e: WheelSample, zoom = 1): WheelSource {
  const fresh = e.timeStamp - state.lastAt > WHEEL_GESTURE_GAP_MS
  state.lastAt = e.timeStamp
  const proof = proofOf(e, zoomOf(zoom))
  const source: WheelSource =
    proof === 'notched' || proof === 'precise'
      ? proof
      : fresh
        ? proof === 'ambiguous'
          ? 'notched'
          : 'precise'
        : state.source
  // The carry belongs to the trackpad's scale.
  if (source !== state.source) state.carryPoints = 0
  state.source = source
  return source
}

/**
 * Lines to scroll for this event: negative is up, zero while a trackpad's
 * points add up to a line. `pageRows` is the page for a page-mode delta.
 */
export function wheelLines(state: WheelState, e: WheelSample, source: WheelSource, zoom = 1, pageRows = 24): number {
  if (e.deltaY === 0) return 0
  const z = zoomOf(zoom)
  const sign = Math.sign(e.deltaY)
  const fast = e.altKey ? FAST_SCROLL_FACTOR : 1
  if (e.deltaMode === 1) return sign * Math.max(1, Math.round(Math.abs(e.deltaY))) * fast
  if (e.deltaMode === 2) return sign * Math.max(1, Math.round(Math.abs(e.deltaY) * pageRows)) * fast
  if (source === 'notched') {
    const macLines = Math.round((Math.abs(e.deltaY) * z) / CHROMIUM_PX_PER_MAC_LINE)
    return sign * Math.max(notchesIn(e, z) || 1, macLines) * fast
  }
  const points = e.deltaY * z * fast
  // A turn-around starts clean: the leftover of the way up is not owed down.
  if (state.carryPoints !== 0 && Math.sign(points) !== Math.sign(state.carryPoints)) state.carryPoints = 0
  state.carryPoints += points
  // Points add up exactly where tenths of a line would drift (150 × 0.1 = 14.999…).
  const lines = Math.trunc((state.carryPoints + sign * 1e-9) / TRACKPAD_POINTS_PER_LINE)
  state.carryPoints -= lines * TRACKPAD_POINTS_PER_LINE
  return lines || 0
}
