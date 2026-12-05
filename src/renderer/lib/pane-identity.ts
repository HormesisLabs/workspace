/**
 * 318: the renderer's ONE place for "which pane is this?".
 *
 * A pane's identity is its paneId. Its PTY sessionId is a process handle re-minted by every respawn (restore, a 308
 * budget sleep and wake, unarchive, resume, an account move, a restart), and a record that wrote one down (a ledger
 * endpoint, a judge or question owner, a lead id) keeps the old one. Selection, cards, the dock and Work therefore key
 * on `cardKey` and look agents up with `findAgentByAnyId`, never on a raw sessionId: pane-identity.guard.test.ts fails
 * any selection or card code that does.
 */
import { leafIdMatch } from '../../shared/pane-identity'

export interface IdentifiedAgent {
  paneId?: string
  sessionId: string
  /** The pane's former PTY ids (from its leaf), when the caller has them. */
  formerSessionIds?: readonly string[]
}

/** The key a card, its order slot and its selection use: the pane id. An endpoint with no pane (an external caller, an
 *  unidentified one) has nothing better than the id it came with. */
export const cardKey = (a: { paneId?: string | null; sessionId?: string | null }): string => a.paneId || a.sessionId || ''

/** The agent `id` names: its pane id or current PTY id first, then any PTY id it had (318). Exact matches only. */
export function findAgentByAnyId<A extends IdentifiedAgent>(agents: readonly A[], id: string | null | undefined): A | undefined {
  if (!id) return undefined
  let former: A | undefined
  for (const a of agents) {
    const via = leafIdMatch({ id: a.paneId ?? '', sessionId: a.sessionId, formerSessionIds: a.formerSessionIds as string[] | undefined }, id)
    if (via === 'paneId' || via === 'sessionId') return a
    if (via === 'formerSessionId' && !former) former = a
  }
  return former
}

/** Agent rows carry their pane's former PTY ids, read from the saved tree the renderer already holds (no IPC). Rows
 *  whose pane never respawned are returned as they are, so memoised consumers keep their identity. */
export function withFormerSessionIds<A extends IdentifiedAgent>(agents: readonly A[], formerByPane: ReadonlyMap<string, readonly string[]>): A[] {
  if (!formerByPane.size) return agents as A[]
  return agents.map(a => {
    const former = a.paneId ? formerByPane.get(a.paneId) : undefined
    return former && former !== a.formerSessionIds ? { ...a, formerSessionIds: former } : a
  })
}

/** paneId → former PTY ids, over saved leaves. */
export function formerSessionIdsByPane(allLeaves: Iterable<{ id: string; formerSessionIds?: string[] }>): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>()
  for (const l of allLeaves) if (l.formerSessionIds?.length) out.set(l.id, l.formerSessionIds)
  return out
}
