/**
 * 398: the ONE rule for a line that answers a hand-off. Pure: no React, no IO.
 *
 * Before this the ledger (`delegation-close.ts`) knew `DELIVERED` / `DONE` only, while Home's Work list also took
 * `NOT DELIVERED`, `VERDICT` and `ACK` and kept those closes in one window's localStorage. Main and the renderer now read
 * the same line the same way, so a close is recorded on the receipt.
 */
export type AnswerKind = 'delivered' | 'not-delivered' | 'verdict' | 'ack'

/** `DELIVERED: …`, `DONE`, `NOT DELIVERED: …`, `VERDICT: PASS|FAIL …`, `**VERDICT** …`, `ACK …`. Upper case, at the line's start. */
export const ANSWER_LINE = /^(?:[-*>\s]|#{1,6}\s)*[*_`]*(DELIVERED|DONE|NOT DELIVERED|VERDICT|ACK)\b[*_`]*\s*:?\s*(.*)$/
export function answerLine(line: string): { kind: AnswerKind; summary: string } | undefined {
  const m = line.trim().match(ANSWER_LINE)
  if (!m) return undefined
  const word = m[1]
  return { kind: word === 'DELIVERED' || word === 'DONE' ? 'delivered' : word === 'NOT DELIVERED' ? 'not-delivered' : word === 'VERDICT' ? 'verdict' : 'ack', summary: m[2].replace(/[*_`]/g, '').trim() }
}

/** How a hand-off ended, read from its answer: `NOT DELIVERED` and a FAIL verdict are the unhappy end. */
export interface HandoffAnswer { kind: 'delivered' | 'not-delivered'; word: AnswerKind; summary: string; line: string }
const cleanLine = (line: string) => line.trim().replace(/^[>#\s-]+/, '').replace(/[*_`]/g, '').trim().slice(0, 200)
function ended(line: string): HandoffAnswer | undefined {
  const a = answerLine(line)
  if (!a) return undefined
  // 414: a line may name its task before the verdict word (`VERDICT T-4F2A9K: FAIL …`).
  const failed = a.kind === 'not-delivered' || (a.kind === 'verdict' && /^\W*FAIL\b/i.test(a.summary.replace(/^T-[0-9A-HJKMNP-TV-Z]{6}\b\s*:?\s*/, '')))
  return { kind: failed ? 'not-delivered' : 'delivered', word: a.kind, summary: a.summary, line: cleanLine(line) }
}

/** The text's LAST non-empty line, when it is an answer line (what a turn's final message ends on). */
export function finalAnswer(text: string | null | undefined): HandoffAnswer | undefined {
  const last = lastLine(text)
  return last ? ended(last) : undefined
}
/** The first answer line anywhere in the text. `ACK` is left out: it says the work was received, not that it ended. */
export function firstAnswer(text: string | null | undefined): HandoffAnswer | undefined {
  for (const raw of (text ?? '').split('\n')) {
    const a = ended(raw)
    if (a && a.word !== 'ack') return a
  }
  return undefined
}
/** r2: every answer line the writer wrote as its OWN, in order. A quoted line (`> DELIVERED …`) is someone else's
 *  words, cited as evidence: it is never the writer's answer. `ACK` is left out, as in `firstAnswer`. */
export function ownAnswers(text: string | null | undefined): HandoffAnswer[] {
  const out: HandoffAnswer[] = []
  for (const raw of (text ?? '').split('\n')) {
    if (/^\s*>/.test(raw)) continue
    const a = ended(raw)
    if (a && a.word !== 'ack') out.push(a)
  }
  return out
}
/**
 * 434e (founder, through the BirdBite BigLead, 15 Oct): agents write `NOT DELIVERED` for "not YET" far more than for
 * "could not". Nils X.'s "NOT DELIVERED T-6XPR8E: rev 7 is waiting on Wade Z.'s round-6 verdict" closed his task as
 * failed; his real answer 9.8 h later ("DELIVERED …; waiting on BIG LEAD's results") then found nothing open, and nobody
 * was told. Measured on 38 real NOT DELIVERED lines (6–15 Oct, `tmp/next191/434-delivery-gaps/e`): all 38 were work in
 * flight (a wait, a run still going, a slot, a window, rows left). Such a line never closes a task; the turn's last line
 * is then a report ("reported, not marked done"). A NOT DELIVERED that states no wait and nothing left ("cannot be
 * done", "refused", "dropped") still ends the task as failed.
 */
const IN_FLIGHT_RE = /\b(?:waiting|waits|wait|awaiting|pending|queued|in progress|in flight|still\b|running|underway|under way|not (?:yet )?(?:started|run)|will (?:run|resume|continue|start)|once\b|until\b|when it (?:finishes|exits|ends)|finishing|remains?|remaining|left\b|to go\b|next\b|for now|needs? (?:your|you|a|the) (?:ruling|go|ok|okay|choice|decision|pick|answer|review|approval)|(?:has|have|is|are)(?:n't| not) (?:yet )?(?:finished|done|started|run|ready))/i
/** r2 (the agent, P1): an explicit terminal outcome of the task. It wins over any wait word in the same line ("cancelled by
 *  the PM while waiting for review"), unless the line also says, affirmatively, that the work goes on (`CONTINUES_RE`). */
const TERMINAL_RE = /\b(?:cancell?ed|abandoned|dropped|refused|won't (?:do|continue|finish|proceed)|will not (?:do|continue|finish|proceed)|I won't\b|(?:cannot|can't|can not) (?:be done|finish|continue|complete|proceed)|no (?:more )?work remains|nothing (?:is |remains |is left )?(?:pending|left|to do)|nothing remains|belongs to (?:another|a different) task|no way to (?:go|continue|finish|proceed)|(?:task|it) is closed)/i
// r3 (the agent): continuation of THIS task, by its writer: first person only ("I'll retry tomorrow", "I will try again",
// "we'll resume"). "A different task will continue" is someone else's work and does not undo this task's end.
const CONTINUES_RE = /\b(?:I'll|I will|we'll|we will)\s+(?:retry|try again|continue|resume|pick (?:it|this) up|run it again|keep going)\b/i
export function notDeliveredInFlight(a: Pick<HandoffAnswer, 'word' | 'summary'>): boolean {
  if (a.word !== 'not-delivered') return false
  // r3: the writer saying it carries on with this task is enough on its own; else a stated end wins; else the words.
  if (CONTINUES_RE.test(a.summary)) return true
  if (TERMINAL_RE.test(a.summary)) return false
  return IN_FLIGHT_RE.test(a.summary)
}
/** An answer that ENDS its task: every DELIVERED / DONE / VERDICT, and a NOT DELIVERED that is not work in flight. */
export const closesTask = (a: Pick<HandoffAnswer, 'word' | 'summary'>): boolean => !notDeliveredInFlight(a)
/** 724c: the text says, in its writer's own lines, that the work goes on and ends nothing: at least one `ACK` or NOT
 *  DELIVERED in flight, and no answer that ends a task. A text with no answer line at all says neither (false). */
export function workGoesOn(text: string | null | undefined): boolean {
  let goesOn = false
  for (const raw of (text ?? '').split('\n')) {
    if (/^\s*>/.test(raw)) continue
    const a = ended(raw)
    if (!a) continue
    if (a.word !== 'ack' && closesTask(a)) return false
    goesOn = true
  }
  return goesOn
}
export const lastLine = (text: string | null | undefined): string | undefined => (text ?? '').split('\n').map(l => l.trim()).filter(Boolean).pop()
