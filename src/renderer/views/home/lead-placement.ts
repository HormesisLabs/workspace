import { isLeadGroup, isSecretaryRole, isSideRole, leadMembership, type LeadIdentityLike } from '../../../shared/lead-membership'
import { LEAD_GROUPS } from '../../../shared/retire-policy'

/**
 * 335: a pane whose role is a Codex pair, a Codex …reviewer or an inspector is never a lead (`leadMembership` is null).
 *
 * r4 (founder, 6 Oct: "Pair agents should appear in the same group and as the paired and they should have some sort of
 * special icon that they're paired"): a side role with a known PARTNER is drawn in its partner's group, right after it
 * (a lead's pair stays in Leads, so nothing moves), marked by the `paired` icon only (no tag, heading or count text).
 * Its partner is the agent whose pane spawned it, else the first agent it worked with (a delegation or review, either
 * way), in the same project and never itself a side role. No relationship is invented: with no known partner it is an
 * ordinary agent, and one filed under a lead group goes to the project's "Other agents" (r3). Applied before the fold and
 * in the map model (idempotent), so the map, the drawer and the group counts agree. The sidebar keeps the human's group.
 *
 * 674 (PM ruling 1): an agent's HELPER filed under a lead group without `lead:true` (a consultant, planner, second
 * opinion, card poster: `shared/lead-membership.ts`) is placed the same way: a worker beside the lead that spawned it,
 * else in "Other agents". It is never a partner itself, so a helper's helper goes to "Other agents", not into a "Lead" box.
 */
type Placed = { paneId?: string; projectId?: string | null; group?: string | null; agentIdentity?: LeadIdentityLike | null; spawnedBy?: string | null; leftLeadAt?: number; mainLead?: boolean }
/** The part of an interaction record the partner rule reads. */
export interface WorkLink { kind: string; at: number; source: { paneId?: string | null }; target: { paneId?: string | null } }

const inLeadGroup = (group?: string | null): boolean => isLeadGroup(group) || LEAD_GROUPS.has((group ?? '').trim().toLowerCase())

/** 674: an agent's helper filed under a lead group: an agent made it, and it carries no lead mark of its own. r2 (review):
 *  also one the approved regroup moved out of Lead (`leftLeadAt`): it stays beside its lead, in the group it was moved to
 *  only when it has none. */
const helperInLeadGroup = (a: Placed): boolean =>
  (inLeadGroup(a.group) || !!a.leftLeadAt) && !!a.spawnedBy && leadMembership({ group: a.group, agentIdentity: a.agentIdentity, spawnedBy: a.spawnedBy }) === null

/** Drawn beside a partner: a side role (335) or a lead group's helper (674). */
const besideLead = (a: Placed): boolean => isSideRole(a.agentIdentity) || helperInLeadGroup(a)

/** r3: a side role or helper with no partner, filed under a lead group, is drawn as an agent with no group. */
export function placeSideRole<A extends Placed>(a: A): A {
  return besideLead(a) && inLeadGroup(a.group) ? { ...a, group: null } : a
}

/** The agent a side role (or a lead group's helper) pairs with, or undefined when nothing records one. */
export function partnerOf<A extends Placed>(pair: A, agents: readonly A[], links: readonly WorkLink[] = []): A | undefined {
  if (!pair.paneId || !besideLead(pair)) return undefined
  const ok = (id: string | null | undefined): A | undefined => id && id !== pair.paneId
    ? agents.find(a => a.paneId === id && (a.projectId ?? null) === (pair.projectId ?? null) && !besideLead(a)) : undefined
  // 667: a project's Secretary is its lead's by definition (one per project, started by Workspace, so nothing spawned it).
  // 683: its project's MAIN lead first, then its first lead, before anything it worked with: paired with the main lead it
  // rides with the one card a full Leads slot always draws (home-map-model `slotKeep`), so it is never capped behind "+N".
  if (isSecretaryRole(pair.agentIdentity)) {
    const leads = agents.filter(a => !!a.paneId && a.paneId !== pair.paneId && (a.projectId ?? null) === (pair.projectId ?? null) && leadMembership({ group: a.group, agentIdentity: a.agentIdentity, spawnedBy: a.spawnedBy }) !== null)
    const lead = leads.find(a => a.mainLead) ?? leads[0]
    if (lead) return lead
  }
  return ok(pair.spawnedBy) ?? links
    .filter(r => (r.kind === 'delegation' || r.kind === 'review') && (r.target.paneId === pair.paneId || r.source.paneId === pair.paneId))
    .sort((x, y) => x.at - y.at)
    .map(r => ok(r.target.paneId === pair.paneId ? r.source.paneId : r.target.paneId))
    .find(Boolean)
}

/** Every agent placed: a pair moves into its partner's group; a side role without one is placed as in r3. `partner` maps
 *  each placed pair's pane to its partner. */
export function placePairs<A extends Placed>(agents: readonly A[], links: readonly WorkLink[] = []): { agents: A[]; partner: Map<string, A> } {
  const partner = new Map<string, A>()
  const placed = agents.map(a => {
    const p = partnerOf(a, agents, links)
    if (!p || !a.paneId) return placeSideRole(a)
    partner.set(a.paneId, p)
    return { ...a, group: p.group ?? null }
  })
  return { agents: placed, partner }
}

/** The list in its own order, each pair moved to right after its partner (after that partner's earlier pairs). A pair
 *  whose partner is not in the list keeps its place. */
export function afterPartners<A extends { paneId?: string }>(list: readonly A[], partner: ReadonlyMap<string, { paneId?: string }>): A[] {
  const inList = new Set(list.map(a => a.paneId))
  const moves = (a: A) => !!a.paneId && inList.has(partner.get(a.paneId)?.paneId)
  const out: A[] = []
  for (const a of list) {
    if (moves(a)) continue
    out.push(a, ...list.filter(p => moves(p) && partner.get(p.paneId!)!.paneId === a.paneId))
  }
  return out
}
