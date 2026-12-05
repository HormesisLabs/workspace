/**
 * Reassembling file paths the terminal wrapped across rows.
 *
 * The bug this kills: claude prints a long absolute path; its TUI hard-wraps
 * it at the pane edge (real newlines, not xterm soft-wrap, so `isWrapped` is
 * no help). A modifier-click on the SECOND row saw only the tail fragment —
 * `tests/e2e/screenshots/shot.png` — which parses as a perfectly plausible
 * RELATIVE path, got joined to the pane cwd, and opened a preview of a file
 * that does not exist (the `web/` segment lived on the row
 * above). A silently-fabricated wrong path is worse than no link.
 *
 * Strategy: from the clicked fragment, assemble longer candidates by
 * prepending the previous rows' trailing path tokens (and appending the next
 * rows' leading tokens when the fragment has no extension yet). Joining is
 * deliberately permissive — the caller opens the FIRST CANDIDATE THAT EXISTS
 * ON DISK, longest first, so a false join simply isn't found and falls
 * through to the shorter reading. Existence is the arbiter, not heuristics.
 */

export interface LinkHit {
  path: string
  line?: number
  col?: number
  /** Bounds of the match within its row's trimmed text. */
  startIdx: number
  endIdx: number
}

export interface LinkCandidate {
  path: string
  line?: number
  col?: number
}

/** Trailing path token of the row above the fragment. Includes `~` so a
 *  wrapped `~/...` path keeps its head. */
const TAIL_TOKEN_RE = /[\w.~\\/-]+$/
/** Leading path token of the row below. */
const HEAD_TOKEN_RE = /^[\w.\\/-]+/

/** How many rows a path is allowed to span in either direction. Three rows at
 *  80 cols is a ~240-char path — beyond that, something else is going on. */
const MAX_JOIN_ROWS = 3

export function assembleWrappedCandidates(opts: {
  /** Trimmed text of an absolute buffer row, or null past the buffer edge. */
  getRowText: (rowAbs: number) => string | null
  rowAbs: number
  /** The clicked row's trimmed text (what `hit` was matched against). */
  rowText: string
  hit: LinkHit
}): LinkCandidate[] {
  const { getRowText, rowAbs, rowText, hit } = opts

  // BACKWARD: only a fragment that STARTS its row can be the tail of a wrap.
  let prefix = ''
  if (hit.startIdx === 0) {
    for (let r = rowAbs - 1, hops = 0; hops < MAX_JOIN_ROWS; r--, hops++) {
      const t = getRowText(r)
      if (!t) break
      const m = TAIL_TOKEN_RE.exec(t)
      if (!m || m[0].length < 2) break
      prefix = m[0] + prefix
      // The token spanning its whole row means the path may continue further
      // up; a partial-row token is where the path began (e.g. after
      // "Screenshot saved to ").
      if (m[0].length !== t.length) break
    }
  }

  // FORWARD: only a fragment that ENDS its row (and carries no :line target,
  // which would prove it complete) can wrap onward.
  let suffix = ''
  if (hit.line === undefined && hit.endIdx === rowText.length) {
    for (let r = rowAbs + 1, hops = 0; hops < MAX_JOIN_ROWS; r++, hops++) {
      const t = getRowText(r)
      if (!t) break
      const m = HEAD_TOKEN_RE.exec(t)
      if (!m || m[0].length < 2) break
      suffix += m[0]
      if (m[0].length !== t.length) break
    }
  }

  // Longest first — the caller stops at the first candidate that exists.
  const out: LinkCandidate[] = []
  if (prefix && suffix) out.push({ path: prefix + hit.path + suffix })
  if (prefix) out.push({ path: prefix + hit.path, line: hit.line, col: hit.col })
  if (suffix) out.push({ path: hit.path + suffix })
  out.push({ path: hit.path, line: hit.line, col: hit.col })
  return out
}
