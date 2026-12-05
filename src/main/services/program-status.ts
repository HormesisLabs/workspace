import { AGENT_BUSY_WINDOW_MS, type AgentPaneState } from '../../shared/agent-busy'
import { NO_SLEEP, awakeNow, type Asleep } from '../../shared/awake-age'
import { STALL_DEFAULTS } from '../../shared/pulse'

/**
 * 579: OSC 7501, the Program Status Protocol (rev 0.4, 2026-10-10, https://superlogical.com/rex/docs/build/program-status).
 * A program says what it is doing over its own PTY. Pure: bytes in, replies and facts out. pty-manager.ts wires it to the
 * stream; notes and the measured bytes are in docs/program-status.md.
 *
 * msg and title are validated, because a report with a bad one is discarded whole, and then thrown away. Nothing stores or
 * shows them: Claude's blocked msg is the command line it is asking about, and every report is untrusted input.
 */

export type ProgramState = 'idle' | 'working' | 'done' | 'blocked' | 'error'
export type ProgramBlockKind = 'permission' | 'question' | 'auth'

export interface ProgramStatusReport {
  state: ProgramState | 'clear'
  id?: string
  kind?: ProgramBlockKind
  progress?: number
  app?: string
}

/** What one report leaves behind. `at` is when it arrived. */
export interface ProgramStatusFact {
  state: ProgramState
  kind?: ProgramBlockKind
  progress?: number
  app?: string
  at: number
}

export type ProgramStatusEvent =
  | { type: 'query'; terminator: string }
  | { type: 'report'; report: ProgramStatusReport }
  /** OSC 133;A: a shell prompt began, so whatever ran in the foreground has gone. */
  | { type: 'prompt' }
  /** RIS (ESC c): a full reset. */
  | { type: 'reset' }

// The spec's hard limits (its Limits table). A report over one is discarded whole.
export const MAX_SEQUENCE_BYTES = 4096
export const MAX_KEY_BYTES = 16
export const MAX_MSG_ENCODED = 2732
export const MAX_MSG_DECODED = 2048
export const MAX_TITLE_ENCODED = 256
export const MAX_TITLE_DECODED = 192
export const MAX_APP_BYTES = 32
export const MAX_ID_BYTES = 128
export const MAX_ID_DEPTH = 8
export const MAX_RECORDS = 256
/** Not the spec's. A query costs a write back into the PTY, so a loop printing queries must not become a loop of writes. */
export const MAX_REPLIES_PER_SECOND = 4

const STATES: ReadonlySet<string> = new Set(['idle', 'working', 'done', 'blocked', 'error', 'clear'])
const KINDS: ReadonlySet<string> = new Set(['permission', 'question', 'auth'])
const KEY = /^[a-z]+$/
const VALUE = /^[A-Za-z0-9_.,+/=-]*$/
const SEGMENT = '[A-Za-z0-9_.+-]{1,32}'
const ID = new RegExp(`^${SEGMENT}(?:/${SEGMENT}){0,${MAX_ID_DEPTH - 1}}$`)
const APP = /^[A-Za-z0-9_.+-]{1,32}$/
const PROGRESS = /^\d{1,3}$/
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const UTF8 = new TextDecoder('utf-8', { fatal: true })

/** 701c: numbers ROOT reports in the order they arrive. One counter for every tracker, so a later run's reports stay later. */
let rootReports = 0

const byteLength = (text: string): number => Buffer.byteLength(text, 'utf8')

/** Standard base64 of single-line UTF-8, padding optional, within `maxDecoded`. The encoded size was checked first. */
function validText(encoded: string, maxDecoded: number): boolean {
  if (!BASE64.test(encoded)) return false
  const bare = encoded.replace(/=+$/, '')
  if (bare.length % 4 === 1) return false
  if (bare.length !== encoded.length && encoded.length % 4 !== 0) return false
  const bytes = Buffer.from(bare, 'base64')
  if (bytes.length > maxDecoded) return false
  try {
    return !CONTROL.test(UTF8.decode(bytes))
  } catch {
    return false
  }
}

const validId = (id: string): boolean => byteLength(id) <= MAX_ID_BYTES && ID.test(id)

/** One level up; '' is the root. An id is the protocol's, never a file path: "/" is its separator on every OS. */
const parentOf = (id: string): string => id.replace(/(?:^|\/)[^/]*$/, '')

