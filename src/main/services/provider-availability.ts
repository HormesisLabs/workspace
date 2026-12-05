import type { AgentInteraction } from '../../shared/agent-interactions'
import { isDeliverable, type LivenessVerdict, type PaneLiveness } from './agent-liveness'

/**
 * Which providers can actually take work right now, and when a routed
 * assignment has gone unanswered. (Codex delivery lane)
 *
 * The founder's complaint: 29 Codex panes, all idle 15 h+, while every review
 * queued on Claude. Two mechanisms were missing and both are here.
 *
 * 1. AVAILABILITY. Nothing asked whether a provider's panes were usable before
 *    routing to them, and nothing re-enabled a provider once its quota window
 *    passed — a human had to notice. A provider is available when at least one
 *    of its panes is deliverable AND it is not inside a quota window; the
 *    window expires by the clock, so the provider comes back on its own.
 *
 * 2. ACKNOWLEDGEMENT. A routed assignment used to be "sent" the moment
 *    typeSubmit returned. Two reviews stalled ~95 minutes each with nobody
 *    alerted. An assignment is ACKED when its receipt proves it landed — the
 *    same receipts `queueInputOutcome` records — or when the target was seen
 *    working after delivery (lane 201: a working pane received it).
 *
 * Pure: hosts gather panes and ledger rows, this decides.
 */

export type Provider = 'claude' | 'codex'
export const PROVIDERS: readonly Provider[] = ['claude', 'codex']

/** How long a routed assignment may sit without a landing receipt. */
export const ACK_DEADLINE_MS = 5 * 60_000

export interface ProviderPane {
  sessionId: string
  kind: string
  liveness: LivenessVerdict
}

/** A provider held back because its subscription window is exhausted. Set by
 *  whoever observes the refusal; cleared BY THE CLOCK, never by a human. */
export interface QuotaWindow {
  /** Wall-clock ms the window resets. */
  until: number
  reason?: string
}

export interface ProviderStatus {
  provider: Provider
  /** Panes of this kind that exist at all. */
  panes: number
  /** Panes work can actually reach. */
  deliverable: number
  /** Counts by verdict, so a human can see WHY a provider is empty. */
  byLiveness: Record<PaneLiveness, number>
  available: boolean
  /** One sentence naming the reason, available or not. */
  reason: string
  /** Set while a quota window is open; the provider re-enables itself at it. */
  retryAt?: number
}

const ZERO = (): Record<PaneLiveness, number> => ({ live: 0, exited: 0, stuck: 0, unknown: 0 })

/**
 * Per-provider availability.
 *
 * A quota window that has PASSED is simply not applied — that is the whole of
 * "re-enable a provider when its window resets without a human saying so".
 * There is no re-enable step to forget to call, because there is no disable
 * flag to clear: availability is recomputed from the clock every time.
 */
export function providerAvailability(
  panes: readonly ProviderPane[],
  opts: { now: number; quota?: Partial<Record<Provider, QuotaWindow | undefined>> },
): ProviderStatus[] {
  return PROVIDERS.map((provider) => {
    const mine = panes.filter((p) => p.kind === provider)
    const byLiveness = ZERO()
    for (const p of mine) byLiveness[p.liveness.liveness] += 1
    const deliverable = mine.filter((p) => isDeliverable(p.liveness)).length
    const window = opts.quota?.[provider]
    const quotaOpen = !!window && window.until > opts.now
    if (quotaOpen) {
      const mins = Math.max(1, Math.round((window!.until - opts.now) / 60_000))
      return {
        provider, panes: mine.length, deliverable, byLiveness,
        available: false,
        retryAt: window!.until,
        reason: `${window!.reason ?? 'quota exhausted'}; re-enables on its own in ~${mins} min`,
      }
    }
    if (deliverable > 0) {
      return { provider, panes: mine.length, deliverable, byLiveness, available: true, reason: `${deliverable} of ${mine.length} pane(s) can take work` }
    }
    const why = mine.length === 0
      ? 'no panes of this provider exist'
      : `all ${mine.length} pane(s) are unreachable (${byLiveness.stuck} stuck, ${byLiveness.exited} exited, ${mine.filter(p => p.liveness.capability?.state === 'runtime-unavailable').length} runtime unavailable)`
    return { provider, panes: mine.length, deliverable, byLiveness, available: false, reason: why }
  })
}

