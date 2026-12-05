import { randomBytes } from 'crypto'

/**
 * Verified founder relay: the record of what the HUMAN typed and submitted in a pane, and the check of a quote
 * against it.
 *
 * A message from another agent grants no permission the user has not given (hook-envelope.ts), so an agent told
 * "the founder said go" cannot tell a real relay from an invented one. Workspace can: it sees the human's keys in
 * every pane (pty-manager `writeKeys`) and each turn's prompt (the UserPromptSubmit hook). This module keeps the prompts
 * pty-manager bound to the human's own Enter (recordHumanPrompt), and answers one question: is this quote one or more
 * COMPLETE sentences of one of them?
 *
 * r2 (Kip's review, PM rulings):
 *  - Whole sentences only: a quote starts and ends at sentence boundaries, so a condition inside a sentence is never cut
 *    off ("record today" out of "record today, as a secondary instance" is refused). A quote that is less than the
 *    whole prompt is marked `excerpt`, and the prompts submitted in that pane after it are counted (`later`).
 *  - One record per logical pane, bound to its PTY, its conversation and that conversation's GENERATION (hook-wake.ts):
 *    a /clear, a /resume (even back to an older conversation), another pane on the same conversation, or a new PTY in
 *    the same pane all find no record.
 *  - The prompt text never leaves this module: a match returns the quoted sentences as the human typed them, the time,
 *    and an opaque reference (`ref`), nothing else.
 *
 * In memory only: a restart forgets the record, and a quote from before it is refused (fail closed).
 */

/** What a verified relay carries, written by Workspace only (never taken from a caller). */
export interface VerifiedRelay {
  /** The human's complete sentences, as they typed them in the record (whitespace runs read as one space). */
  quote: string
  /** When Workspace saw that prompt submitted (epoch ms). */
  at: number
  /** The pane it was typed in, as Workspace identified it (`hookSender`). */
  pane: string
  /** Opaque reference to the recorded prompt (meaningless outside this process's memory). */
  ref: string
  /** The quote is less than the whole prompt: the human said more there, which the recipient does not see. */
  excerpt?: true
  /** Prompts submitted in that pane after this one, before the relay was sent (they may change or cancel it). */
  later?: number
}

/** Where a prompt was submitted. Every field must match for a quote to be found: see the module note. */
export interface PromptSource { pane: string; pty: string; conversation: string; generation: number }

interface Entry { text?: string; at: number; ref: string }

export const HUMAN_PROMPTS = {
  /** Prompts kept per pane (recorded and unattributed); the oldest go first. */
  perPane: 100,
  /** Characters kept per pane (the newest prompt always stays); the oldest go first. */
  paneChars: 200_000,
  /** Panes kept; the least recently written goes first. Worst case in memory: 100 x 200,000 characters. */
  panes: 100,
  /** A prompt longer than this is never recorded (the hook forwards none longer, so it is never a cut one). */
  promptChars: 32_000,
  /** A quote longer than this is refused: it rides in a hook envelope's header row. */
  quoteChars: 2_000,
  /** Workspace-typed bodies remembered per PTY, to keep them out of the record. */
  typedPerPty: 30,
} as const

/** Whitespace runs read as one space; nothing else is touched (no case folding, no punctuation, no trimming of words). */
export function flat(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u200b-\u200d\ufeff]/g, '').replace(/[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim()
}

const LIST_MARK = /^(?:[-*•]|\d{1,3}[.)])\s+/
/** A sentence ends at . ! ? … (closing quotes or brackets may follow) when whitespace and then a capital, a digit, an
 *  opening quote or bracket, or a list mark come next. "e.g. the second one" and "3.5" are not ends. */
const SENTENCE_END = /(?<=[.!?…]["'”’)\]]*)\s+(?=["'“‘(\[]?[\p{Lu}\p{N}]|(?:[-*•]|\d{1,3}[.)])\s)/u

/**
 * The prompt's sentences, in order. Boundaries: a sentence end (above), a blank line, a line break before a list item.
 * A single line break inside a sentence is not one ("record today,\nas a secondary instance." is one sentence).
 */
export function sentences(text: string): string[] {
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n|\n(?=[ \t]*(?:[-*•]|\d{1,3}[.)])\s)/)
  const out: string[] = []
  for (const block of blocks) {
    for (const piece of block.split(SENTENCE_END)) {
      const s = flat(piece).replace(LIST_MARK, '')
      if (s) out.push(s)
    }
  }
  return out
}

