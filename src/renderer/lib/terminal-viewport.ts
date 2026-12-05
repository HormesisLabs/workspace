import type { Terminal, IMarker } from '@xterm/xterm'

type ViewportTerminal = Pick<Terminal, 'buffer' | 'scrollToBottom' | 'scrollToLine'> & {
  registerMarker(offset: number): IMarker | undefined
}

/** Buffer coordinates are whole rows: one row above baseY is reading history. */
export function isAtBottom(term: Pick<Terminal, 'buffer'>): boolean {
  return term.buffer.active.viewportY === term.buffer.active.baseY
}

/** Preserve reading position across a synchronous fit, including both resize passes.
 * Markers track reflow and scrollback eviction; a saved numeric viewportY does not.
 * Normal output stays entirely under xterm's native follow/user-scroll handling.
 */
export function preserveViewport(term: ViewportTerminal, resize: () => void): void {
  const buffer = term.buffer.active
  if (buffer.type !== 'normal') {
    resize()
    return
  }
  const following = isAtBottom(term)
  const anchor = following ? undefined : term.registerMarker(
    buffer.viewportY - buffer.baseY - buffer.cursorY,
  )
  // Widening can merge away the top row of a wrapped line. Keep its logical
  // start too, so that deletion is not mistaken for scrollback eviction.
  let logicalStart = buffer.viewportY
  if (anchor) {
    while (logicalStart > 0 && buffer.getLine(logicalStart)?.isWrapped) logicalStart--
  }
  const wrappedStart = logicalStart < buffer.viewportY ? term.registerMarker(
    logicalStart - buffer.baseY - buffer.cursorY,
  ) : undefined
  try {
    resize()
  } finally {
    try {
      if (term.buffer.active === buffer) {
        if (following) term.scrollToBottom()
        else if (anchor) {
          // A merged row lands at its surviving logical line; an evicted line
          // can only land at the earliest retained history.
          const target = !anchor.isDisposed ? anchor.line
            : wrappedStart && !wrappedStart.isDisposed ? wrappedStart.line : 0
          term.scrollToLine(target)
        }
      }
    } finally {
      anchor?.dispose()
      wrappedStart?.dispose()
    }
  }
}