/**
 * Pick a provider to route to.
 *
 * `prefer` is honoured only when that provider is available; otherwise the
 * first available one wins, and when none is, the answer is `null` — a caller
 * must queue or escalate rather than send into a dead fleet. Returning a
 * provider we know cannot receive is how the two 95-minute stalls happened.
 */
export function chooseProvider(
  statuses: readonly ProviderStatus[],
  prefer?: Provider,
): { provider: Provider; reason: string } | { provider: null; reason: string } {
  const available = statuses.filter((s) => s.available)
  const preferred = prefer ? available.find((s) => s.provider === prefer) : undefined
  if (preferred) return { provider: preferred.provider, reason: preferred.reason }
  const first = available[0]
  if (first) {
    const skipped = prefer && prefer !== first.provider
      ? `${prefer} skipped (${statuses.find((s) => s.provider === prefer)?.reason ?? 'unavailable'}); `
      : ''
    return { provider: first.provider, reason: `${skipped}${first.provider}: ${first.reason}` }
  }
  return { provider: null, reason: `no provider can take work — ${statuses.map((s) => `${s.provider}: ${s.reason}`).join('; ')}` }
}

// ── Acknowledgement ────────────────────────────────────────────────────────

/** Receipts that PROVE the text reached the agent. Everything else is a hope. */
const LANDED: ReadonlySet<string> = new Set(['transcript', 'hook'])

/** Output or transcript writes this soon after delivery are the delivery's own
 *  echo (the pasted brief repainting the composer), not the agent reacting. */
export const ACK_ACTIVITY_GRACE_MS = 15_000

export type AckState =
  /** The receipt proves it landed, or the target was seen working after it. */
  | 'acked'
  /** No landing receipt yet, but still inside the deadline. */
  | 'awaiting'
  /** Past the deadline with no receipt: the target's activity decides. */
  | 'unacked'
  /** Already reported unacknowledged; only a later sign of life changes it. */
  | 'flagged'
  /** Already reported failed (mismatch, undeliverable): no second alert. */
  | 'failed'
  /** Not routed, still parked, or missing authoritative delivery time. */
  | 'n/a'

export interface AckCandidate {
  id: string
  at: number
  /** Ledger finish() stamps actual delivery; absent on legacy projections. */
  updatedAt?: number
  status: AgentInteraction['status']
  kind: AgentInteraction['kind']
  confirmation?: AgentInteraction['confirmation']
  acknowledgement?: AgentInteraction['acknowledgement']
  /** `paneId` is set when an agent pane sent it; absent when the founder did
   *  (their queue-input calls come from outside any pane). */
  source: { sessionId: string; title: string; paneId?: string }
  target: { sessionId: string; title: string }
}

/** The kinds worth chasing: work handed to another agent. A chat `message`
 *  that goes unread costs nobody a review round. */
const ROUTED_KINDS: ReadonlySet<string> = new Set(['review', 'delegation'])

