/**
 * Claude plan usage observed through an opt-in, chained Claude Code statusLine.
 *
 * Each reading belongs to ONE Claude session: Claude Code reports the plan
 * windows as that session last saw them after an API response. Readings are
 * never summed or merged across sessions; which session (or profile) a chip
 * speaks for is the renderer's decision, same rule as the Codex quota path.
 */
export type ClaudePlanWindowKind = 'five_hour' | 'seven_day'

export interface ClaudePlanUsageWindow {
  kind: ClaudePlanWindowKind
  windowMinutes: number
  /** 0-100, as reported by Claude Code (`rate_limits.<window>.used_percentage`). */
  usedPercent: number
  /** Unix epoch SECONDS (`rate_limits.<window>.resets_at`), null when absent. */
  resetsAt: number | null
  /** The reset time has passed: the percentage belongs to a finished window. */
  expired: boolean
}

export interface ClaudePlanUsageQuota {
  source: 'claude-statusline'
  /** Hash of the reporting process's config directory. Absent on legacy cache entries. */
  accountKey?: string
  sessionId: string
  /** When the statusLine ran with these values (script clock, same machine). */
  observedAt: number
  /** Older than 10 minutes, or any window expired. */
  stale: boolean
  windows: ClaudePlanUsageWindow[]
}

export type ClaudeStatusLineInstall =
  | 'not-installed'
  | 'installed'
  /** Our entry is gone or replaced by the user while the setting says enabled. */
  | 'drifted'
  | 'error'

export interface ClaudePlanUsageStatus {
  /** The Workspace setting ("Show Claude plan usage"). Off by default. */
  enabled: boolean
  install: ClaudeStatusLineInstall
  /** A pre-existing user statusLine is being chained (its output is shown unchanged). */
  chained: boolean
}

export type ClaudePlanUsageSetResult =
  | { ok: true; status: ClaudePlanUsageStatus }
  | { ok: false; error: string; status: ClaudePlanUsageStatus }

/** Renderer → main. Kept here (not ipc-channels.ts) so this change stays additive. */
export const CLAUDE_PLAN_USAGE_IPC = {
  status: 'claude-plan-usage:status',
  setEnabled: 'claude-plan-usage:set-enabled',
} as const
