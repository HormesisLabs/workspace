import { app, screen, type BrowserWindow } from 'electron'
import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'fs'
import { join } from 'path'
import { getLogger } from './logger'

/**
 * Remembers the main window's size, position and maximized/fullscreen state
 * across launches. Previously `new BrowserWindow({ width: 1400, height: 900 })`
 * was hardcoded with no x/y, so every launch reset to a 1400x900 window wherever
 * the OS decided to put it.
 *
 * Kept in its own small file under userData rather than in settings.json: this
 * is window chrome the app manages, not a preference the human edits, and it is
 * written on every resize/move — mixing that write rate into the settings file
 * would risk clobbering real preferences on a crash.
 *
 * The non-obvious part is RESTORING. Saved coordinates can be off-screen by the
 * time we use them — an external monitor was unplugged, a display's resolution
 * changed, or the window was on a screen that is now to the left of the origin.
 * Restoring blindly puts the window somewhere the human cannot see or grab,
 * which is worse than not restoring at all. See clampToVisible.
 */

const logger = getLogger('window-state')

export interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  maximized?: boolean
  fullScreen?: boolean
}

export const DEFAULT_BOUNDS = { width: 1400, height: 900 }
/** Matches the BrowserWindow minWidth/minHeight; a restored size below these
 *  would be silently grown by Electron and the saved value would be a lie. */
const MIN_WIDTH = 800
const MIN_HEIGHT = 600
/** How much of the window's top edge must remain inside a display's work area
 *  for it to be reachable. The title bar is the only draggable part, so a window
 *  whose top edge is off-screen cannot be moved back by the human at all. */
const MIN_VISIBLE_X = 120
const MIN_VISIBLE_Y = 24

export interface DisplayLike {
  workArea: { x: number; y: number; width: number; height: number }
}

/**
 * Force a saved rect back onto a display the human can actually reach.
 *
 * Pure so it can be tested without Electron — the off-screen cases (monitor
 * unplugged, resolution changed, negative coordinates from a left-hand display)
 * are exactly the ones that are painful to reproduce by hand.
 *
 * Returns size-only (no x/y) when the position cannot be salvaged, which lets
 * the OS place the window with its usual centering.
 */
export function clampToVisible(state: WindowState, displays: DisplayLike[]): WindowState {
  const width = Math.max(MIN_WIDTH, Math.round(state.width))
  const height = Math.max(MIN_HEIGHT, Math.round(state.height))
  const sized: WindowState = { ...state, width, height }
  if (typeof state.x !== 'number' || typeof state.y !== 'number') {
    delete sized.x
    delete sized.y
    return sized
  }
  if (displays.length === 0) {
    delete sized.x
    delete sized.y
    return sized
  }

  const x = Math.round(state.x)
  const y = Math.round(state.y)
  // Reachable = enough of the title bar overlaps some display's work area that
  // the window can be seen and dragged.
  const reachable = displays.some((d) => {
    const a = d.workArea
    const overlapX = Math.min(x + width, a.x + a.width) - Math.max(x, a.x)
    const topInside = y >= a.y - 1 && y < a.y + a.height
    return overlapX >= MIN_VISIBLE_X && topInside && y + MIN_VISIBLE_Y <= a.y + a.height
  })
  if (reachable) return { ...sized, x, y }

  // Nothing contains it any more (display gone / resized). Centre on the first
  // display rather than dropping the size too — the human's chosen dimensions
  // are still valid even when the position isn't.
  const a = displays[0].workArea
  return {
    ...sized,
    width: Math.min(width, a.width),
    height: Math.min(height, a.height),
    x: Math.round(a.x + (a.width - Math.min(width, a.width)) / 2),
    y: Math.round(a.y + (a.height - Math.min(height, a.height)) / 2),
  }
}

function statePath(): string {
  return join(app.getPath('userData'), 'window-state.json')
}

/** Saved state, clamped onto a currently-visible display. Never throws. */
export function loadWindowState(): WindowState {
  try {
    const p = statePath()
    if (!existsSync(p)) return { ...DEFAULT_BOUNDS }
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<WindowState>
    if (typeof raw.width !== 'number' || typeof raw.height !== 'number') {
      return { ...DEFAULT_BOUNDS }
    }
    const displays = screen.getAllDisplays().map((d) => ({ workArea: d.workArea }))
    return clampToVisible(raw as WindowState, displays)
  } catch (err) {
    logger.warn(`could not read window state, using defaults: ${err}`)
    return { ...DEFAULT_BOUNDS }
  }
}

function write(state: WindowState): void {
  const target = statePath()
  const tmp = `${target}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
    renameSync(tmp, target)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {
      /* nothing to clean */
    }
    logger.warn(`could not persist window state: ${err}`)
  }
}

/**
 * Persist on resize/move/close. Writes are debounced because macOS emits a
 * continuous stream of both while a drag is in flight — one write per frame
 * would be hundreds per second.
 */
export function trackWindowState(win: BrowserWindow, debounceMs = 400): void {
  let timer: ReturnType<typeof setTimeout> | null = null

  const capture = (): WindowState => ({
    // getNormalBounds, NOT getBounds: while maximized or fullscreen, getBounds
    // returns the screen-filling rect. Saving that would mean un-maximizing
    // after a restart left the window still filling the screen, and the size
    // the human actually chose would be gone.
    ...win.getNormalBounds(),
    maximized: win.isMaximized(),
    fullScreen: win.isFullScreen(),
  })

  const schedule = (): void => {
    if (win.isDestroyed()) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (!win.isDestroyed()) write(capture())
    }, debounceMs)
  }

  win.on('resize', schedule)
  win.on('move', schedule)
  win.on('maximize', schedule)
  win.on('unmaximize', schedule)
  win.on('enter-full-screen', schedule)
  win.on('leave-full-screen', schedule)
  // A pending debounce would be lost on quit, so flush synchronously here —
  // the last resize before closing is the one most worth keeping.
  win.on('close', () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (!win.isDestroyed()) write(capture())
  })
}

/** Re-apply the parts BrowserWindow options can't express. */
export function applyWindowState(win: BrowserWindow, state: WindowState): void {
  if (state.fullScreen) win.setFullScreen(true)
  else if (state.maximized) win.maximize()
}
