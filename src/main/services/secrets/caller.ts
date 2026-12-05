import { PANE_TOKEN_HEADER, sessionForPaneToken } from '../pane-token'

/**
 * 439 s1 r2 (the agent's review #3, PM ruling): WHO is calling a secrets route, and which project they act for, from the
 * pane token alone. `x-hormesis-source-pane`, the ancestor-pid header and the caller's cwd carry no authority here:
 * a request with no known token is no pane and no project, and every secrets route refuses it (routes.ts). This also
 * closes the same hole in the 306 routes, which took the project from the caller-written pane header.
 */
export interface SecretsCallerIdentity {
  paneId: string | null
  sessionId: string | null
  projectId: string | null
}

export interface SecretsCallerDeps {
  /** The pane (leaf) and tab a PTY session belongs to. */
  leafForSession(sessionId: string): { tabId: string; paneId: string } | null
  /** That tab's project. */
  projectForTab(tabId: string): string | null
}

const NOBODY: SecretsCallerIdentity = { paneId: null, sessionId: null, projectId: null }

export function secretsCallerOf(header: (name: string) => string | undefined, deps: SecretsCallerDeps): SecretsCallerIdentity {
  const sessionId = sessionForPaneToken(header(PANE_TOKEN_HEADER))
  if (!sessionId) return NOBODY
  const leaf = deps.leafForSession(sessionId)
  if (!leaf) return { ...NOBODY, sessionId }
  return { paneId: leaf.paneId, sessionId, projectId: deps.projectForTab(leaf.tabId) }
}
