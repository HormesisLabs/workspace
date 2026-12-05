/**
 * 672b: what an agent's composer (Claude's or Codex's input line) holds, as an explicit state machine. It replaces the
 * `draftLikely` / `composerTouched` latches, whose timing guesses failed three review rounds of 672. Design and the full
 * tables: src/main/services/docs/composer-state.md.
 *
 * r3 (review R2, PM ruling 26 Nov): ASYMMETRIC SAFETY. Workspace may WRITE only on positive proof that the composer is
 * empty; anything ambiguous means "draft present, don't write". The question side may relax (no question when nothing
 * is visible); the write path only gets stricter.
 *
 * The proof has two halves:
 * 1. The KEYS. From the last moment the composer was known empty (`clean`, the anchor), every human key is replayed as
 *    the edit it makes (`ComposerOp`, from the bytes: human-input-keys.ts `composerOpsOf`) on an abstract composer:
 *    typed characters add text; Backspace at the end of a single line removes one; Ctrl-U on a single line and an idle
 *    Ctrl-C clear it. Anything else that could leave or bring text makes the result UNPROVEN: a cursor move (Backspace
 *    then deletes who knows what), a recall (Up/Down/Tab/Right/End), an Enter (it sends, or picks a popup line), a
 *    newline (Ctrl-U then clears one line), an unknown sequence. The keys PROVE empty only when that replay ends at an
 *    empty composer with nothing unproven.
 * 2. The SCREEN. An empty reading (the provider's faint placeholder: positive evidence, never a blank box) of a mirror
 *    that has parsed every chunk, read twice: when the keys settle (or a redraw after the last key) and again
 *    COMPOSER_SETTLE_MS later.
 * Frames are evidence of what IS visible, never of which keys they reflect (a frame can lag any number of keys), so a
 * redraw alone never proves a key's text gone (review R2 #1). The property test (composer-property.672b.test.ts) checks
 * that no sequence of keys and late, coalesced or repeated redraws lets the tracker allow a write over text.
 *
 * Unproven keys are released only by: a turn boundary after an Enter with no key since (the agent's own word that the
 * line was sent), Workspace's own submitted delivery, or the idle countdown (5 min) with a stable empty reading drawn
 * after the last key (recall and Enter keys: with no redraw at all after them too, as nothing may have been there to
 * draw). A live agent draws a key's result within seconds; this is the one time-based release, and documented.
 */

/** What a key can do to the composer (the class; kept for readers that only need it). */
export type ComposerKey = 'insert' | 'recall' | 'noInsert' | 'submit'

/** The edit a key makes, replayed on the abstract composer (r3). */
export type ComposerOp =
  /** `popup`: true when the typed text ends in a token that opens a completion popup (`@file`, `/command`, a trailing `\`
   *  that makes Enter a newline), false when it ends past one (a space), absent when it says nothing either way. */
  | { op: 'type'; chars: number; newline: boolean; popup?: boolean }
  | { op: 'backspace' }
  /** Ctrl-U: clears the line before the cursor (all of it on a single line with the cursor at the end). */
  | { op: 'clearLine' }
  /** Ctrl-C on an idle agent: clears the whole composer. */
  | { op: 'clearAll' }
  /** Left, Home, Ctrl-A: the cursor leaves the end. */
  | { op: 'moveAway' }
  /** Delete, Ctrl-K, Ctrl-W, PgUp/PgDn, F-keys, Shift-Tab, Ctrl-C mid-turn: no text added; what they remove is not
   *  counted (conservative). */
  | { op: 'keep' }
  /** Esc: no text added, but Esc Esc opens Codex's backtrack, where an Enter brings a previous message back. */
  | { op: 'esc' }
  /** Up, Down, Tab, Right, End: may bring text nobody typed. */
  | { op: 'recall' }
  /** Enter: sends the whole composer, unless a popup is open (then it picks a line) or an Esc armed Codex's backtrack. */
  | { op: 'enter' }
  /** A sequence nobody measured: may be anything. */
  | { op: 'unknown' }

export type ComposerReading = 'empty' | 'text' | null

