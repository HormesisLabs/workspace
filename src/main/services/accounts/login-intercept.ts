import { stripTerminalReports } from '../human-input-keys'

/**
 * Login isolation, slice 2 (tmp/next157/login-isolation/DRYRUN.md, proposal a):
 * a `/login` a HUMAN submits in a Claude pane whose config directory other
 * running agents share would re-sign all of them. Workspace holds that Enter,
 * clears the line, and asks first; the default answer gives this pane its own
 * profile (a fresh directory the human signs in to with Claude's own flow),
 * then moves only this pane there. No credential is read or written.
 *
 * Pure pieces: a best-effort composer-line tracker over the human keystroke
 * funnel, the command match, and the hold decision.
 */

/** Longest line tracked: a login command is short; anything longer is not one. */
const LINE_CAP = 64

/**
 * Follow the composer line through one chunk of human keystrokes. `null` = the
 * line is unknown (navigation, completion, a newline in a multi-line prompt) and
 * STAYS unknown until the composer is known to be empty again: a Ctrl-U on a
 * single known line here, or pty-manager's own evidence (an agent turn boundary
 * after the Enter, an idle Ctrl-C) — review s2 r1. Returns the line after the
 * chunk and, when the chunk is a real submit of a KNOWN single line, that line.
 * A CR that inserts a newline (Option/Shift+Enter = ESC-prefixed, or a line
 * ending in `\`) is never a submit.
 */
export function trackComposerLine(prev: string | null, data: string): { line: string | null; submitted: string | null } {
  let line = prev
  let submitted: string | null = null
  const keys = stripTerminalReports(data)
  for (let i = 0; i < keys.length; i++) {
    const ch = keys[i]
    if (ch === '\r') {
      const final = i === keys.length - 1 || (i === keys.length - 2 && keys[i + 1] === '\n')
      const escaped = i > 0 && keys[i - 1] === '\x1b'
      if (final && !escaped && line !== null && !line.endsWith('\\')) { submitted = line; line = ''; break }
      line = null // a newline in the prompt (meta-Enter, `\` continuation, pasted text) or an unknown line: not provably a command
      if (final) break
      continue
    }
    // Ctrl-U clears the current line: known empty only if the line was a single known one. Ctrl-C clears the
    // composer only when the agent is idle, which pty-manager knows and this function does not.
    if (ch === '\x15') { line = line === null ? null : ''; continue }
    if (ch === '\x03') { line = null; continue }
    if (ch === '\x7f' || ch === '\b') { if (line !== null) line = line.slice(0, -1); continue }
    if (ch === '\x1b' || ch < ' ') { line = null; continue }
    if (line !== null) line = line.length >= LINE_CAP ? null : line + ch
  }
  return { line, submitted }
}

/** Bare `/login` (or what Claude's completion menu turns into it: `/log`, `/logi`). Never a line with more text:
 *  "/log why did the gate fail" is a prompt (review s2 r1). */
export function isLoginCommand(line: string | null): boolean {
  if (line === null) return false
  return /^\/(?:log|logi|login)$/.test(line.trim())
}

export interface InterceptPane {
  paneId: string
  sessionId: string
  title: string
  kind: 'claude' | 'codex'
  accountProfileId: string
  cwd?: string | null
  domainId?: string | null
}

/** Hold only when OTHER running Claude panes share this pane's profile: a sole agent re-signing its own directory affects nobody else. */
export function loginHoldFor(sessionId: string, panes: InterceptPane[]): { pane: InterceptPane; sharedWith: InterceptPane[] } | null {
  const pane = panes.find((p) => p.sessionId === sessionId && p.kind === 'claude')
  if (!pane) return null
  const sharedWith = panes.filter((p) => p.kind === 'claude' && p.paneId !== pane.paneId && p.accountProfileId === pane.accountProfileId)
  return sharedWith.length ? { pane, sharedWith } : null
}

/** 170 hotfix: what proves a human typed the line. A real `/login` arrives as several keystroke chunks (`/`, `l`, `o`, …)
 *  and the Enter as its own bare chunk; a replayed or pasted `/login\r` arrives in one chunk (the first run of 169 held two of
 *  those right after the restart, with nobody at the keyboard). */
export interface SubmitEvidence { keystrokes: number; bareEnter: boolean }
export const KEYSTROKE_MIN = 2
export function isKeystrokeSubmit(e: SubmitEvidence): boolean { return e.bareEnter && e.keystrokes >= KEYSTROKE_MIN }

/** A second `/login` within this long after the notice goes through: the human read it and means it. */
export const LOGIN_NOTICE_WINDOW_MS = 60_000

/** The in-pane notice (toast + one line in the terminal), replacing the s2 judge card (170). Part 3: the default is
 *  "Add a new account" (a fresh folder, nothing overwritten); re-signing this pane's profile is the second /login. */
export const LOGIN_ADD_ACTION = 'accounts:add-from-login:'
export function loginNotice(h: { pane: InterceptPane; sharedWith: InterceptPane[]; profileLabel: string }): { title: string; detail: string; line: string; actions: Array<{ label: string; action: string; accent?: boolean }> } {
  const n = h.sharedWith.length
  const names = h.sharedWith.slice(0, 6).map((p) => p.title).join(', ') + (n > 6 ? `, +${n - 6} more` : '')
  return {
    title: `/login held in "${h.pane.title}": add a new account, or re-sign ${h.profileLabel} (${n} other agent${n === 1 ? '' : 's'})`,
    detail: `Add a new account (recommended): a fresh sign-in folder, nothing existing is touched; the new account appears as its own row and you choose who uses it. Re-sign ${h.profileLabel}: type /login again within 60 s — every agent on it (${names}) re-signs with you.`,
    line: `[workspace] /login held. Add a new account (recommended): the toast's "Add account", or Settings → Accounts → Add account — a fresh folder, nothing overwritten. To re-sign ${h.profileLabel} instead (affects ${n} other agent${n === 1 ? '' : 's'}), type /login again within 60 s.`,
    actions: [{ label: 'Add account', action: `${LOGIN_ADD_ACTION}${h.pane.paneId}`, accent: true }],
  }
}
