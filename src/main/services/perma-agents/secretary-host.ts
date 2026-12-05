import { eq } from 'drizzle-orm'
import { domains, getDb } from '../database'
import { leadMembership } from '../../../shared/lead-membership'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { findPermaAgent } from './loader'
import { FEATURES } from '../../../shared/feature-flags'
import { handToSecretary, secretaryTarget, type SecretaryOutcome, type SecretaryRoutePorts } from './secretary-route'

/**
 * 667: the live ports of `secretary-route.ts`. Kept apart from `host.ts` so the lanes host can ask "is there a
 * Secretary?" synchronously without pulling the perma supervisor into its module graph (the supervisor is imported
 * lazily, only to start or wake a Secretary that is not running).
 */

function rootOf(domainId: string): string | null {
  try {
    return getDb().select({ projectPath: domains.projectPath }).from(domains).where(eq(domains.id, domainId)).all()[0]?.projectPath ?? null
  } catch { return null }
}

const lookup: Pick<SecretaryRoutePorts, 'pane' | 'root' | 'definition' | 'bound'> = {
  pane: (paneId) => {
    const found = tabStore.findPaneById(paneId)
    if (!found) return null
    // 667c r2: only a lead's notices are the Secretary's. Read from the pane's own record (its tab's group, its
    // identity, a fleet chief), so an ASLEEP lead is still a lead: the live fleet list leaves asleep panes out. If the
    // tabs cannot be read the rule does not decide (true): the bus still sends the lead what the Secretary cannot take.
    let lead = true
    try {
      const tab = tabStore.list().find((t) => t.id === found.tabId)
      lead = found.leaf.fleetRole === 'chief' || leadMembership({ group: tab?.group, agentIdentity: found.leaf.agentIdentity, spawnedBy: found.leaf.spawnedByPaneId }) !== null
    } catch { lead = true }
    return { domainId: tabStore.getTabDomainId(found.tabId) ?? null, permaAgentId: found.leaf.permaAgentId, helper: !!found.leaf.approvalHelperFor, lead }
  },
  root: rootOf,
  definition: (root, id) => findPermaAgent(root, id),
  bound: (domainId, id) => {
    const panes = tabStore.listPermaPanes().filter((p) => p.domainId === domainId && p.permaAgentId === id)
    if (!panes.length) return null
    const states = ptyManager.getAgentStates()
    // 667c (review r1, item 3): a pane whose agent has exited keeps its row and its last state `gone`. That is not a
    // live agent: the notice goes through the supervisor, which restarts it, never to the dead session.
    const live = panes.find((p) => !p.archived && !p.spawnFailed && states[p.sessionId] !== undefined && states[p.sessionId] !== 'gone')
    return live ? { sessionId: live.sessionId, live: true } : { sessionId: panes[0].sessionId, live: false }
  },
}

/** Does the project of this pane have a Secretary that takes its routine notices? */
export function hasSecretaryFor(paneId: string): boolean {
  // G1 A2: a public build runs no agent from project files, so no Secretary: every line stays the lead's.
  if (!FEATURES.founderTools) return false
  try { return secretaryTarget(lookup, paneId) !== null } catch { return false }
}

/** Hand `text` to the Secretary of this pane's project. `send` is the caller's draft-safe send. */
export function handToProjectSecretary(paneId: string, text: string, send: (sessionId: string, text: string) => Promise<SecretaryOutcome>): Promise<SecretaryOutcome | null> {
  if (!FEATURES.founderTools) return Promise.resolve(null) // G1 A2: no Secretary in a public build; the lead keeps it
  return handToSecretary({
    ...lookup,
    send,
    wake: async (root, domainId, id, t) => (await import('./host')).permaSupervisor().deliverTo(root, domainId, id, t),
  }, paneId, text)
}
