import { Terminal } from '@xterm/headless'
import { terminalFrame, type TerminalFrame } from './terminal-frame'

/**
 * 278 r3: what a Claude pane's terminal SHOWS right now, for the one decision that must never guess: may Workspace press
 * Enter after typing a brief? Every byte the pane prints is fed to a headless terminal of the pane's size, so the screen
 * is read the way the human sees it — not inferred from the byte stream, where a blinking ⏺ redrawn after a prompt's
 * footer made a live Bash prompt read as answered (r2, F1) and each new prompt type needed its own pattern (F2).
 *
 * Measured with real claude 2.1.285 and 2.1.286 (tmp/next191/278-claude-delivery/r3/runs/probe-*):
 * - the composer is a box between two full-width `─` rules whose first line starts with `❯` in column 0, and the cursor
 *   sits inside it; a short paste shows as text, a long or multi-line one as `[Pasted text #N …]`;
 * - Bash, Write, Edit, WebFetch, MCP permission prompts, AskUserQuestion and plan approval all REPLACE that box with a
 *   numbered select (`❯ 1. Yes…`, the cursor on it); AskUserQuestion even draws its own pair of rules around the select.
 * Anything else — no composer box, a select or a prompt footer anywhere on screen, our text not in the box — is doubt,
 * and doubt withholds the Enter.
 */

export interface ScreenSnapshot {
  lines: string[]
  cursorX: number
  cursorY: number
  /** 672: row `y` as `lines[y]` with every FAINT cell (SGR 2) blanked: only the ink a human could have typed. Absent on a
   *  hand-built snapshot (then every character counts as ink: fail closed). Lazy, and the plain row whenever the mirror
   *  has moved on since `readNow`. */
  ink?: (y: number) => string
  /** 357 r4: every row's cells captured in the same tick as `lines` (`PaneScreen.readFrozen`): what each showed and whether
   *  it was faint. Never consults the live mirror, so a redraw after the snapshot cannot change what it says was shown. */
  frozen?: FrozenCell[][]
}

/** 357 r4: one cell as the snapshot saw it (the right half of a wide character is not listed). */
export interface FrozenCell { ch: string; w: number; faint: boolean }

export type ComposerVerdict =
  | { ok: true; composer: string }
  | { ok: false; why: 'prompt' | 'no-composer' | 'not-in-composer'; detail: string }

/** A full-width rule: Claude draws the composer box with these (U+2500). Dashed `╌` separators inside prompts are not. */
const RULE = /^─{20,}$/
/** J4 (port of an earlier contributor’s 95aa7dec1). Claude Code 2.1.330 caps the composer's height and scrolls a taller draft inside it,
 *  saying so in the rule itself: `─── ↑ 2 more ───…` on top when rows are hidden above the box's first row (the contributor measured
 *  it 23 Nov on Windows at 80×24: 7 rows of a 9-row brief show; claude-screen.330.test.ts). The `❯` row is then one of
 *  the hidden ones, so the box read as "no composer" and a tall brief was pasted but never got its Enter. The bottom rule
 *  with rows hidden below (`↓ N more`) is ASSUMED to have the same shape, not measured: with it the end of the draft is
 *  off screen, so composerShowsBrief still withholds the Enter. */
const SCROLL_RULE = /^─{2,} [↑↓] \d+ more ─{10,}$/
const SCROLLED_UP = /^─{2,} ↑ \d+ more ─{10,}$/
const isRule = (line: string): boolean => { const t = line.trim(); return RULE.test(t) || SCROLL_RULE.test(t) }
/** A numbered select's pointer: `❯ 1. Yes`, `❯ 2. No` — every measured prompt draws one, with the cursor on it. */
const SELECT = /^❯\s*\d+\.\s/
/** Prompt footers, as whole lines. Any one on screen is a prompt waiting for an answer. */
const PROMPT_FOOTERS = [/^Esc to cancel\b/, /^Enter to select\b/]
/** A prompt's question sentence. Ordinary prose (Claude's reply, our brief) can say the same thing, so these count only
 *  where a prompt could be: anywhere when no composer holds the cursor, else below the composer's bottom rule (r3 F1). */