export type ComposerPhase =
  /** Known empty, no key since. Workspace may type. */
  | 'clean'
  /** Keys since, which PROVE it empty, and no empty reading after them yet (or none needed). Quiet. */
  | 'noText'
  /** Text may be in it: typed or recalled and not proven gone, or shown on screen. */
  | 'pending'
  /** Keys prove it empty and a redraw after them showed it empty; `clean` once a second reading agrees. Quiet. */
  | 'shownEmpty'

/** How the inbox holds a message because of the composer. */
export type ComposerHold =
  | 'none'
  /** Proven empty, settling: nothing to ask (the idle countdown may release it). */
  | 'quiet'
  /** Nothing to ask (no text is visible), but nothing may be typed either, not even on a click: unproven keys. */
  | 'blocked'
  /** Text is visible in the composer, or typed text no redraw has answered: the chip asks the draft question. */
  | 'draft'

export const COMPOSER_SETTLE_MS = 1_500

/** The provider's view of its screen: the composer's signature (what a redraw changes; null = no composer on screen) and
 *  what it holds. Both read the same snapshot. */
export interface ComposerView<S> {
  signature(snap: S): string | null
  reading(snap: S): ComposerReading
}

/** The abstract composer the keys since the anchor leave (r3). */
interface Replay {
  /** Typed characters that may still be there (Infinity: an unknown amount). */
  len: number
  /** The cursor is at the end of a single line (Backspace then removes the last character). */
  atEnd: boolean
  /** A newline was typed: Ctrl-U clears one line only. */
  newline: boolean
  /** Something that may hold text not counted in `len` (a recall, an Enter's popup pick, an unknown sequence). */
  other: boolean
  /** The last edit was an Esc (an Enter now may pick from Codex's backtrack). */
  esc?: boolean
  /** r4: a completion popup may be open (the text may end in `@token`, `/token` or `\`): an Enter then picks, not sends. */
  popup?: boolean
  /** r4: a popup-opening character was typed since the anchor (a Backspace or a cursor move may reopen its popup). */
  special?: boolean
}

const EMPTY_REPLAY: Replay = { len: 0, atEnd: true, newline: false, other: false }

function replay(prev: Replay, o: ComposerOp): Replay {
  const r: Replay = prev.esc ? { ...prev, esc: false } : prev
  const reopen = { popup: !!(r.popup || r.special) }
  switch (o.op) {
    case 'type': {
      // What the typed run says about a popup holds only at the END of the line; typed elsewhere, an earlier `@token`
      // after the cursor may still be completed later.
      const special = r.special || o.popup === true
      const popup = r.atEnd ? (o.popup === undefined ? r.popup : o.popup) : !!(r.popup || special || o.popup)
      return { ...r, len: r.len + o.chars, newline: r.newline || o.newline, special, popup }
    }
    case 'backspace': return r.atEnd && !r.newline && r.len > 0 && r.len !== Infinity ? { ...r, len: r.len - 1, ...reopen } : { ...r, ...reopen }
    case 'clearLine': return r.atEnd && !r.newline ? EMPTY_REPLAY : r
    case 'clearAll': return EMPTY_REPLAY
    case 'moveAway': return r.len === 0 && !r.other ? r : { ...r, atEnd: false, ...reopen }
    case 'keep': return r
    case 'esc': return { ...r, esc: true }
    case 'recall': return { ...r, other: true, atEnd: false, ...reopen }
    case 'enter':
      // r4: an Enter after an Esc may pick from Codex's backtrack, and an Enter with a popup open picks a completion:
      // text of unknown length stays. Otherwise an Enter on a provably empty composer does nothing, and on anything else
      // it SENDS the whole composer (Claude queues it while it works; Codex steers): empty again, whatever was in it.
      if (prev.esc || r.popup) return { ...r, len: Infinity, other: true, popup: false, atEnd: true }
      return r.len === 0 && !r.other ? r : EMPTY_REPLAY
    case 'unknown': return { ...r, len: Infinity, other: true, atEnd: false, popup: true, special: true }
  }
}

const defaultOps = (kind: ComposerKey): ComposerOp[] =>
  kind === 'insert' ? [{ op: 'type', chars: 1, newline: false }]
    : kind === 'recall' ? [{ op: 'recall' }]
    : kind === 'submit' ? [{ op: 'enter' }]
    : [{ op: 'backspace' }]

