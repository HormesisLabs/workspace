/**
 * Scrub terminal QUERY sequences from journal replays.
 *
 * The trap: a journal records everything the old session's programs wrote —
 * including their questions to the terminal (device attributes, cursor
 * position, color queries). Replaying those bytes makes xterm ANSWER again,
 * and the answer is written into the CURRENT pty. For a woken suspended pane
 * that pty is a bare shell waiting for its deferred `claude --resume` — the
 * DA response (`ESC[?62;4;9;22c`) landed in zsh's line buffer, the typed
 * command glued onto it, and zsh exploded on the semicolons:
 * `command not found: 62` — the agent never started.
 *
 * Queries are solicitations, not content: stripping them changes nothing the
 * human can see in scrollback. Responses never appear in journals (they
 * travel the input direction), so patterns are matched conservatively
 * against the request forms only.
 */

const QUERY_PATTERNS: RegExp[] = [
  // DA1 / DA2 / DA3 (`ESC[c`, `ESC[0c`, `ESC[>c`, `ESC[=c`) and DSR/CPR
  // (`ESC[5n`, `ESC[6n`, `ESC[?6n`). CSI final `c`/`n` exists only for these.
  /\x1b\[[?>=]?[0-9;]*[cn]/g,
  // Window ops (`ESC[14t`, `ESC[18t`… solicit size reports; the rest
  // manipulate the window — never wanted from a replay either way).
  /\x1b\[[0-9;]*t/g,
  // DECRQM mode queries (`ESC[?2026$p`).
  /\x1b\[\??[0-9;]*\$p/g,
  // XTVERSION (`ESC[>q` / `ESC[>0q`).
  /\x1b\[>[0-9]*q/g,
  // Kitty keyboard-protocol query (`ESC[?u`).
  /\x1b\[\?u/g,
  // XTGETTCAP / DECRQSS (DCS … ST).
  /\x1bP\+q[^\x1b\x07]*(\x1b\\|\x07)/g,
  /\x1bP\$q[^\x1b\x07]*(\x1b\\|\x07)/g,
  // OSC color queries — `ESC]10;?BEL`, `ESC]11;?ST` … (claude's theme probe).
  /\x1b\][0-9]{1,3};\?(\x07|\x1b\\)/g,
  // OSC 4/5 palette queries — `ESC]4;5;?BEL` ("what is color 5?"). The body
  // is digits/;/? ending in `?`, which can never match a SET form (those
  // carry a color spec like `#rrggbb` or `rgb:…`).
  /\x1b\][45];[0-9;?]*\?(\x07|\x1b\\)/g,
  // ── Modes that make the TERMINAL send input on its own ──────────────────
  //
  // Not queries, so the patterns above never caught them — but they cause the
  // same failure by a slower route. A query is answered once; a mode stays
  // armed and injects bytes into the CURRENT pty every time the human focuses
  // the window or moves the mouse.
  //
  // Focus reporting (`ESC[?1004h`) is the one seen in the wild here: the
  // replay re-armed it, xterm then wrote `ESC[I` into a bare shell waiting for
  // its deferred `claude --resume`, and the focus event ate the first
  // character of the command — `zsh: command not found: laude`, with a stray
  // `^[[I` printed above it. Same shape as the DA-response bug this file was
  // written for (`command not found: 62`).
  //
  // Mouse tracking (1000/1002/1003 and the 1005/1006/1015/1016 encodings, plus
  // X10 `?9`) is the same hazard with a wider trigger: every move or click
  // would be written into a shell that never asked for them.
  //
  // Only the SET forms are stripped. A reset (`…l`) is harmless and, if the
  // old session ended with one, actively wanted.
  /\x1b\[\?(9|100[0-6]|101[56])h/g,
]

export function scrubTerminalQueries(payload: string): string {
  let out = payload
  for (const re of QUERY_PATTERNS) out = out.replace(re, '')
  return out
}
