/**
 * 318: a pane's identity never changes under anyone.
 *
 * The PANE id (`LeafNode.id`) is the identity: minted once, never re-keyed, the key everywhere in the UI and the API.
 * The PTY `sessionId` is a process handle: every respawn (restore at app start, a 308 budget sleep and wake, archive
 * and unarchive, resume, an account move, a restart) spawns a fresh PTY under a fresh id. Leads, ledgers, judge cards
 * and questions wrote the id down when they saw it, so every id a pane ever had stays an ALIAS of that pane for the
 * pane's lifetime: the leaf carries its former ids in its persisted tree (so they survive an app restart too) and every
 * addressing path resolves them.
 *
 * Addressing only. Process ownership (a late exit or output of a dead PTY, hook callers) stays exact on the CURRENT
 * id: an alias must never let a dead process act on the pane's new one.
 */

/** Former PTY ids kept per pane, newest last. A pane cycling sleep/wake every few minutes for weeks stays bounded;
 *  the oldest drop first (an id that old belongs to a record nobody still acts on). ~4.6 KB per leaf at most. */
export const MAX_FORMER_SESSION_IDS = 128

export interface SessionHistoryLeaf {
  id: string
  sessionId: string
  formerSessionIds?: string[]
  paneKind?: string
}

/**
 * The leaf patch for a respawn: the new PTY id, and the old one moved into the pane's alias history. The ONE place a
 * leaf's sessionId is replaced (tab-store `respawnIdentity`). A view pane's sessionId is its pane id (no PTY), never
 * an alias; an unchanged id records nothing.
 */
export function nextSessionHistory(leaf: SessionHistoryLeaf, sessionId: string): { sessionId: string; formerSessionIds?: string[] } {
  const prior = leaf.formerSessionIds ?? []
  const old = leaf.sessionId
  if (!old || old === sessionId || old === leaf.id || leaf.paneKind === 'view') {
    const kept = prior.filter(id => id !== sessionId)
    return kept.length ? { sessionId, formerSessionIds: kept } : { sessionId }
  }
  const next = [...prior.filter(id => id !== old && id !== sessionId), old]
  return { sessionId, formerSessionIds: next.length > MAX_FORMER_SESSION_IDS ? next.slice(next.length - MAX_FORMER_SESSION_IDS) : next }
}

/** Every PTY id this pane has had, current first. */
export function sessionIdsOf(leaf: Pick<SessionHistoryLeaf, 'sessionId' | 'formerSessionIds'>): string[] {
  return [leaf.sessionId, ...[...(leaf.formerSessionIds ?? [])].reverse()].filter((id): id is string => !!id)
}

/** How `id` names this pane: its pane id, its current PTY, or one of its former PTYs. Null when it does not. */
export function leafIdMatch(leaf: Pick<SessionHistoryLeaf, 'id' | 'sessionId' | 'formerSessionIds'>, id: string): 'paneId' | 'sessionId' | 'formerSessionId' | null {
  if (!id) return null
  if (leaf.id === id) return 'paneId'
  if (leaf.sessionId === id) return 'sessionId'
  return leaf.formerSessionIds?.includes(id) ? 'formerSessionId' : null
}

/**
 * Resolve any id to a pane id over a set of leaves: a pane id or a CURRENT PTY id wins over a former one (a PTY id is a
 * uuid, so a collision means a stale record, and the live owner is the one meant). Exact matches only.
 */
export function resolvePaneIdAmong<L extends Pick<SessionHistoryLeaf, 'id' | 'sessionId' | 'formerSessionIds'>>(all: Iterable<L>, id: string): { leaf: L; via: 'paneId' | 'sessionId' | 'formerSessionId' } | null {
  const want = id?.trim()
  if (!want) return null
  let former: L | null = null
  for (const leaf of all) {
    const via = leafIdMatch(leaf, want)
    if (via === 'paneId' || via === 'sessionId') return { leaf, via }
    if (via === 'formerSessionId' && !former) former = leaf
  }
  return former ? { leaf: former, via: 'formerSessionId' } : null
}
