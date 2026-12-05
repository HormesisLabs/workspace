/**
 * Codex plan usage, account-level: the newest `rate_limits` Codex wrote into
 * any rollout under a Codex home (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`),
 * whether or not a Codex pane is open.
 *
 * The field is UNDOCUMENTED by OpenAI. It is only ever shown as Codex reported
 * it; a missing or changed shape is `unknown`, never a guess. One reading per
 * Codex home, so two homes are two chips. The account is what `codex login status` says (206, `login`), plus —
 * for a ChatGPT login only — the id_token's email claim (212, main/services/codex-auth-email.ts, the one reader
 * of auth.json).
 */
export interface CodexUsageWindow {
  windowMinutes: number
  /** 0-100, `rate_limits.<primary|secondary>.used_percent`. */
  usedPercent: number
  /** Unix epoch SECONDS, null when absent. */
  resetsAt: number | null
  /** The reset time has passed: the percentage belongs to a finished window. */
  expired: boolean
}

export type CodexUsageUnknown =
  /** No rollout under this home carries a `rate_limits` field yet. */
  | 'no-reading'
  /** The newest `rate_limits` is null (e.g. an API-key login). */
  | 'no-limits'
  /** The newest `rate_limits` does not have the shape we know. */
  | 'unparsable'

export interface CodexUsageHome {
  /** "codex" for ~/.codex, "codex-work" for ~/.codex-work, "CODEX_HOME" for the env override. */
  label: string
  /** Display path, `~`-relative. */
  dir: string
  reading:
    | {
        ok: true
        source: 'codex-rollout-undocumented'
        /** The rollout line's own timestamp (epoch ms), never the file mtime. */
        observedAt: number
        /** Older than CODEX_USAGE_STALE_MS, or every window expired. */
        stale: boolean
        planType: string | null
        limitId: string | null
        credits?: { hasCredits: boolean | null; unlimited: boolean | null; balance: number | null }
        windows: CodexUsageWindow[]
      }
    | { ok: false; why: CodexUsageUnknown; observedAt: number | null }
  /** 264: the home Workspace's Codex panes run on (the app's $CODEX_HOME, else ~/.codex — no pane sets its own).
   *  Its chip counts the Codex agents; other homes have none. Absent (older main): the count is not shown. */
  agentsHere?: boolean
  /** 206: who is signed in there, from `codex login status`; 212: its email from the id_token claim. Absent: not asked. */
  login?: CodexLogin
}

/**
 * 206 (PM ruling): the account of a Codex home, as `codex login status` states it — the CLI reads its own
 * credentials (212: only codex-auth-email.ts opens auth.json, for the email claim). Only this parsed kind leaves main: the raw output is dropped unread
 * beyond the match, because an API-key login prints a (masked) key.
 */
export type CodexLogin =
  | { kind: 'email'; email: string }
  /** "Logged in using ChatGPT": signed in, and the CLI does not say as whom. */
  | { kind: 'chatgpt' }
  | { kind: 'api-key' }
  | { kind: 'signed-out' }
  /** The CLI was not found, failed, timed out, or said something this version does not know. */
  | { kind: 'unknown' }

/** At most one `codex login status` per home per this long (PM: "cached; at most once per 10 min"). */
export const CODEX_LOGIN_TTL_MS = 10 * 60_000

export interface CodexUsageSnapshot {
  /** Homes that have a sessions folder; empty when Codex was never run here. */
  homes: CodexUsageHome[]
  checkedAt: number
}

/** Same freshness rule as the Claude statusLine reading. */
export const CODEX_USAGE_STALE_MS = 10 * 60_000

export const CODEX_USAGE_IPC = { read: 'codex-usage:read' } as const