/** The report in an OSC 7501 body, or null when the spec says to discard it. Never throws. */
export function parseProgramStatus(body: string): ProgramStatusReport | null {
  const pairs = new Map<string, string>()
  for (const raw of body.split(':')) {
    const eq = raw.indexOf('=')
    if (eq < 0) continue
    const key = raw.slice(0, eq).trim()
    const value = raw.slice(eq + 1).trim()
    if (byteLength(key) > MAX_KEY_BYTES) return null
    if (!KEY.test(key) || !VALUE.test(value)) continue
    pairs.set(key, value)
  }
  const state = pairs.get('state')
  if (state === undefined || !STATES.has(state)) return null
  const id = pairs.get('id')
  // A bad id is ignored, never read as the root: that would let a malformed id overwrite the root record.
  if (id !== undefined && !validId(id)) return null
  const msg = pairs.get('msg')
  if (msg !== undefined && (msg.length > MAX_MSG_ENCODED || !validText(msg, MAX_MSG_DECODED))) return null
  const title = pairs.get('title')
  if (title !== undefined && (title.length > MAX_TITLE_ENCODED || !validText(title, MAX_TITLE_DECODED))) return null
  const app = pairs.get('app')
  if (app !== undefined && app.length > MAX_APP_BYTES) return null

  const out: ProgramStatusReport = { state: state as ProgramStatusReport['state'] }
  if (id !== undefined) out.id = id
  if (app !== undefined && APP.test(app)) out.app = app
  if (state === 'blocked') {
    const kind = pairs.get('kind')
    if (kind !== undefined && KINDS.has(kind)) out.kind = kind as ProgramBlockKind
  }
  if (state === 'working' || state === 'blocked') {
    const progress = pairs.get('progress')
    if (progress !== undefined && PROGRESS.test(progress) && Number(progress) <= 100) out.progress = Number(progress)
  }
  return out
}

const OPENER_REPORT = '\x1b]7501;'
const OPENER_MARK = '\x1b]133;'
const RESET = '\x1bc'
const OPENERS = [OPENER_REPORT, OPENER_MARK, RESET]
const LONGEST_OPENER = Math.max(...OPENERS.map((o) => o.length))
const OPENER = /\x1b(?:\]7501;|\]133;|c)/g
/** What ends an OSC: BEL, ESC (ST, or an abort), CAN or SUB. */
const STRING_END = /[\x07\x18\x1a\x1b]/g

/** How many trailing chars of `text` could be the start of an opener the next chunk finishes. */
function partialOpener(text: string): number {
  const from = text.lastIndexOf('\x1b', text.length - 1)
  if (from < 0 || text.length - from >= LONGEST_OPENER) return 0
  const tail = text.slice(from)
  return OPENERS.some((opener) => opener.length > tail.length && opener.startsWith(tail)) ? tail.length : 0
}

/**
 * Finds OSC 7501, OSC 133;A and RIS in a stream that arrives in pieces. It holds at most one open sequence, never more than
 * MAX_SEQUENCE_BYTES of it: past that the sequence is dropped and the bytes up to its end are skipped.
 */
export class ProgramStatusScanner {
  private carry = ''
  private skipping = false

  push(chunk: string): ProgramStatusEvent[] {
    if (!this.carry && !this.skipping && !chunk.includes('\x1b')) return []
    const text = this.carry + chunk
    this.carry = ''
    const events: ProgramStatusEvent[] = []
    let at = 0
    if (this.skipping) {
      at = this.skip(text)
      if (at < 0) return events
    }
    for (;;) {
      OPENER.lastIndex = at
      const open = OPENER.exec(text)
      if (!open) break
      if (open[0] === RESET) {
        events.push({ type: 'reset' })
        at = open.index + RESET.length
        continue
      }
      const bodyAt = open.index + open[0].length
      STRING_END.lastIndex = bodyAt
      const end = STRING_END.exec(text)
      const unfinished = !end || (end[0] === '\x1b' && end.index + 1 >= text.length)
      if (unfinished) {
        if (byteLength(text.slice(open.index)) > MAX_SEQUENCE_BYTES) {
          this.skipping = true
          return events
        }
        this.carry = text.slice(open.index)
        return events
      }
      const ch = end[0]
      const st = ch === '\x1b' && text[end.index + 1] === '\\'
      if (ch === '\x07' || st) {
        const after = end.index + (st ? 2 : 1)
        if (byteLength(text.slice(open.index, after)) <= MAX_SEQUENCE_BYTES) {
          const event = this.read(open[0], text.slice(bodyAt, end.index), st ? '\x1b\\' : '\x07')
          if (event) events.push(event)
        }
        at = after
      } else {
        // Aborted. CAN and SUB are spent; an ESC may start the next sequence, so it is scanned again.
        at = ch === '\x1b' ? end.index : end.index + 1
      }
    }
    const held = partialOpener(text)
    if (held) this.carry = text.slice(text.length - held)
    return events
  }

  private read(opener: string, body: string, terminator: string): ProgramStatusEvent | null {
    if (opener === OPENER_MARK) {
      // Claude marks its own turns with 133;A;redraw=0: that is a TUI inside its turn, never a shell back at its prompt.
      const parts = body.split(';')
      return parts[0] === 'A' && !parts.includes('redraw=0') ? { type: 'prompt' } : null
    }
    if (body.trim() === '?') return { type: 'query', terminator }
    const report = parseProgramStatus(body)
    return report && { type: 'report', report }
  }

