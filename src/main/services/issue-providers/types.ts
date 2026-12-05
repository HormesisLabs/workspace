import type { Issue, IssuesUnavailableReason } from '../../../shared/issues'

/** What a provider resolved from a project path — enough to fetch issues. */
export interface ProviderConfig {
  /** Provider id, e.g. 'github'. */
  provider: string
  /** Human/source identifier, e.g. 'alexmo/BirdBite'. */
  repo: string
}

export interface ListOptions {
  state: 'open' | 'closed' | 'all'
  /** Max issues to fetch. Keeps a runaway repo from flooding the pane. */
  limit: number
}

/** A provider raises this so the orchestrator can map to a friendly reason. */
export class ProviderError extends Error {
  constructor(
    public reason: IssuesUnavailableReason,
    message: string,
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}

/**
 * An issue source. v1 ships GitHub (via the `gh` CLI). The interface is the
 * whole point: GitLab (`glab`), Linear/Jira (HTTP), or a local `TODO.md`
 * parser drop in by implementing `detect` + `list` — nothing else changes.
 */
export interface IssueProvider {
  id: string
  /** Inspect a project folder; return a config if this provider applies,
   *  else null (so the orchestrator tries the next provider). */
  detect(projectPath: string): Promise<ProviderConfig | null>
  /** Fetch issues for a config. Throw ProviderError for known failure modes. */
  list(config: ProviderConfig, opts: ListOptions): Promise<Issue[]>
}
