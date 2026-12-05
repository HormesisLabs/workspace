/**
 * Normalized issue model — every provider (GitHub today; GitLab / Linear /
 * Jira / local-file later) maps its native shape into this so the renderer
 * and MCP layer stay provider-agnostic. Keep this the single source of truth
 * for the issue shape; providers translate INTO it, nothing translates out.
 */

export interface IssueLabel {
  name: string
  /** Hex color WITHOUT the leading '#', e.g. "d73a4a". Renderer adds it. */
  color: string
}

export interface Issue {
  /** Provider-native issue number (GitHub #41). */
  number: number
  title: string
  state: 'open' | 'closed'
  labels: IssueLabel[]
  /** Assignee logins/handles. */
  assignees: string[]
  /** Author login/handle, or null if the provider doesn't expose it. */
  author: string | null
  /** Canonical web URL — opened in the browser on click. */
  url: string
  /** ISO 8601 last-updated timestamp. */
  updatedAt: string
  /** Markdown body (may be omitted from list views for size). */
  body?: string
}

/** Why an issue list couldn't be produced — drives friendly empty-states. */
export type IssuesUnavailableReason =
  | 'no-project-path' // project has no folder on disk
  | 'no-provider' // folder isn't a recognized issue source (e.g. not a GitHub repo)
  | 'cli-missing' // the provider's CLI (gh) isn't installed
  | 'auth' // CLI present but not authenticated
  | 'error' // anything else (network, parse, timeout)

export interface IssueListResult {
  ok: boolean
  /** Provider id that handled this, or null when unavailable. */
  provider: string | null
  /** Human-facing source identifier, e.g. "alexmo/BirdBite". */
  repo: string | null
  issues: Issue[]
  /** Set when ok=false — drives the empty-state copy + any CTA. */
  reason?: IssuesUnavailableReason
  /** Optional detail string for the reason (e.g. the gh stderr line). */
  detail?: string
}