  /** Past an oversized sequence: the index to resume scanning at, or -1 when its end has not arrived. */
  private skip(text: string): number {
    STRING_END.lastIndex = 0
    const end = STRING_END.exec(text)
    if (!end) return -1
    this.skipping = false
    if (end[0] !== '\x1b') return end.index + 1
    return text[end.index + 1] === '\\' ? end.index + 2 : end.index
  }
}

/** One terminal's records, keyed by id ('' is the root). Map order is update order, so the first key is the stalest. */
export class ProgramStatusRecords {
  private readonly records = new Map<string, ProgramStatusFact>()

  apply(report: ProgramStatusReport, now: number): void {
    if (report.state === 'clear') {
      if (report.id === undefined) this.records.clear()
      else this.clearBelow(report.id)
      return
    }
    const key = report.id ?? ''
    const fact: ProgramStatusFact = { state: report.state, at: now }
    if (report.kind) fact.kind = report.kind
    if (report.progress !== undefined) fact.progress = report.progress
    if (report.app) fact.app = report.app
    // Each report replaces its record completely.
    this.records.delete(key)
    this.records.set(key, fact)
    if (this.records.size > MAX_RECORDS) this.records.delete(this.records.keys().next().value as string)
  }

  /** A new shell prompt: working and blocked MUST go, idle MAY. done and error stay for the human to find. */
  prompt(): void {
    for (const [key, fact] of this.records) {
      if (fact.state !== 'done' && fact.state !== 'error') this.records.delete(key)
    }
  }

  reset(): void {
    this.records.clear()
  }

  /** The pane's fact: the root record, unless a record beneath it is blocked, which a human must hear about. */
  current(): ProgramStatusFact | undefined {
    const root = this.records.get('')
    if (root?.state === 'blocked') return root
    for (const [key, fact] of this.records) {
      if (key && fact.state === 'blocked') return { ...fact, ...this.inheritedApp(key, fact) }
    }
    return root
  }

  /** 671 r1: a record, at any depth, that says the human must answer: blocked on a question or a permission. A root blocked on
   *  auth must not hide a child blocked on a question (Needs you reads this first, `programStatusOf`). */
  asking(): ProgramStatusFact | undefined {
    for (const [key, fact] of this.records) {
      if (fact.state === 'blocked' && (fact.kind === 'question' || fact.kind === 'permission')) return key ? { ...fact, ...this.inheritedApp(key, fact) } : fact
    }
    return undefined
  }

  get size(): number {
    return this.records.size
  }

  private clearBelow(id: string): void {
    for (const key of this.records.keys()) {
      if (key === id || key.startsWith(`${id}/`)) this.records.delete(key)
    }
  }

  /** A record without app takes it from its nearest ancestor that has one. */
  private inheritedApp(key: string, fact: ProgramStatusFact): { app?: string } {
    if (fact.app) return {}
    for (let id = key; id; ) {
      id = parentOf(id)
      const app = this.records.get(id)?.app
      if (app) return { app }
    }
    return {}
  }
}

/** One pane's side of the protocol: feed it output, write back what it returns, read `current()`. */
export class ProgramStatusTracker {
  private readonly scanner = new ProgramStatusScanner()
  private readonly records = new ProgramStatusRecords()
  private replyWindowAt = -Infinity
  private repliesInWindow = 0
  /** A shell prompt began and nothing has reported since. done and error survive it as records, as the spec says, but what
   *  they describe is over, so they say nothing about whatever runs next. */
  private runOver = false
  /** 671 D5: reports read by this tracker, i.e. in this run (a run boundary drops the tracker). */
  private reports = 0
  /** 701c: the latest ROOT report's number, and the latest root `working`'s (0: none yet). Kept apart from the records: a child
   *  report, shown or cleared, never changes them. */
  private rootAt = 0
  private rootWorkingAt = 0

  /** The replies this output owes the program. A reply is a constant: nothing from any report is ever sent back. */
  observe(data: string, now: number): string[] {
    const replies: string[] = []
    for (const event of this.scanner.push(data)) {
      if (event.type === 'report') {
        this.records.apply(event.report, now)
        this.reports++
        // A report with no id is the root's. `clear` says nothing new about a turn, so it takes no number.
        if (event.report.id === undefined && event.report.state !== 'clear') {
          this.rootAt = ++rootReports
          if (event.report.state === 'working') this.rootWorkingAt = this.rootAt
        }
        this.runOver = false
      } else if (event.type === 'prompt') {
        this.records.prompt()
        this.runOver = true
      } else if (event.type === 'reset') {
        this.records.reset()
      } else if (this.mayReply(now)) {
        // A query changes no record: the same program may ask again, or a child may ask, while a report stands.
        replies.push(`\x1b]7501;?${event.terminator}`)
      }
    }
    return replies
  }

