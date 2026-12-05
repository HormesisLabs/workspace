/**
 * 685: Claude's own words for "this folder's sign-in no longer works", read from the transcript (an assistant record
 * with `isApiErrorMessage`, `error: 'authentication_failed'`), and its word for a sign-in that worked (`/login`'s
 * local-command output). Claude keeps one sign-in per config folder (its Keychain item is named after the folder), so
 * these are evidence about the pane's FOLDER, not about the account: the same account in another folder is unaffected.
 *
 * Only the CLI's fixed messages count (Claude Code 2.1.330 strings). `authentication_failed` alone does not: Claude
 * also files a Cloudflare 403 under it ("Please run /login · API Error: 403 Attention Required!"), which says nothing
 * about the sign-in.
 */
export type LoginStopReason = 'time-limit' | 'expired' | 'revoked' | 'signed-out'
export interface LoginStop { reason: LoginStopReason; at: number }

const RULES: Array<[RegExp, LoginStopReason]> = [
  [/^Login reached its time limit\b/i, 'time-limit'],
  [/^Failed to authenticate: this login reached its time limit\b/i, 'time-limit'],
  [/^Login expired\b/i, 'expired'],
  [/^Failed to authenticate: OAuth session expired\b/i, 'expired'],
  [/^OAuth token revoked\b/i, 'revoked'],
  [/^Not logged in\b.*\/login/i, 'signed-out'],
  [/^Invalid API key\b.*\/login/i, 'signed-out'],
]

export function loginStopOf(text: string, at: number | null): LoginStop | undefined {
  if (at === null) return undefined
  const t = text.trim()
  for (const [re, reason] of RULES) if (re.test(t)) return { reason, at }
  return undefined
}

/** `/login`'s output when the sign-in worked ("Login successful", "Login successful. Remote Control disconnected."). */
export function isLoginSuccess(text: string): boolean {
  return /^<local-command-stdout>\s*Login successful\b/i.test(text.trim())
}

/** In the founder's words, for notices and lists. */
export function loginStopWords(reason: LoginStopReason | undefined): string {
  switch (reason) {
    case 'time-limit': return 'its sign-in reached its time limit'
    case 'expired': return 'its sign-in expired'
    case 'revoked': return 'its sign-in was revoked'
    case 'signed-out': return 'it is signed out'
    default: return 'its sign-in stopped working'
  }
}
