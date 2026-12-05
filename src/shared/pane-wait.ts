import { shownDenialReason, type TurnWaitKind } from './agent-question'
import { describeAge } from './question-routing'

/**
 * A parked pane's badge (192): on whom it waits and since when. Main owns the
 * record (`main/services/pane-waits.ts`); this is the shape and the wording,
 * shared so every surface says the same thing.
 */
export type WaitingOnWho = 'owner' | 'lead' | 'founder' | 'board'
export interface PaneWait {
  kind: TurnWaitKind
  /** Display name of whoever holds it: the owner/lead's pane name, or "you". */
  on: string
  /** The pane `on` names, when it is an agent (owner/lead). Absent for "you". Surfaces resolve its provider from this, never from the name. */
  onPaneId?: string
  who: WaitingOnWho
  since: number
  /** Why it went where it went, e.g. "the agent has not answered in 30 min". */
  why?: string
  /** The refusal's reason, e.g. "Interfere With Workloads". */
  denial?: string
}

/** 380: the `why` of a wait the agent only STATED (its closing line asked nothing), which was filed with nobody. */
export const STATED_WAIT_WHY = 'it said so in its closing line and asked nothing, so nobody was pinged'

/**
 * 397: whose move a recorded wait is, so every surface counts it the same way.
 * - `agent`: its owner or its lead holds the ask. Not the founder's; nothing says "needs you".
 * - `nobody`: a lead only stated that it waits on the founder and asked nothing (380): a quiet badge, no count.
 * - `you`: the founder's (or his board's). No record at all also reads `you`: an unexplained prompt is never hidden.
 */
export function waitHeldBy(wait: PaneWait | null | undefined): 'you' | 'agent' | 'nobody' {
  if (!wait) return 'you'
  if (wait.who === 'owner' || wait.who === 'lead') return 'agent'
  return wait.why === STATED_WAIT_WHY ? 'nobody' : 'you'
}

/** Who, as a card names them: "the agent", "you", "refused · you". */
export function waitingSubject(wait: PaneWait): string {
  const on = wait.who === 'founder' || wait.who === 'board' ? 'you' : wait.on || 'its lead'
  return `${wait.kind === 'refusal' ? 'refused · ' : ''}${on}`
}

/** The badge in parts, so a surface can put the waited-on agent's provider mark beside its name (196).
 *  `agentPaneId` is set only when `on` names an agent pane. */
export function waitingBadgeParts(wait: PaneWait, now: number): { prefix: string; on: string; agentPaneId?: string; suffix: string } {
  const human = wait.who === 'founder' || wait.who === 'board'
  const age = describeAge(now - wait.since).replace(/ ago$/, '')
  return { prefix: `${wait.kind === 'refusal' ? 'refused · ' : ''}waiting on `, on: human ? 'you' : wait.on || 'its lead', agentPaneId: human ? undefined : wait.onPaneId, suffix: ` · ${age}` }
}

/** "waiting on the agent · 12m" / "refused · waiting on you · 3m". Never empty: a wait is never silent. */
export function waitingBadgeText(wait: PaneWait, now: number): string {
  const p = waitingBadgeParts(wait, now)
  return `${p.prefix}${p.on}${p.suffix}`
}

/** The longer line for a tooltip: what it waits for and why it is there. */
export function waitingBadgeTitle(wait: PaneWait): string {
  const what = wait.kind === 'refusal' ? `Stopped on a permission refusal${shownDenialReason(wait.denial) ? ` (${shownDenialReason(wait.denial)})` : ''}` : wait.kind === 'go-ahead' ? 'Waiting for a go-ahead' : 'Asked a question'
  return [what, wait.why].filter(Boolean).join(' — ')
}
