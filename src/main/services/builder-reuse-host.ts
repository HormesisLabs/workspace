import { tabStore } from './tab-store'
import { ptyManager } from './pty-manager'
import { isLeadPane } from './lead-ownership'
import { routingLeadMembership } from '../../shared/lead-membership'
import { lanes } from './lanes/host'
import { spawnKeys, suggestReuse, type ReuseCandidate, type ReuseSuggestion } from './builder-reuse'

/**
 * 652 item 4: the `reuse` field of openClaudePane's reply (api-server `/api/panes`), for an agent pane an agent opens
 * fresh. Reads the project's asleep and idle agent panes and the lanes each owned; never throws (no suggestion).
 */
export function reuseSuggestionFor(input: { projectId: string | null; title?: string | null; role?: string | null; brief?: string | null; newPaneId: string; spawnerPaneId?: string | null }): { reuse: ReuseSuggestion } | null {
  try {
    const keys = spawnKeys(input)
    if (!keys.length) return null
    const owned = new Map<string, string[]>()
    for (const r of lanes().list({ project: input.projectId })) {
      const list = owned.get(r.owner.paneId) ?? []
      list.push(r.id, r.title ?? '', r.brief ?? '')
      owned.set(r.owner.paneId, list)
    }
    const rows = [...tabStore.listActiveAgentPanes(), ...(tabStore.listArchivedAgentPanes?.() ?? [])]
    const candidates: ReuseCandidate[] = rows.filter((p) => p.kind === 'claude' || p.kind === 'codex').map((p) => {
      const archived = 'archived' in p && p.archived === true
      const snap = archived ? null : ptyManager.getMoveSnapshot(p.sessionId)
      const state: ReuseCandidate['state'] = archived || p.restoringAsleep || !snap || snap.suspended ? 'asleep' : snap.state === 'idle' || snap.state === 'awaiting' ? 'idle' : 'busy'
      return {
        paneId: p.paneId, name: p.displayName, projectId: p.domainId, state,
        lead: archived ? routingLeadMembership(p) !== null : isLeadPane(p.paneId, rows),
        resumeSessionId: (p.kind === 'claude' ? p.claudeSessionId : p.codexSessionId) ?? null,
        work: [p.displayName, p.title ?? '', ...(owned.get(p.paneId) ?? [])],
        lastActivityAt: p.lastActivityMs,
      }
    })
    const reuse = suggestReuse({ projectId: input.projectId, keys, exclude: [input.newPaneId, ...(input.spawnerPaneId ? [input.spawnerPaneId] : [])] }, candidates)
    return reuse ? { reuse } : null
  } catch {
    return null
  }
}
