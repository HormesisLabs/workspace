import { refusalLabel } from './permission-refusal'
import { answerLine } from './answer-line'
/**
 * Did the agent END ITS TURN BY ASKING YOU SOMETHING?
 *
 * The gap this closes (#93): HW flags an agent paused at a PERMISSION prompt
 * (Claude fires a blocking Notification hook, the pane goes `blocked`). It was
 * blind to the far more common case — the agent writes "should this be light
 * or system-default?" and ends its turn. From Claude's side that is a plain
 * `Stop`: the pane read `idle`, indistinguishable from work that finished and
 * needs nothing, so a founder could leave an agent parked on a one-word answer
 * indefinitely.
 *
 * WHERE THE TEXT COMES FROM — this is not terminal-byte parsing. Claude Code's
 * Stop hook payload carries the turn's final assistant text verbatim:
 *
 *   { session_id, transcript_path, cwd, hook_event_name: "Stop",
 *     stop_hook_active, last_assistant_message: "…", … }
 *
 * (verified against claude 2.1.220 — full, untruncated markdown). The hook
 * script reads that field, falling back to the last assistant entry in
 * `transcript_path` on builds that predate it. So this classifier sees exactly
 * what Claude wrote, with no ANSI, no spinner frames, no wrapping.
 *
 * FAIL TOWARD SILENCE. A false "awaiting" on every completed agent is worse
 * than missing some questions: it would turn the amber "needs you" signal into
 * noise, which is the one thing this workspace sells. Every rule below is
 * therefore a reason to STAY QUIET, and the bar is "the last thing Claude said
 * is literally a question".
 */

/**
 * How much of the final message the hook ships to the workspace. We only ever
 * look at its tail, and a turn can end with a 200KB file dump — this keeps the
 * localhost POST bounded while leaving far more than the closing paragraph.
 */
export const FINAL_MESSAGE_TAIL_CHARS = 8000

/** ``` / ~~~ fence, at any indent. */
const FENCE_RE = /^\s*(?:```|~~~)/

/**
 * Leading markdown that isn't part of the sentence: list bullets, ordered-list
 * numbers, blockquote carets, headings. A question asked as the last bullet of
 * an "open questions" list is still a question.
 */
const LEADING_MARKUP_RE = /^\s*(?:[>#]+\s*|[-*+]\s+|\d+[.)]\s+)+/

/**
 * Trailing markdown/punctuation that can sit AFTER the question mark:
 * `**Which one?**`, `` `--flag?` ``, `(light or dark?)`, `"…?"`. Stripped
 * before the `?` test so bolded questions — Claude's usual way of asking —
 * are not missed.
 */
const TRAILING_MARKUP_RE = /[*_`~)\]}"'»”’\s]+$/

/**
 * Courtesy closers: the polite sign-off of a turn that FINISHED. "Anything
 * else?" is grammatically a question but semantically "I'm done" — flagging it
 * would put an amber dot on a large share of completed agents, exactly the
 * false-positive flood this feature must not cause. Deliberately narrow: only
 * the "anything else" family, and only when it is the whole short closing line
 * (so "Should I also update anything else in the config, or just this one
 * file?" — a real question that happens to contain the phrase — still counts).
 */
const COURTESY_CLOSER_RE = /\banything else\b/i
const COURTESY_CLOSER_MAX_CHARS = 60

/** Shortest line we'll treat as a question. Guards against a bare "?" line. */
const MIN_QUESTION_CHARS = 3

/**
 * The last line of real prose in `message`, stripped of markdown decoration —
 * or null when the message ends in something that isn't prose (a code block,
 * nothing at all).
 *
 * Line-based, not sentence-based, on purpose: "Should I use A or B? I'll
 * default to A if you say nothing." must NOT flag. The agent asked, then told
 * you what it will do anyway; that turn is not parked on you. Only a message
 * whose final words are the question counts.
 */
export function trailingProseLine(message: string | undefined | null): string | null {
  if (!message) return null
  const lines = message.replace(/\r\n?/g, '\n').split('\n')
  // Drop trailing blank lines — a message almost always ends with one.
  let last = lines.length - 1
  while (last >= 0 && lines[last].trim() === '') last--
  if (last < 0) return null

  // A turn that ends with a closed code block ends with output, not a question.
  if (FENCE_RE.test(lines[last])) return null

  // Is the final line INSIDE a fenced block? Walk back toggling on each fence:
  // an odd count means the block never closed before it, so this line is code.
  //
  // The message may be a TAIL (see FINAL_MESSAGE_TAIL_CHARS) whose opening
  // fence was cut off, in which case an odd count is a closing fence and we
  // wrongly call it code. That errs toward silence, which is the direction we
  // want, and 8000 chars makes it rare.
  let fences = 0
  for (let i = 0; i < last; i++) if (FENCE_RE.test(lines[i])) fences++
  if (fences % 2 === 1) return null

  const line = lines[last].replace(LEADING_MARKUP_RE, '').trim()
  return line === '' ? null : line
}

/** The literal rule: the final line of prose ends in a question mark and isn't a courtesy sign-off. */
function endsOnQuestionMark(message: string | undefined | null): boolean {
  const line = trailingProseLine(message)
  if (!line) return false
  const bare = line.replace(TRAILING_MARKUP_RE, '')
  if (!bare.endsWith('?')) return false
  if (bare.length < MIN_QUESTION_CHARS) return false
  if (bare.length <= COURTESY_CLOSER_MAX_CHARS && COURTESY_CLOSER_RE.test(bare)) return false
  return true
}

