/**
 * Did a producer's turn DELIVER its assignment, or only end?
 *
 * A turn ending is not delivery. A worker that starts long subprocesses and
 * writes "Both runs are in progress; I'll resume when they finish" has ended
 * its turn, and treating that as completion started a review of absent
 * artifacts (WS-022, Provider compatibility). Producers are therefore briefed
 * with an explicit protocol, and their final line decides:
 *
 *   DELIVERED: <summary>        the assignment is done
 *   NOT DELIVERED: <remaining>  stopped before done (waiting, blocked, partway)
 *
 * NOT DELIVERED holds. A final message that says work is still running holds,
 * with or without the protocol. A missing line with no such signal is accepted
 * but recorded: models forget protocol lines, and a hard requirement would turn
 * each lapse into a silent stall. Declared `outputs` are checked on every
 * delivery.
 */
export const DELIVERY_PROTOCOL =
  'When — and only when — this assignment is complete and every artifact it asks for exists, end your final message with exactly one line:\n' +
  'DELIVERED: <one-line summary>\n' +
  'If you stop before that (waiting on a process, blocked, or partway), end with this line instead:\n' +
  'NOT DELIVERED: <what remains and what you are waiting on>'

export type DeliveryReading =
  | { delivered: true; summary: string; unmarked?: boolean }
  /** `notStarted` (387): the turn says the agent did not begin, which is a refusal or a wait for someone, not work in flight. */
  | { delivered: false; reason: string; notStarted?: true }

/**
 * 387 (B): a turn in which the agent itself says it did not do the assignment. The daily report's node wrote "Your
 * message came through as pasted text only … so I haven't started on it", ended its turn, and was "accepted as
 * delivered": its reviewer began on nothing and no report was made. Read only where there is no DELIVERED line.
 *
 * r2: two things are told apart.
 * - WHO says it. Only the agent's own statement about THIS assignment counts: first person ("I haven't started on
 *   it", "I cannot proceed") or said of the assignment itself ("the requested report remains unstarted", "unable to
 *   execute this brief", "no report has been produced", "before I start, please confirm"). Quoted text (double
 *   quotes, code, a `>` line), speech reported of someone else ("one customer replied …") and history ("earlier I
 *   could not proceed") are content of a report, not the agent's status.
 * - WHAT was not done. The assignment as a whole, not one part of finished work: "I did not start the optional
 *   appendix" and "I haven't made any changes to the API" are reports.
 * Wording nobody listed here is still accepted as before (a forgotten protocol line must not stall a run).
 *
 * r4: a hold needs the no-work statement AND no STRUCTURAL delivery evidence. Evidence is a DELIVERED line (read
 * before this) or the brief's declared output files, present, non-empty and written since the run started (the
 * runner checks those: freshOutputs). Nothing in the wording counts as evidence: "the database is ready" beside "I
 * haven't started the report" is a refusal. How the request arrived is never a refusal by itself. Every other turn
 * is read as before.
 */
