/**
 * Find a "safe" cutoff into a captured PTY-output journal, before which the
 * bytes belong only to xterm's NORMAL screen buffer. Used when we want to
 * replay history into a fresh xterm without leaving it in a corrupted
 * alt-screen state.
 *
 * Three alt-screen sequence variants exist (xterm DECSET 47, 1047, 1049):
 *   - `ESC [ ? <num> h` enters alt-screen
 *   - `ESC [ ? <num> l` exits alt-screen
 *
 * Algorithm: walk all alt-screen sequences in order, track nesting depth.
 * Whenever depth transitions 0→1, remember that index. If the journal ends
 * with depth 0 (we're NOT currently in alt-screen), the whole journal is
 * safe to replay. Otherwise, cut off right before the smcup that entered
 * the currently-open alt-screen session — that gives the renderer all the
 * normal-buffer scrollback that came before the TUI took over.
 */

// Match any DECSET / DECRST sequence so we can find any alt-screen-toggling
// mode inside multi-mode batches like `\x1b[?1049;2004h` (alt-screen +
// bracketed paste in one go). We capture the full parameter list and the
// h/l terminator, then check the list for our three alt-screen mode numbers.
const DEC_PRIVATE_MODE_SEQ = /\x1b\[\?([0-9;]+)([hl])/g
const ALT_SCREEN_MODES = new Set(['47', '1047', '1049'])

export function findAltScreenSafeCutoff(journal: string): number {
  if (!journal) return 0
  let depth = 0
  let lastEnterAtDepth0 = -1
  for (const m of journal.matchAll(DEC_PRIVATE_MODE_SEQ)) {
    const modes = m[1].split(';')
    const hasAltScreen = modes.some((p) => ALT_SCREEN_MODES.has(p))
    if (!hasAltScreen) continue
    const idx = m.index ?? 0
    if (m[2] === 'h') {
      if (depth === 0) lastEnterAtDepth0 = idx
      depth++
    } else {
      depth = Math.max(0, depth - 1)
    }
  }
  if (depth === 0) return journal.length
  // We're "inside" an alt-screen session at journal end — replay everything
  // up to the smcup that started it.
  return lastEnterAtDepth0 >= 0 ? lastEnterAtDepth0 : journal.length
}