/**
 * WHY A QUESTION MARK IS NOT ENOUGH (192, 24 Sep). Two agents sat parked for
 * most of an hour looking finished, because neither ended on "?":
 *
 *   Reply "go" (with any changes) and I'll start.
 *   **To go ahead:** the founder needs to allow `…closeTab` for this pane … Then
 *   send me "resume" and I'll close the 93 one at a time.
 *
 * The second had also been refused by the auto-mode classifier. So a turn also
 * waits when its FINAL PARAGRAPH (never earlier text: a status report that
 * mentions an old ask in passing is not parked on it) asks the reader for a
 * go-ahead or a choice, says it is waiting on them, or, after a refusal, hands
 * the blocked action to a human. Measured on 11,082 real turn-ends
 * (tmp/next191/192-stalled/PRECISION.md) before shipping.
 */
export type TurnWaitKind = 'question' | 'go-ahead' | 'refusal'
export interface TurnWait {
  kind: TurnWaitKind
  summary: string
  denial?: string
  /** Which rule matched, for the audit line. */
  rule: string
  /** The final paragraph (≤ 600 chars): what routing reads to decide whose ask it is. */
  ask?: string
  /**
   * 297: a hash of the WHOLE final message, normalised, so "is this the same ask again?" reads the ask itself, not only
   * its closer: "…deploy the docs site…\n\nWaiting for you." and "…drop the production users table…\n\nWaiting for you."
   * share a final paragraph but are two asks (297v r2, N1). Not a tail: a difference before a long identical status
   * block is still a different ask (297v r3, N2). The Stop hook bounds the message at 8000 chars.
   */
  tail?: string
  /**
   * 380: the turn only STATES that it waits ("I'm holding until you relay X", "waiting on the founder's pick",
   * "deploying needs your go"): nothing is asked of the reader. Still a parked turn (the pane reads awaiting, a graph
   * node is not finished), but never filed as a question with a lead: see `agent-toast-routing`.
   */
  stated?: true
  /**
   * 380 r3: a stated wait whose WHOLE final message asks the reader nothing, in any paragraph: no question, no request,
   * no instruction (`asksAnywhere`). Only this is quiet for the founder: his pick was "real asks still reach me", and a
   * lead's ask can sit three paragraphs above its "Waiting for you." closer.
   */
  asksNothing?: true
  /** 421: a permission refusal of an action only the founder can authorise (deploy, publish, push, delete, send, payment): its ask skips the lead. */
  founderOnly?: true
  /** 441 r3 (founder, 18 Oct): a refusal's ask: what was refused, in plain words from the fixed lists ("secrets rotate",
   *  "git push"). Needs-you titles it "<agent>'s command was blocked: <this>", never the cut detail. */
  refused?: string
}

