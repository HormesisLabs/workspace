import { routingLeadMembership } from '../../shared/lead-membership'
import type { PaneOwnership } from '../../shared/agent-notification-policy'
import { tabStore } from './tab-store'
import { paneSender, type BriefSender } from './brief-cover'

/**
 * Who leads a pane, outside graph runs (attention-routing s0 r2): walk the
 * spawn chain (`spawnedByPaneId`, GAPS 10) up to a lead; else the fleet's
 * chief; else the project's most recently active Lead-group / lead-identity
 * pane. A lead pane has no lead here (its asks are the human's). Read from the
 * live pane list on every call — it is a few dozen rows.
 */

type Row = ReturnType<typeof tabStore.listActiveAgentPanes>[number]

const isLead = (p: Row): boolean => routingLeadMembership(p) !== null || p.fleetRole === 'chief'

export function leadOfPane(paneId: string, rows: Row[] = tabStore.listActiveAgentPanes()): ReturnType<PaneOwnership['leadOf']> {
  const byId = new Map(rows.map((r) => [r.paneId, r]))
  const me = byId.get(paneId)
  if (!me || isLead(me)) return undefined
  // 1. the spawn chain, bounded (a cycle or a gone creator ends it)
  let cursor = me.spawnedByPaneId ? byId.get(me.spawnedByPaneId) : undefined
  for (let i = 0; cursor && i < 8; i++) {
    if (isLead(cursor)) return { sessionId: cursor.sessionId, paneId: cursor.paneId, via: 'spawn-chain' }
    cursor = cursor.spawnedByPaneId ? byId.get(cursor.spawnedByPaneId) : undefined
  }
  // 2. the fleet's chief
  if (me.fleetId) {
    const chief = rows.find((r) => r.fleetId === me.fleetId && r.fleetRole === 'chief' && r.paneId !== paneId)
    if (chief) return { sessionId: chief.sessionId, paneId: chief.paneId, via: 'fleet-chief' }
  }
  // 3. the project's lead pane, most recently active
  const leads = rows.filter((r) => r.paneId !== paneId && r.domainId === me.domainId && isLead(r)).sort((a, b) => b.lastActivityMs - a.lastActivityMs)
  return leads[0] ? { sessionId: leads[0].sessionId, paneId: leads[0].paneId, via: 'project-lead' } : undefined
}

export const paneOwnership: PaneOwnership = { leadOf: (paneId) => leadOfPane(paneId) }

/** 439 s2: is this pane a lead by the same record (Lead group, a user-sourced Lead role, or its fleet's chief)? */
export function isLeadPane(paneId: string, rows: Row[] = tabStore.listActiveAgentPanes()): boolean {
  const me = rows.find((r) => r.paneId === paneId)
  return !!me && isLead(me)
}

/** 547: is `aboveId` up this pane's chain: anyone on its spawn chain (a sub-lead's parent too), or its lead? */
function isAbove(paneId: string, aboveId: string, rows: Row[], guess = true): boolean {
  const byId = new Map(rows.map((r) => [r.paneId, r]))
  let cursor = byId.get(paneId)?.spawnedByPaneId
  for (let i = 0; cursor && i < 8; i++) {
    if (cursor === aboveId) return true
    cursor = byId.get(cursor)?.spawnedByPaneId
  }
  const lead = leadOfPane(paneId, rows)
  return lead?.paneId === aboveId && (guess || lead.via !== 'project-lead')
}

/**
 * 547 r2: is this pane's final text an answer to `sender`? By relationship, never by look (a Lead-group consultant answers
 * the lead that asked it; r1's "a lead's text never routes" dropped that). Up the chain, or to whoever delegated to it or
 * asked for its review: yes. Down to its own workers, or sideways to a peer: no, unless told so by a delegation.
 * r3: sleeping panes count (a sleeping middle must not break the chain), and an unknown pane or sender routes: a lost
 * report is worse than a misroute.
 */
export function finalTextAnswers(paneId: string | undefined, sender: { paneId?: string; sessionId?: string }, kind: string | undefined, rows: Row[] = [...tabStore.listActiveAgentPanes(), ...(tabStore.listArchivedAgentPanes?.() ?? [])]): boolean {
  const senderId = sender.paneId ?? rows.find((r) => r.sessionId === sender.sessionId)?.paneId
  if (!paneId || !senderId || !rows.some((r) => r.paneId === paneId) || !rows.some((r) => r.paneId === senderId)) return true
  if (isAbove(paneId, senderId, rows)) return true
  // The project's latest lead is a guess at who leads the SENDER: not enough to refuse an actual delegation.
  return (kind === 'delegation' || kind === 'review') && !isAbove(senderId, paneId, rows, false)
}