const NEG = String.raw`(?:have not|haven['’]t|did not|didn['’]t|do not|don['’]t|will not|won['’]t|am not going to|['’]m not going to|am unable to|['’]m unable to|am not able to|['’]m not able to|cannot|can['’]t|could not|couldn['’]t|am not|['’]m not)`
/** The assignment, named as a whole. */
const WORK = String.raw`(?:it|this|that|them|these|those|anything|any of (?:it|this|that|them)|(?:the|this|that|your|these|those)(?: \w+)? (?:brief|assignment|task|work|request|report|message|instructions?|job))`
const DO = String.raw`(?:start(?:ed|ing)?|beg[iua]n(?:ning)?|act(?:ed|ing)?|proceed(?:ed|ing)?|execut(?:e|ed|ing)|carr(?:y|ied|ying) out|follow(?:ed|ing)?|do(?:ne|ing)?|work(?:ed|ing)?|perform(?:ed|ing)?|complet(?:e|ed|ing)|produc(?:e|ed|ing)|writ(?:e|ten|ing)|run(?:ning)?)`
/** What may follow the verb when the statement is about the whole assignment: nothing, a reason, or the assignment. */
const WHOLE = String.raw`(?:\s+(?:on|with))?(?:\s+${WORK})?(?:\s+(?:yet|at all|so far|alone|on (?:that|this) basis))?(?=\s*(?:$|[,.;:!?)—–-]|(?:because|until|unless|since|as|without|before|so|and|but|while|pending)\b))`
const NOT_STARTED: RegExp[] = [
  new RegExp(String.raw`\bI(?: |(?=['’]))${NEG}(?: yet| actually)? ${DO}${WHOLE}`, 'i'),
  // "I read the brief but haven't made any changes." Only as the end of its sentence: "I haven't made any changes to the API" reports finished work.
  new RegExp(String.raw`\bI(?: |(?=['’]))${NEG} (?:ma(?:k|d)e any changes|created? anything|done anything)(?: yet)?\s*[.!]?$`, 'i'),
  /(?:^|[.!?:]\s+)(?:still )?not started\b/im,
  // Said of the assignment, with no "I".
  /\b(?:the|this|that|your)(?: \w+)? (?:brief|assignment|task|work|request|report|job) (?:remains?|is|was|stays?)(?: still)? (?:unstarted|not started|not begun|untouched|not done|undone|unwritten|not written)\b/i,
  // r3: with the same object rule as the first-person form: "unable to complete the optional appendix" is a report.
  new RegExp(String.raw`(?:^|[,;:]\s*|\b(?:I am|I['’]m|am|was) )(?:unable|not able|declining|refusing) to ${DO}${WHOLE}`, 'i'),
  /\bno (?:report|work|output|artifact|file|change)s? (?:has|have) (?:yet )?been (?:produced|made|written|created|started|done|generated)\b/i,
  /\bnothing (?:has been|was|is) (?:done|produced|written|started|changed|made)\b/i,
  /\bbefore I (?:start|begin|proceed|act|do (?:it|this|anything)|go ahead)\b[^.!?]*\b(?:please|confirm|can you|could you|I need|need you|tell me|let me know)\b/i,
  /\bI(?:['’]m| am) (?:holding off|checking with you before|waiting for you before|waiting for your (?:confirmation|go-ahead|approval))\b/i,
]
// r3: HOW a request arrived ("it came as pasted text", "it is not from you") is provenance, not a refusal. A finished
// report may say it. It holds nothing by itself; the sentence must also say the work was not done (the forms above).

/** Someone else's words, or an earlier state: content of the report, not the agent's status now. */
const REPORTED = /\b(?!(?:You|I)\b)(?:(?:the |a |an |one |our |their |his |her |each |every |some |another )?(?:customer|client|user|vendor|supplier|partner|team|colleague|manager|reviewer|agent|person|someone|somebody|they|he|she)|[A-Z][\w.-]*(?: [A-Z][\w.-]*)?) (?:said|says|replied|replies|wrote|writes|reported|reports|answered|answers|responded|responds|stated|states|told (?:me|us)|complained|mentioned|noted)\b/
const HISTORY = /\b(?:earlier|previously|initially|at first|originally|formerly|yesterday|last (?:turn|time|attempt|check-in|update|run|week))\b/i

/** A sentence with what it only quotes removed: double-quoted text and code spans. */
const unquoted = (sentence: string): string => sentence.replace(/"[^"]*"|“[^”]*”|«[^»]*»|`[^`]*`/g, ' ').replace(/\s+/g, ' ').trim()

/** The sentence that says so, for the hold's reason; null when the turn does not say it. */
export function saysNotStarted(message: string | undefined | null): string | null {
  const text = (message ?? '').trim()
  if (!text) return null
  let fenced = false
  const own: string[] = []
  for (const line of text.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; continue }
    if (fenced || /^\s*>/.test(line)) continue // a fenced block or a quoted line is not the agent speaking
    own.push(line)
  }
  // Quotes are removed before sentences are cut, so a full stop inside a quotation does not end the agent's sentence.
  const sentences = own.map(unquoted).join('\n').split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean)
  for (const sentence of sentences) {
    if (REPORTED.test(sentence) || HISTORY.test(sentence)) continue
    if (NOT_STARTED.some((re) => re.test(sentence))) return sentence.slice(0, 240)
  }
  return null
}