export interface ComposerStateSnapshot {
  phase: ComposerPhase
  /** pending: the hold is the draft question (text visible, or typed text not answered by any redraw). */
  draft: boolean
  lastKeyAt?: number
  /** PaneScreen's fed-chunk count when the last key was written: only chunks after it are redraws of it. */
  lastKeyChunk: number
  /** An Enter on text that no redraw has contradicted (diagnostic only since r4: no boundary confirms it). */
  submitAt?: number
  /** The last redraw after the last key: what it showed, and when (undefined: none yet). */
  reading?: ComposerReading
  readingAt?: number
  /** r3: the keys since the anchor PROVE the composer empty. */
  proven: boolean
  /** r3: typed text may remain (vs only recalled or picked text). */
  typedRisk: boolean
}

export class ComposerTracker<S> {
  private r: Replay = EMPTY_REPLAY
  private anchored = true
  private lastKeyAt: number | undefined
  private lastKeyChunk = 0
  private submitAt: number | undefined
  private reading: ComposerReading | undefined
  private readingAt: number | undefined
  /** The composer's signature as parsed through the last key's chunk; undefined until that chunk is parsed. */
  private before: string | null | undefined = undefined

  constructor(private readonly view: ComposerView<S>) {}

  private get provenEmpty(): boolean { return this.r.len === 0 && !this.r.other }
  private get typedRisk(): boolean { return this.r.len > 0 }

  get phase(): ComposerPhase {
    if (this.anchored) return 'clean'
    if (!this.provenEmpty) return 'pending'
    return this.reading === 'empty' ? 'shownEmpty' : this.reading === 'text' ? 'pending' : 'noText'
  }

  get state(): Readonly<ComposerStateSnapshot> {
    return {
      phase: this.phase, draft: this.hold() === 'draft', lastKeyAt: this.lastKeyAt, lastKeyChunk: this.lastKeyChunk,
      submitAt: this.submitAt, reading: this.reading, readingAt: this.readingAt, proven: this.provenEmpty, typedRisk: this.typedRisk,
    }
  }

  /** A human key, written when `fed` chunks had been received and `parsed` of them parsed (`snap` reads the screen as
   *  parsed so far). `ops`: the edits its bytes make (default: the class's typical edit). */
  key(kind: ComposerKey, at: number, fed: number, parsed: number, snap: () => S, ops: ComposerOp[] = defaultOps(kind)): void {
    const escBefore = !!this.r.esc
    const hadText = this.r.len > 0 || this.r.other
    for (const o of ops) this.r = replay(this.r, o)
    this.anchored = false
    this.lastKeyAt = at
    this.lastKeyChunk = fed
    // Diagnostic: the last key was an Enter on text (not after an Esc, which picks from Codex's backtrack). r4: what the
    // Enter did is the replay's call; no turn boundary confirms it.
    this.submitAt = kind === 'submit' && !escBefore && hadText ? at : undefined
    this.reading = undefined
    this.readingAt = undefined
    this.before = parsed >= fed ? this.view.signature(snap()) : undefined
  }

  /** The mirror parsed output chunk `seq` (chunks are numbered from 1 in the order received). */
  parsed(seq: number, at: number, snap: () => S): void {
    if (this.anchored) return
    if (seq < this.lastKeyChunk) return
    const shot = snap()
    const sign = this.view.signature(shot)
    if (seq === this.lastKeyChunk) { this.before = sign; return }
    // seq > lastKeyChunk: received after the last key.
    if (this.before === undefined) this.before = null
    // r2: only a change of the composer's content or editing state is a redraw (the signature is position-free).
    if (sign === null || sign === this.before) return
    this.before = sign
    const reading = this.view.reading(shot)
    if (reading === null) return
    if (reading === 'text') this.submitAt = undefined // an Enter that left text picked a popup line: no send
    if (reading !== this.reading) { this.reading = reading; this.readingAt = at }
  }