const PROMPT_QUESTIONS = [/^Do you want to .*\?$/, /Would you like to proceed\?$/]
/** Claude's paste placeholder, `[Pasted text #N]` or `[Pasted text #N +L lines]`, COMPLETE through its `]`. Matched on
 *  whitespace-squashed composer text (395): behind 387's cover line it can wrap at any of its spaces. */
const PLACEHOLDER = /\[Pastedtext#(\d+)(?:\+(\d+)lines)?\]/g
/** Any start of one, complete or not. More starts than complete placeholders is a marker cut short: doubt (395 r2). */
const PLACEHOLDER_START = /\[Pasted/g

const squash = (s: string): string => s.replace(/\s+/g, '')
/** Each complete placeholder in squashed text as `N+L` (L = 0 when it shows no line count). */
const placeholders = (squashed: string): string[] => [...squashed.matchAll(PLACEHOLDER)].map((m) => `${m[1]}+${m[2] ?? 0}`)
/** Line breaks as Claude counts them for its placeholder: inside the body, a trailing break not counted. */
const pastedLineBreaks = (body: string): number => (body.replace(/[\r\n]+$/, '').match(/\r\n|\r|\n/g) ?? []).length

/** Where the composer box is: its top and bottom rule rows, and its text with the leading `❯` dropped. */
function findComposer(snap: ScreenSnapshot): { top: number; bottom: number; text: string; scrolled: boolean; below: boolean } | null {
  const rules: number[] = []
  snap.lines.forEach((l, y) => { if (isRule(l)) rules.push(y) })
  // The last box on screen whose first line is the composer's `❯` (column 0) and that holds the cursor.
  for (let i = rules.length - 2; i >= 0; i--) {
    const top = rules[i], bottom = rules[i + 1]
    // J4: a top rule that says rows are hidden above stands in for the `❯` row (it scrolled out of the box).
    const scrolledUp = SCROLLED_UP.test(snap.lines[top].trim())
    if (bottom - top < 2 || !(snap.lines[top + 1]?.startsWith('❯') || scrolledUp)) continue
    if (snap.cursorY <= top || snap.cursorY >= bottom) return null
    // `scrolled`: either rule says rows are hidden. Such a box holds a draft taller than itself: never empty.
    // `below` (J4 r2): the bottom rule carries a scroll mark, so rows are hidden under the last visible one (any mark there
    // counts, whichever way its arrow points): what the draft ends with is not on screen.
    const below = SCROLL_RULE.test(snap.lines[bottom].trim())
    return { top, bottom, text: snap.lines.slice(top + 1, bottom).join('\n').replace(/^❯/, ''), scrolled: scrolledUp || below, below }
  }
  return null
}

/** 287 r2: Claude's normal composer box holds the cursor (a key typed now goes into the composer, not a prompt). */
export function composerHoldsCursor(snap: ScreenSnapshot): boolean {
  return findComposer(snap) != null
}

/** May a brief be TYPED now? `block` says why not (nothing drawn, a prompt, no composer holding the cursor); otherwise
 *  `composer` is the composer's text before typing, for composerShowsBrief to compare against. */
export function screenBlock(snap: ScreenSnapshot | null): { block: string | null; composer: string } {
  if (!snap) return { block: 'nothing drawn yet', composer: '' }
  const prompt = promptOnScreen(snap)
  if (prompt) return { block: `a prompt is on screen (${prompt.slice(0, 60)})`, composer: '' }
  const box = findComposer(snap)
  return box ? { block: null, composer: box.text } : { block: 'its composer is not on screen', composer: '' }
}

/** 287: which of promptOnScreen's rules held a pane, and the single screen row it matched (≤ PROMPT_LINE_MAX chars), so a
 *  false hold names itself in the inbox and on the chip. `question-no-composer`: no composer box holds the cursor, so a
 *  question sentence anywhere counts; `question-below-composer`: one drawn under the composer's bottom rule. */
export type PromptRule = 'select' | 'footer' | 'question-no-composer' | 'question-below-composer'
export interface PromptMatch { rule: PromptRule; line: string }
export const PROMPT_LINE_MAX = 120

/** promptOnScreen with the rule that matched. The rules are r3b's, unchanged. */
export function promptMatch(snap: ScreenSnapshot): PromptMatch | null {
  const box = findComposer(snap)
  const hit = (rule: PromptRule, l: string): PromptMatch => ({ rule, line: l.slice(0, PROMPT_LINE_MAX) })
  for (let y = 0; y < snap.lines.length; y++) {
    const l = snap.lines[y].trim()
    if (SELECT.test(l)) return hit('select', l)
    if (PROMPT_FOOTERS.some((re) => re.test(l))) return hit('footer', l)
    if ((!box || y > box.bottom) && PROMPT_QUESTIONS.some((re) => re.test(l))) return hit(box ? 'question-below-composer' : 'question-no-composer', l)
  }
  return null
}

/** 720: Claude's menu at its usage limit is on screen (it replaces the composer, so no composer box holds the cursor):
 *  its question and, under it, its free row. Read from the founder's pane, 28 Nov. */
export function limitMenuOnScreen(snap: ScreenSnapshot): boolean {
  if (findComposer(snap) !== null) return false
  const rows = snap.lines.map(squash)
  const asked = rows.indexOf('Whatdoyouwanttodo?')
  return asked >= 0 && rows.slice(asked + 1).some((r) => /^(?:❯)?\d\.Stopandwaitforlimittoreset$/.test(r))
}

/** A prompt that takes the next Enter as its answer is drawn on screen: its numbered select or one of its footers on any
 *  row, or its question sentence where no composer box sits above it (every measured prompt REPLACES the composer). */
export function promptOnScreen(snap: ScreenSnapshot): string | null {
  return promptMatch(snap)?.line ?? null
}

/**
 * POSITIVE evidence that an Enter now submits `body` from Claude's normal composer: no prompt anywhere on screen, the
 * composer box holds the cursor, and it shows our brief — its last characters (the cursor follows them), or exactly one
 * complete `[Pasted text #N +L lines]` placeholder that `before` (the composer text read before typing) did not have,
 * with this body's line count.
 * J4 (with 95aa7dec1; an earlier contributor’s A11): the tail counts only once the composer has CHANGED since `before`, which is read right
 * before the body is typed. A resend identical to what the box already showed ends with that tail before its own paste
 * paints, and an Enter then would send the old copy. In a scrolled box the visible rows are all there is to compare.
 */
export function composerShowsBrief(snap: ScreenSnapshot | null, body: string, before: string): ComposerVerdict {
  if (!snap) return { ok: false, why: 'no-composer', detail: 'nothing drawn yet' }
  const prompt = promptOnScreen(snap)
  if (prompt) return { ok: false, why: 'prompt', detail: prompt }
  const box = findComposer(snap)
  if (!box) return { ok: false, why: 'no-composer', detail: `cursor at row ${snap.cursorY}, no composer box around it` }
  // J4 r2 (Codex review r1, required 1): rows hidden BELOW the visible ones. Neither proof below holds then: the visible
  // text is not the draft's end, and a placeholder says nothing of what follows it. No Enter, whatever is shown.
  if (box.below) return { ok: false, why: 'not-in-composer', detail: `rows are hidden below the composer's last visible row; it shows ${JSON.stringify(box.text.slice(-80))}` }
  const tail = squash(body).slice(-24)
  const shown = squash(box.text)
  if (tail && shown.endsWith(tail) && shown !== squash(before)) return { ok: true, composer: box.text }
  // 395 r2, fail closed: every placeholder in the box is complete, EXACTLY one is new since `before`, and its line count is
  // this body's (Claude shows the body's line breaks, none for a one-line paste). A cut-short marker, a second new
  // placeholder or another paste's count is not this brief.
  const marks = placeholders(shown)
  if ((shown.match(PLACEHOLDER_START) ?? []).length === marks.length) {
    const had = placeholders(squash(before))
    const fresh = marks.filter((m) => { const i = had.indexOf(m); if (i < 0) return true; had.splice(i, 1); return false })
    if (fresh.length === 1 && fresh[0].endsWith(`+${pastedLineBreaks(body)}`)) return { ok: true, composer: box.text }
  }
  return { ok: false, why: 'not-in-composer', detail: `composer shows ${JSON.stringify(box.text.slice(-80))}` }
}

/** 595: Claude's normal composer box holds the cursor and is EMPTY, with no prompt anywhere on screen: positive evidence
 *  that no draft is in it (the human sent or cleared it some way no hook confirmed). Any doubt is false.
 *  672 (founder, 20 Nov: "send my draft then deliver when I haven't actually written anything"): an empty composer is
 *  rarely blank. Claude 2.1.329 draws its own FAINT text in it (measured, tmp/next191/672-false-draft-and-messaging-standard/
 *  probe/run2): the `Try "…"` placeholder (start, and after Backspace, Esc, an empty paste or clearing), `Press up to edit
 *  queued messages` (an Enter while it works queues the line) and `Nothing obvious to suggest yet.` (after a turn), each
 *  with the cursor at the box's first column. That is empty too: no ink in the box and the cursor where an empty
 *  composer keeps it. Typed and pasted text (`[Pasted text #N …]` included) is never faint. */
export function composerShownEmpty(snap: ScreenSnapshot | null): boolean {
  if (!snap || promptOnScreen(snap)) return false
  const box = findComposer(snap)
  if (box === null) return false
  // J4: rows of the draft are scrolled out of the box (`↑ N more` / `↓ N more` in its rule): a draft, never "empty".
  if (box.scrolled) return false
  // 672b r2 (review #2): positive empty-cursor evidence for the blank case too. Typed spaces look blank, but they move the
  // cursor past column 2 (or onto a second row): that is a draft, never "empty".
  if (!cursorWhereEmptyKeepsIt(snap, box)) return false
  // r3 (review R2 #2, asymmetric safety): a BLANK box is not proof of empty: typed spaces with the cursor moved home
  // (Ctrl-A) look exactly like it. Only Claude's own faint text (placeholder, queued hint, suggestion), which it draws
  // only in an empty composer, is.
  return composerOnlyFaint(snap, box)
}

/** 672b r2: the cursor is where an EMPTY Claude composer keeps it: its first (and only) row, column 2, after `❯ `. */
function cursorWhereEmptyKeepsIt(snap: ScreenSnapshot, box: { top: number; bottom: number }): boolean {
  return box.bottom - box.top === 2 && snap.cursorY === box.top + 1 && snap.cursorX === 2
}

/** 672b: what Claude's composer holds on screen, for the composer state machine (composer-state.ts): `empty`
 *  (composerShownEmpty), `text` (ink a human could have typed, in the box holding the cursor, no prompt on screen), or
 *  null (nothing drawn, a prompt, no composer box holding the cursor, or faint text with the cursor somewhere an empty
 *  composer never keeps it). Hand-built snapshots (no ink): any text is text. */
export function claudeComposerReading(snap: ScreenSnapshot | null): 'empty' | 'text' | null {
  if (!snap || promptOnScreen(snap)) return null
  const box = findComposer(snap)
  if (box === null) return null
  if (composerShownEmpty(snap)) return 'empty'
  const rows: string[] = []
  for (let y = box.top + 1; y < box.bottom; y++) rows.push(snap.ink ? snap.ink(y) : snap.lines[y] ?? '')
  if (rows.join('\n').replace(/^❯/, '').trim()) return 'text'
  // r2: no ink, but a box taller than one row or the cursor moved on from column 2: typed whitespace or newlines, a draft.
  if (box.text.trim() === '' && !cursorWhereEmptyKeepsIt(snap, box)) return 'text'
  return null
}

/** 672b: the signature of Claude's composer: every row of its box (faint text included) and the cursor RELATIVE to the
 *  box, or null when no box holds the cursor. What an edit of the composer changes; a title, a spinner, a transcript line
 *  or the box moving on screen never does (r2, review #1). */
export function claudeComposerSignature(snap: ScreenSnapshot): string | null {
  const box = findComposer(snap)
  return box ? `${snap.lines.slice(box.top + 1, box.bottom).join('\n')}\n@${snap.cursorX},${snap.cursorY - box.top}` : null
}

/** 672: the composer box shows only Claude's own faint text: no ink after the `❯`, and the cursor at its first column on
 *  its first row (an empty composer's place; typed text puts the cursor after it). No ink reader: never. */
function composerOnlyFaint(snap: ScreenSnapshot, box: { top: number; bottom: number }): boolean {
  if (!snap.ink || snap.cursorY !== box.top + 1 || snap.cursorX !== 2) return false
  const rows: string[] = []
  for (let y = box.top + 1; y < box.bottom; y++) rows.push(snap.ink(y))
  // r3: the faint text must actually be THERE (a blank box of typed spaces has no ink either).
  const shown = snap.lines.slice(box.top + 1, box.bottom).join('\n').replace(/^❯/, '').trim()
  return shown !== '' && rows.join('\n').replace(/^❯/, '').trim() === ''
}

type InkCell = { getChars(): string; getWidth(): number; isDim(): number; isInverse?(): number }

/** 672: a row's text with faint cells blanked, the way `translateToString(true)` spells it (wide characters once, trailing
 *  blanks trimmed).
 *  730: `cursorX` (the cursor's row only): Claude draws its cursor as an INVERSE cell, and on its own faint text that cell
 *  is the text's first letter, not faint (measured on 2.1.333, the sign-in stop: `❯\xa0\x1b[7mO\x1b[27m\x1b[2mnce fixed,
 *  resend your message`). That one cell is Claude's too when the next drawn cell is faint, so it is blanked like faint.
 *  Typed text is never faint, so a letter a human typed under the cursor is followed by ink or nothing, and stays ink. */
export function inkOfRow(line: { length: number; getCell(x: number): InkCell | undefined } | undefined, cursorX?: number): string {
  if (!line) return ''
  let out = ''
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x)
    if (!cell || cell.getWidth() === 0) continue
    const chars = cell.getChars() || ' '
    out += cell.isDim() || (x === cursorX && cursorOnFaint(line, x, cell)) ? ' '.repeat(chars.length) : chars
  }
  return out.replace(/\s+$/, '')
}