/** Case, whitespace, markdown emphasis and closing punctuation: none of them makes a different ask. */
export function normaliseAskText(text: string): string {
  return text.toLowerCase().replace(/[*_`"“”‘’']/g, '').replace(/\s+/g, ' ').replace(/[\s.!?…:;,]+$/, '').trim()
}

/** cyrb53: a 53-bit string hash, pure JS so main and renderer agree. Identity within one pane's 10 minutes, not security. */
function hash53(str: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/** The identity of a turn-end's ask: its whole message, normalised, hashed (297 r4). */
export function askTail(message: string | undefined | null): string {
  return hash53(normaliseAskText(message ?? ''))
}

/** How much of the end of a turn counts as its final paragraph. */
const FINAL_BLOCK_MAX_LINES = 4

/** The last paragraph of prose: lines after the last blank line, capped. Empty when the turn ends in code. */
export function finalProseBlock(message: string | undefined | null): string {
  if (!trailingProseLine(message)) return ''
  const lines = message!.replace(/\r\n?/g, '\n').split('\n')
  let last = lines.length - 1
  while (last >= 0 && lines[last].trim() === '') last--
  const block: string[] = []
  for (let i = last; i >= 0 && block.length < FINAL_BLOCK_MAX_LINES; i--) {
    if (lines[i].trim() === '' || FENCE_RE.test(lines[i])) break
    block.unshift(lines[i].replace(LEADING_MARKUP_RE, '').trim())
  }
  return block.join(' ').replace(/\*\*|__|`/g, '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
}

/**
 * Clauses that carry the words of an ask but are the sign-off of a FINISHED
 * turn: an open offer ("if you'd like, I can…"), a courtesy ("let me know if
 * you have questions"), or a reassurance that nothing is owed. Removed before
 * the ask rules run, so a real ask in the same paragraph still counts.
 */
const NOT_AN_ASK: RegExp[] = [
  // First: "Say the word if you want a full run" is an offer, and the next rule would leave "Say the word" behind.
  /\b(?:say|tell me)(?: the word| so)? if you\b[^.;!?]*[.;!?]?/gi,
  /\bif you(?:'d| would)? (?:like|want|prefer|rather|need|meant|mean)\b[^.;!?]*[.;!?]?/gi,
  /\blet me know if\b[^.;!?]*[.;!?]?/gi,
  /\b(?:nothing|no (?:action|decision|input)s?)\b[^.;!?]{0,30}\b(?:needs?|needed|required|waiting|owed|from) (?:you|your)\b[^.;!?]*/gi,
  /\bno (?:action|decision|input) (?:is )?(?:needed|required)\b/gi,
  /\bin case you\b[^.;!?]*[.;!?]?/gi,
  // "…say the word to change it": the decision is made; this offers to undo it.
  /\b(?:say the word|tell me|let me know|just say)\b[^.;!?]{0,10}\bto (?:change|revert|undo|switch|flip) (?:it|that|this|them)\b[^.;!?]*[.;!?]?/gi,
  // The courtesy closer, asked as a question: "Want me to tackle anything else?"
  /[^.!?]{0,40}\banything else\b[^.!?]{0,20}\?/gi,
  /\bneeds you:?\s*(?:0|none|nothing|no)\b/gi,
  // "Needs you / Working / Done" is a list of card states, and "for when you pick it back up" is no deadline.
  /\bneeds you\s*[/|·]/gi,
  /\bfor when you\b[^.;!?]*[.;!?]?/gi,
  // An ask gated on something that has not happened: "If any tab doesn't recover, tell me which."
  /\bif (?!you say\b)[^.;!?,]{3,80},\s*(?:say|tell me|let me know|send me)\b[^.;!?]*[.;!?]?/gi,
  // A card's name in quotes ("Needs you") is not the agent asking.
  /"[^"]{0,40}"/g,
]
/** The graph-node completion protocol: "DELIVERED: …" (but not "NOT DELIVERED: …", which reports a block). */
const COMPLETION_LINE = /^(?:DELIVERED|DONE|VERDICT: PASS)\b:?/

/**
 * 480 (24 Oct): an IDENTIFIER is not prose. A branch, path, lane id or uuid spells words: the agent (2)'s branch
 * "hw/478-needs-you-go-to-agent-53ac8ac6" read as "needs you go", so five "NOT DELIVERED: … Branch hw/478-… waits on
 * card …" status lines were filed as questions with his lead, and each answer woke him to write the same line again.
 * Removed before the ask rules read a paragraph: a token with a slash and a digit, a dot or a second slash (not
 * "approve/reject", not "go/no-go"), and a hyphen chain of four parts or more, or of three with a digit (not
 * "go-ahead", "sign-off", "end-to-end").
 */
const IDENTIFIER_RE = /(?<![\w.~/-])[~.]{0,2}\/?[\w.~@+-]*\/[\w.~@+/-]*|\b[\w.]+(?:-[\w.]+){2,}\b/g
const identifierLike = (token: string): boolean => token.includes('/')
  ? /\d/.test(token) || /\.\w/.test(token) || (token.match(/\//g) ?? []).length >= 2
  : token.split('-').length >= 4 || /\d/.test(token)
export function withoutIdentifiers(text: string): string {
  return text.replace(IDENTIFIER_RE, (token) => identifierLike(token) ? ' ' : token)
}
/** 480: a "NOT DELIVERED" status line asks only when it waits on the READER ("…waiting on your go"); one that waits on
 *  someone else ("waiting on the founder's pick on 95cc0f26", a judge card) reports a block another channel holds. */
const ADDRESSES_READER = /\byou(?:r)?\b/i

/** The agent says outright that it is not asking, or names what it will do if nobody answers ("…? I'll default to A"). */
const DISCLAIMS_ASK = /\b(?:i'm|i am) not asking\b|\bi (?:went with|chose|picked|defaulted to|'ve gone with)\b[^.;!?]*[;.]\s*(?:say the word|tell me|let me know|just say)\b[^.;!?]{0,10}\bto (?:change|revert|undo|switch|flip)\b|\b(?:i'll|i will) (?:default to|go with|assume)\b|\botherwise,? (?:i'll|i will|i'm|this is)\b|\b(?:if you say nothing|if i don't hear|unless you say otherwise)\b/i

const READER = String.raw`(?:you|your|the (?:founder|human|operator|user)'?s?|an? explicit|explicit)`
const DECISION = String.raw`(?:go|go-ahead|go ahead|ok|okay|approval|approve|sign-?off|decision|decide|call|ruling|confirmation|confirm|answer|input|permission|choice|pick|merge)`
/**
 * 380 (9 Oct): AN ASK IS A QUESTION OR A DIRECT REQUEST. A worker's turn that only STATES a wait ("I'm holding until
 * you relay X", "Hand-off note written; I'm waiting on the founder's pick and the Codex review") was filed as a
 * question with its lead, the lead's answer produced the same closing line, and it looped. Measured on 3,047 real
 * turn-ends of 6–9 Oct (tmp/next191/380-status-not-question/DELIVERY.md): the waiting / holding / "your call"
 * statements report something already asked elsewhere (a card, an escalation, an earlier turn).
 *
 * REQUEST_RULES: the turn asks. PARK_RULES: the turn says it waits; that is still a parked turn for every reader of
 * `turnWait` (pane state, graph completion, the founder's own leads), but it is marked `stated` unless the turn
 * declares a block or asks beside it, and a stated wait is never filed with a lead.
 */
const REQUEST_RULES: Array<{ id: string; re: RegExp }> = [
  // "Reply "go" and I'll start" · "say which" · "tell me which" · "send me "resume"".
  // Imperative position only: "…can truthfully say what you wanted" is not a request.
  { id: 'directive', re: /(?:^|[.;:!?,(—–-]\s*|\b(?:just|please|then|and|or|so)\s+)(?:say|reply|tell me|send me|type|give me)\b[^.;!?]{0,30}?\b(?:go|yes|ok|okay|proceed|resume|which|whether|what|how|approved?|push|send (?:it|them)|the word)\b/i },
  { id: 'directive', re: /\blet me know (?:which|whether|what|how|when)\b/i },
  // "The check starts when you reply here with a yes": the request, said as its condition. Only a REPLY to the agent
  // ("until you relay his answer" names a third party's answer; "once you pick on the card" names a card).
  { id: 'directive', re: /\b(?:when|once|as soon as|if) you (?:reply|answer|respond)\b[^.;!?]{0,30}?\b(?:go|yes|ok|okay|here)\b/i },
  { id: 'directive', re: /\b(?:when|once|as soon as) you say (?:go|yes|ok|okay)\b/i },
  // "Your call: let the retries run, or send a short note": a choice put to the reader. Only with the colon: "that's
  // your call" and "it's your decision" close a report.
  { id: 'request', re: /(?:^|[.!?]\s+)(?:still )?your (?:call|decision|choice)\s*:\s*\S/i },
  // "Want me to take the multi-page scan next? That one is a genuine recall gap…": the ask, then its rationale.
  { id: 'reader-question', re: /(?:^|[.!?:]\s+)(?:want me to|shall i|should i|do you want|would you like|ok to|okay to|is it ok|can you|could you|which (?:one|option|way)|go ahead with)\b[^?]{0,200}\?/i },
  // "I need a decision from you on X" · "I need you to pick one": the agent asks the reader for something, in so many
  // words. Present tense, first person: "I'll need you to pick the tool" announces a later ask.
  { id: 'request', re: new RegExp(String.raw`\b(?:i|we) (?:still )?need (?:an? |the |one )?${DECISION}s?\b[^.;!?]{0,30}?\bfrom you\b`, 'i') },
  { id: 'request', re: new RegExp(String.raw`\b${DECISION}s? (?:i|we) (?:still )?need from you\b`, 'i') },
  { id: 'request', re: new RegExp(String.raw`(?:^|[.!?;:]\s+)(?:i|we) (?:still )?need your ${DECISION}\b`, 'i') },
  { id: 'request', re: /(?:^|[.!?;:]\s+)(?:i|we) (?:still )?need you to \w+/i },
]
const PARK_RULES: Array<{ id: string; re: RegExp }> = [
  // "awaiting explicit go from the human" · "waiting on the founder to grant…" · "needs your go-ahead".
  { id: 'waiting-on-reader', re: new RegExp(String.raw`\b(?:awaiting|waiting (?:for|on)|pending|needs?|wants?|requires?|holding for)\b[^.;!?]{0,20}?\b${READER}\b[^.;!?]{0,40}?\b${DECISION}\b`, 'i') },
  // The AGENT waits on the reader — never a bare "needs you" / "waiting on you", which completed
  // reports use to describe the founder's open items ("four items need you", a "Needs you" label). 193.
  // 297: "still" only as the agent's own ("I'm still waiting", "Still waiting on you"): "Judge cards X and Y are still waiting for
  // you" is a report of the founder's open cards (62 such turn-ends in the 2 Oct corpus), and a lead's go-ahead now reaches him.
  { id: 'waiting-on-reader', re: /\b(?:i'm|i am|i'll be|i'll|this is|it's|that's)(?: still)? (?:waiting|blocked|holding) (?:on|for) you\b|(?:^|[.!?;]\s+)still (?:waiting|blocked|holding) (?:on|for) you\b|\bwaiting (?:on|for) you to \w+/i },
  { id: 'waiting-on-reader', re: new RegExp(String.raw`\b(?:with|until|before) ${READER}\b[^.;!?]{0,30}?\b${DECISION}\b`, 'i') },
  // 297: the wait as the turn's LAST sentence, often its own closing paragraph: "…before I continue.\n\nWaiting for
  // you." Anchored to the end of the block, so a report that names the founder's open items ("Waiting on you: the DNS
  // change; done: …") or a wait on anything else ("Waiting for the build.") is not one. A colon starts no sentence (r2,
  // F5): "Status: judge card a4cb: waiting for you." is a report line.
  { id: 'waiting-on-reader', re: /(?:^|[.!?;]\s+)(?:(?:i'm|i am|still|now)\s+)?(?:waiting|standing by|holding|blocked) (?:on|for) you(?:r (?:reply|answer|go|go-ahead|decision|call|input|ok|okay|approval))?\s*[.!…]*$/i },
  // (297's "I need a decision from you on X" is a request: REQUEST_RULES.)
  // "your call" · "up to you" · "I won't … without your OK".
  { id: 'your-call', re: /\b(?:your call|up to you|your decision|your choice)\b/i },
  { id: 'your-call', re: /\bwithout (?:your|an?|the founder'?s?)? ?(?:explicit )?(?:ok|okay|go|go-ahead|approval|sign-?off|say-so)\b/i },
  // "I'll hold until you…" · "once you approve, I'll…" · "once allowed, I'll…".
  // Holding FOR THE READER: "I'm waiting for the test suite" is work in flight, not a wait on anyone.
  // 297 r2: "your" followed by a build is a wait on the build ("I am waiting for your CI run to finish"), and a lead's
  // turn-end now reaches the founder. Narrow on purpose: every other "your …" (your line, your next step, your "ship it")
  // is still the ask it was in release263 (measured: evidence/PRECISION.md).
  { id: 'holding', re: new RegExp(String.raw`\b(?:i'll|i will|i'm|i am) (?:hold|holding|wait|waiting|pause|pausing|stand by|standing by|stopped here|stopping here)\b[^.;!?]{0,30}?\b(?:(?!your (?:ci|build|builds|tests?|test suite|test run|run|pipeline|deploy|deployment|job|jobs|script|command|process|export|upload|download|sync|migration)\b)${READER}|go|go-ahead)\b`, 'i') },
  { id: 'holding', re: /\b(?:once|when|after|as soon as) (?:you(?:'ve)? )?(?:confirm|approve|allow|grant|decide|say|reply|give|pick|choose)\w*\b/i },
  { id: 'holding', re: /\b(?:once|when|after) (?:it's |that's |this is )?(?:allowed|approved|granted|confirmed)\b/i },
]
/** Only after a refusal do these mean "I am stopped until a human acts". */
const REFUSAL_HANDOFF: RegExp[] = [
  /\b(?:allow|approve|grant|permit|accept)\b[^.;!?]{0,60}?\b(?:permission|prompt|rule|call|command|action|access|tool)\b/i,
  /\brun (?:it|this|that|these|them|the (?:command|script)s?) yourself\b/i,
  /(?:^|\s)!\s?[a-z./]/i,
  /\/permissions\b/,
]
/** The final paragraph is ABOUT the refusal: without this, a wait on a budget call in a turn that was refused something else would be mislabelled. */
const REFERS_TO_REFUSAL = /\b(?:permission|permissions|classifier|blocked|denied|refused|allow(?:ed)?|allow rule|prompt)\b/i

/** 434 D1': who the turn's owner is, as Workspace names it (its lead's title, identity name), for the one rule that
 *  needs it. Callers that pass nothing get the generic words only ("you", "your", "the/my lead"). */
export interface TurnWaitContext {
  ownerNames?: readonly string[]
  /** 434 D2: the owner spoke to this pane after the human last typed in it, so "you" / "your" in a closing line means
   *  the owner. Without it a closing line that is not an answer line counts only when it NAMES the owner: a worker the
   *  founder talks to directly writes "it waits for your OK typed in this pane" to him, not to its lead. */
  youMeansOwner?: boolean
}

/** 434: the rule name of an ask inferred from an answer line that waits on the owner; routing binds it to the owner. */
export const OWNER_WAIT_RULE = 'answer-waits-on-owner'
/** A wait and what it is ON: "waiting / waits / blocked / pending / holding / depends on|for|until <target>". Never
 *  "needs …": reports say "four items need you" / "nothing needs you" of the founder's open items (193). */
const WAIT_RE = /\b(?:waiting|waits|wait|blocked|pending|holding|depends?|depending)\s+(?:on|for|until)\s+([^.;!?\n]{1,80})/gi
/** A negated or resolved wait ("nothing is waiting on you", "no longer waiting on the agent"): not a wait (r2, the agent). */
const NEGATED_BEFORE_RE = /\b(?:no longer|not|nothing|nobody|no one|never|none|neither|nor)\b[^.;!?]{0,25}$|n't\s+(?:\w+\s+){0,2}$/i
/** Last name words too common to name anyone ("Hormesis Workspace PM" → "pm" is not a name). */
const NOT_A_NAME = new Set(['lead', 'agent', 'worker', 'reviewer', 'checker', 'codex', 'claude', 'review', 'pair', 'owner'])
const nameWords = (s: string): string[] => s.toLowerCase().replace(/[’']s\b/g, '').match(/[a-z0-9]+/g) ?? []
/** The first words of `words`, joined, are exactly `name` (so "BIG LEAD's" is "biglead", but "bigleader" is not). */
function startsWithName(words: readonly string[], name: string): boolean {
  let acc = ''
  for (const w of words) { acc += w; if (acc === name) return true; if (acc.length >= name.length) return false }
  return false
}
/** r2 (the agent, P1): the wait's TARGET is the owner when the target BEGINS with it: "you" / "your …", "the/my lead",
 *  the owner's full name, or the last word of it (5+ letters, not a role word), as whole words. "the reviewer you
 *  assigned", "the test runner for your branch", "Will X for your branch review" wait on someone else. Only what is
 *  waited on counts: the target is cut at before / after / then / once. */
function targetIsOwner(waitText: string, ownerNames: readonly string[] | undefined, you = true): boolean {
  const words = nameWords(waitText.split(/\b(?:before|after|then|once|so that|until it)\b/i)[0])
  if (!words.length) return false
  if (you && (words[0] === 'you' || words[0] === 'your')) return true
  if ((words[0] === 'the' || words[0] === 'my') && words[1] === 'lead') return true
  for (const name of ownerNames ?? []) {
    const nw = nameWords(name)
    if (!nw.length) continue
    if (nw.join('').length >= 4 && startsWithName(words, nw.join(''))) return true
    const last = nw[nw.length - 1]
    if (last.length >= 5 && !NOT_A_NAME.has(last) && startsWithName(words, last)) return true
  }
  return false
}
/** 434 D1'' r2: an answer line of the turn's LAST paragraph, the writer's own (not a `>` quote), DELIVERED or NOT
 *  DELIVERED, with an affirmative wait (not negated, not inside a quoted example) whose target is the owner.
 *  Nils X.'s 9.8 h lines were "DELIVERED T-6XPR8E: Wade Z. passed rev 7…; waiting on BIG LEAD's G1–G3 results": the task
 *  had already closed on an earlier NOT DELIVERED, so only the question path can carry it. the agent's "NOT DELIVERED
 *  T-PN2X0S: P1 waits on your relaunch…" is the same ask. */
export function answerWaitsOnOwner(message: string | undefined | null, ownerNames?: readonly string[], d2?: { youMeansOwner?: boolean }): boolean {
  // r2 (the agent): a fenced block is an example, never the writer's own words: it is removed (an unclosed fence runs to
  // the end) before the closing paragraph is found.
  const prose = (message ?? '').replace(/\r\n?/g, '\n').replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))/gm, '\n')
  const paragraphs = prose.trim().split(/\n\s*\n/)
  const last = paragraphs[paragraphs.length - 1] ?? ''
  for (const raw of last.split('\n')) {
    if (/^\s*>/.test(raw)) continue // a quoted line is someone else's words
    // r3 (the agent): inline code (`waiting on the agent` as a rejected input) is dropped from the RAW line, before
    // `answerLine` strips its backticks; the summary is the text after the answer word ("NOT DELIVERED" is no negation).
    const bare = raw.replace(/`[^`]*`/g, ' ')
    const a = answerLine(bare)
    const answer = !!a && (a.kind === 'delivered' || a.kind === 'not-delivered')
    // 434 D2 (`d2`): the last paragraph's own lines that are not answer lines count too, only for a pane that HAS an owner
    // (a lead talking to the founder has none: its "still waiting on your push" stays 380's stated wait), and their
    // "you" / "your" mean the owner only when the owner spoke to the pane after the human last typed in it.
    if (!answer && (!d2 || !ownerNames?.length)) continue
    // A quoted example is not a wait: double quotes, and (r2) single quotes that open after a space or punctuation and
    // close before one, so an apostrophe ("BIG LEAD's results", "I'm") is never taken for a quote.
    const line = (answer ? a!.summary : bare).replace(/"[^"]*"|“[^”]*”|‘[^’]*’/g, ' ').replace(/(^|[\s(:\[])'[^'\n]+'(?=[\s.,;:!?)\]]|$)/g, '$1 ')
    for (const m of line.matchAll(WAIT_RE)) {
      if (NEGATED_BEFORE_RE.test(line.slice(Math.max(0, (m.index ?? 0) - 40), m.index))) continue
      if (targetIsOwner(m[1] ?? '', ownerNames, answer || !!d2?.youMeansOwner)) return true
    }
  }
  return false
}

/**
 * 434 D1'' (r2, the agent's P2): every established rule decides first and its result stands (labels included); only a
 * turn they leave unparked is read for an answer line that waits on its owner (`answerWaitsOnOwner`).
 */
export function turnWait(message: string | undefined | null, denial?: string | null, ctx?: TurnWaitContext): TurnWait | null {
  const base = turnWaitBase(message, denial)
  if (base || !answerWaitsOnOwner(message, ctx?.ownerNames, { youMeansOwner: ctx?.youMeansOwner })) return base
  const refused = typeof denial === 'string' && denial.trim() !== ''
  return { kind: 'go-ahead', summary: questionSummary(message), rule: OWNER_WAIT_RULE, ask: finalProseBlock(message).slice(-600) || questionSummary(message), tail: askTail(message), ...(refused ? { denial: denialReason(denial!) } : {}) }
}

/**
 * Is this turn parked on a human? `denial` is the auto-mode / permission
 * refusal text the hook found in the SAME turn, if any. Null = the turn is
 * finished or continuing on its own, which is the answer on any doubt.
 */
function turnWaitBase(message: string | undefined | null, denial?: string | null): TurnWait | null {
  const summary = questionSummary(message)
  const refused = typeof denial === 'string' && denial.trim() !== ''
  const block0 = finalProseBlock(message)
  const aboutRefusal = refused && REFERS_TO_REFUSAL.test(block0)
  const ask = block0.slice(-600) || summary
  const tail = askTail(message)
  const tag = (kind: TurnWaitKind, rule: string, stated = false): TurnWait => aboutRefusal
    ? { kind: 'refusal', summary, denial: denialReason(denial!), rule, ask, tail }
    : { kind, summary, rule, ask, tail, ...(refused ? { denial: denialReason(denial!) } : {}), ...(stated ? { stated: true as const } : {}), ...(stated && !asksAnywhere(message) ? { asksNothing: true as const } : {}) }
  // A turn whose final paragraph is its completion line is finished, whatever else it mentions (193).
  if (COMPLETION_LINE.test(block0) && !/\bNOT DELIVERED\b/.test(block0)) return null
  if (endsOnQuestionMark(message)) return tag('question', 'question-mark')
  if (!block0) return null
  let block = withoutIdentifiers(block0)
  if (DISCLAIMS_ASK.test(block)) return null
  // Quoted replies are the ask itself ('Reply "go"'), so keep their words while dropping the quotes' other uses.
  block = block.replace(/"(go|yes|ok|okay|resume|proceed|approved?[^"]*|push it|merge|send them)"/gi, '$1')
  for (const re of NOT_AN_ASK) block = block.replace(re, ' ')
  const hit = REQUEST_RULES.find((r) => r.re.test(block))
  if (hit) return tag('go-ahead', hit.id)
  const park = PARK_RULES.find((r) => r.re.test(block))
  if (park) {
    // 380: the wait is ASKED, not only stated, when the turn declares itself blocked (the graph protocol's "NOT
    // DELIVERED:", a refusal the paragraph is about), when the closing paragraph also puts a question ("Lena: what
    // should the rework change? I'm holding until you say."), or when it only closes an ask made just above it
    // ("I need your decision on whether to ship… before I continue.\n\nWaiting for you.").
    // 480: NOT DELIVERED makes the wait an ask only when it is on the reader (`ADDRESSES_READER`).
    const asked = aboutRefusal || (/^NOT DELIVERED\b/.test(block0) && ADDRESSES_READER.test(block)) || /\?(?=\s|$)/.test(block) || asksJustAbove(message)
    return tag('go-ahead', park.id, !asked)
  }
  if (refused && REFUSAL_HANDOFF.some((re) => re.test(block))) return { kind: 'refusal', summary, denial: denialReason(denial!), rule: 'refusal-handoff', ask, tail }
  return null
}

/** The paragraph before the closing one asks (a question mark at its end, or a request), and the closing one is short. */
function asksJustAbove(message: string | undefined | null): boolean {
  if (!message) return false
  const paragraphs = message.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/).map((p) => p.trim()).filter(Boolean)
  if (paragraphs.length < 2 || paragraphs[paragraphs.length - 1].length > CLOSER_MAX_CHARS) return false
  const above = paragraphs[paragraphs.length - 2]
  if (endsOnQuestionMark(above)) return true
  let block = withoutIdentifiers(finalProseBlock(above))
  if (!block.trim() || DISCLAIMS_ASK.test(block)) return false
  for (const re of NOT_AN_ASK) block = block.replace(re, ' ')
  return REQUEST_RULES.some((r) => r.re.test(block))
}
/** A closing line that only says "Waiting for you." / "I'll wait for your go.", not a paragraph of its own news. */
const CLOSER_MAX_CHARS = 80

/**
 * 380 r5 (PM ruling after two reviews of narrower shapes): an INSTRUCTION is any sentence or line whose FIRST WORD is
 * one of these verbs, whatever follows it: an object or none, a name, a number, lower case, punctuation or none
 * ("Drop the production users table.", "Ship v41 today.", "Deploy staging.", "Pick 2.", "Decide"). A list marker, an
 * opening quote or bracket, and a lead-in ("please", "then", "now", "first", "next", "and", "so") may precede the verb.
 * It cannot tell an instruction from a report line in the same form ("Check passed on both modes", "Set the timeout to
 * 5 s"): such a message is filed / keeps its card, the safe side for a path that otherwise tells nobody anything.
 * The one exception is a LABEL: the verb, at most one more word, then a colon ("Check 3: green", "Update: nothing new",
 * "Review verdict: PASS", "Open items:"). A verb that puts a decision to the reader is never a label ("Pick one: A or
 * B", "Decide: ship or hold").
 */
const IMPERATIVE_VERBS = String.raw`(?:approve|accept|reject|pick|choose|confirm|decide|reply|answer|tell|say|send|run|rerun|re-run|open|check|review|look at|read|click|press|paste|type|grant|allow|merge|deploy|drop|delete|remove|publish|ship|push|install|restart|close|set|add|give|provide|sign|pay|buy|try|test|verify|update|rotate|enable|disable|start|stop|restore|revert|create|make|move|rename|upload|download|cancel|let me know|go ahead)`
/** The list, for the sweep in the tests. */
export const INSTRUCTION_VERBS: readonly string[] = IMPERATIVE_VERBS.slice(3, -1).split('|')
const DECISION_VERBS =/^(?:approve|accept|reject|pick|choose|confirm|decide|reply|answer|tell|say|send|grant|allow|sign|pay|buy|let me know|go ahead)$/i
const INSTRUCTION_HEAD_RE = new RegExp(String.raw`(?:^|[.!?]\s+)["'(\[]*(?:(?:please|then|now|first|next|and|so),?\s+)?["'(\[]*(${IMPERATIVE_VERBS})(?![\w-])`, 'gi')
const LABEL_REST_RE = /^(?:\s+[^\s:]+)?\s*:/
function opensWithInstruction(text: string): boolean {
  INSTRUCTION_HEAD_RE.lastIndex = 0
  for (let m = INSTRUCTION_HEAD_RE.exec(text); m; m = INSTRUCTION_HEAD_RE.exec(text)) {
    const rest = text.slice(m.index + m[0].length)
    if (DECISION_VERBS.test(m[1]) || !LABEL_REST_RE.test(rest)) return true
    INSTRUCTION_HEAD_RE.lastIndex = m.index + 1
  }
  return false
}
/** A quoted card name ("Needs you") is no ask; a quoted ARGUMENT of an instruction is (`Approve "release v41".`, `Reply "go batch A deploy".`). */
const QUOTED_NAME_RE = /"[^"]{0,40}"/g
/** r5: "please" anywhere. */
const PLEASE_RE = /\bplease\b/i
/** r6: the only text the "?" test does not read, besides fenced code blocks: an inline code span and a whole URL token. */
const INLINE_CODE_RE = /`[^`\n]*`/g
const URL_TOKEN_RE = /\bhttps?:\/\/\S+|\bwww\.\S+/gi

/**
 * Does the WHOLE final message ask the reader anything: a question, a request, or an instruction, in ANY paragraph
 * (code blocks apart)? Wider than `turnWait`, which reads the closing paragraph only: this answers "may this turn-end
 * stay quiet for the founder", so every doubt is an ask.
 */
export function asksAnywhere(message: string | undefined | null): boolean {
  if (!message) return false
  let fenced = false
  const paragraphs: string[][] = [[]]
  const prose: string[] = []
  for (const raw of message.replace(/\r\n?/g, '\n').split('\n')) {
    if (FENCE_RE.test(raw)) { fenced = !fenced; paragraphs.push([]); continue }
    if (fenced) continue
    prose.push(raw)
    if (raw.trim() === '') { paragraphs.push([]); continue }
    paragraphs[paragraphs.length - 1].push(raw.replace(LEADING_MARKUP_RE, '').trim().replace(/\*\*|__|`/g, '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'"))
  }
  // r6 (PM ruling after the agent's review of r5): the "?" test is dumb and fail-safe. On the RAW message, with only
  // fenced code blocks, inline code spans and whole URL tokens removed, ANY "?" is an ask. Nothing else is stripped
  // first: r5 looked after the offer / quoted-name strips and at what followed the mark, and so missed
  // `"Is the snapshot usable?" is the question I need answered.` and "Is the snapshot usable?Both plans depend on it."
  if (prose.join('\n').replace(INLINE_CODE_RE, ' ').replace(URL_TOKEN_RE, ' ').includes('?')) return true
  for (const lines of paragraphs) {
    if (lines.length === 0) continue
    // Line by line for the sentence-start rules (a list item is its own sentence), joined for the rest.
    const strip = (text: string): string => {
      let t = text.replace(/"(go|yes|ok|okay|resume|proceed|approved?[^"]*|push it|merge|send them)"/gi, '$1')
      for (const re of NOT_AN_ASK) t = t.replace(re, ' ')
      return t
    }
    const block = strip(lines.join(' '))
    if (REQUEST_RULES.some((r) => r.re.test(block))) return true
    for (const line of lines) {
      // The instruction rule reads the line with its quotes in place: stripped, `Approve "release v41".` was
      // "Approve ." (r4).
      let t = line
      for (const re of NOT_AN_ASK) if (re.source !== QUOTED_NAME_RE.source) t = t.replace(re, ' ')
      if (PLEASE_RE.test(t) || opensWithInstruction(t)) return true
    }
  }
  return false
}

/**
 * What a refusal is called on a card and a pane badge ("Claude stopped on a refusal (…)").
 *
 * 427: only FIXED text. This used to return whatever stood in the refusal's first brackets, else its first clause; a
 * deny rule's text is "Permission to use Bash with command <the command> has been denied", so the command itself was
 * shown, and bracketed free text ("[password swordfish]") passed as a reason. Now: the classifier's bracketed rule
 * name when it is one this build knows (421's list, in the list's own spelling), "a permission rule" for a deny rule,
 * and otherwise nothing: the card then reads "stopped on a refusal" with no reason.
 */
export function denialReason(denial: string): string | undefined {
  const bracket = /\[([^\]\n\r]{2,60})\]/.exec(denial)
  const label = bracket ? refusalLabel(bracket[1]) : undefined
  if (label) return label
  return DENY_RULE_RE.test(denial) ? DENY_RULE_REASON : undefined
}
/** Claude Code's sentence for a call a deny rule (or the human's "No") refused. */
const DENY_RULE_RE = /\bPermission to use [^\n]{1,200}? has been denied\b/
export const DENY_RULE_REASON = 'a permission rule'
/** A reason as it may be SHOWN: one `denialReason` can produce, or nothing (a record written by an older build may hold free text). */
export function shownDenialReason(reason: string | undefined | null): string | undefined {
  return reason === DENY_RULE_REASON ? reason : refusalLabel(reason)
}

/**
 * Does this turn end WAITING ON A HUMAN — a question, a request for a
 * go-ahead or choice, or a hand-off after a refusal? Every caller (the Stop
 * route, graph completion, authored toasts) means exactly that: a turn that
 * asks "Reply go and I'll start" is no more finished than one that asks
 * "Shall I start?".
 */
export function finalMessageAsksQuestion(message: string | undefined | null, denial?: string | null, ctx?: TurnWaitContext): boolean {
  return turnWait(message, denial, ctx) !== null
}
/**
 * The toast a question-ending turn deserves, replacing the hook's proposed
 * "Claude done" (info, 5s).
 *
 * STICKY is the whole point. A 5s info card is exactly how a parked question
 * scrolled past unnoticed — the human was looking at another pane. This gets
 * the same treatment as a permission prompt: amber, ttlMs 0, dismissed only by
 * the human. Click-through routing to the originating pane is unchanged; the
 * server resolves that from paneId / claudeSessionId / cwd as it already does.
 */
export function awaitingToast(message: string | undefined | null, agent = 'Claude', denial?: string | null, ctx?: TurnWaitContext): {
  severity: 'warn'
  title: string
  detail: string | undefined
  ttlMs: number
  wait: TurnWait
} {
  const wait = turnWait(message, denial, ctx) ?? { kind: 'question' as const, summary: questionSummary(message), rule: 'caller' }
  return {
    severity: 'warn',
    // Says what HAPPENED, not just that attention is wanted — "Claude needs
    // you" is already the permission-prompt wording and the two are different
    // situations the human answers differently.
    title: wait.kind === 'refusal' ? `${agent} stopped on a refusal${shownDenialReason(wait.denial) ? ` (${shownDenialReason(wait.denial)})` : ''}`
      : wait.kind === 'go-ahead' ? `${agent} is waiting for a go-ahead`
      : `${agent} asked you something`,
    detail: wait.summary || undefined,
    ttlMs: 0,
    wait,
  }
}

/** Longest question we'll put on a toast card before trimming from the FRONT. */
const SUMMARY_MAX_CHARS = 240

/**
 * The question, shaped for a toast card: the same trailing line the classifier
 * used, with any markdown fences of emphasis removed and long ones trimmed
 * from the FRONT — the end of a question carries the actual choice ("…light or
 * system-default?"), the preamble does not.
 */
export function questionSummary(message: string | undefined | null): string {
  const line = trailingProseLine(message)
  if (!line) return ''
  // Strip paired emphasis markers so the card doesn't show literal asterisks.
  const clean = line.replace(/\*\*|__|(?<!`)`(?!`)/g, '').trim()
  if (clean.length <= SUMMARY_MAX_CHARS) return clean
  return '…' + clean.slice(clean.length - SUMMARY_MAX_CHARS)
}