  /** Time passes / a delivery asks: release to `clean` on positive proof only. Returns the phase after. */
  settle(now: number, screen: { behind: boolean; snap: () => S } | null, recallReleaseMs = Infinity): ComposerPhase {
    if (this.anchored) return 'clean'
    const emptyNow = (): boolean => !!screen && !screen.behind && this.view.reading(screen.snap()) === 'empty'
    const sinceKey = now - (this.lastKeyAt ?? -Infinity)
    if (this.provenEmpty) {
      // Keys prove it empty: a redraw after them showed it empty and a second reading agrees, or (no redraw needed: the
      // keys cannot have added anything since the anchor) the screen reads empty once they have settled.
      const sinceEmpty = this.reading === 'empty' ? now - (this.readingAt ?? Infinity) : sinceKey
      if (this.reading !== 'text' && sinceEmpty >= COMPOSER_SETTLE_MS && emptyNow()) this.markClean(!!this.r.esc)
    }
    // r4: UNPROVEN keys (typed text not proven gone, a recall, an Enter that may have picked a completion, a cursor move)
    // are never released by time, by a frame or by a turn boundary: a frame can be the agent's drawing of an EARLIER key
    // while later ones still wait in its input (review R3, and the property test's stalled agent). Only keys that prove it
    // empty end them (a plain Enter that sends, Ctrl-U at the end of one line, an idle Ctrl-C), or Workspace's own
    // submitted delivery.
    void recallReleaseMs
    return this.phase
  }


  /** A turn boundary (the agent's prompt hook, Stop, Interrupt). r4 (PM (2)): a boundary never marks a human line clean.
   *  It may belong to an EARLIER turn (an Enter that picked a completion is followed by that turn's Stop, review R3), and a
   *  frame after it can show an EARLIER key's result (the property test's stalled agent). What an Enter did is the key
   *  replay's business: it sends the composer unless a popup or Codex's backtrack may be open. Kept for callers; always
   *  false. */
  confirmSend(_at: number, _minGapMs = 300): boolean {
    return false
  }

  /** Known empty by other means: Workspace's own delivery went in and was submitted, the login guard cleared the line.
   *  `escArmed`: the last key was an Esc, so an Enter next may still pick from Codex's backtrack (the property test). */
  markClean(escArmed = false): void {
    this.r = escArmed ? { ...EMPTY_REPLAY, esc: true } : EMPTY_REPLAY
    this.anchored = true
    this.submitAt = undefined
    this.reading = undefined
    this.readingAt = undefined
    this.before = undefined
  }

  /** r4: the last-moment screen check vetoed a write. `text`: the composer visibly holds text, whatever the keys said (a
   *  draft painted after a stale "clean", review R3): a draft until a send or a clear. `unreadable`: a touched composer is
   *  not drawn as the agent's own placeholder: this write is refused and nothing changes (the next one checks again).
   *  `fed`: chunks received so far (only later frames count). */
  noteScreenVeto(kind: 'text' | 'unreadable', at: number, fed: number): void {
    if (kind === 'unreadable') return
    this.r = { len: Infinity, atEnd: false, newline: false, other: true }
    this.anchored = false
    this.lastKeyChunk = fed
    this.submitAt = undefined
    this.reading = 'text'
    this.readingAt = at
    this.before = undefined
  }

  /** Test seam and legacy writers (`draftLikely = true`): text is in it, as if just typed. */
  forceDraft(at: number, fed: number): void {
    this.r = { len: Infinity, atEnd: false, newline: false, other: true }
    this.anchored = false
    this.lastKeyAt = at
    this.lastKeyChunk = fed
    this.submitAt = undefined
    this.reading = undefined
    this.readingAt = undefined
    this.before = undefined
  }

  /** Legacy writers (`draftLikely = false`): no human text, but not known empty either. */
  dropDraft(): void {
    if (this.anchored) return
    this.r = EMPTY_REPLAY
    this.reading = undefined
    this.submitAt = undefined
  }

  /** How a message waits on this composer. Writes need `none`; the question needs visible (or unanswered typed) text. */
  hold(): ComposerHold {
    if (this.anchored) return 'none'
    if (this.reading === 'text') return 'draft'
    if (this.provenEmpty) return 'quiet'
    // Unproven. Typed text no redraw has answered: ask (it is almost certainly there). An empty composer on screen, or
    // only recalls/Enters unanswered: nothing visible to ask about, but no write.
    if (this.typedRisk && this.reading === undefined) return 'draft'
    return 'blocked'
  }
}