/** 730: the inverse cell under the cursor is directly followed by a faint, non-blank cell: Claude's drawn cursor sitting on
 *  the first letter of its own faint text. */
function cursorOnFaint(line: { length: number; getCell(x: number): InkCell | undefined }, x: number, cell: InkCell): boolean {
  if (!cell.isInverse?.()) return false
  for (let n = x + 1; n < line.length; n++) {
    const next = line.getCell(n)
    if (!next || next.getWidth() === 0) continue
    return !!next.isDim() && (next.getChars() || ' ').trim() !== ''
  }
  return false
}

/** 595: the composer (holding the cursor, no prompt on screen) shows exactly ONE complete paste placeholder, with this
 *  body's line count, and nothing else but the one-line cover typed before it (387). Placeholder evidence only: a long
 *  paste never shows its own text, so a tail that happens to match is not this brief (568's rule). */
export function composerShowsOnlyPaste(snap: ScreenSnapshot | null, body: string, cover: string): boolean {
  if (!snap || promptOnScreen(snap)) return false
  const box = findComposer(snap)
  if (!box) return false
  const shown = squash(box.text)
  const marks = placeholders(shown)
  if (marks.length !== 1 || (shown.match(PLACEHOLDER_START) ?? []).length !== 1 || !marks[0].endsWith(`+${pastedLineBreaks(body)}`)) return false
  return shown.replace(PLACEHOLDER, '') === squash(cover)
}

