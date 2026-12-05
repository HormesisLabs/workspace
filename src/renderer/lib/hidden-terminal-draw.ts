/**
 * 418 (idle CPU): a terminal nobody can see must not draw.
 *
 * xterm detects display:none and offscreen terminals: its render service watches the terminal with an
 * IntersectionObserver and, while it is "paused", `refreshRows` only remembers that a full refresh is owed. ONE path was
 * left out. Every scroll of the buffer (any output that pushes a line off the bottom, so all the time for a working agent)
 * asks the selection to be redrawn, and `handleSelectionChanged` goes straight to the renderer, paused or not. With the
 * WebGL renderer that is cheap. A hidden pane has its WebGL renderer detached on purpose (TerminalPane, "focus-gated
 * WebGL"), so it runs xterm's DOM renderer, whose `handleSelectionChanged` rebuilds EVERY row element and measures
 * characters, inside a `display: none` subtree.
 *
 * Measured on the 418 rig (12 hidden terminals receiving about 60 kB/s each, base 291): 3.9 % of a core in
 * renderRows/createRow, 1.4 % in the character measure, the window process 9 → 15 %.
 *
 * 456: stacked panes use visibility:hidden, which leaves their bounds intersecting. setTerminalOwnerVisible adds the
 * owner's explicit pause, holds queued draws and idle resizes, and prevents observer callbacks from resuming it early.
 *
 * The cut: while xterm's render service says it is paused, a selection redraw is remembered instead of drawn, exactly
 * as `refreshRows` is. Parsing, the buffer, scrollback, search and the selection model are untouched.
 *
 * The reveal. xterm's own un-pause only SCHEDULES the owed refresh for the next animation frame, so by itself the first
 * frame after a reveal would show the rows as they were when the terminal was hidden (before this cut the hidden scroll
 * draws kept them current). The owed drawing is therefore done synchronously, twice over:
 *   - `drawHiddenTerminalNow(term)`: TerminalPane calls it in the layout effect that makes the pane visible, so the rows
 *     are current in the same task, before anything is painted;
 *   - when xterm's IntersectionObserver un-pauses a guarded terminal that is owed drawing, it is drawn in that callback
 *     (which runs before the frame is painted) instead of a frame later. This covers a reveal that does not go through
 *     the pane's `visible` flag (an ancestor shown again).
 * Both call xterm's own row render (rows, then the owed selection), on whichever renderer is attached.
 *
 * It reaches into xterm's private render service (no public pause exists). It is feature-detected: on an xterm whose
 * internals differ it installs nothing, returns false and the terminal behaves as before. hidden-terminal-draw.418.test.ts
 * runs it on the real xterm, so an upgrade that moves these internals fails that test instead of silently losing the cut.
 */
interface RenderServiceLike {
  /** The renderer in use; the DOM one owns row elements (`_rowElements`) and clears them with `clear()`. */
  _renderer?: { value?: { clear?: () => void; _rowElements?: unknown } }
  handleSelectionChanged: (start: unknown, end: unknown, columnSelectMode: boolean) => void
  _isPaused: boolean
  _needsFullRefresh: boolean
  _needsSelectionRefresh: boolean
  _selectionState: { start: unknown; end: unknown; columnSelectMode: boolean }
  _renderRows: (start: number, end: number) => void
  _handleIntersectionChange: (entry: unknown) => void
  _rowCount: number
  handleResize: (cols: number, rows: number) => void
  /** xterm parks the renderer's part of a resize here while paused (new row elements, new cell size). */
  _pausedResizeTask: { flush: () => void }
}

/** Draw every row now, synchronously, with xterm's own row render (it also applies an owed selection redraw).
 *  A resize that arrived while paused is applied to the renderer FIRST: otherwise the rows would be drawn into the old
 *  number of row elements (a fit right before the reveal showed 9 rows of 17 for a frame). */
