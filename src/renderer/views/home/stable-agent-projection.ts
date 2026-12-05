import type { HomeAgent } from '../home-map-model'

export interface AgentProjection {
  mapAgents: HomeAgent[]
  asleepFolded: Record<string, number>
  asleepIdle: Record<string, number>
  foldedAgents: HomeAgent[]
  archivedTier: HomeAgent[]
}

/** Keep unchanged membership stable while inspection still recomputes the fold rules. */
export function retainAgentProjection(previous: AgentProjection | undefined, next: AgentProjection): AgentProjection {
  if (!previous) return next
  for (const key of ['mapAgents', 'foldedAgents', 'archivedTier'] as const) {
    const a = previous[key], b = next[key]
    if (a.length === b.length && a.every((agent, i) => agent === b[i])) next[key] = a
  }
  for (const key of ['asleepFolded', 'asleepIdle'] as const) {
    const a = previous[key], b = next[key]
    if (Object.keys(a).length === Object.keys(b).length && Object.keys(b).every(k => a[k] === b[k])) next[key] = a
  }
  return next
}
