import { execFile } from 'child_process'
import { promisify } from 'util'
import { delimiter } from 'path'
import type { Issue } from '../../../shared/issues'
import type { IssueProvider, ProviderConfig, ListOptions } from './types'
import { ProviderError } from './types'
import { getLogger } from '../logger'

const execFileAsync = promisify(execFile)
const logger = getLogger('issues:github')

/**
 * When the app is launched from Finder/LaunchServices its PATH is the bare
 * `/usr/bin:/bin:/usr/sbin:/sbin` — homebrew's `/opt/homebrew/bin` (where
 * `gh` lives on Apple Silicon) is absent, so `gh`/`git` wouldn't resolve.
 * Prepend the usual locations to whatever PATH we did inherit.
 */
function augmentedEnv(): NodeJS.ProcessEnv {
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
  const current = process.env.PATH ?? ''
  const merged = [...extra, ...current.split(delimiter)].filter(Boolean)
  // De-dupe while preserving order.
  const seen = new Set<string>()
  const path = merged.filter((p) => (seen.has(p) ? false : (seen.add(p), true))).join(delimiter)
  return { ...process.env, PATH: path }
}

// The authenticated `gh` user's login, resolved once and cached for the
// process lifetime. Drives the issue views' "mine + unassigned" default filter.
let cachedLogin: string | null = null

/** Login of the signed-in `gh` user, or null when `gh` is missing / not
 *  authenticated. Successful lookups are cached; failures aren't, so a later
 *  `gh auth login` is picked up on the next call. */
export async function getCurrentGithubUser(): Promise<string | null> {
  if (cachedLogin) return cachedLogin
  try {
    const { stdout } = await execFileAsync('gh', ['api', 'user', '--jq', '.login'], {
      env: augmentedEnv(),
      timeout: 10000,
    })
    cachedLogin = stdout.trim() || null
    return cachedLogin
  } catch {
    return null
  }
}

/** Parse `owner/repo` out of any github remote URL form. */
export function parseGithubRepo(remoteUrl: string): string | null {
  const url = remoteUrl.trim()
  // git@github.com:owner/repo.git  |  https://github.com/owner/repo(.git)(/)
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url)
  if (!m) return null
  return `${m[1]}/${m[2]}`
}

export const githubProvider: IssueProvider = {
  id: 'github',

  async detect(projectPath: string): Promise<ProviderConfig | null> {
    try {
      const { stdout } = await execFileAsync('git', ['-C', projectPath, 'remote', 'get-url', 'origin'], {
        env: augmentedEnv(),
        timeout: 5000,
      })
      const repo = parseGithubRepo(stdout)
      return repo ? { provider: 'github', repo } : null
    } catch {
      // No git, no origin, or not a repo → this provider doesn't apply.
      return null
    }
  },

  async list(config: ProviderConfig, opts: ListOptions): Promise<Issue[]> {
    const fields = 'number,title,state,labels,assignees,author,url,updatedAt,body'
    let stdout: string
    try {
      const res = await execFileAsync(
        'gh',
        [
          'issue',
          'list',
          '--repo',
          config.repo,
          '--state',
          opts.state,
          '--limit',
          String(opts.limit),
          '--json',
          fields,
        ],
        { env: augmentedEnv(), timeout: 20000, maxBuffer: 16 * 1024 * 1024 },
      )
      stdout = res.stdout
    } catch (err: unknown) {
      const e = err as { code?: string | number; stderr?: string; message?: string }
      const stderr = (e.stderr ?? '').toLowerCase()
      // execFile sets code 'ENOENT' when the binary isn't on PATH.
      if (e.code === 'ENOENT') {
        throw new ProviderError('cli-missing', 'GitHub CLI (`gh`) is not installed')
      }
      if (stderr.includes('auth') || stderr.includes('not logged in') || stderr.includes('gh auth login')) {
        throw new ProviderError('auth', 'GitHub CLI is not authenticated — run `gh auth login`')
      }
      logger.warn(`gh issue list failed for ${config.repo}: ${e.stderr ?? e.message}`)
      throw new ProviderError('error', e.stderr?.trim() || e.message || 'gh issue list failed')
    }

    let raw: unknown
    try {
      raw = JSON.parse(stdout)
    } catch {
      throw new ProviderError('error', 'could not parse gh output')
    }
    if (!Array.isArray(raw)) return []

    return raw.map((r) => normalizeGithubIssue(r as GhIssue))
  },
}

interface GhIssue {
  number: number
  title: string
  state: string
  labels?: Array<{ name?: string; color?: string }>
  assignees?: Array<{ login?: string }>
  author?: { login?: string } | null
  url: string
  updatedAt: string
  body?: string
}

function normalizeGithubIssue(r: GhIssue): Issue {
  return {
    number: r.number,
    title: r.title,
    state: String(r.state).toLowerCase() === 'closed' ? 'closed' : 'open',
    labels: (r.labels ?? [])
      .filter((l) => l.name)
      .map((l) => ({ name: l.name as string, color: l.color ?? '888888' })),
    assignees: (r.assignees ?? []).map((a) => a.login).filter((x): x is string => !!x),
    author: r.author?.login ?? null,
    url: r.url,
    updatedAt: r.updatedAt,
    body: r.body || undefined,
  }
}