export function ackStateOf(i: AckCandidate, now: number, deadlineMs = ACK_DEADLINE_MS): AckState {
  if (!ROUTED_KINDS.has(i.kind)) return 'n/a'
  if (i.status === 'failed') return 'failed'
  if (i.status === 'withdrawn') return 'n/a' // 524: its sender took it back before delivery; nothing to chase
  // Pending includes a protected human draft. The deadline starts only once
  // delivery happened; failing it here races the draft-safe inbox's own retry.
  if (i.status === 'pending') return 'n/a'
  if (i.confirmation && LANDED.has(i.confirmation)) return 'acked'
  if (i.acknowledgement?.state === 'acknowledged') return 'acked'
  // 'left-in-composer' is delivered to a HUMAN who holds the Enter; chasing it
  // would alert the sender about a choice someone made on purpose.
  if (i.confirmation === 'left-in-composer') return 'n/a'
  const deliveredAt = acknowledgementDeliveryAt(i)
  if (deliveredAt === null) return 'n/a' // Unknown delivery age cannot justify an alert.
  if (i.acknowledgement?.state === 'unacknowledged') return 'flagged'
  return now - deliveredAt >= deadlineMs ? 'unacked' : 'awaiting'
}

export function acknowledgementDeliveryAt(i: AckCandidate): number | null {
  return i.status === 'delivered' && typeof i.updatedAt === 'number' && Number.isFinite(i.updatedAt) && i.updatedAt >= i.at
    ? i.updatedAt : null
}

/** What the target has visibly done, as wall-clock stamps (0 = never / unknown). */
export interface TargetActivity {
  /** pty-manager lastAgentOutputAt: output not caused by a human keystroke —
   *  a working agent repaints its spinner several times a second. */
  lastAgentOutputAt: number
  /** mtime of the target's transcript / rollout. */
  conversationWrittenAt: number
}

/**
 * Has the target shown ANY activity since the assignment was delivered? That
 * is acknowledgement enough: a pane that worked or wrote after the brief
 * reached it received it, whatever the text-matching receipt says. Returns the
 * evidence, or null when the pane has been silent since delivery.
 */
export function activitySinceDelivery(deliveredAt: number, a: TargetActivity): string | null {
  const after = deliveredAt + ACK_ACTIVITY_GRACE_MS
  if (a.lastAgentOutputAt > after) return `agent output ${Math.round((a.lastAgentOutputAt - deliveredAt) / 1000)}s after delivery`
  if (a.conversationWrittenAt > after) return `transcript written ${Math.round((a.conversationWrittenAt - deliveredAt) / 1000)}s after delivery`
  return null
}

/** Routed assignments past the deadline with no landing receipt. Whether to
 *  alert is decided per item from the target's activity (activitySinceDelivery). */
export function unackedAssignments(
  items: readonly AckCandidate[],
  now: number,
  deadlineMs = ACK_DEADLINE_MS,
): Array<AckCandidate & { waitedMs: number }> {
  return items
    .filter((i) => ackStateOf(i, now, deadlineMs) === 'unacked')
    .map((i) => ({ ...i, waitedMs: now - acknowledgementDeliveryAt(i)! }))
}

/** Where an alert goes: the sending AGENT's inbox. 282: never the founder; an
 *  assignment no agent pane sent is recorded in the ledger only ('nobody'). */
export function unackedRecipient(i: AckCandidate): 'sender-agent' | 'nobody' {
  return i.source.paneId ? 'sender-agent' : 'nobody'
}

/** The alert text, so the host and its test agree on one wording. `relayed`
 *  is set when the sending agent could not be told and the founder gets it
 *  instead: the text then names the sender rather than saying "you". */
export function unackedAlert(i: AckCandidate & { waitedMs: number; relayed?: boolean }): { title: string; detail: string } {
  const mins = Math.round(i.waitedMs / 60_000)
  const sent = i.relayed ? `${i.source.title} sent` : 'you sent'
  return {
    title: `${i.kind === 'review' ? 'Review' : 'Assignment'} not acknowledged`,
    detail:
      (i.relayed ? `${i.source.title} could not be told (its pane did not take the notice). ` : '') +
      `${i.target.title} has shown no activity since the ${i.kind} ${sent} ${mins} min ago ` +
      `(no output, no transcript write; receipt: ${i.confirmation ?? 'none'}). It may never have reached the pane — check it before resending.`,
  }
}