// Unfinished work is read from DEFERRAL about this work, not from words like
// "running" or "in progress" that describe finished results ("the dev server is
// running", "fixed the status stuck in progress"); independent review measured
// 8/12 false holds on the earlier broad pattern.
//
// First-person deferral with a condition ("I'll resume when they finish", "I will
// write evidence.json after it completes") is unambiguous and holds on its own,
// unless the condition is the human's ("after you merge", "when you're ready") or
// the sentence is an offer ("if CI flags anything I'll…"). A bare deferral ("I
// will report back") or an impersonal one ("once they finish", "waiting for the
// suite to finish") holds only alongside a sign that work is still going:
// impersonal phrasing also describes code ("the job will resume when the lock is
// released").
const SUBJECT = String.raw`(?:\bI(?:'ll|’ll| will| am going to|'m going to|’m going to)|^will)`
const DEFER_VERB = String.raw`(?:resume|continue|check back|report|write|finish|rerun|re-run|run|verify|update|come back|get back|pick\s+(?:\S+\s+){0,2}up)`
const CONDITIONAL_DEFERRAL = new RegExp(String.raw`${SUBJECT}\s+${DEFER_VERB}\b(?:\s+\S+){0,4}?\s+(?:when|once|after|as soon as)\s+(?!you\b|you're\b|you’re\b|your\b)`, 'i')
// An offer is a hypothetical about the human or a failure, not any sentence with
// "if": "I'll write evidence.json after the mutants finish, if they pass" defers.
const OFFER = /\bif (?:you|anything|something|CI|needed|necessary|wanted|required)\b|\bby you\b/i
const BARE_DEFERRAL = /\bI(?:'ll|’ll| will)\s+(?:resume|continue|check back|report back|pick (?:it|this) (?:back )?up)\b/i
const IMPERSONAL_DEFERRAL = /\b(?:(?:when|once) (?:they|it|those|these|the [\w-]+(?: [\w-]+)?) (?:finish(?:es)?|complete[sd]?|(?:are|is) done)|waiting (?:for|on) .{0,80}?to (?:finish|complete))/i
/** 518: the turn's last sentence reports work still going on in its own words ("Uid 903 (August) is capturing now.",
 *  "uid 929 is still running"): present progressive with "now", or "still …ing". "is missing" is not ongoing work. */
const STILL_GOING = /\b(?:is|are)\s+(?:still\s+[a-z]{3,}ing|[a-z]{3,}ing\s+now)\b/i
const ONGOING = /\b(?:in progress|still running|still going|(?:are|is) (?:still )?running|kicked off|started)\b|\bwaiting (?:for|on)\b/i

/**
 * Positive protocol lines: the label at the START of a line, optionally after
 * markdown emphasis, a symbol or emoji, or a short "Status:" style label. Mentions
 * inside prose ("12 batches delivered - the rest…") are not protocol lines.
 *
 * The asymmetry is deliberate: positive DELIVERED must be upper case and at line
 * start, as the protocol instructs ("Status: delivered — 12 of 40 batches…" is
 * prose), while NOT DELIVERED is detected far more widely (NOT_UPPER, NOT_LOWER)
 * because holding is the safe side.
 */
const PREFIX = String.raw`^(?:[^\p{L}\p{N}\s]+\s*)?(?:([\p{L}][\p{L} ]{0,20}):\s*)?`
const DELIVERED_LINE = new RegExp(String.raw`${PREFIX}DELIVERED\b\s*[:—–-]\s*(.*)$`, 'u')
const NOT_DELIVERED_LINE = new RegExp(String.raw`${PREFIX}NOT\s+DELIVERED\b\s*[:—–-]\s*(.*)$`, 'iu')
/**
 * A NOT DELIVERED mention that is not a current status: the WHOLE remainder is
 * empty ("Not delivered: nothing", "— none"). Only skipped beside a positive
 * DELIVERED line; "NOT DELIVERED: nothing yet — the run is at 37%" holds.
 */
const EMPTY_REMAINDER = /^(?:nothing|none|n\/?a|-+|—)(?:\s*(?:remains|left))?(?:\s*[,;:—–-]?\s*all scope complete)?\s*\.?$/i

/**
 * Non-empty lines with markdown emphasis removed, with quoted code set aside.
 * An agent may format its OWN status line as code, so: a whole-line code span is
 * read by its contents, and a fenced block whose only content is a protocol line
 * is read as that line. Code spans inside prose ("- `NOT DELIVERED: …` holds")
 * and fenced logs with other content are quotes and are dropped. An unterminated
 * fence hides nothing.
 */
function cleanLines(message: string): string[] {
  const out: string[] = []
  const emit = (raw: string) => {
    const whole = /^\s*(?:[-*+>]\s+|\d+[.)]\s+)?[*_]*`([^`]+)`[*_]*\s*$/.exec(raw)
    const line = (whole ? whole[1] : raw.replace(/`[^`]*`/g, '')).replace(/[*_~]/g, '').trim()
    if (line) out.push(line)
  }
  let fence: string[] | null = null
  for (const raw of message.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(raw)) {
      if (!fence) { fence = []; continue }
      const content = fence.map((l) => l.trim()).filter(Boolean)
      if (content.length === 1 && (DELIVERED_LINE.test(content[0]) || NOT_DELIVERED_LINE.test(content[0]))) emit(content[0])
      fence = null
      continue
    }
    if (fence) fence.push(raw)
    else emit(raw)
  }
  for (const raw of fence ?? []) emit(raw)
  return out
}

