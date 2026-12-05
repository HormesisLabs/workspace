/**
 * ONE definition of "the agent has taken the screen", shared by main (the
 * `painted` signal) and the renderer's spawn curtain, so the two cannot
 * disagree about when an agent has drawn its UI.
 *
 * Why the markers keep rotting: they were glyphs. Claude boxed its composer
 * with `╭ ╰ ╮ ╯`, then ruled it off with `▔` instead (#94), then stopped THAT
 * and now rules with `─` (U+2500). Each time, every pane silently lost its
 * paint signal. Measured against Claude Code 2.1.222 (2026-08-05), a fresh
 * pane emitted:
 *
 *   - `\x1b[?1049h` (alt screen)   at 1555 ms   <- earliest AND structural
 *   - `─`x8  (U+2500)              at 2410 ms
 *   - `▔`x8  (U+2594)              NEVER
 *   - `╭ ╰ ╮ ╯`                    NEVER, except the first-run "Tips for
 *                                  getting started" box in a project with no
 *                                  CLAUDE.md
 *
 * So the PRIMARY marker is the alt-screen enter: a full-screen TUI taking the
 * terminal is what "the agent owns the screen" means, it cannot be restyled
 * away, and it arrives before anything is drawn. The glyph markers stay as
 * secondary evidence — Codex still draws a rounded frame, and an agent that
 * runs inline (no alt screen) must still be detectable.
 */

/** DECSET 1049 — switch to the alternate screen buffer. */
export const ALT_SCREEN_ENTER = '\x1b[?1049h'

/** A RUN of rule characters, not a lone one: `─` and `▔` both turn up in
 *  ordinary prose and command output. Eight in a row is a rule, not a
 *  sentence. U+2500 is Claude's current composer rule; U+2594 the previous
 *  one (#94), kept for older or pinned builds. */
const AGENT_RULE_RUN = /[─▔]{8}/ // ─x8 or ▔x8

/** Rounded frame corners. Codex draws these; older Claude builds boxed their
 *  composer the same way. */
const AGENT_FRAME_CHARS = ['╭', '╰', '╮', '╯'] // ╭ ╰ ╮ ╯

/** How much of a chunk's tail to re-scan with the next one, so a marker split
 *  across chunks is seen. Must be at least (longest marker - 1); the longest
 *  are 8 chars (`\x1b[?1049h` and the rule runs). */
export const PAINT_CARRY_CHARS = 8

/** Has an agent UI taken this pane's screen? `chunk` should have the previous
 *  chunk's last PAINT_CARRY_CHARS prepended. */
export function hasAgentFramePaint(chunk: string): boolean {
  return (
    chunk.includes(ALT_SCREEN_ENTER) ||
    AGENT_RULE_RUN.test(chunk) ||
    AGENT_FRAME_CHARS.some((c) => chunk.includes(c))
  )
}
