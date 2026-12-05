import { describe, it, expect } from 'vitest'
import { clampToVisible, type DisplayLike, type WindowState } from './window-state'

/**
 * Restoring a saved window position is only safe if the position is still
 * reachable. These are the cases that put a window somewhere the human cannot
 * see or drag it back from — all of them painful to reproduce by hand, all of
 * them ordinary in real use: an external monitor unplugged between launches, a
 * resolution change, or a display sitting at negative coordinates to the left
 * of the primary one.
 *
 * The rule being pinned: enough of the TITLE BAR must overlap some display's
 * work area, because on a frameless-inset window that is the only draggable
 * surface. Width overlap alone is not enough — a window whose top edge is above
 * the work area cannot be grabbed at all.
 */

const laptop: DisplayLike = { workArea: { x: 0, y: 25, width: 1728, height: 1079 } }
// A second display placed to the LEFT of the primary, so its coordinates are
// negative — the case a naive `x >= 0` check gets wrong.
const leftExternal: DisplayLike = { workArea: { x: -2560, y: 0, width: 2560, height: 1415 } }

const saved = (over: Partial<WindowState> = {}): WindowState => ({
  x: 100,
  y: 100,
  width: 1400,
  height: 900,
  ...over,
})

describe('clampToVisible', () => {
  it('keeps a position that is still on screen', () => {
    const out = clampToVisible(saved(), [laptop])
    expect(out.x).toBe(100)
    expect(out.y).toBe(100)
    expect(out.width).toBe(1400)
    expect(out.height).toBe(900)
  })

  it('keeps a window on a display at negative coordinates', () => {
    // Restoring onto a left-hand monitor is legitimate; rejecting negatives
    // would move the window every launch for anyone with that setup.
    const out = clampToVisible(saved({ x: -2000, y: 200 }), [laptop, leftExternal])
    expect(out.x).toBe(-2000)
    expect(out.y).toBe(200)
  })

  it('recentres when the display it was on is gone', () => {
    // The external monitor was unplugged. Blind restore would open the window
    // at x=-2000, invisible, with no way to drag it back.
    const out = clampToVisible(saved({ x: -2000, y: 200 }), [laptop])
    expect(out.x).toBeGreaterThanOrEqual(0)
    expect(out.y).toBeGreaterThanOrEqual(25)
    expect(out.x! + out.width).toBeLessThanOrEqual(1728)
  })

  it('rejects a position whose title bar sits above the work area', () => {
    // Plenty of horizontal overlap, but the draggable strip is off-screen —
    // the window would be unreachable, so this must be recentred.
    const out = clampToVisible(saved({ x: 100, y: -400 }), [laptop])
    expect(out.y).toBeGreaterThanOrEqual(25)
  })

  it('rejects a position with only a sliver of window on screen', () => {
    const out = clampToVisible(saved({ x: 1700, y: 100 }), [laptop])
    expect(out.x).toBeLessThan(1700)
  })

  it('shrinks a window larger than the display it lands on', () => {
    const small: DisplayLike = { workArea: { x: 0, y: 0, width: 1280, height: 800 } }
    const out = clampToVisible(saved({ x: -9000, y: 0, width: 2400, height: 1400 }), [small])
    expect(out.width).toBeLessThanOrEqual(1280)
    expect(out.height).toBeLessThanOrEqual(800)
  })

  it('never restores below the window minimums', () => {
    // Electron would silently grow a smaller window, so the saved number would
    // no longer describe the real window.
    const out = clampToVisible(saved({ width: 200, height: 150 }), [laptop])
    expect(out.width).toBe(800)
    expect(out.height).toBe(600)
  })

  it('falls back to size-only when there is no saved position', () => {
    const out = clampToVisible({ width: 1200, height: 800 }, [laptop])
    expect(out.x).toBeUndefined()
    expect(out.y).toBeUndefined()
    expect(out.width).toBe(1200)
  })

  it('falls back to size-only when no displays are reported', () => {
    const out = clampToVisible(saved(), [])
    expect(out.x).toBeUndefined()
    expect(out.y).toBeUndefined()
  })
})