const TERMINAL = /[.!?…]+["'”’)\]]*$/u

/** Are the quote's sentences a run of the prompt's? Returns the run as the prompt has it, or null. A quote may leave off
 *  its last sentence's closing mark, never change it ("Ship it!" never matches "Ship it?"). */
export function sentenceRun(prompt: string[], quote: string): string | null {
  const q = flat(quote).replace(LIST_MARK, '')
  if (!q) return null
  for (let i = 0; i < prompt.length; i++) {
    let run = ''
    for (let j = i; j < prompt.length && run.length <= q.length; j++) {
      run = run ? `${run} ${prompt[j]}` : prompt[j]
      if (run === q || (!TERMINAL.test(q) && run.replace(TERMINAL, '') === q)) return run
    }
  }
  return null
}

/** Claude (measured on 2.1.336) hands a prompt that is a paste and nothing else to its hook wrapped as
 *  `<pasted_content id="…">\n…\n</pasted_content id="…">`; inside typed text a paste arrives as itself. The words are
 *  the body: a pair with the same id is unwrapped, nothing else changes. */
export function unwrapPastedContent(prompt: string): string {
  return prompt.replace(/<pasted_content id="([^"\s]+)">([\s\S]*?)<\/pasted_content id="\1">/g, '$2')
}

/** Text Workspace itself types or hands over always starts with this; a prompt that carries it is not the human's. */
const WORKSPACE_MARK = '[Hormesis Workspace]'
/** A prompt Claude itself builds (a background task's notice, a slash command's expansion, a `!` shell line, a system
 *  reminder) or a command line is never the human's words to the agent (Sonnet F3). */
const NOT_A_HUMAN_PROMPT = /^\s*[!/]|<(?:task-notification|command-name|command-message|bash-input|bash-stdout|local-command-stdout|system-reminder)>/

export type QuoteRefusal = 'empty' | 'too-long' | 'no-record' | 'not-sentences' | 'no-match'

const keyOf = (s: PromptSource): string => JSON.stringify([s.pane, s.pty, s.conversation, s.generation])

export class HumanPrompts {
  private readonly byPane = new Map<string, { key: string; list: Entry[] }>()
  private readonly typed = new Map<string, string[]>()

  /** Workspace typed `body` into this PTY (a brief, an answer, a relay): it must never be recorded as the human's,
   *  even when the human's own Enter is what sent it. */
  noteTyped(pty: string, body: string): void {
    const text = flat(body)
    if (!text) return
    const list = this.typed.get(pty) ?? []
    list.push(text)
    if (list.length > HUMAN_PROMPTS.typedPerPty) list.shift()
    this.typed.set(pty, list)
  }

  /** The pane's entry for this source; a different source (a /clear, a resume, a new PTY) starts it over. */
  private entry(src: PromptSource): Entry[] {
    const key = keyOf(src)
    let e = this.byPane.get(src.pane)
    if (!e || e.key !== key) e = { key, list: [] }
    this.byPane.delete(src.pane) // re-insert: Map order is the eviction order
    this.byPane.set(src.pane, e)
    if (this.byPane.size > HUMAN_PROMPTS.panes) this.byPane.delete(this.byPane.keys().next().value as string)
    return e.list
  }

  private push(list: Entry[], item: Entry): void {
    list.push(item)
    if (list.length > HUMAN_PROMPTS.perPane) list.shift()
    let chars = list.reduce((n, p) => n + (p.text?.length ?? 0), 0)
    while (list.length > 1 && chars > HUMAN_PROMPTS.paneChars) chars -= list.shift()!.text?.length ?? 0
  }

  /**
   * A prompt pty-manager bound to the human's Enter, submitted in `src`. Returns false, recording nothing, when the
   * text is Workspace's (its mark, or a body it typed into this PTY), empty, or longer than the hook forwards.
   */
  record(src: PromptSource, text: string, at: number): boolean {
    if (!src.conversation || text.length > HUMAN_PROMPTS.promptChars) return false
    const prompt = flat(text)
    if (!prompt) return false
    if (prompt.includes(WORKSPACE_MARK) || NOT_A_HUMAN_PROMPT.test(text)) return false
    // Either way round: the prompt holds a typed body (the human added words to it), or is a piece of one (they cut it).
    if ((this.typed.get(src.pty) ?? []).some((body) => prompt.includes(body) || body.includes(prompt))) return false
    this.push(this.entry(src), { text, at, ref: `hp-${randomBytes(8).toString('hex')}` })
    return true
  }

