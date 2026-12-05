import { leaves } from '../../../shared/splitTree'
import type { SplitNode } from '../../../shared/splitTree'

/** Sleeping/suspended leaves remain on the map; only explicit archived-tier leaves leave it. */
export function protectedSessions(tabs: readonly { tree: SplitNode; group?: string | null }[]): Set<string> {
  const sessions = new Set<string>()
  for (const tab of tabs) for (const pane of leaves(tab.tree)) {
    const role = `${tab.group ?? ''} ${pane.agentIdentity?.role ?? ''}`
    if (pane.claudeSessionId && (!pane.archived?.archivedTierAt || pane.mainLead || pane.fleetRole === 'chief' || /\b(lead|consultant)\b/i.test(role))) sessions.add(pane.claudeSessionId)
  }
  return sessions
}
