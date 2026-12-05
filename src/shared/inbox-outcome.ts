/**
 * 287: what one "Deliver now" click on a pane's message chip did, so the chip SAYS it — a click is never a silent no-op.
 * Produced by DraftInbox.deliverNowChecked (main), carried over IPC, shown by InboxChip (renderer).
 */

/** The prompt rule that holds a pane and the one screen row it matched (≤ 120 chars), so a false hold names itself.
 *  `rule`: `hook` (Claude's Notification hook) or claude-screen's promptMatch rule. `seenAt`: when it was last read. */
export interface HoldPrompt { rule: string; line: string; seenAt?: number }

export type DeliverNowOutcome =
  | { outcome: 'empty' }
  /** The first message was typed and sent; the rest follow in order. 320 `typedNoHook`: it was TYPED because no wake
   *  hook was listening in this Claude pane (the click is the consent). 452: every waiting message that may be typed went
   *  in that one message; `rest` = the ones that may not (hook-only, a slash command) or did not fit, still waiting. */
  | { outcome: 'delivered'; count: number; typedNoHook?: { rest: number } }
  /** Typed into the composer without an Enter (a draft may be there, or the Enter was withheld): `reason` says which. */
  /** 672b r4: `enterWritten`: Workspace DID write an Enter (the agent did not confirm it took the message). */
  | { outcome: 'inserted'; count: number; reason: string; enterWritten?: boolean }
  /** Still waiting, and why: a prompt on screen (`prompt`), one of Claude's own screens (`dialog`), or the human typing.
   *  595 `draftChoice`: held by a likely human draft: the chip offers "Send my draft first, then deliver" and "Keep my
   *  draft, deliver after it" (a click never types beside it). `afterDraft`: the human chose to keep it. */
  | { outcome: 'held'; reason: string; dialog?: string; prompt?: HoldPrompt; draftChoice?: true; afterDraft?: true }
  /** A message is being typed into this pane right now; the click is kept for the ones behind it. */
  | { outcome: 'busy'; reason: string }
  /** It could not be delivered: `reason` is pty-manager's (agent not ready, composer not on screen, pane gone). */
  | { outcome: 'failed'; reason: string }
