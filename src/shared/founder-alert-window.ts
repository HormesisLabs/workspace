/**
 * 297: a pane repeating an ask the founder can already see does not flash it at him again.
 *
 * On 2 Oct (07:45-07:59) BirdBite BigLead re-ended its turn on the same go-ahead 4 min 49 s after the first. Every layer
 * below this one dedupes by INCIDENT (a turn, a tool call, a judge card), and each re-end is a new incident, so each one
 * would flash. This window connects the two.
 *
 * THE RULE (r2, PM after the 297v verdict): the window may only suppress an EXACT repeat of an ask the founder can still
 * see. It never hides a new ask, nor one he has dismissed:
 *   - `fingerprint` is the ask's CONTENT (`askFingerprint`): a judge card or an escalation by its own id, anything else by
 *     its normalised text. "deploy the docs" and "drop the users table" are two asks, whatever their kind.
 *   - the slot is held by the card that FLASHED (`visibleKey`). A repeat is folded into that card, never shown in its
 *     place, so a card always stays up (`toast.ts` turns a hold into an in-place update of `visibleKey`).
 *   - `release(key)` frees the pane as soon as that card leaves his screen: answered, retired, or dismissed by him in
 *     the renderer (`founder-alert:dismissed:<key>` over TOAST_ACTION).
 *
 * WHY 10 MINUTES. The measured repeat was 4 min 49 s. A parked lead re-ends its turn whenever another agent's message
 * wakes it, typically every few minutes while a fleet is busy; ten minutes swallows that churn. After it an ask he has
 * left standing flashes once more, as a reminder (192: two agents sat parked for most of an hour).
 *
 * Pure and bounded: the caller owns the clock and the attention keys.
 */
import { normaliseAskText } from './agent-question'

export const FOUNDER_ALERT_WINDOW_MS = 10 * 60_000
/** TOAST_ACTION prefix the renderer sends, with the card's attention key, when the founder dismisses or clears an ask's card. */
export const FOUNDER_ALERT_DISMISSED = 'founder-alert:dismissed:'
const MAX_PANES = 1000

export interface FounderAlertSlot {
  /** When the visible card flashed; the window runs from here and holds never extend it. */
  flashedAt: number
  fingerprint: string
  /** The attention key of the card on his screen. */
  visibleKey: string
  /** Repeats folded into it since. */
  held: number
}

export type FounderAlertDecision = { flash: true } | { flash: false; visibleKey: string; held: number }

export class FounderAlertWindow {
  private slots = new Map<string, FounderAlertSlot>()
  constructor(private readonly windowMs = FOUNDER_ALERT_WINDOW_MS) {}

  /** Flash this founder-bound ask from `pane`, or fold it into the identical card still on his screen. */
  decide(pane: string, fingerprint: string, attentionKey: string | undefined, now: number): FounderAlertDecision {
    const slot = this.slots.get(pane)
    if (slot && slot.fingerprint === fingerprint && now >= slot.flashedAt && now - slot.flashedAt < this.windowMs) {
      slot.held++
      return { flash: false, visibleKey: slot.visibleKey, held: slot.held }
    }
    this.slots.delete(pane) // re-insert: Map order is the eviction order
    // A card with no attention key cannot be updated in place, so nothing may ever be folded into it.
    if (attentionKey) this.slots.set(pane, { flashedAt: now, fingerprint, visibleKey: attentionKey, held: 0 })
    if (this.slots.size > MAX_PANES) this.slots.delete(this.slots.keys().next().value!)
    return { flash: true }
  }

  /** The card behind `attentionKey` left his screen (answered, retired, dismissed): the pane's next ask alerts. */
  release(attentionKey: string): void {
    for (const [pane, slot] of this.slots) if (slot.visibleKey === attentionKey) this.slots.delete(pane)
  }

  /** Test/diagnostic view. */
  slot(pane: string): FounderAlertSlot | undefined {
    const s = this.slots.get(pane)
    return s && { ...s }
  }
}


/**
 * What the ask IS, for "is this the same ask again?". A judge card and an explicit escalation carry their own identity
 * (a new card or escalation is a new ask even with the same words); anything else is its kind plus its normalised text:
 * for a turn-end a hash of its WHOLE final message (`turnWait.tail`, r3/r4: a closer like "Waiting for you." or "Should I
 * proceed?" is shared by different asks), falling back to its final paragraph; else the card's title and detail.
 */
export function askFingerprint(
  n: { kind?: string; incidentId?: string; turnWait?: { kind: string; ask?: string; summary?: string; tail?: string }; humanRequest?: { basis: string } },
  text: { title?: string; detail?: string },
): string {
  if (n.incidentId && (n.incidentId.startsWith('judge:') || n.humanRequest?.basis === 'explicit-escalation')) return `id:${n.incidentId}`
  if (n.turnWait?.tail) return `${n.kind ?? '-'}:${n.turnWait.kind}:tail:${n.turnWait.tail}`
  const body = n.turnWait ? (n.turnWait.ask || n.turnWait.summary || '') : `${text.title ?? ''}\n${text.detail ?? ''}`
  return `${n.kind ?? '-'}:${n.turnWait?.kind ?? '-'}:${normaliseAskText(body)}`
}