function drawAll(rs: RenderServiceLike): void {
  const marked = rs as unknown as Record<symbol, boolean>
  marked[OWED] = false
  try {
    rs._pausedResizeTask.flush()
    rs._renderRows(0, rs._rowCount - 1)
  } catch {
    // A renderer that cannot draw right now (disposed, no size yet): leave it to xterm's own scheduled refresh.
    rs._needsFullRefresh = true
  }
}

// 456: visibility:hidden preserves geometry; the owner must pause drawing explicitly.
const ownerResize = new WeakMap<RenderServiceLike, { cols: number; rows: number }>()
const OWNER_HIDDEN = Symbol.for('hormesis.hiddenTerminalDraw.ownerHidden')
const GUARDED = Symbol.for('hormesis.hiddenTerminalDraw')
/** A selection redraw was held back while paused: rows on screen are older than the buffer. */
const OWED = Symbol.for('hormesis.hiddenTerminalDraw.owed')

function renderServiceOf(term: unknown): RenderServiceLike | null {
  const rs = (term as { _core?: { _renderService?: unknown } } | null)?._core?._renderService as Partial<RenderServiceLike> | undefined
  if (!rs || typeof rs.handleSelectionChanged !== 'function') return null
  if (typeof rs._renderRows !== 'function' || typeof rs._handleIntersectionChange !== 'function' || typeof rs._rowCount !== 'number') return null
  if (typeof rs.handleResize !== 'function' || typeof rs._pausedResizeTask?.flush !== 'function') return null
  if (typeof rs._isPaused !== 'boolean' || typeof rs._needsFullRefresh !== 'boolean' || typeof rs._needsSelectionRefresh !== 'boolean') return null
  if (!rs._selectionState || typeof rs._selectionState !== 'object') return null
  return rs as RenderServiceLike
}

/** Install the guard on an OPENED terminal (its render service exists only after `term.open`). Idempotent.
 *  `hiddenByOwner` says whether the owner itself is hiding the terminal right now (TerminalPane: its `visible` flag is
 *  false); without it every paused terminal is held back.
 *  Returns false, and changes nothing, when this xterm's internals are not the ones it knows. */
export function pauseHiddenSelectionDraw(term: unknown, hiddenByOwner: () => boolean = () => true): boolean {
  const rs = renderServiceOf(term)
  if (!rs) return false
  const marked = rs as unknown as Record<symbol, boolean>
  if (marked[GUARDED]) return true
  const renderRows = rs._renderRows.bind(rs)
  rs._renderRows = (start, end) => {
    // A frame may already have been queued before hide. xterm's refreshRows pause alone cannot cancel that draw.
    if (marked[OWNER_HIDDEN]) { rs._needsFullRefresh = true; marked[OWED] = true; return }
    renderRows(start, end)
  }
  const draw = rs.handleSelectionChanged.bind(rs)
  rs.handleSelectionChanged = (start, end, columnSelectMode) => {
    // Held back only when BOTH xterm says it is off screen and its owner says it hid it: the owner's reveal is then the
    // one place that must draw (drawHiddenTerminalNow). A terminal xterm thinks is off screen for any other reason
    // draws as it always did.
    if (!rs._isPaused || !hiddenByOwner()) { draw(start, end, columnSelectMode); return }
    // Paused = not on screen. Keep what the unpaused call records, and owe the drawing to the reveal: the full refresh
    // xterm runs when it un-pauses redraws the rows and, with this flag, the selection.
    rs._selectionState.start = start
    rs._selectionState.end = end
    rs._selectionState.columnSelectMode = columnSelectMode
    rs._needsSelectionRefresh = true
    rs._needsFullRefresh = true
    marked[OWED] = true
  }
  // xterm's un-pause schedules the owed refresh for the NEXT frame. Draw it in the observer's callback instead (before
  // this frame is painted); xterm's scheduled refresh still runs afterwards and finds the rows already current.
  const intersect = rs._handleIntersectionChange.bind(rs)
  rs._handleIntersectionChange = (entry) => {
    const wasPaused = rs._isPaused
    const owed = marked[OWED] || rs._needsFullRefresh
    intersect(marked[OWNER_HIDDEN] ? { isIntersecting: false, intersectionRatio: 0 } : entry)
    if (wasPaused && !rs._isPaused && owed) drawAll(rs)
  }
  // The pane refits in the animation frame after its reveal, and xterm's observer has usually not un-paused it yet: xterm
  // would park the renderer's resize and draw it a frame or two later. Shown by its owner = apply and draw in this task.
  const resize = rs.handleResize.bind(rs)
  rs.handleResize = (cols, rows) => {
    // xterm's paused resize is an IDLE task: it eventually draws even without a reveal. Keep owner-hidden resizes here.
    if (marked[OWNER_HIDDEN]) { ownerResize.set(rs, { cols, rows }); rs._needsFullRefresh = true; return }
    resize(cols, rows)
    if (rs._isPaused && !hiddenByOwner()) drawAll(rs)
  }
  marked[GUARDED] = true
  return true
}

