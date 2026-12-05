/**
 * Type text into a pane's PTY and SUBMIT it as a discrete Enter keypress.
 *
 * Routed through main's ptyManager.typeSubmit (the guarded path, #91): text
 * aimed at a claude/codex pane is PARKED until the agent is provably ready
 * (process alive + TUI painted), so a prompt is never typed into the bare
 * shell where it would execute. Main also owns the paste-detection dance —
 * Claude Code treats a newline glued to the text (one write of `prompt +
 * '\n'`) as pasted *content*, so the body is written first and a lone `\r`
 * follows ~200 ms later as a real Enter. Works for shell prompts too.
 *
 * Resolves once the text has been typed. Rejects if the target agent never
 * became ready (bounded wait ~60s) — the text was NOT delivered anywhere, so
 * callers should surface the error rather than assume the prompt landed.
 */
export function typeSubmitIntoTerminal(sessionId: string, text: string): Promise<void> {
  return window.workspace.typeSubmitTerminal(sessionId, text)
}
