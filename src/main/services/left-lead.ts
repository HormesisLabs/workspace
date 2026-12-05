/** 674 r2 (review): the tree after a tab moves from `from` to `to`. An agent or the API (the approved one-time regroup)
 *  moving a helper out of Lead stamps `leftLeadAt` on it, so Home keeps it beside its lead and routing keeps it the owner
 *  of the agents it spawned (`shared/lead-membership.ts` `routingLeadMembership`). The human's own move does not: his
 *  group choice stands. A lead never gets the stamp. One pure function so `TabStore.setTabGroup`'s body names a single
 *  helper (worktree-project-host.383 runs that body with the names it binds). */
import { isLeadGroup, isLeadGroupHelper } from '../../shared/lead-membership'
import { mapLeaves, type SplitNode } from '../../shared/splitTree'

const AGENT_KINDS = new Set(['claude', 'codex', 'antigravity'])

export function leftLeadTree(tree: SplitNode, from: string | null | undefined, to: string | null | undefined, byHuman: boolean, now: number): SplitNode {
  if (byHuman || !isLeadGroup(from) || isLeadGroup(to)) return tree
  return mapLeaves(tree, (l) => AGENT_KINDS.has(l.paneKind ?? '') && !l.leftLeadAt && isLeadGroupHelper({ group: from, agentIdentity: l.agentIdentity, spawnedBy: l.spawnedByPaneId }) ? { ...l, leftLeadAt: now } : l)
}
