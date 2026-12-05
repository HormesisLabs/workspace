/**
 * How far back a pane can actually be scrolled, and where the rest of the
 * history lives.
 *
 * MEASURED, on this workspace, before any of this was written (issue #95 —
 * the third report of "I can't scroll back far"). The first two fixes raised
 * numbers (journal 2 MB → 8 MB → a 2-128 MB setting) because the numbers were
 * the only thing anyone looked at. Neither was the boundary. The boundary is:
 *
 *   CLAUDE CODE PAINTS ITS WHOLE UI ON THE ALTERNATE SCREEN, AND THE ALTERNATE
 *   SCREEN HAS NO SCROLLBACK.
 *
 * Evidence, from 56 real journals (135 MB) and xterm 5.5.0 headless fed those
 * exact bytes at the pane's real settings (scrollback: 100_000, 120x40):
 *
 *   - All 56 end inside an alt-screen session (ESC[?1049h … ESC[2J ESC[H, then
 *     absolute cursor addressing forever).
 *   - The largest journal — 16.4 MB — contains 46 newlines and 165,682 bare
 *     carriage returns. It is not history; it is one ~50-row frame repainted
 *     165,000 times.
 *   - Fed that whole 16.4 MB, xterm ends on the alternate buffer with 245 lines
 *     in the normal buffer and 40 (one viewport) in the alternate one.
 *
 * So none of the three suspects was the ceiling:
 *   - The 100_000-line xterm cap is never reached (worst real pane: ~20k lines,
 *     and that is a pane whose claude era ENDED). It binds shell panes only.
 *   - Replay is not capped below the journal: replayBytes() === journalBytes().
 *     What truncates an agent replay is findAltScreenSafeCutoff, and it is
 *     right to: alt-screen frames cannot be replayed into a fresh xterm.
 *   - Retention is per-pane, not global (scrollback-journal.ts keys every entry
 *     by paneId). At 128 MB configured, the biggest pane on disk holds 16.4 MB.
 *
 * Which makes #95 a DISCOVERABILITY bug, not a retention one. An agent pane
 * looks like a scrollable terminal and silently is not one: scrolling up in it
 * moves claude's own transcript viewport (xterm forwards the wheel as mouse
 * reports), and when that runs out there is nothing behind it. The history is
 * real and complete — it is in the on-disk journal, reachable with ⌘⇧↑ — and
 * the pane never said so. Raising a number cannot fix that, and did not, twice.
 *
 * These predicates are what the pane asks so it can say so.
 */

export type BufferKind = 'normal' | 'alternate'

export interface PaneScrollState {
  /** Which xterm buffer the pane is showing right now. */
  bufferKind: BufferKind
  /** `terminal.buffer.active.length` — rows of content, scrollback included. */
  bufferLength: number
  /** `terminal.rows` — the viewport height. */
  rows: number
}

/**
 * Lines of history the LIVE pane can reveal by scrolling up.
 *
 * Zero on the alternate screen — not "small", zero, and no setting moves it:
 * the alt buffer is exactly one viewport and xterm's `scrollback` option does
 * not apply to it. This is the number the founder is feeling.
 */
export function reachableLiveLines(state: PaneScrollState): number {
  if (state.bufferKind !== 'normal') return 0
  return Math.max(0, state.bufferLength - state.rows)
}

/**
 * True when scrolling up in the pane cannot reveal anything older than the
 * viewport, so the journal overlay is the only place this pane's history
 * exists. Both cases are real and both look identical to the human:
 *   - an alt-screen agent pane (the common one), and
 *   - a normal-buffer pane with nothing behind the viewport yet — a fresh
 *     spawn, or a remount whose replay was cut at the last smcup.
 */
export function historyLivesInJournalOnly(state: PaneScrollState): boolean {
  return reachableLiveLines(state) === 0
}

/** Upward wheel travel, in px within one gesture, before the pane offers the
 *  journal. Deliberately well above the normal-buffer overscroll threshold
 *  (OVERSCROLL_OPEN_PX): on the alt screen the wheel belongs to the agent —
 *  claude scrolls its own transcript with it — so this must only fire after a
 *  pull long enough to mean "there is nothing more here". */
export const JOURNAL_HINT_PX = 900

/**
 * Should this upward wheel travel surface the "history is in the journal"
 * offer? Pure so the threshold is pinned by a test rather than felt for.
 *
 * Note the caller still forwards the tick to the agent either way. The offer is
 * additive — it never eats a scroll.
 */
export function shouldOfferJournal(args: {
  state: PaneScrollState
  /** Accumulated upward px in the current gesture (positive = upward). */
  gestureUpPx: number
  /** False for ad-hoc panes with no journal to open. */
  hasJournal: boolean
  /** Already showing — don't re-fire on every tick. */
  alreadyOffered: boolean
}): boolean {
  if (!args.hasJournal || args.alreadyOffered) return false
  if (!historyLivesInJournalOnly(args.state)) return false
  return args.gestureUpPx >= JOURNAL_HINT_PX
}
