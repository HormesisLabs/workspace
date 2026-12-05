/**
 * 282 (founder, 1 Oct: "I shouldn't get these things"): delivery plumbing is how a message travelled
 * between agents: a brief with no transcript receipt (`unverifiable` / unconfirmed), a brief the agent
 * never took (node not started), a message that could not be delivered, a parked message that failed
 * later, an assignment nobody acknowledged. Its outcome belongs to the agent that SENT the message: only
 * the sender can resend, rephrase or give up, and the founder can do nothing with it.
 *
 * So a plumbing outcome is told to the sending agent's pane (main: `tellSender`) and NEVER becomes a
 * founder toast or a Needs-you item. When no sending agent can be told, it is logged and kept in the
 * record it belongs to (the interaction ledger, the run's start issues), never relayed to the founder.
 * `pushToast` refuses anything this predicate matches, so a producer that slips past the router still
 * reaches nobody (the guard test checks both halves).
 */
export const DELIVERY_PLUMBING_EVENTS = [
  'brief-unconfirmed',
  'node-not-started',
  // 518: a graph brief parked in its pane's inbox (a hold such as a capacity-wall pause); typed, or withdrawn, later.
  'brief-parked',
  'brief-not-received',
  'message-not-delivered',
  'unacknowledged',
  // 434: a workspace.memory update an agent published to a pane that had not reached it after 20 minutes.
  'context-update-undelivered',
  // 509: a resumed pane whose wake hook never started (no screen of Claude's up), told to its lead.
  'resume-no-hook',
  // 571: how a pane spawned at a full budget started, told to its spawner.
  'queued-pane-started',
  'queued-pane-failed',
] as const
export type DeliveryPlumbingEvent = typeof DELIVERY_PLUMBING_EVENTS[number]

/**
 * 667c: the plumbing notes that ask nothing of their sender: a brief typed with no receipt yet, a brief parked behind a
 * hold (typed or withdrawn later), a queued pane that has started. A LEAD's go to its project's Secretary when it has
 * one (main: `tellSender`). Every other outcome asks for a resend, a restart or an answer, and stays the sender's.
 */
const INFORMATIONAL_PLUMBING: ReadonlySet<DeliveryPlumbingEvent> = new Set(['brief-unconfirmed', 'brief-parked', 'queued-pane-started'])
export const isInformationalPlumbing = (event: DeliveryPlumbingEvent): boolean => INFORMATIONAL_PLUMBING.has(event)

/** The queueInput `source` of a plumbing note told to a sender (`tellSender`). */
export const DELIVERY_NOTICE_SOURCE = 'delivery-watch'

/** The notice `sourceEvent` a plumbing outcome carries, e.g. `delivery:brief-unconfirmed`. */
export const plumbingSourceEvent = (event: DeliveryPlumbingEvent) => `delivery:${event}`

/** Pre-282 producer names of the same outcomes (a notice still carrying one is plumbing too). */
const LEGACY_PLUMBING_SOURCES = new Set(['brief-not-received'])

export function isDeliveryPlumbing(payload: { agentNotice?: { sourceEvent?: string } }): boolean {
  const source = payload.agentNotice?.sourceEvent
  return !!source && (source.startsWith('delivery:') || LEGACY_PLUMBING_SOURCES.has(source))
}

/**
 * 282 r2 (F1): the Workspace Health findings that ARE delivery plumbing: a brief the node never took, a
 * message never submitted, a typed message never confirmed, a failed delivery, a node held as not
 * delivered. They stay in the Health panel (that is where the record of a stuck handoff lives), but they
 * never become a founder toast: the founder build turns every red finding into one, and these said
 * "Workspace Health: <node> was briefed 15m ago and never started" on the founder's screen.
 */
export const HEALTH_PLUMBING_CODES = [
  'brief-not-picked-up',
  'undelivered-hold',
  'input-not-received',
  'input-unconfirmed',
  'input-failed',
  'interaction-store-full',
  'interactions-expired-at-restart',
  'interaction-reply-uncertain',
] as const

export function isPlumbingHealthFinding(finding: { code: string }): boolean {
  return (HEALTH_PLUMBING_CODES as readonly string[]).includes(finding.code)
}
