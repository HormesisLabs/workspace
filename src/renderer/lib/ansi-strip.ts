/**
 * Strip ANSI / terminal escape sequences from a raw PTY-output string for
 * read-only viewing (the journal-backed history overlay). Goal is "human
 * readable text" — we don't try to reconstruct visual formatting.
 *
 * Handles the families that actually show up in our panes:
 *   - CSI: `ESC [ <params> <final>` (colors, cursor moves, line clears)
 *   - OSC: `ESC ] <payload> (BEL | ESC \\)` (titles, colors, clipboard,
 *     iTerm image protocol)
 *   - DCS: `ESC P <payload> ESC \\` (Sixel image streams — enabled by
 *     the @xterm/addon-image addon, would otherwise dump raw payloads)
 *   - PM:  `ESC ^ <payload> ESC \\`
 *   - APC: `ESC _ <payload> ESC \\` (Kitty graphics, tmux passthrough)
 *   - SOS: `ESC X <payload> ESC \\`
 *   - Charset designators / single-shifts: `ESC ( . | ESC ) . | ESC N | ESC O | …`
 *   - Standalone short escapes: `ESC c` (RIS), `ESC 7`, `ESC 8`, `ESC D`, etc.
 *
 * Order matters: match the LONG forms (CSI / string-terminator families) first
 * so the short `ESC + char` fallback doesn't eat the prefix and leave the
 * payload behind as garbage.
 */

const STRIP_PATTERNS = [
  // CSI (Control Sequence Introducer): ESC [ <params> <final>. Params may
  // include ASCII 0x30–0x3F (digits, ;, ?, etc.) and intermediates 0x20–0x2F.
  /\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/g,
  // String families (OSC / DCS / PM / APC / SOS) — payload up to a string
  // terminator, which is either BEL (\x07) or ST (ESC \\). The payload class
  // excludes ESC and BEL so an UNTERMINATED sequence (truncated journal — the
  // exact input this overlay consumes) can't run forward and swallow the
  // visible text between it and the next escape. A well-formed payload never
  // contains ESC/BEL before its terminator, so this matches identically there.
  /\x1b[\]PX^_][^\x1b\x07]*(?:\x07|\x1b\\)/g,
  // Charset designators (ESC ( B, ESC ) 0, …) — two-byte forms.
  /\x1b[()*+][\x20-\x7e]/g,
  // Remaining short escapes: `ESC` followed by a single byte that isn't one
  // we've already consumed above. Covers RIS (`ESC c`), DECSC/DECRC
  // (`ESC 7`/`ESC 8`), IND (`ESC D`), single-shift SS2/SS3 (`ESC N`/`ESC O`),
  // and any obscure leftover.
  /\x1b[\x20-\x7e]/g,
]

export function stripAnsi(input: string): string {
  if (!input) return input
  let out = input
  for (const re of STRIP_PATTERNS) {
    out = out.replace(re, '')
  }
  return out
}
