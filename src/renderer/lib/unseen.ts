/**
 * Pure helpers for the terminal's "unseen output" boundary. Kept separate
 * from TerminalPane so the off-by-one-prone buffer math is unit-testable
 * without an xterm instance.
 *
 * All line numbers are absolute indices into xterm's buffer (scrollback +
 * viewport), matching `IMarker.line` and `buffer.active.viewportY`.
 */

/** How many lines landed past the boundary (clamped at 0 — never negative). */
export function unseenLineCount(markerLine: number, bottomLine: number): number {
  return Math.max(0, bottomLine - markerLine)
}

/** True once new output exists below the boundary the user last saw. */
export function hasUnseenOutput(markerLine: number, bottomLine: number): boolean {
  return unseenLineCount(markerLine, bottomLine) > 0
}

/**
 * True when the boundary line is within the current viewport — i.e. the user
 * has scrolled the seam into view, so the "jump" chip can retire.
 * `viewportY` is the absolute index of the top visible row; `rows` is the
 * viewport height in rows.
 */
export function isBoundaryInView(markerLine: number, viewportY: number, rows: number): boolean {
  return markerLine >= viewportY && markerLine <= viewportY + rows - 1
}

/** Which of xterm's two buffers a line number refers to. */
export type BufferKind = 'normal' | 'alternate'

export interface UnseenBoundary {
  /** Absolute buffer line the boundary sits on. */
  line: number
  /**
   * xterm disposes a marker when its line is trimmed out of scrollback, when
   * the buffer is reset, and — the one that bites here — when the ALT buffer
   * it lives on is deactivated (BufferSet.activateNormalBuffer calls
   * `_alt.clearAllMarkers()`).
   */
  disposed: boolean
  /** The buffer the marker was registered against. `registerMarker` uses
   *  whichever buffer is ACTIVE at the time, so this is not always 'normal'. */
  buffer: BufferKind
}

/**
 * Can this boundary still be jumped to?
 *
 * Two ways it stops being usable, and the pane has to notice BOTH or it shows a
 * button that cannot do anything:
 *
 *  - DISPOSED. scrollToLine has nothing to aim at, so the click silently does
 *    nothing.
 *  - WRONG BUFFER. A boundary recorded on the normal buffer means nothing while
 *    an alt-screen app is on top of it: the line numbers index a buffer nobody
 *    is looking at, and the alt buffer has no scrollback to scroll, so the jump
 *    is a no-op again. Claude moves between the two screens constantly.
 */
export function isBoundaryUsable(
  boundary: UnseenBoundary | null | undefined,
  activeBuffer: BufferKind,
): boolean {
  if (!boundary || boundary.disposed) return false
  return boundary.buffer === activeBuffer
}

export type UnseenOutcome =
  /** Nothing to offer. Clear the indicator — a dead button is worse than none. */
  | { kind: 'drop' }
  /** Seam located and back at the tail: the "new" is now just "current". */
  | { kind: 'caught-up' }
  /** Seam is on screen — retire the chip, keep the divider for context. */
  | { kind: 'located' }
  /** Output the human has not seen, and a jump that will work. */
  | { kind: 'pending'; count: number }

/**
 * THE ONE DECISION about what the unseen indicator should be doing.
 *
 * Every surface that could change the answer (a scroll, a buffer switch, the
 * pane regaining focus) routes through here, because the bug this replaces was
 * a counter with an entry and no exit: it was set when output arrived and
 * cleared only by a scroll handler that early-returned on exactly the states
 * that needed clearing. So it sat at "2 new" forever, over a button that could
 * not fire.
 *
 * WHENEVER YOU ADD A STATE, WRITE ITS EXIT AT THE SAME TIME. This is the third
 * instance of that shape in one day: the spawn curtain only success could
 * dismiss (stuck on panes whose agent never started), the boot-pool slot only a
 * running task could release (wedged the queue — bbf3b36), and this.
 */
export function evaluateUnseen(input: {
  boundary: UnseenBoundary | null | undefined
  activeBuffer: BufferKind
  /** Absolute line of the last row with content. */
  bottomLine: number
  viewportY: number
  rows: number
  /** Has the human already scrolled the seam into view once? */
  boundarySeen: boolean
  atBottom: boolean
}): UnseenOutcome {
  const { boundary, activeBuffer, bottomLine, viewportY, rows, boundarySeen, atBottom } = input
  if (!isBoundaryUsable(boundary, activeBuffer)) return { kind: 'drop' }
  const line = boundary!.line
  // Seen it AND back at the live tail — there is nothing left to point at.
  if (boundarySeen && atBottom) return { kind: 'caught-up' }
  if (isBoundaryInView(line, viewportY, rows)) return { kind: 'located' }
  const count = unseenLineCount(line, bottomLine)
  // A boundary with nothing past it is not news, however it got that way.
  return count > 0 ? { kind: 'pending', count } : { kind: 'drop' }
}

/**
 * Is it worth recording a boundary on this buffer at all?
 *
 * No, on the alt screen. An alt-screen app (Claude, vim) has no scrollback and
 * repaints the whole viewport, so "scroll to where the new output began" does
 * not describe anything that exists — and the marker would be destroyed the
 * moment the app exits. Recording nothing is the honest answer; the pane then
 * shows no indicator rather than one that cannot work.
 */
export function canRecordBoundary(activeBuffer: BufferKind): boolean {
  return activeBuffer === 'normal'
}
