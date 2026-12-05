/** 717 (follow-up 680): the folders that stop a reclaim. A pane that is awake holds its folder (and its tab's). An
 *  archived pane has no process and its tree can be restored, so it holds it only while it is a party to an open lane. */
export function reclaimCwds(tabs: Array<{ cwd?: string; leaves: Array<{ id: string; cwd?: string; archived: boolean }> }>, openParties: ReadonlySet<string>): string[] {
  const out = new Set<string>()
  for (const tab of tabs) {
    for (const leaf of tab.leaves) {
      if (leaf.archived && !openParties.has(leaf.id)) continue
      const cwd = leaf.cwd ?? tab.cwd
      if (cwd) out.add(cwd)
      if (!leaf.archived && tab.cwd) out.add(tab.cwd)
    }
  }
  return [...out]
}
