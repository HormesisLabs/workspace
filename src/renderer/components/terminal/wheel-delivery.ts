import type { Terminal } from '@xterm/xterm'
import { MAX_REPORTS_PER_EVENT } from '../../lib/wheel-scroll'

/**
 * Lane 454: the pane delivers a wheel event's line count itself, to whatever
 * xterm would have sent it to, so every pane kind gets the same count
 * (lib/wheel-scroll has the rule). xterm 5.5 does the same three things but
 * sends an app that holds the mouse at most ONE report per event however far
 * the event goes, which threw macOS's wheel acceleration and a flick's speed
 * away in Claude panes. iTerm2 and Ghostty send one report per line.
 */

/** The xterm 5.5 internals this file uses. Not public API: the guard test
 *  (wheel-delivery.xterm-guard.454.test.ts) fails if an xterm upgrade moves
 *  them, and without them the pane falls back to xterm's single report. */
interface XtermWheelInternals {
  screenElement?: HTMLElement
  _mouseService?: {
    getMouseReportCoords?(ev: MouseEvent, el: HTMLElement): { col: number; row: number; x: number; y: number } | undefined
  }
  coreMouseService?: {
    triggerMouseEvent?(e: {
      col: number
      row: number
      x: number
      y: number
      button: number
      action: number
      ctrl: boolean
      alt: boolean
      shift: boolean
    }): boolean
  }
}

// xterm's CoreMouseButton.WHEEL and CoreMouseAction.UP / DOWN (common/Types.d.ts).
const WHEEL_BUTTON = 4
const WHEEL_UP = 0
const WHEEL_DOWN = 1

/** Sends `lines` wheel reports (at most 32) through xterm's own encoder, in
 *  whatever protocol the app asked for. False when xterm's internals are not
 *  there or the pointer has no cell; nothing was sent then. */
export function sendWheelReports(term: Terminal, e: WheelEvent, lines: number): boolean {
  const core = (term as unknown as { _core?: XtermWheelInternals })._core
  const mouse = core?._mouseService
  const reporter = core?.coreMouseService
  if (!core?.screenElement || typeof mouse?.getMouseReportCoords !== 'function') return false
  if (typeof reporter?.triggerMouseEvent !== 'function') return false
  const pos = mouse.getMouseReportCoords(e, core.screenElement)
  if (!pos) return false
  const count = Math.min(Math.abs(lines), MAX_REPORTS_PER_EVENT)
  for (let i = 0; i < count; i++) {
    // triggerMouseEvent rewrites its argument (1-based cells): a fresh one each time.
    reporter.triggerMouseEvent({
      col: pos.col,
      row: pos.row,
      x: pos.x,
      y: pos.y,
      button: WHEEL_BUTTON,
      action: lines < 0 ? WHEEL_UP : WHEEL_DOWN,
      ctrl: e.ctrlKey,
      alt: e.altKey,
      shift: e.shiftKey,
    })
  }
  return true
}

/** Fallback when the encoder is out of reach: let xterm send its one report
 *  for an event that is worth a line. Any factor this large makes xterm's
 *  count reach a line; the pane keeps the events worth none from xterm. */
const ONE_REPORT_SENSITIVITY = 1e6

/**
 * The hook's answer for one wheel event worth `lines` (negative is up), after
 * delivering it: false = done here, true = xterm may handle it (a horizontal
 * or Shift event, which xterm ignores, or the single-report fallback).
 */
export function deliverWheel(term: Terminal, e: WheelEvent, lines: number): boolean {
  if (e.deltaY === 0 || e.shiftKey) return true
  if (term.modes.mouseTrackingMode !== 'none') {
    if (lines === 0 || sendWheelReports(term, e, lines)) return false
    term.options.scrollSensitivity = ONE_REPORT_SENSITIVITY
    return true
  }
  if (term.buffer.active.type === 'alternate') {
    // A bare alternate screen (Codex, less): arrow keys, one per line, and the
    // event stops here, as xterm does it.
    if (lines !== 0) {
      const arrow = `\x1b${term.modes.applicationCursorKeysMode ? 'O' : '['}${lines < 0 ? 'A' : 'B'}`
      term.input(arrow.repeat(Math.abs(lines)), true)
      e.preventDefault()
      e.stopPropagation()
    }
    return false
  }
  // The scrollback. Like xterm's own viewport scroll, the event is not cancelled.
  if (lines !== 0) term.scrollLines(lines)
  return false
}
