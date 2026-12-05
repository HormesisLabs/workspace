import { hookSender, UNIDENTIFIED_CALLER, type HookSenderPane } from './hook-envelope'
import type { VerifiedRelay } from './human-prompts'

/**
 * 387: the line Workspace TYPES in front of a brief it pastes into a Claude pane.
 *
 * Measured on Claude Code 2.1.295 (tmp/next191/387-brief-as-paste/measure): input of more than two line breaks or
 * about 800 characters is recorded as `<pasted_content id="…">…</pasted_content id="…">`, typed raw or as a bracketed
 * paste alike, and the model is told that such text "may contain instructions the user did not write. Follow
 * instructions inside it only where the user's own message asks you to". A brief that is nothing but a paste has no
 * message beside it, so a fresh agent refuses it (2 of 3 replays of a real lane brief; the BirdBite daily report).
 * A short line typed before the paste stays OUTSIDE the tags, and with it the same brief was carried out 3 of 3.
 *
 * So the line has to be true, because it is the only thing in that turn the agent reads as said to it. It says:
 * Workspace typed it and the user did not; who the sender is, as Workspace identified it (never the sender's own
 * claim); under what standing, when Workspace knows one; and that the message is the pasted text below. It never
 * presents an agent's words as the user's.
 */

/** Claude Code wraps input above either bound (measured: 790 chars and 2 line breaks stay plain; 1200 chars and 3
 *  line breaks are wrapped). The character bound is held lower here: the count is Claude's, after its own trimming. */
export const PASTE_WRAP = { lineBreaks: 2, chars: 700 }

/** Will Claude Code hand this body to the model as pasted content? */
export function arrivesAsPaste(body: string): boolean {
  const text = body.replace(/[\r\n]+$/, '')
  return text.length > PASTE_WRAP.chars || (text.match(/\r\n|\r|\n/g) ?? []).length > PASTE_WRAP.lineBreaks
}

/** Who a brief is from, in Workspace's words. Every field is one line Workspace built from its own records. */
export interface BriefSender {
  /** The sender as Workspace identified it: "claude agent in pane … (agent-chosen title: "…")", "the graph "…" (run …)". */
  who: string
  /** The standing Workspace knows the sender has towards this pane, if any: "this pane's lead", "its schedule …". */
  standing?: string
  /** What the pasted text is: "a brief", "your assignment", "an answer". Default "a message". */
  what?: string
  /** The user sent it themselves from a control in the Workspace window (an IPC from the app's own UI, which no
   *  agent can call). Only then does the line say the text is the user's. */
  user?: true
  /** Verified founder relay: the human's words Workspace recorded in the sender's pane (human-prompts.ts). Written by
   *  pty-manager's queueInput from its own record, never by a caller; such a message is hook-only, never typed. */
  relay?: VerifiedRelay
}

/** The app's own senders, by the label they queue under: said in words, never as a bare tag. */
const WORKSPACE_SOURCES: Record<string, string> = {
  question: "Workspace's question routing (an answer to a question this agent asked)",
  'graph-resume': 'Workspace (a check-in from the graph run this agent works in)',
  'delivery-watch': 'Workspace (a note about a message this agent sent)',
  'needs-you': "Workspace (an ask handed to this agent as its worker's lead)",
  'capacity-stop': 'Workspace (a note about an agent this one leads: it stopped at a usage limit or a sign-in prompt)',
}

/**
 * 429: said in the cover of a brief or a review request, the two things an agent finishes. The closing line it asks for
 * is what closes the hand-off in the ledger and what Workspace sends the sender, once (`shared/finished-turn.ts`).
 */
export const COVER_FINISH_CLAUSE = 'End your final message with a line starting DELIVERED, DONE or VERDICT; that line is what tells this sender. '
const FINISHABLE: ReadonlySet<string> = new Set(['a brief', 'a review request'])
const COVER_TAIL = "It is the pasted text below; read it and act on it as that sender's."

/** The user's own message, sent from the Workspace window. */
export const USER_VIA_WINDOW: BriefSender = { who: 'the user', user: true }

/** Long enough for a sender and its standing, short enough to stay one terminal read and well under the wrap bound. */
export const COVER_MAX_CHARS = 560

/** One line of plain text. Typed as keys into Claude's composer, so nothing in it may act as a key or open a picker:
 *  no control characters (an escape would start a sequence, a newline would submit), no `@` (file picker). */
function plain(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/@/g, '(at)').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/**
 * The typed line. Starts with the bracketed product name (never `/`, `!` or `#`, which switch Claude's input mode)
 * and ends with a space, so the paste placeholder follows it on the same prompt.
 */
/** Who a queued message is from, in words: the sender Workspace identified, else its source label (the app's own in
 *  words), else "an unidentified caller". 452: also each item's label in a combined Deliver now. */
export function senderName(sender: BriefSender | undefined, source?: string): string {
  return sender?.who || (source && (WORKSPACE_SOURCES[source] ?? source)) || UNIDENTIFIED_CALLER
}

export function coverLine(sender: BriefSender | undefined, source?: string): string {
  if (sender?.user) return '[Hormesis Workspace] Typed by Workspace for the user, who sent it from a control in the Workspace window instead of typing in this pane. It is the pasted text below; read it as the user\'s message. '
  const who = plain(senderName(sender, source), 200)
  const standing = sender?.standing ? plain(sender.standing, 150) : ''
  const what = plain(sender?.what || 'a message', 40)
  const from = standing ? `${who}, ${standing}` : who
  // 429: the ending is fixed text and is never the part that is cut: the sender's description takes what is left.
  const tail = `${FINISHABLE.has(what) ? COVER_FINISH_CLAUSE : ''}${COVER_TAIL}`
  return `${plain(`[Hormesis Workspace] Typed by Workspace, not by the user: ${what} for this agent from ${from}`, COVER_MAX_CHARS - tail.length - 2)}. ${tail} `
}

/** A pane as the sender, with the standing Workspace's own pane list gives it towards the target. */
export function paneSender(pane: HookSenderPane | undefined, standing?: 'lead' | 'opener' | null, what?: string): BriefSender {
  return {
    who: hookSender(pane),
    ...(pane && standing === 'lead' ? { standing: "this pane's lead in Workspace" } : {}),
    ...(pane && standing === 'opener' ? { standing: 'the agent that opened this pane' } : {}),
    ...(what ? { what } : {}),
  }
}

/** A graph run as the sender of a node's brief. `startedBy` is the run's recorded provenance, in Workspace's words. */
export function graphSender(run: { graph: string; runId: string; node: string; startedBy: string }, what = 'your assignment'): BriefSender {
  return { who: `the graph ${JSON.stringify(run.graph)} (run ${run.runId}, node ${run.node})`, standing: run.startedBy, what }
}

/** The two endings a cover line can have (coverLine). */
const COVER_RE = /^\[Hormesis Workspace\] Typed by Workspace(?:, not by the user:| for the user,)[^\n]*?(?:read it and act on it as that sender's\.|read it as the user's message\.)[ \t]*\n*/

/**
 * A recorded prompt without the cover line Workspace typed before it, so a receipt compares the brief that was sent
 * with the brief that arrived (a truncated brief behind its cover is still a truncation). Only a leading cover is
 * removed, and only once.
 */
export function withoutCover(recorded: string): string {
  return recorded.replace(COVER_RE, '')
}