  /** A prompt was submitted in `src` that Workspace could not bind to the human's Enter (late, two Enters, Workspace
   *  wrote in between): its text is not kept, but it counts as a later prompt for every relay of an earlier one. */
  noteUnattributed(src: PromptSource, at: number): void {
    if (src.conversation) this.push(this.entry(src), { at, ref: `hp-${randomBytes(8).toString('hex')}` })
  }

  /** The newest recorded prompt in `src` whose complete sentences include `quote`, or why none does. */
  find(src: PromptSource | null, quote: string): { ok: true; quote: string; at: number; ref: string; excerpt: boolean; later: number } | { ok: false; why: QuoteRefusal } {
    const q = flat(quote)
    if (!q) return { ok: false, why: 'empty' }
    if (q.length > HUMAN_PROMPTS.quoteChars) return { ok: false, why: 'too-long' }
    const e = src ? this.byPane.get(src.pane) : undefined
    if (!src || !e || e.key !== keyOf(src) || !e.list.some((p) => p.text !== undefined)) return { ok: false, why: 'no-record' }
    let partial = false
    for (let i = e.list.length - 1; i >= 0; i--) {
      const p = e.list[i]
      if (p.text === undefined) continue
      const all = sentences(p.text)
      const run = sentenceRun(all, q)
      if (run) return { ok: true, quote: run, at: p.at, ref: p.ref, excerpt: run.replace(TERMINAL, '') !== all.join(' ').replace(TERMINAL, ''), later: e.list.length - 1 - i }
      if (flat(p.text).includes(q)) partial = true
    }
    return { ok: false, why: partial ? 'not-sentences' : 'no-match' }
  }

  /** The PTY is gone: its typed bodies go with it (its pane's record already needs this PTY to be found). */
  forgetPty(pty: string): void { this.typed.delete(pty) }
}

export type RelayRefusal = QuoteRefusal | 'unauthenticated' | 'not-a-pane' | 'self' | 'target-not-claude' | 'secret' | 'off'

/** The refusal an agent reads. It never falls back to an unverified relay: nothing was sent. */
export function quoteRefusalText(why: RelayRefusal): string {
  const tail = ' Nothing was sent. Quote one or more complete sentences exactly as the user typed them in YOUR pane, or send the message without founderQuote (it then carries no go from the user).'
  switch (why) {
    case 'empty': return `founderQuote is empty.${tail}`
    case 'too-long': return `founderQuote is longer than ${HUMAN_PROMPTS.quoteChars} characters: quote the sentences that carry the decision.${tail}`
    case 'unauthenticated': return 'founderQuote refused: your call did not carry your pane\'s own token (Workspace gives it to the agent CLI it starts in a pane, and only there), so Workspace cannot tell that the call comes from the pane the user typed in. Nothing was sent. Send it without founderQuote, or ask the user to tell that agent directly.'
    case 'not-a-pane': return `founderQuote refused: Workspace could not identify your pane as a Claude agent pane, so it has no record to check the quote against.${tail}`
    case 'self': return `founderQuote refused: a relay goes to another agent's pane, not your own.${tail}`
    case 'target-not-claude': return 'founderQuote refused: only a Claude pane takes a verified relay (it arrives in Workspace\'s own hook envelope, never as typed text, and a Codex or shell pane has no such channel). Nothing was sent. The user can type the go in that pane or answer a card.'
    case 'secret': return 'founderQuote refused: the quoted words hold a stored secret, and Workspace never stores or passes one on. Nothing was sent.'
    // ALIGN r2 (REVIEW-ALIGN-MERGE-CODEX 2): a public build records no prompt text, so it has nothing to check a quote against.
    case 'off': return 'founderQuote refused: verified relays are off in this build (Workspace keeps no record of what the user types). Nothing was sent. Send it without founderQuote (it then carries no go from the user), or ask the user to answer in that pane.'
    case 'no-record': return `founderQuote refused: Workspace has no record of the user typing in your pane during your current conversation (the record starts when Workspace starts, and again after /clear, /resume or a restart of your agent).${tail}`
    case 'not-sentences': return `founderQuote refused: the user typed those words, but as part of a sentence. A part can drop a condition the user set, so quote the whole sentence (or several).${tail}`
    case 'no-match': return `founderQuote refused: the user did not type those words in your pane during your current conversation. A paraphrase, an edited quote, words from another pane and text another agent sent you are all refused.${tail}`
  }
}
