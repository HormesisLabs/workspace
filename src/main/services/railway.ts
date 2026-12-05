import { getRailwayToken } from './settings'
import { getLogger } from './logger'
import { FEATURES } from '../../shared/feature-flags'

/**
 * Minimal Railway GraphQL client. Ported from an earlier internal
 * backend/app/providers/railway.py with the v1 surface the workspace
 * needs: list projects (for the link picker), list deployments (for the
 * status badge + popover), get deploy logs (for an "open logs" link).
 *
 * Mature features deferred to v2: redeploy/rollback, build/http logs,
 * webhook verify+parse, health metrics. The methods are there in
 * the earlier client — port when needed.
 */

const logger = getLogger('railway')
export const RAILWAY_NOT_IN_BUILD = 'Railway is not part of this build'
const GQL_URL = 'https://backboard.railway.com/graphql/v2'
const CACHE_TTL_MS = 30_000

// Per-token 429 backoff. The Railway API is rate-limited per token; when
// we hit a 429 the response carries Retry-After. We snooze that token
// for at least that many seconds + jitter before the next call.
const rateLimitedUntil = new Map<string, number>()
// Response cache keyed by (query, vars, token-prefix). Mirrors the earlier client's.
const responseCache = new Map<string, { fetchedAt: number; result: unknown }>()

interface GqlOpts {
  skipBackoff?: boolean
  cache?: boolean
}

async function gql<T>(
  query: string,
  variables: Record<string, unknown> = {},
  opts: GqlOpts = {},
): Promise<T> {
  // G1 A10: README says the public build has no Railway integration. Every Railway request (Settings, the project
  // badge, the MCP tools) passes here, so the public build refuses before a token is read or a request is made.
  if (!FEATURES.founderTools) throw new Error(RAILWAY_NOT_IN_BUILD)
  const token = await getRailwayToken()
  if (!token) throw new Error('Railway token not configured')

  const cacheKey = `${query}::${JSON.stringify(variables)}::${token.slice(0, 8)}`
  if (opts.cache !== false) {
    const cached = responseCache.get(cacheKey)
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return cached.result as T
    }
  }

  if (!opts.skipBackoff) {
    const until = rateLimitedUntil.get(token)
    if (until && Date.now() < until) {
      throw new Error(`Railway rate-limited; retry after ${new Date(until).toISOString()}`)
    }
  }

  const resp = await fetch(GQL_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  })

  if (resp.status === 429) {
    const retryAfter = Number(resp.headers.get('retry-after') ?? '60')
    const until = Date.now() + (retryAfter + 5) * 1000
    rateLimitedUntil.set(token, until)
    throw new Error(`Railway 429; backing off until ${new Date(until).toISOString()}`)
  }
  if (!resp.ok) {
    const text = await resp.text().catch(() => '')
    throw new Error(`Railway HTTP ${resp.status}: ${text.slice(0, 200)}`)
  }
  const json = (await resp.json()) as { data?: T; errors?: Array<{ message: string }> }
  if (json.errors && json.errors.length > 0) {
    throw new Error(`Railway GraphQL errors: ${json.errors.map((e) => e.message).join('; ')}`)
  }
  if (json.data === undefined) throw new Error('Railway response missing data field')

  if (opts.cache !== false) {
    responseCache.set(cacheKey, { fetchedAt: Date.now(), result: json.data })
  }
  return json.data
}

// ── Types ─────────────────────────────────────────────────────────────

export type DeployStatus =
  | 'SUCCESS' | 'FAILED' | 'CRASHED'
  | 'DEPLOYING' | 'BUILDING' | 'REMOVING' | 'REMOVED'
  | 'INITIALIZING' | 'WAITING' | 'QUEUED' | 'SKIPPED'

export interface RailwayProject {
  id: string
  name: string
  services: Array<{ id: string; name: string }>
  environments: Array<{ id: string; name: string }>
}

export interface RailwayDeployment {
  id: string
  status: DeployStatus
  createdAt: string
  staticUrl: string | null
  meta: Record<string, unknown> | null
}

// ── Methods ───────────────────────────────────────────────────────────

/**
 * List every project the token has access to, with services + environments
 * shallowly nested so the renderer can build a picker without further
 * round-trips. Uses Railway's `me { projects }` query (single-token scope).
 */
export async function listProjects(): Promise<RailwayProject[]> {
  const data = await gql<{
    me: {
      projects: {
        edges: Array<{
          node: {
            id: string
            name: string
            services: { edges: Array<{ node: { id: string; name: string } }> }
            environments: { edges: Array<{ node: { id: string; name: string } }> }
          }
        }>
      }
    }
  }>(`
    query Projects {
      me {
        projects {
          edges {
            node {
              id
              name
              services { edges { node { id name } } }
              environments { edges { node { id name } } }
            }
          }
        }
      }
    }
  `)

  return data.me.projects.edges.map((e) => ({
    id: e.node.id,
    name: e.node.name,
    services: e.node.services.edges.map((s) => s.node),
    environments: e.node.environments.edges.map((s) => s.node),
  }))
}

/**
 * Recent deployments for a (project, service, environment) triple.
 * Returns newest first. The workspace's status badge consumes the head
 * of this list; the popover shows the next 4–9.
 */
export async function listDeployments(opts: {
  projectId: string
  serviceId: string
  environmentId?: string | null
  limit?: number
}): Promise<RailwayDeployment[]> {
  const limit = opts.limit ?? 10
  const variables: Record<string, unknown> = {
    projectId: opts.projectId,
    serviceId: opts.serviceId,
    first: limit,
  }
  if (opts.environmentId) variables.environmentId = opts.environmentId

  const data = await gql<{
    deployments: {
      edges: Array<{
        node: {
          id: string
          status: DeployStatus
          createdAt: string
          staticUrl: string | null
          meta: Record<string, unknown> | null
        }
      }>
    }
  }>(
    `
    query Deployments($projectId: String!, $serviceId: String!, $environmentId: String, $first: Int) {
      deployments(
        input: {
          projectId: $projectId,
          serviceId: $serviceId,
          environmentId: $environmentId
        },
        first: $first
      ) {
        edges {
          node {
            id
            status
            createdAt
            staticUrl
            meta
          }
        }
      }
    }
  `,
    variables,
  )
  return data.deployments.edges.map((e) => e.node)
}

/** Latest deployment status for the badge — convenience wrapper. */
export async function getStatus(opts: {
  projectId: string
  serviceId: string
  environmentId?: string | null
}): Promise<{
  status: DeployStatus | 'UNKNOWN'
  deployedAt: string | null
  url: string | null
} | null> {
  try {
    const deps = await listDeployments({ ...opts, limit: 1 })
    if (deps.length === 0) return { status: 'UNKNOWN', deployedAt: null, url: null }
    const d = deps[0]
    return { status: d.status, deployedAt: d.createdAt, url: d.staticUrl }
  } catch (err) {
    logger.debug(`getStatus failed: ${err}`)
    return null
  }
}

/** Drop cached responses + 429 backoffs. Used by the settings UI after
 *  the token changes so the next call doesn't hit a stale cache. */
export function resetRailwayCache(): void {
  responseCache.clear()
  rateLimitedUntil.clear()
}