/** The pane is being shown: bring the rows current NOW, before the first frame of the reveal is painted. Call it in the
 *  same task that makes the terminal visible. Does nothing (returns false) when no drawing is owed, so a terminal that
 *  was never hidden, or one this xterm's internals do not match, is untouched. */
export function drawHiddenTerminalNow(term: unknown): boolean {
  const rs = renderServiceOf(term)
  if (!rs) return false
  const marked = rs as unknown as Record<symbol, boolean>
  if (!marked[GUARDED]) return false
  if (!marked[OWED] && !rs._needsFullRefresh) return false
  drawAll(rs)
  return true
}

/** Match the owner's stacked-pane visibility before the next paint. */
export function setTerminalOwnerVisible(term: unknown, visible: boolean): boolean {
  const rs = renderServiceOf(term)
  if (!rs) return false
  const marked = rs as unknown as Record<symbol, boolean>
  if (!marked[GUARDED]) return false
  const wasHidden = !!marked[OWNER_HIDDEN]
  marked[OWNER_HIDDEN] = !visible
  if (!visible) {
    rs._isPaused = true
    // 559: a hidden pane on the DOM renderer (one that never had WebGL) keeps ~11 spans per row of a screen nobody sees:
    // ~490 elements per 120×40 terminal. Empty the row elements now; the reveal redraws every row before its first paint
    // (drawAll, below, from drawHiddenTerminalNow / the un-pause). A WebGL renderer has no rows and is left alone; the
    // buffer, scrollback, selection and cursor are xterm's model, not the rows, and are untouched.
    const renderer = rs._renderer?.value
    if (renderer && '_rowElements' in renderer && typeof renderer.clear === 'function') {
      try { renderer.clear(); rs._needsFullRefresh = true; marked[OWED] = true } catch { /* a renderer mid-dispose: nothing to empty */ }
    }
  } else if (wasHidden) {
    const pending = ownerResize.get(rs)
    if (pending) { ownerResize.delete(rs); rs.handleResize(pending.cols, pending.rows) }
    // Use xterm's resume path (size/resize/refresh bookkeeping) and 418's synchronous owed-row draw.
    rs._handleIntersectionChange({ isIntersecting: true, intersectionRatio: 1 })
  }
  return true
}

/** Reveal with the renderer chosen by the pane, retaining the synchronous current-row guarantee. */
export function revealHiddenTerminal(term: unknown, prepareRenderer: () => void): void {
  // Choose the renderer while still paused. Otherwise resume renders every DOM row only for the pane to replace it
  // with WebGL in its passive effect. The owner pause also holds the renderer's resize until the reveal below.
  prepareRenderer()
  setTerminalOwnerVisible(term, true)
  drawHiddenTerminalNow(term)
}
