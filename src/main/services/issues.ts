import type { IssueListResult } from '../../shared/issues'
import type { IssueProvider, ListOptions, ProviderConfig } from './issue-providers/types'
import { ProviderError } from './issue-providers/types'
import { githubProvider, getCurrentGithubUser } from './issue-providers/github'
import { getLogger } from './logger'

const logger = getLogger('issues')

/**
 * Issue-tracking orchestrator. Holds the ordered list of providers, resolves
 * which one applies to a project folder, and caches results briefly (issue
 * fetches shell out to `gh` over the network). Adding a source = push another
 * IssueProvider here; everything downstream (API, IPC, view, MCP) is generic.
 */

// Ordered: first provider whose detect() returns a config wins. GitHub today;
// append GitLab / Linear / local-file providers here as they're built.
const PROVIDERS: IssueProvider[] = [githubProvider]

interface CacheEntry {
  at: number
  result: IssueListResult
}
const cache = new Map<string, CacheEntry>()
const TTL_MS = 60_000

function cacheKey(projectPath: string, opts: ListOptions): string {
  return `${projectPath}::${opts.state}::${opts.limit}`
}

/** Login of the signed-in issue-provider user (GitHub `gh` today), or null.
 *  The renderer uses it to default the issue lists to "mine + unassigned". */
export async function getCurrentUser(): Promise<string | null> {
  return getCurrentGithubUser()
}

export interface ListIssuesParams {
  projectPath: string | null
  state?: 'open' | 'closed' | 'all'
  limit?: number
  /** Bypass the 60s cache (the pane's Refresh button). */
  force?: boolean
}

export async function listIssuesForProject(params: ListIssuesParams): Promise<IssueListResult> {
  const { projectPath } = params
  if (!projectPath) {
    return { ok: false, provider: null, repo: null, issues: [], reason: 'no-project-path' }
  }
  const opts: ListOptions = { state: params.state ?? 'open', limit: params.limit ?? 100 }
  const key = cacheKey(projectPath, opts)

  if (!params.force) {
    const hit = cache.get(key)
    // Avoid Date.now() drift concerns — this is a soft TTL, monotonic enough.
    if (hit && Date.now() - hit.at < TTL_MS) return hit.result
  }

  // Resolve the provider once (detection is cheap: a `git remote` read).
  let provider: IssueProvider | null = null
  let config: ProviderConfig | null = null
  for (const p of PROVIDERS) {
    const c = await p.detect(projectPath)
    if (c) {
      provider = p
      config = c
      break
    }
  }
  if (!provider || !config) {
    const result: IssueListResult = {
      ok: false,
      provider: null,
      repo: null,
      issues: [],
      reason: 'no-provider',
    }
    cache.set(key, { at: Date.now(), result })
    return result
  }

  try {
    const issues = await provider.list(config, opts)
    const result: IssueListResult = {
      ok: true,
      provider: provider.id,
      repo: config.repo,
      issues,
    }
    cache.set(key, { at: Date.now(), result })
    return result
  } catch (err) {
    const pe = err instanceof ProviderError ? err : null
    const result: IssueListResult = {
      ok: false,
      provider: provider.id,
      repo: config.repo,
      issues: [],
      reason: pe?.reason ?? 'error',
      detail: pe?.message ?? (err instanceof Error ? err.message : String(err)),
    }
    // Cache failures too (briefly) so a missing `gh` doesn't hammer exec on
    // every render; the Refresh button (force) bypasses it.
    cache.set(key, { at: Date.now(), result })
    logger.warn(`listIssuesForProject(${config.repo}) → ${result.reason}: ${result.detail}`)
    return result
  }
}
