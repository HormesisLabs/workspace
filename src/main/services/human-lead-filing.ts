/**
 * 674 (PM ruling 1): the Lead group alone no longer makes a lead; an agent's pane filed there without `lead:true` is a
 * helper (`shared/lead-membership.ts`). The HUMAN filing a tab under Lead (sidebar drag, the tab menu, renaming a group to
 * Lead) still means "this is a lead", so on that path each agent of the tab that is not a lead yet is promoted first
 * (`promoteLead`: user-sourced 'Lead' role, its old role and group kept for "Remove as lead"), then the group is set.
 * Agents' own regroups (`workspace.layout.setTabGroup`, the API) never promote. A side role (Codex pair, reviewer,
 * inspector) is never promoted: it is never a lead.
 */
import { isLeadGroup, isSideRole, leadMembership } from '../../shared/lead-membership'
import { leaves, type SplitNode, type LeafNode } from '../../shared/splitTree'

export interface HumanFilingStore {
  get(tabId: string): { tree: SplitNode; group?: string | null } | undefined
  promoteLead(paneId: string): unknown
  setTabGroup(tabId: string, group: string | null, opts?: { byHuman?: boolean }): unknown
}

/** The IPC path's regroup. Returns the panes it promoted. */
export function humanSetTabGroup(store: HumanFilingStore, tabId: string, group: string | null): string[] {
  const promoted: string[] = []
  const tab = isLeadGroup(group) ? store.get(tabId) : undefined
  for (const l of tab ? leaves(tab.tree) as LeafNode[] : []) {
    if (l.paneKind !== 'claude' && l.paneKind !== 'codex') continue
    if (isSideRole(l.agentIdentity) || leadMembership({ group, agentIdentity: l.agentIdentity, spawnedBy: l.spawnedByPaneId }) !== null) continue
    store.promoteLead(l.id)
    promoted.push(l.id)
  }
  // 674 r2: his own move, so a helper he moves out of Lead is not stamped `leftLeadAt`: his group choice stands.
  store.setTabGroup(tabId, group, { byHuman: true })
  return promoted
}
