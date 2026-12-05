/** 674 r2 (review): where a context-cap successor comes from. It inherits its predecessor's creator (none for a pane the
 *  human made), never the predecessor itself: a lead the human filed under Lead is still his after a rotation
 *  (`shared/lead-membership.ts` reads "no creator" as his filing), and a helper stays its lead's helper. It is not the
 *  human opening a pane, so no "you engaged here" stamp (`openedBy: 'agent'`). */
export function successorOrigin(predecessor: { spawnedByPaneId?: string }): { spawnedByPaneId?: string; openedBy: 'agent' } {
  return { ...(predecessor.spawnedByPaneId ? { spawnedByPaneId: predecessor.spawnedByPaneId } : {}), openedBy: 'agent' }
}