  current(): ProgramStatusFact | undefined {
    return this.runOver ? undefined : this.records.current()
  }

  /** 671 r1: see `ProgramStatusRecords.asking`; nothing once the run is over. */
  asking(): ProgramStatusFact | undefined {
    return this.runOver ? undefined : this.records.asking()
  }

  /** 671 D5: has this run sent any report? An answered query followed by none is a missed handshake (pty-manager logs it). */
  get reported(): boolean {
    return this.reports > 0
  }

  get rootSeq(): number {
    return this.rootAt
  }

  get rootWorkingSeq(): number {
    return this.rootWorkingAt
  }

  private mayReply(now: number): boolean {
    if (now - this.replyWindowAt >= 1000) {
      this.replyWindowAt = now
      this.repliesInWindow = 0
    }
    return ++this.repliesInWindow <= MAX_REPLIES_PER_SECOND
  }
}

/** The hook facts a report is read alongside. Hooks stay the delivery path; this only decides what the pane reads as. */
export interface HookFacts {
  blocked: boolean
  /** Undefined: a latch with no stamp, which is never guessed away (agent-busy.ts, hasResumedSinceBlock). */
  blockedAt?: number
  awaiting: boolean
  /** 701b: that awaiting is proven by more than the last words (a permission refusal; a question tool still pending), so a resting report does not end it. */
  standing?: boolean
  /** 701b: nothing shows the report belongs to the turn that stopped, so it cannot end that turn's question. */
  unprovenReport?: boolean
}

const NO_HOOKS: HookFacts = { blocked: false, awaiting: false }

/** What the pane would read as without the report, at this instant. */
export interface Classified {
  state: AgentPaneState
  now: number
}

/**
 * What a pane reads as given the agent's own report. The report outranks the heuristics. A hook newer than it keeps its
 * blocked: that prompt is news the report has not caught up with, and the wrong call here may only err toward loud. A `done` or
 * `idle` report ENDS the turn (701b, PM ruling 27 Nov): a question only read from its last words stays an item in Needs you but
 * no longer makes the pane `awaiting`, so it can sleep. A `standing` awaiting, an `error` report, or a report not shown to be this turn's, still holds.
 *
 * Just after a resting report the classifier keeps its `working`, for the same window it always had. The Stop hook lands
 * after done, and only it knows whether the turn ended on a question or carries a message that continues it. Account moves
 * and restarts act on `idle`, so `idle` must not arrive before that hook can. Past the window, repaints no longer read as work.
 */
export function reportedPaneState(fact: ProgramStatusFact, hook: HookFacts = NO_HOOKS, classified?: Classified): AgentPaneState {
  if (fact.state === 'blocked') return 'blocked'
  if (hook.blocked && (hook.blockedAt === undefined || hook.blockedAt >= fact.at)) return 'blocked'
  if (fact.state === 'working') return 'working'
  if (classified?.state === 'working' && classified.now - fact.at < AGENT_BUSY_WINDOW_MS) return 'working'
  return hook.awaiting && (hook.standing || hook.unprovenReport || fact.state === 'error') ? 'awaiting' : 'idle'
}

/** Pulse's own hung-turn threshold, so the two can never disagree about how long is too long. */
export const HUNG_MS = STALL_DEFAULTS.hungMs

/** What shows an agent is alive, for `reportIsHung`. */
export interface HungEvidence {
  lastOutputAt: number
  /** Last transcript write. Null is unknown, and unknown evidence never judges (pulse.ts, `detectThreadStall`). */
  transcriptAt: number | null
  /** Last hook boundary. */
  turnSeenAt?: number
  now: number
  /** Time asleep does not count: at a wake every quiet pane would otherwise look hung (431). */
  asleep?: Asleep
}

/**
 * A `working` report the evidence no longer backs (PM, 5 Nov): no terminal output AND no transcript write for Pulse's own
 * hung-turn threshold. Both, on purpose. Pulse ignores output, because a stuck Claude still spins at ~1 KB/s, but a healthy
 * 25-minute tool run also freezes the transcript, and this state lets go of keep-awake. So this fires only on a pane that
 * has gone completely quiet; a stuck turn with a live spinner stays `working`, and Pulse flags it as a hung turn.
 */
export function reportIsHung(fact: ProgramStatusFact, e: HungEvidence): boolean {
  if (fact.state !== 'working' || e.transcriptAt === null) return false
  const last = Math.max(fact.at, e.lastOutputAt, e.transcriptAt, e.turnSeenAt ?? 0)
  return awakeNow(e.asleep ?? NO_SLEEP, last, e.now) - last > HUNG_MS
}