/**
 * 387: an agent as the sender of a message to another pane, with the standing Workspace's own pane list gives it:
 * the target's lead (the rule above), or the agent that opened the target's pane. Neither is taken from the message
 * or from the sender. An unknown caller is "unidentified caller", with no standing.
 */
export function paneSenderFor(senderSessionId: string | null | undefined, targetSessionId: string, kind?: string, rows: Row[] = tabStore.listActiveAgentPanes()): BriefSender {
  const what = kind === 'delegation' ? 'a brief' : kind === 'reply' ? 'a reply' : kind === 'review' ? 'a review request' : 'a message'
  const sender = senderSessionId ? rows.find((r) => r.sessionId === senderSessionId) : undefined
  const target = rows.find((r) => r.sessionId === targetSessionId)
  if (!sender) return paneSender(undefined, null, what)
  const standing = target && leadOfPane(target.paneId, rows)?.paneId === sender.paneId ? 'lead' : target?.spawnedByPaneId === sender.paneId ? 'opener' : null
  return paneSender(sender, standing, what)
}

/**
 * 434 D1': the names a pane's lead goes by (its identity name, title, display name), for the one turn-wait rule that
 * reads a name: "NOT DELIVERED … waiting on BIG LEAD's results" is an ask of the pane's lead only when its wait names
 * that lead (`shared/agent-question.ts` `notDeliveredOnOwner`). Empty when the pane has no lead or is unknown.
 */
export function leadNamesOfSession(sessionId: string | null | undefined, rows: Row[] = tabStore.listActiveAgentPanes()): string[] {
  if (!sessionId) return []
  const me = rows.find((r) => r.sessionId === sessionId || r.paneId === sessionId)
  const lead = me ? leadOfPane(me.paneId, rows) : undefined
  const row = lead ? rows.find((r) => r.paneId === lead.paneId) : undefined
  if (!row) return []
  return [...new Set([row.agentIdentity?.name, row.title, row.displayName].filter((n): n is string => typeof n === 'string' && n.trim() !== '').map((n) => n.split(' — ')[0].trim()))]
}

/** An interaction's endpoints, as the ledger records them (`agent-interactions`). */
interface Endpoint { paneId?: string; sessionId?: string }
/** An inbound record as the ledger keeps it: when it was sent (`at`), whether it reached the pane (`status`), and when
 *  it was handed over (`delivery.at`, else `updatedAt`, when its status last changed). */
interface Inbound { at: number; updatedAt?: number; status?: string; delivery?: { at: number }; source: Endpoint; target: Endpoint }
/**
 * 434 D2: does "you" in this pane's closing line mean its lead? Yes only when the LATEST input the pane actually got came
 * from its lead: of the messages DELIVERED to this pane's CURRENT session, the last one handed over is the lead's, and it
 * was handed over after the human's latest keystroke in that session (`ptyManager.humanKeyAt`). A worker the founder
 * talks to directly ("it waits for your OK typed in this pane") is writing to him; a worker answering its lead's brief
 * ("the v41 batch plan still waits on your five decisions") is writing to its lead.
 * r2/r3 (the agent): fails closed. Only a `delivered` record with a delivery time is input: a pending, failed or uncertain
 * send, or one with no status, never proved it reached the pane; order is by delivery,
 * not by sending. A record addressed to an earlier session of the pane is not evidence: keystrokes from before a
 * restart are not kept, so precedence is only known inside the current session. False when the pane has no lead.
 */
export function ownerSpokeLast(sessionId: string | null | undefined, opts: { humanKeyAt?: number; messages: ReadonlyArray<Inbound>; rows?: Row[] }): boolean {
  if (!sessionId) return false
  const rows = opts.rows ?? tabStore.listActiveAgentPanes()
  const me = rows.find((r) => r.sessionId === sessionId || r.paneId === sessionId)
  const lead = me ? leadOfPane(me.paneId, rows) : undefined
  if (!me || !lead) return false
  const fromLead = (e: Endpoint) => e.paneId === lead.paneId || (!!e.sessionId && e.sessionId === lead.sessionId)
  // r3 (the agent): a record proves input only with status `delivered` AND a delivery time (`delivery.at`, else `updatedAt`,
  // which the ledger writes when it records the delivery). No status, or no delivery time, proves nothing.
  const handedAt = (m: Inbound): number | undefined => m.delivery?.at ?? m.updatedAt
  const delivered = (m: Inbound) => m.status === 'delivered' && handedAt(m) !== undefined
  let latest: Inbound | undefined
  for (const m of opts.messages) {
    if (m.target.sessionId !== me.sessionId || (m.target.paneId !== undefined && m.target.paneId !== me.paneId) || !delivered(m)) continue
    if (!latest || handedAt(m)! > handedAt(latest)!) latest = m
  }
  return !!latest && fromLead(latest.source) && handedAt(latest)! > (opts.humanKeyAt ?? 0)
}