/** 357: why the composer's text at a human's Enter is unknown (each one means "not provably the human's"). */
export type SubmissionUnknown = 'no-screen' | 'prompt' | 'no-composer' | 'taller' | 'no-ink' | 'layout' | 'faint' | 'empty' | 'wrap' | 'placeholder'

/** A placeholder in RAW composer text: its words can wrap onto the next row at any of its spaces (395). */
const RAW_PLACEHOLDER = /\[Pasted\s+text\s+#(\d+)(?:\s+\+(\d+)\s+lines)?\]/g

/** 357 r4: what the composer showed, in order: literal text (each character as shown, spaces included) and `null` for a
 *  row break the screen PROVES stood for whitespace. Literals never start or end with whitespace next to a break. */
export type ShownPart = string | null
export interface ComposerShown { parts: ShownPart[]; text: string }

/** 357 r4: a character whose width Claude (string-width) and the mirror (xterm, Unicode 6) may count differently: emoji,
 *  East Asian and other wide-range text. Below U+1100 and the common dashes, quotes and ellipsis both count one cell. */
const widthUnsure = (ch: string): boolean => /[^\u0000-\u10ff\u2010-\u2027]/.test(ch)

/** One composer row's content (after its two-cell gutter), in mirror cells; `slack`: unsure-width characters counted. */
interface ShownRow { text: string; used: number; slack: number; lead: Run; trail: Run }
interface Run { w: number; slack: number; whole: boolean }

function shownRow(cells: FrozenCell[]): ShownRow {
  const blank = (c: FrozenCell): boolean => c.faint || !c.ch.trim()
  let text = '', x = 0, used = 0, slack = 0
  const at: number[] = []
  for (const c of cells) {
    at.push(x)
    text += c.faint ? ' ' : c.ch || ' '
    x += c.w
    if (!blank(c)) { used = x; slack += widthUnsure(c.ch) ? 1 : 0 }
  }
  const run = (from: number, step: 1 | -1): Run => {
    let w = 0, n = 0, i = from
    for (; i >= 0 && i < cells.length && !blank(cells[i]); i += step) { w += cells[i].w; n += widthUnsure(cells[i].ch) ? 1 : 0 }
    // whole: the run is all the row's ink (forward), or reaches the row's first cell (backward: the word may have begun on
    // the row above)
    return { w, slack: n, whole: step === 1 ? at[i] === undefined || at[i] >= used : i < 0 }
  }
  const last = cells.reduce((k, c, i) => (blank(c) ? k : i), -1)
  return { text: text.trim(), used, slack, lead: run(0, 1), trail: last < 0 ? { w: 0, slack: 0, whole: true } : run(last, -1) }
}

/**
 * 357 r4: is the break between composer rows `a` and `b` whitespace in the text? Claude wraps its composer at spaces and
 * splits a word only when it is wider than a row (measured on 2.1.336: `long-word`, `long-path`, `exact-fill`, `emoji-run`).
 * `wrap` is a lower bound on Claude's row width (in Claude's cells, which differ from the mirror's only by `slack`). Proved whitespace: a blank row; a row that is short of full by two cells; a row
 * that starts with a blank; or a full row where the word before the break and the word after it would fit one row
 * together, so Claude would never have split them. Anything else is ambiguous: a split word looks the same.
 */
function rowBreak(a: ShownRow, b: ShownRow, bIsLast: boolean, wrap: number): 'space' | 'ambiguous' {
  if (a.used === 0 || b.used === 0) return 'space'
  if (a.used + a.slack <= wrap - 2) return 'space'
  if (b.lead.w === 0) return 'space'
  if (a.trail.whole) return 'ambiguous'
  if (b.lead.whole && !bIsLast && b.used + b.slack > wrap - 2) return 'ambiguous'
  return a.trail.w + a.trail.slack + b.lead.w + b.lead.slack <= wrap ? 'space' : 'ambiguous'
}

/** Merge neighbours, trim whitespace next to a break or an end, drop what is left empty. */
function tidyParts(raw: ShownPart[]): ShownPart[] {
  const merged: ShownPart[] = []
  for (const p of raw) {
    const last = merged.length ? merged[merged.length - 1] : undefined
    if (p === null) { if (last !== null) merged.push(null) } else if (typeof last === 'string') merged[merged.length - 1] = last + p
    else merged.push(p)
  }
  const out: ShownPart[] = []
  merged.forEach((p, i) => {
    if (p === null) { if (out.length && out[out.length - 1] !== null) out.push(null); return }
    let t = p
    if (i === 0 || merged[i - 1] === null) t = t.trimStart()
    if (i === merged.length - 1 || merged[i + 1] === null) t = t.trimEnd()
    if (t) out.push(t)
  })
  while (out.length && out[out.length - 1] === null) out.pop()
  return out
}

/**
 * 357 (verified founder relay): the text an Enter now submits from Claude's composer, as the human SAW it, with each paste
 * placeholder replaced by the body the human pasted. `pastes`: the bodies pasted through the human's key funnel since the
 * composer was last empty, oldest first. Reads only `snap.frozen` (r4: captured with the snapshot, never the live mirror).
 * Unknown (never "probably"):
 *  - nothing drawn, a prompt or select on screen, no composer box holding the cursor;
 *  - a box with rows scrolled out of it (`↑/↓ N more`): taller than it shows;
 *  - no frozen cells; a row whose gutter is not `❯ ` or two blanks;
 *  - Claude's FAINT text (a placeholder or a suggestion) anywhere but after all the human's ink;
 *  - an empty box;
 *  - a row break that may have split a word (r4: `rowBreak`);
 *  - a placeholder cut short, or one with no or several pasted bodies of its line count.
 * Match the result with `composerShows`: each row's text exactly, a proved break as any whitespace.
 */
export function composerSubmission(snap: ScreenSnapshot | null, pastes: readonly string[]): { ok: true; shown: ComposerShown } | { ok: false; why: SubmissionUnknown } {
  if (!snap) return { ok: false, why: 'no-screen' }
  if (promptOnScreen(snap)) return { ok: false, why: 'prompt' }
  const box = findComposer(snap)
  if (!box) return { ok: false, why: 'no-composer' }
  if (box.scrolled) return { ok: false, why: 'taller' }
  if (!snap.frozen) return { ok: false, why: 'no-ink' }
  const rows: ShownRow[] = []
  let faintSeen = false
  for (let y = box.top + 1; y < box.bottom; y++) {
    const cells = snap.frozen[y] ?? []
    let i = 0, x = 0
    while (i < cells.length && x < 2) x += cells[i++].w
    const gutter = cells.slice(0, i).map((c) => c.ch.trim()).join('')
    if (x !== 2 || gutter !== (y === box.top + 1 ? '❯' : '')) return { ok: false, why: 'layout' }
    const content = cells.slice(i)
    for (const c of content) {
      if (!c.ch.trim()) continue
      if (c.faint) faintSeen = true
      else if (faintSeen) return { ok: false, why: 'faint' }
    }
    rows.push(shownRow(content))
  }
  if (!rows.some((r) => r.used > 0)) return { ok: false, why: 'empty' }
  // A lower bound on Claude's row width: no row shows more than it holds, and its text area spans the box (measured
  // 2.1.336: 156 of a 160-cell rule), so half the rule's width is a floor no layout goes under.
  const wrap = Math.max(Math.floor(snap.lines[box.top].trim().length / 2), ...rows.map((r) => r.used - r.slack))
  let shown = rows[0].text
  for (let k = 1; k < rows.length; k++) {
    if (rowBreak(rows[k - 1], rows[k], k === rows.length - 1, wrap) === 'ambiguous') return { ok: false, why: 'wrap' }
    shown += '\n' + rows[k].text // '\n' here only ever stands for a proved break
  }
  const marks = [...shown.matchAll(RAW_PLACEHOLDER)]
  if ((squash(shown).match(PLACEHOLDER_START) ?? []).length !== marks.length) return { ok: false, why: 'placeholder' }
  const parts: ShownPart[] = []
  const addShown = (t: string): void => t.split('\n').forEach((piece, n) => { if (n) parts.push(null); parts.push(piece) })
  const unused = [...pastes]
  let at = 0
  for (const m of marks) {
    const lines = Number(m[2] ?? 0)
    const fits = unused.filter((b) => pastedLineBreaks(b) === lines)
    if (fits.length !== 1) return { ok: false, why: 'placeholder' }
    unused.splice(unused.indexOf(fits[0]), 1)
    addShown(shown.slice(at, m.index))
    parts.push(fits[0].replace(/\r\n?/g, '\n'))
    at = (m.index as number) + m[0].length
  }
  addShown(shown.slice(at))
  const tidy = tidyParts(parts)
  if (!tidy.length) return { ok: false, why: 'empty' }
  return { ok: true, shown: { parts: tidy, text: tidy.map((p) => p ?? '\n').join('') } }
}

/** 357 r4: `prompt` is exactly what the composer showed: every literal character in place (spaces too), and at each
 *  proved row break one or more whitespace characters. Line endings are compared as `\n`; the ends are trimmed. */
export function composerShows(shown: ComposerShown, prompt: string): boolean {
  const p = prompt.replace(/\r\n?/g, '\n')
  const end = p.trimEnd().length
  let at = p.length - p.trimStart().length
  for (const part of shown.parts) {
    if (part === null) {
      const from = at
      while (at < end && /\s/.test(p[at])) at++
      if (at === from) return false
    } else {
      if (at + part.length > end || !p.startsWith(part, at)) return false
      at += part.length
    }
  }
  return at === end
}

/** A headless mirror of one pane's screen. Fed every output chunk; read only when a decision needs it. */
export class PaneScreen {
  private readonly term: Terminal
  /** 373b r2: chunks handed to the terminal that it has not parsed yet (xterm parses on a later tick). */
  private unparsed = 0
  /** 672b: output chunks numbered from 1 in the order received (`fed`), and the last one parsed (`parsedSeq`). A key
   *  written when `fed` was n is answered only by chunks n+1, n+2…: a frame received before the key is never its echo,
   *  however late it is parsed (672 r3 review). */
  private fedSeq = 0
  private parsedSeq = 0
  /** 672b: told after each chunk is parsed (the composer state machine watches for redraws through it). */
  onParsed: ((seq: number) => void) | null = null

  constructor(cols: number, rows: number) {
    this.term = new Terminal({ cols, rows, scrollback: 0, allowProposedApi: true })
  }

  feed(data: string): void {
    const seq = ++this.fedSeq
    this.unparsed++
    this.term.write(data, () => {
      this.unparsed--
      this.parsedSeq = seq
      try { this.onParsed?.(seq) } catch { /* a watcher's failure never stops the mirror */ }
    })
  }

  /** 672b: chunks received so far. */
  get fed(): number {
    return this.fedSeq
  }

  /** 672b: the last chunk parsed (equal to `fed` when nothing is pending). */
  get parsed(): number {
    return this.parsedSeq
  }

  /** 373b r2: output was fed that `readNow()` does not show yet. Whoever decides on the display must not decide now. */
  get behind(): boolean {
    return this.unparsed > 0
  }

  resize(cols: number, rows: number): void {
    if (cols !== this.term.cols || rows !== this.term.rows) this.term.resize(cols, rows)
  }

  /** Current viewport for a renderer attaching after the last output. */
  frame(): Promise<TerminalFrame | null> {
    return new Promise(resolve => this.term.write('', () => resolve(terminalFrame(this.term))))
  }

  /** The screen once every byte fed so far has been parsed. */
  read(): Promise<ScreenSnapshot> {
    return new Promise((resolve) => this.term.write('', () => resolve(this.readNow())))
  }

  /** 357 r4: the screen once every byte fed so far has been parsed, with every row's cells captured in that same tick. */
  readFrozen(): Promise<ScreenSnapshot> {
    return new Promise((resolve) => this.term.write('', () => resolve(this.freezeNow())))
  }

  private freezeNow(): ScreenSnapshot {
    const snap = this.readNow()
    const b = this.term.buffer.active
    const frozen: FrozenCell[][] = []
    for (let y = 0; y < this.term.rows; y++) {
      const line = b.getLine(b.viewportY + y)
      const cursorX = b.viewportY + y === b.baseY + b.cursorY ? b.cursorX : undefined
      const row: FrozenCell[] = []
      for (let x = 0; line && x < line.length; x++) {
        const cell = line.getCell(x)
        if (!cell || cell.getWidth() === 0) continue
        row.push({ ch: cell.getChars(), w: cell.getWidth(), faint: !!cell.isDim() || (x === cursorX && cursorOnFaint(line, x, cell)) })
      }
      frozen.push(row)
    }
    const ink = (y: number): string => (frozen[y] ?? []).map((c) => (c.faint ? ' '.repeat(c.ch.length || 1) : c.ch || ' ')).join('').replace(/\s+$/, '')
    return { ...snap, frozen, ink }
  }

  /** The screen as parsed so far (a chunk fed in this same tick may still be pending). */
  readNow(): ScreenSnapshot {
    const b = this.term.buffer.active
    const top = b.viewportY
    const lines: string[] = []
    for (let y = 0; y < this.term.rows; y++) lines.push(b.getLine(top + y)?.translateToString(true) ?? '')
    // 672: cell attributes are read only for the rows a decision asks about, and only while the mirror still shows what
    // `lines` captured; otherwise the plain row (every character ink: fail closed).
    const ink = (y: number): string => {
      const text = lines[y] ?? ''
      const now = this.term.buffer.active
      if (now !== b || now.viewportY !== top) return text
      const line = now.getLine(top + y)
      if (!line || line.translateToString(true) !== text) return text
      return inkOfRow(line, top + y === now.baseY + now.cursorY ? now.cursorX : undefined)
    }
    return { lines, cursorX: b.cursorX, cursorY: b.cursorY, ink }
  }

  dispose(): void {
    this.term.dispose()
  }
}
