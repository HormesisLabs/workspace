/**
 * 532 item 8 (founder, 29 Oct: "this is another workspace bug"): Workspace typed a brief into a busy Codex pane (the agent
 * (2), a0c388ab), the Enter did not take, and draft-inbox then parked EVERY later message to that pane behind "previous
 * brief is still in the composer; submit or clear it": Workspace's own text was held like a human draft, so the queue
 * waited on a founder click (3 messages, 82 min, when measured).
 *
 * Workspace knows what it typed. pty-manager records it (the text, when, and the pane's input revision right after its
 * own last write); this decides, from what the pane recorded since, whether the composer can still hold exactly that
 * text, and whether Workspace may press Enter on it now. Pure: pty-manager reads the pane, presses the Enter and confirms
 * it the way it confirms any typed brief (the rollout, or Codex's UserPromptSubmit hook).
 *
 * The proof is the input revision (`writeToPty` counts EVERY write to the PTY, terminal replies excepted): unchanged
 * since Workspace's own last write, no byte reached the composer since, from the human or anyone. A key, a paste, a
 * clear, a mouse report: the composer is no longer provably Workspace's, and only the human may send it (it parks).
 */

/** What pty-manager recorded when it typed a Codex brief whose submit was not confirmed. */
export interface OwnBriefTyped {
  /** The text as the inbox handed it to deliver (the claim's text), to match the claim it belongs to. */
  text: string
  typedAt: number
  /** The pane's input revision right after Workspace's own last write for this brief. */
  revision: number
  /** Why Workspace must not send this one itself, whatever the composer shows: typing it already went wrong in a way
   *  that makes another Enter unsafe (a key during it, beside a likely draft, Codex not holding the terminal, an Enter
   *  Codex did not take, a receipt that cannot be identified). */
  blocked?: string
}

export interface OwnBriefPane {
  /** Host-proved fresh launch at its first prompt; no hook/rollout turn has ever been seen. */
  firstPrompt?: boolean
  /** The record for the brief typed last in this pane, if Workspace typed one without a confirmed submit. */
  typed?: OwnBriefTyped
  /** The pane's input revision now. */
  revision: number
  /** The last human input to the pane that was not a terminal reply (pty-manager `lastHumanActedAt`, 409). */
  lastHumanInputAt?: number
  composerClearedAt?: number
  /** Codex's turn state now (pty-manager's codexStateOf: rollout evidence newer than the typing, else its hooks). */
  state?: string
  /** With state idle: when the rollout says the turn ended, and when that turn started (null: not known). */
  idleAt?: number
  turnStartedAt?: number | null
  dialog: boolean
  /** Codex holds the terminal and reads input. */
  inputLive: boolean
}

export type OwnBriefVerdict =
  | { act: 'wait'; why: string }
  | { act: 'send' }
  | { act: 'edited'; why: string }

/** After a Codex turn ends it may still start a message it had queued. Wait this long before an Enter of our own. */
export const OWN_BRIEF_IDLE_SETTLE_MS = 3_000

export const OWN_BRIEF_WHY = {
  noRecord: 'Workspace has no record of typing that text in this pane (it was typed before a restart, or another text was typed since)',
  touched: 'someone typed, pasted or cleared in that composer after Workspace typed its brief',
  dialog: 'a dialog is open in the pane',
  running: 'the Codex turn is still running',
  laterTurn: 'a Codex turn started after the brief was typed (it may be this brief): its end decides',
  settling: 'the Codex turn has just ended',
  notReading: 'Codex is not reading input right now',
} as const

/** May Workspace press Enter on its own typed brief now? `edited`: never (only the human may send or clear it). */
export function ownBriefVerdict(text: string, pane: OwnBriefPane, now: number): OwnBriefVerdict {
  const typed = pane.typed
  if (!typed || typed.text !== text) return { act: 'edited', why: OWN_BRIEF_WHY.noRecord }
  if (typed.blocked) return { act: 'edited', why: typed.blocked }
  if (pane.revision !== typed.revision || (pane.lastHumanInputAt ?? -Infinity) >= typed.typedAt
    || (pane.composerClearedAt ?? -Infinity) >= typed.typedAt) return { act: 'edited', why: OWN_BRIEF_WHY.touched }
  if (pane.dialog) return { act: 'wait', why: OWN_BRIEF_WHY.dialog }
  if (pane.firstPrompt && pane.turnStartedAt == null && pane.state !== 'blocked' && pane.state !== 'awaiting') {
    if (now - typed.typedAt < OWN_BRIEF_IDLE_SETTLE_MS) return { act: 'wait', why: OWN_BRIEF_WHY.settling }
    return pane.inputLive ? { act: 'send' } : { act: 'wait', why: OWN_BRIEF_WHY.notReading }
  }
  if (pane.state !== 'idle' || pane.idleAt == null) return { act: 'wait', why: OWN_BRIEF_WHY.running }
  if (pane.turnStartedAt != null && pane.turnStartedAt >= typed.typedAt) return { act: 'wait', why: OWN_BRIEF_WHY.laterTurn }
  if (now - pane.idleAt < OWN_BRIEF_IDLE_SETTLE_MS) return { act: 'wait', why: OWN_BRIEF_WHY.settling }
  if (!pane.inputLive) return { act: 'wait', why: OWN_BRIEF_WHY.notReading }
  return { act: 'send' }
}
