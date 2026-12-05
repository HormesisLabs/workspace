/**
 * 222: address an agent pane by ANY of its ids, and find one without the full
 * roster.
 *
 * queueInput used to accept only the PTY session id: a paneId or a Claude
 * conversation id answered "no PTY session", and the only way to learn the PTY
 * id was `agents.list`, ~600 KB on this fleet — too big for an agent's context.
 * Pure: the caller passes the rows (tab-store's active + archived agent panes).
 */

export interface TargetPane {
  sessionId: string
  paneId: string
  /** 318: every PTY id the pane had before its current one. Each still addresses it for the pane's lifetime. */
  formerSessionIds?: string[]
  claudeSessionId: string | null
  codexSessionId: string | null
  kind: string
  displayName: string
  title: string | null
  tabTitle: string
  group: string | null
  domainId: string | null
  cwd?: string
  archived?: true
}

export type TargetVia = 'sessionId' | 'paneId' | 'claudeSessionId' | 'codexSessionId' | 'formerSessionId'

/**
 * The PTY session id behind `id`, which may be a PTY session id, a pane id, or
 * the pane's Claude / Codex conversation id. Exact matches only: a prefix could
 * name two panes, and typing into the wrong one is worse than an error. A live
 * pane wins over an archived one holding the same conversation.
 *
 * 318: an id the pane HAD (its PTY before a restore, sleep/wake, unarchive, resume, account move or restart) is an
 * alias for the pane's lifetime, tried last: it answers the pane's CURRENT PTY id, never the dead one.
 */
export function resolveAgentTarget(id: string, panes: TargetPane[]): { sessionId: string; via: TargetVia; paneId: string } | undefined {
  const want = id.trim()
  if (!want) return undefined
  const order = [...panes.filter(p => !p.archived), ...panes.filter(p => p.archived)]
  for (const via of ['sessionId', 'paneId', 'claudeSessionId', 'codexSessionId'] as const) {
    const hit = order.find(p => p[via] === want)
    if (hit) return { sessionId: hit.sessionId, via, paneId: hit.paneId }
  }
  const former = order.find(p => p.formerSessionIds?.includes(want))
  return former ? { sessionId: former.sessionId, via: 'formerSessionId', paneId: former.paneId } : undefined
}

/** 239 (QA-27): the 404 for an id no pane has — which id queueInput wants and where to get it. */
export function unknownTargetError(id: string): string {
  return `no agent pane with id ${id} (tried every PTY session id a pane has had, pane and conversation ids). queueInput wants the pane's PTY \`sessionId\` or, better, its \`paneId\`, which never changes (a PTY id is re-minted by every restart, sleep/wake or account move): both are on its row in workspace.agents.list, and workspace.agents.find finds one by title.`
}

/** 239 (QA-27): an id that names a pane whose terminal is not running — never the inbox's bare "no PTY session". */
export function noTerminalError(paneId: string, sessionId: string): string {
  return `pane ${paneId} has no running terminal (session ${sessionId} is restoring, or was closed since it was listed); nothing was typed. Retry in a few seconds, or check its row in workspace.agents.list.`
}

/** 241: the pane's agent has exited — say so, and what to do (never "never became ready"). */
export function exitedAgentError(name: string): string {
  return `${name}'s agent has exited; nothing was typed. Restart it (open its pane) or pick another agent.`
}

export interface AgentFindQuery { title?: string; name?: string; paneId?: string; id?: string; project?: string }
export interface AgentFindRow { sessionId: string; paneId: string; name: string; title: string | null; group: string | null; projectId: string | null; kind: string; archived: boolean; needs?: string; folder?: string; needsDetail?: string }

/** At most `limit` compact rows. Ids match exactly (any id kind); title/name are case-insensitive substrings. */
/** 415: `setupNeed` says when a live pane sits on a setup screen only the human can clear (agent-setup-need). */
export function findAgents(panes: TargetPane[], q: AgentFindQuery, limit = 10, setupNeed?: (pane: TargetPane) => { needs: string; folder?: string; needsDetail: string } | null): { matched: number; agents: AgentFindRow[] } {
  const norm = (s: string | null | undefined) => (s ?? '').toLowerCase()
  const text = norm(q.title ?? q.name).trim()
  const id = (q.paneId ?? q.id ?? '').trim()
  const project = norm(q.project).trim()
  const hits = panes.filter(p => {
    if (id && ![p.sessionId, p.paneId, p.claudeSessionId, p.codexSessionId].includes(id) && !p.formerSessionIds?.includes(id)) return false
    if (project && norm(p.domainId) !== project) return false
    if (text && ![p.displayName, p.title, p.tabTitle].some(s => norm(s).includes(text))) return false
    return !!(id || text || project)
  })
  // Live first: an archived pane is a wake, not a conversation partner.
  hits.sort((a, b) => Number(!!a.archived) - Number(!!b.archived))
  return {
    matched: hits.length,
    agents: hits.slice(0, limit).map(p => ({ sessionId: p.sessionId, paneId: p.paneId, name: p.displayName, title: p.title, group: p.group, projectId: p.domainId, kind: p.kind, archived: !!p.archived, ...((!p.archived && setupNeed?.(p)) || {}) })),
  }
}
