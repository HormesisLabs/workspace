import { leaves, type LeafNode, type SplitNode } from './splitTree'

/**
 * 514: the archive TIER stamps (`archived.archivedTierAt`) and the main-lead pick (`leaf.mainLead`) travel to the renderer
 * on their own channel, not inside tab rows. The tier pass stamps ~1,161 asleep panes at once; as tab rows that was one
 * 1,161-row reconcile in which every whole-tabs-map subscriber re-rendered (the dock's worst key, 508 FINDINGS §5). Only
 * the sidebar's Archived filing and Home's sleepers read these fields.
 *
 * Main keeps them in the leaf (DB row and snapshot unchanged). For every tab it touches it sends that tab's FULL
 * projection: every pane id it holds, with the stamps it carries now. A pane listed without a stamp clears it. So the
 * renderer's tier store is fed by one ordered channel (plus the snapshot at hydrate) and never by tab rows, whose fetch
 * can land after a newer projection: whatever order rows and projections arrive in, the last projection wins.
 */
export interface TabTiers {
  tabId: string
  /** Every pane id in the tab now. A listed pane without a stamp below has none. */
  panes: string[]
  /** paneId -> archivedTierAt */
  tierAt: Record<string, number>
  /** pane ids main picked as their project's main lead */
  mainLeads: string[]
}

function safeLeaves(tree: SplitNode | null | undefined): LeafNode[] {
  try { return tree ? leaves(tree) : [] } catch { return [] }
}

export function tabTiersOf(tab: { id: string; tree?: SplitNode | null }): TabTiers {
  const out: TabTiers = { tabId: tab.id, panes: [], tierAt: {}, mainLeads: [] }
  for (const l of safeLeaves(tab.tree)) {
    out.panes.push(l.id)
    if (l.archived?.archivedTierAt) out.tierAt[l.id] = l.archived.archivedTierAt
    if (l.mainLead) out.mainLeads.push(l.id)
  }
  return out
}

function stripNode(node: SplitNode): SplitNode {
  if (node.kind === 'branch') {
    const a = stripNode(node.a), b = stripNode(node.b)
    return a === node.a && b === node.b ? node : { ...node, a, b }
  }
  if (!node.mainLead && !node.archived?.archivedTierAt) return node
  const { mainLead: _lead, ...leaf } = node
  if (leaf.archived?.archivedTierAt) {
    const { archivedTierAt: _at, ...archived } = leaf.archived
    return { ...leaf, archived }
  }
  return leaf
}

/** The row without the two stamps (the same object when it carries none): what the renderer's tabs map holds. */
export function withoutTiers<T extends { tree: SplitNode }>(tab: T): T {
  if (!tab?.tree) return tab
  const tree = stripNode(tab.tree)
  return tree === tab.tree ? tab : { ...tab, tree }
}

/** T-X9K1PJ: main sends tier projections in ordered slices of this many tabs … */
export const TIERS_SLICE = 128
/** … this far apart, so each slice is its own commit behind the sidebar's deferred read (r2, Opus S1). */
export const TIERS_SLICE_GAP_MS = 120
