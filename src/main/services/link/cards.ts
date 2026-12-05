import type { ToastPayload } from '../toast'
import type { HumanAsk } from './service'

/**
 * The link's cards for THIS machine's human (529 a r5), pure so the attention policy's routing of them is tested.
 * r5: on the real app every link notice was classed `routine` and sent to the board (no card), so the six-word check
 * never reached the human and pairing timed out. A consent card now declares `linkHuman: 'consent'` and is admitted by
 * the policy (`human:link-consent`, attention-policy-host.ts) only together with its own `link:yes:` button and no
 * agent behind it; the code notice declares `linkHuman: 'code'` (`human:link-code`): only the human can carry the code
 * to the other machine. Both are class `permission`, as a native prompt is: Focus and off-hours still show them, and
 * the human's own rules for permissions apply. Nothing but this file sets `linkHuman` (guard: consent-card.guard).
 */

export const LINK_YES_ACTION = 'link:yes:'
export const LINK_NO_ACTION = 'link:no:'
/** Unanswered in 10 minutes = no. */
export const LINK_ASK_TTL_MS = 10 * 60_000

type Card = Omit<ToastPayload, 'id' | 'createdAt'>

export function consentCard(ask: HumanAsk, id: string): Card {
  const title = ask.kind === 'pair' ? `Link with “${ask.peerName}”?` : `Share with “${ask.peerName}”?`
  // The card shows three lines: the words and the limit come first. (The six words already bind both keys.)
  const detail = ask.kind === 'pair'
    ? `Same six words on both screens: ${ask.words.join(' · ')}. Its agents reach yours only in projects you share: no approvals, merges or secrets.`
    : `Its agents would see and message the agents of: ${ask.projects.map((p) => p.name).join(', ')}.`
  return {
    severity: 'warn', title, detail, ttlMs: 0, attentionClass: 'permission', linkHuman: 'consent',
    actions: [
      { label: ask.kind === 'pair' ? 'Words match: link' : 'Share', action: `${LINK_YES_ACTION}${id}`, accent: true },
      { label: ask.kind === 'pair' ? "Don't link" : "Don't share", action: `${LINK_NO_ACTION}${id}` },
    ],
  }
}

/** The pairing code, on screen exactly as long as it works. No OS banner: the human who asked for it is at this screen. */
export function codeNotice(display: string, expiresAt: number, now: number): Card {
  return {
    severity: 'info', title: `Workspace link code: ${display}`,
    detail: 'Tell an agent on the other machine to link with this code within 10 minutes. It works once.',
    ttlMs: Math.max(1_000, expiresAt - now), nativeFallback: false, attentionClass: 'permission', linkHuman: 'code',
  }
}

export function linkedNotice(peerName: string): Card {
  return { severity: 'info', title: `Linked with “${peerName}”`, detail: 'Nothing is shared yet. When an agent asks to share a project with it, you decide here.' }
}

/**
 * The open asks: each resolves once, `true` only through `answer(id, true)` (the host calls it from a click in the
 * main window's top frame), `false` on "no", on the 10-minute expiry, and whatever the attention policy did with the
 * card (shown, deferred, muted by the human's rule): an ask that never reaches the human expires as a no.
 */
export class LinkAsks {
  private readonly open = new Map<string, { resolve: (yes: boolean) => void; timer: ReturnType<typeof setTimeout> }>()
  constructor(private readonly d: { push(card: Card): void; newId(): string; ttlMs?: number; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout }) {}

  ask(ask: HumanAsk): Promise<boolean> {
    const id = this.d.newId()
    const setT = this.d.setTimer ?? setTimeout
    return new Promise<boolean>((resolve) => {
      const timer = setT(() => { this.open.delete(id); resolve(false) }, this.d.ttlMs ?? LINK_ASK_TTL_MS)
      ;(timer as { unref?: () => void }).unref?.()
      this.open.set(id, { resolve, timer })
      try { this.d.push(consentCard(ask, id)) } catch { /* a card that cannot be raised expires as a no */ }
    })
  }

  answer(id: string, yes: boolean): void {
    const a = this.open.get(id)
    if (!a) return
    this.open.delete(id)
    ;(this.d.clearTimer ?? clearTimeout)(a.timer)
    a.resolve(yes === true)
  }

  pending(): number { return this.open.size }
}