/**
 * Every line with code marks and emphasis removed but their CONTENTS kept, fenced
 * or not. NOT DELIVERED is detected on these, fail-safe: however the agent
 * formats or quotes it, holding is the safe side (a quoted mention costs a
 * visible hold and a check-in; a missed one starts a review of absent work).
 */
function statusLines(message: string): string[] {
  return message.split('\n')
    .filter((l) => !/^\s*(?:```|~~~)/.test(l))
    .map((l) => l.replace(/[`*_~]/g, '').trim())
    .filter(Boolean)
}

/**
 * Fail-safe NOT DELIVERED detection, independent of PREFIX: numbered lists
 * ("1. NOT DELIVERED: …"), labels with digits or punctuation ("evidence.json:",
 * "Step 2:"), long labels, tables and mid-line per-item status ("harness DELIVERED,
 * evidence NOT DELIVERED: …") are all partial delivery.
 * - Upper-case NOT (YET) DELIVERED counts anywhere in a line: the protocol words
 *   in upper case are the signal.
 * - Lower case counts at the start of a line after any non-letter prefix (list
 *   markers, digits, table pipes) and an optional label of up to 60 non-colon
 *   characters. Mid-line prose ("notifications were not delivered when…") does not.
 * Beside a DELIVERED line, a match is skipped when the text before it is a recap
 * (exactly a recap label such as "Previous status:" or "Before:", or prose with a
 * recap word such as "earlier", "rather than" or "last turn"; bare "was" is not).
 */
const NOT_UPPER = /\bNOT\s+(?:YET\s+)?DELIVERED\b(.*)$/u
const NOT_LOWER = /^[^\p{L}]*(?:([^:]{1,60}):\s*)?not\s+(?:yet\s+)?delivered\b(.*)$/iu
const PROSE_RECAP = /\b(?:earlier|previously|initially|formerly|rather than|instead of|last (?:turn|time|attempt|check-in|update))\b/i
const LABEL_RECAP = /^[^\p{L}]*(?:(?:previous|earlier|prior|former|initial|old)(?:\s+[\p{L}-]+){0,2}|before|initially)\s*:\s*$/iu

