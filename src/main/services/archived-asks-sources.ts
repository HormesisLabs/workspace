import type { FounderHeldAsk } from './archived-asks'
import type { AskSource } from './archived-asks-host'
import type { ObligationLedger } from './agent-graph/review-return/obligations'
import type { LaneService } from './lanes/service'

/**
 * 389 r2: the two Needs-you rows that are not toasts or judge cards, as ask sources for the hand-over of an archived
 * or closed agent's asks (archived-asks.ts). Each row's own durable record says who holds it, so the founder's list,
 * his count and the lead's hold change together and survive a restart:
 *  - a human-blocked assignment (the obligation ledger): `blocked.resolver` becomes the assignment's lead, with
 *    `blocked.ask.heldBy`; back with the human it carries `ask.sentUp` (never handed twice);
 *  - an escalated lane (the lane store): `ask.heldBy` / `ask.sentUp` on the lane record.
 * Tracking only: nothing is sent, acknowledged, replayed or transitioned here. The lead acts with its own tools
 * (obligation recovery, `workspace.lanes.*`), then closes the ask or re-raises it.
 */

const OBLIGATION = 'obligation:'
export function obligationAskSource(ledger: () => ObligationLedger, nameOf: (paneId: string) => string): AskSource {
  const idOf = (ref: string | undefined) => ref?.startsWith(OBLIGATION) ? ref.slice(OBLIGATION.length) : ''
  const open = () => ledger().view().filter((r) => (r.state === 'active' || r.state === 'paused') && !!r.blocker)
  return {
    kind: 'obligation',
    asks: () => open().filter((r) => r.blocker!.resolver === 'human').map((r): FounderHeldAsk => ({
      key: `${OBLIGATION}${r.obligationId}`, kind: 'obligation', ref: `${OBLIGATION}${r.obligationId}`,
      question: `${r.blocker!.reason} (${r.kind} of ${r.candidate}, attempt ${r.attempt}). ${r.blocker!.recovery}`,
      asker: { paneId: r.nextActor.paneId, sessionId: r.nextActor.ptyId, name: nameOf(r.nextActor.paneId) },
      viaLead: !!r.blocker!.ask?.sentUp, ownerPaneId: r.lead.paneId,
    })),
    take: (ask, lead) => ledger().handBlockedToLead(idOf(ask.ref), { paneId: lead.paneId, name: lead.name }),
    giveBack: (held, why) => ledger().returnBlockedToHuman(idOf(held.ref), why),
    open: (held) => open().some((r) => r.obligationId === idOf(held.ref) && r.blocker!.ask?.heldBy?.paneId === held.lead.paneId && !r.blocker!.ask.closed),
    markClosed: (held) => { ledger().closeBlockedAsk(idOf(held.ref)) },
    heldRefs: () => open().filter((r) => r.blocker!.ask?.heldBy && !r.blocker!.ask.closed).map((r) => `${OBLIGATION}${r.obligationId}`),
  }
}

/** `lane:<id>:escalated`: also the incident id of the lane's own escalation notice, so the notice leaves with the row. */
const laneRef = (id: string) => `lane:${id}:escalated`
export function laneAskSource(lanes: () => Pick<LaneService, 'list' | 'get' | 'setAsk'>, nameOf: (paneId: string) => string): AskSource {
  const idOf = (ref: string | undefined) => /^lane:(.+):escalated$/.exec(ref ?? '')?.[1] ?? ''
  const escalated = () => lanes().list({ state: 'escalated' })
  return {
    kind: 'lane',
    asks: () => escalated().filter((l) => !l.ask?.heldBy).map((l): FounderHeldAsk => ({
      key: laneRef(l.id), kind: 'lane', ref: laneRef(l.id),
      question: `Lane ${l.id} "${l.title}" escalated after round ${l.round} of ${l.maxRounds}${l.required[0] ? `: ${l.required[0]}` : ''}`,
      asker: { paneId: l.owner.paneId, ...(l.owner.sessionId ? { sessionId: l.owner.sessionId } : {}), name: (l.owner.name ?? nameOf(l.owner.paneId)).split(' — ')[0], projectId: l.project },
      viaLead: !!l.ask?.sentUp, ...(l.lead ? { ownerPaneId: l.lead.paneId } : {}),
      evidence: [l.title, ...l.required],
    })),
    evidence: (held) => { const l = lanes().get(idOf(held.ref)); return l ? [l.title, ...l.required] : [] },
    take: (ask, lead) => {
      const l = lanes().get(idOf(ask.ref))
      return !!l && l.state === 'escalated' && !l.ask?.heldBy && lanes().setAsk(l.id, { heldBy: { paneId: lead.paneId, name: lead.name } })
    },
    giveBack: (held, why) => {
      const l = lanes().get(idOf(held.ref))
      return !!l?.ask?.heldBy && lanes().setAsk(l.id, { sentUp: why.slice(0, 500) })
    },
    open: (held) => { const l = lanes().get(idOf(held.ref)); return l?.state === 'escalated' && l.ask?.heldBy?.paneId === held.lead.paneId && !l.ask.closed },
    markClosed: (held) => { const l = lanes().get(idOf(held.ref)); if (l?.ask?.heldBy) lanes().setAsk(l.id, { ...l.ask, closed: true }) },
    heldRefs: () => escalated().filter((l) => l.ask?.heldBy && !l.ask.closed).map((l) => laneRef(l.id)),
  }
}