export function readDelivery(message: string | undefined, protocol: boolean): DeliveryReading {
  const text = (message ?? '').trim()
  // Any current NOT DELIVERED holds, wherever it is: a later DELIVERED line
  // ("NOT DELIVERED: evidence.json / DELIVERED: harness") is partial delivery, not
  // completion. Recaps and empty summaries are skipped only beside a DELIVERED
  // line, which is what keeps a check-in reply that recaps the old status from
  // looping.
  const lines = cleanLines(text)
  const delivered = lines.map((l) => DELIVERED_LINE.exec(l)).filter((m): m is RegExpExecArray => !!m)
  for (const line of statusLines(text)) {
    const up = NOT_UPPER.exec(line)
    const low = up ? null : NOT_LOWER.exec(line)
    if (!up && !low) continue
    const before = up ? line.slice(0, up.index) : (low![1] ?? '')
    const rest = ((up ? up[1] : low![2]) ?? '').replace(/^\s*[:—–\-(.|]*\s*/, '').replace(/[)|\s]*$/, '')
    const recap = PROSE_RECAP.test(before) || LABEL_RECAP.test(before)
    if (delivered.length && (EMPTY_REMAINDER.test(rest) || recap)) continue
    return { delivered: false, reason: `the agent reported NOT DELIVERED: ${rest || 'no reason given'}` }
  }
  if (delivered.length) return { delivered: true, summary: delivered[delivered.length - 1][2] }
  const tail = text.slice(-600)
  const sentences = tail.split(/[.!?]+(?=\s|$)|[;\n]+/).map((x) => x.trim()).filter(Boolean)
  const deferred = sentences.some((x) => CONDITIONAL_DEFERRAL.test(x) && !OFFER.test(x))
  if (deferred || ((BARE_DEFERRAL.test(tail) || IMPERSONAL_DEFERRAL.test(tail)) && ONGOING.test(tail))) {
    return { delivered: false, reason: `the turn ended deferring unfinished work: "${tail.split('\n').filter(Boolean).pop()?.slice(0, 200)}"` }
  }
  // 518: a turn whose last sentence reports a row still running is a progress note, not a delivery.
  const last = sentences.at(-1)
  if (last && STILL_GOING.test(last)) return { delivered: false, reason: `the turn ended with work still in progress: "${last.slice(0, 200)}"` }
  // 387: no DELIVERED line and the agent says it did not start: nothing was delivered, whatever else the turn says.
  const notStarted = saysNotStarted(text)
  if (notStarted) return { delivered: false, reason: `the agent did not start the assignment: "${notStarted}"`, notStarted: true }
  // No line and no unfinished-work signal. Accepted so a forgotten protocol line
  // cannot silently stall a run; the caller records the missing line.
  return { delivered: true, summary: '', ...(protocol ? { unmarked: true } : {}) }
}

/**
 * 387 r4: is every declared output there as a regular, non-empty file written since `sinceMs` (the run's start)? The only delivery
 * evidence, beside a DELIVERED line, that overrules a turn saying the agent did not start. No outputs declared: no.
 */
export async function freshOutputs(cwd: string, outputs: string[] | undefined, sinceMs: number): Promise<boolean> {
  if (!outputs?.length) return false
  const { stat } = await import('fs/promises')
  const { isAbsolute, resolve } = await import('path')
  for (const out of outputs) {
    try {
      const s = await stat(isAbsolute(out) ? out : resolve(cwd, out))
      // r5: a regular file only. A directory at the path (even a fresh one) is not the file the brief asked for.
      if (!s.isFile() || s.size === 0 || s.mtimeMs < sinceMs) return false
    } catch {
      return false
    }
  }
  return true
}

/** Declared outputs that are missing or empty, relative to the node's cwd. */
export async function missingOutputs(cwd: string, outputs: string[] | undefined): Promise<string[]> {
  if (!outputs?.length) return []
  const { stat } = await import('fs/promises')
  const { isAbsolute, resolve } = await import('path')
  const missing: string[] = []
  for (const out of outputs) {
    try {
      const s = await stat(isAbsolute(out) ? out : resolve(cwd, out))
      if (s.isFile() && s.size === 0) missing.push(`${out} (empty)`)
    } catch {
      missing.push(out)
    }
  }
  return missing
}
