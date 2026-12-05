/**
 * Project Pulse (lane 360, tmp/next191/360-project-pulse/DESIGN.md): one live board per project, one row per THREAD of
 * work (a feature, a bug, a marketing push, a prod watch). Pure: the thread record, the agent input it accepts, ETA
 * parsing, the six stalls Workspace detects without the agent's help, when a stall reaches the lead and the founder,
 * and the twice-daily digest. No clock, no I/O: main's service and the renderer both import this.
 */
import { awakeNow, NO_SLEEP, type Asleep } from './awake-age'

export const THREAD_STATES =['working', 'blocked', 'waiting-you', 'paused', 'done'] as const
export type ThreadState = (typeof THREAD_STATES)[number]
export const THREAD_AREAS = ['feature', 'bug', 'marketing', 'prod', 'ops', 'other'] as const
export type ThreadArea = (typeof THREAD_AREAS)[number]
export const AREA_LABEL: Record<ThreadArea, string> = { feature: 'Features', bug: 'Bugs', marketing: 'Marketing', prod: 'Prod monitoring', ops: 'Ops', other: 'Other' }
export const AREA_TAG: Record<ThreadArea, string> = { feature: 'Feature', bug: 'Bug', marketing: 'Marketing', prod: 'Prod', ops: 'Ops', other: 'Other' }
export const STATE_LABEL: Record<ThreadState, string> = { working: 'Working', blocked: 'Blocked', 'waiting-you': 'Waiting on you', paused: 'Paused', done: 'Done' }

export const isThreadState = (v: unknown): v is ThreadState => typeof v === 'string' && (THREAD_STATES as readonly string[]).includes(v)
export const isThreadArea = (v: unknown): v is ThreadArea => typeof v === 'string' && (THREAD_AREAS as readonly string[]).includes(v)

/** Text caps (design §3): a row stays one line of next step; the timeline keeps its last 200 events. */
export const PULSE_LIMITS = { title: 120, next: 140, blockedOn: 140, note: 280, eta: 40, linkLabel: 60, link: 2_000, links: 8, helpers: 12, lanes: 12, asks: 24, events: 200, threadsPerProject: 200,
  /** Completed history (360 r2 F3): the newest done threads kept, for how long, and how much of each timeline. */
  doneKept: 100, doneDays: 30, doneEvents: 20 } as const
/** Same-state updates from the same caller inside this window replace the last event instead of adding one. */
export const PULSE_COALESCE_MS = 2 * 60_000

export interface ThreadPane { paneId: string; name: string }
export interface ThreadLink { label: string; url?: string; file?: string; surface?: string }
export type ThreadEventSource = 'agent' | 'hw' | 'lane' | 'you'
/** `plain`: a same-state update (next step, ETA, note). Only a plain event may be replaced by the next one inside
 *  PULSE_COALESCE_MS; an opening, a state change or anything Workspace or you did always stays in the timeline. */
export interface ThreadEvent { at: number; source: ThreadEventSource; text: string; tone?: 'red' | 'amber'; by?: string; plain?: true }
/** An ask linked to the thread by its producer (`judge.request({ thread })`, `tasks.escalate({ thread })`): the
 *  renderer's Needs-you rows find their thread through these before falling back to the owner. */
export interface ThreadAsk {
  kind: 'judge' | 'incident'; id: string; at: number
  /** 694 r1: the pane that linked it (the asker). An incident id is the caller's own and may repeat on another pane, so
   *  an incident counts as open only while THIS pane's escalation is. Absent on asks linked before. */
  paneId?: string
}

export type StallKind = 'hung-turn' | 'owner-gone' | 'parked' | 'silent' | 'late' | 'lane'
export interface PulseStall { kind: StallKind; tone: 'red' | 'amber'; text: string; since: number }

export interface ThreadRecord {
  /** Slug, unique within the project. */
  id: string
  projectId: string
  title: string
  area: ThreadArea
  /** What the owner last SAID. The board may still show "Waiting on you" over it while an ask is open (renderer). */
  state: ThreadState
  next: string
  blockedOn: string
  note: string
  /** The agent's own words ("today 17:00", "fri"), and the moment it parses to (null: unparsed, never late). */
  eta: string
  etaAt: number | null
  links: ThreadLink[]
  owner: ThreadPane
  helpers: ThreadPane[]
  lanes: string[]
  /** 360 r2: each linked lane's current state, fed by the lane store on every transition. */
  laneStates: Record<string, string>
  asks: ThreadAsk[]
  /** A thread slow on purpose (`expectEvery: "6h"`) replaces the silent threshold. */
  expectEveryMs: number | null
  createdAt: number
  /** The owner's (or a helper's / the lead's) last `threads.update`: the board's "said" clock. */
  saidAt: number
  saidBy: string
  stateSince: number
  events: ThreadEvent[]
  /** Set by the stall tick; cleared on recovery. */
  stall: PulseStall | null
  /** The board's second clock, measured by the stall tick (never claimed by the agent): the newest output, transcript
   *  write or hook boundary from the owner or a helper; the owner's state; messages parked for the owner. */
  seenAt: number | null
  ownerState: OwnerState | null
  parked: number
  /** 694 rule 4: set when Pulse folded the thread (state `paused`), with the state it had. A later threads.update, a
   *  new ask or a helper's progress reopens it in that state. A pause set by the founder or an agent has none and is
   *  never reopened by Pulse. Absent on files written before 694 (read as null). */
  foldedAt?: number | null
  foldedFrom?: ThreadState | null
}
export type OwnerState = 'working' | 'idle' | 'awaiting' | 'blocked' | 'unknown' | 'asleep' | 'gone'

// ── input (workspace.threads.update) ───────────────────────────────────────

export interface ThreadUpdateInput {
  thread: string
  title?: string
  area?: ThreadArea
  state?: ThreadState
  next?: string
  blockedOn?: string
  note?: string
  eta?: string
  link?: ThreadLink
  /** First call only, and only from the project's lead (or the human): who owns it. A pane id. */
  owner?: string
  /** Panes that work on this thread (their output counts as alive). Pane ids. */
  helpers?: string[]
  lane?: string
  expectEveryMs?: number | null
}

export class ThreadInputError extends Error {}

const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/
/** "591-outlook-refresh", "#591 Outlook" → "591-outlook". */
export function threadSlug(raw: string): string {
  return raw.trim().toLowerCase().replace(/^#/, '').replace(/[^a-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^[-._]+|[-._]+$/g, '').slice(0, 64)
}
/** Plain one-line text: control characters out, whitespace collapsed, clipped with an ellipsis. */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}
const DURATION = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)$/i
/** "6h", "90m", "2d" → ms; null for anything else. */
export function parseDuration(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw
  if (typeof raw !== 'string') return null
  const m = DURATION.exec(raw.trim())
  if (!m) return null
  const n = Number(m[1]), u = m[2]!.toLowerCase()
  const ms = u.startsWith('m') ? n * 60_000 : u.startsWith('h') ? n * 3_600_000 : n * 86_400_000
  return ms > 0 && ms <= 30 * 86_400_000 ? Math.round(ms) : null
}

function parseLink(v: unknown): ThreadLink | undefined {
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  const label = cleanText(o.label, PULSE_LIMITS.linkLabel)
  const url = typeof o.url === 'string' ? o.url.trim() : ''
  const file = typeof o.file === 'string' ? o.file.trim() : ''
  const surface = typeof o.surface === 'string' ? o.surface.trim() : ''
  if (url) {
    if (!/^https?:\/\/\S+$/i.test(url) || url.length > PULSE_LIMITS.link) throw new ThreadInputError('link.url must be an http(s) URL')
    return { label: label || url.replace(/^https?:\/\//i, '').slice(0, PULSE_LIMITS.linkLabel), url }
  }
  if (file) {
    // Absolute on macOS/Linux ("/…") and on Windows ("C:\\…", "C:/…", "\\\\server\\share").
    if (!/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(file) || file.length > PULSE_LIMITS.link || /\0/.test(file)) throw new ThreadInputError('link.file must be an absolute path inside the project')
    return { label: label || file.split(/[\\/]/).pop()!.slice(0, PULSE_LIMITS.linkLabel), file }
  }
  if (surface) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(surface)) throw new ThreadInputError('link.surface must be a surface id')
    return { label: label || 'surface', surface }
  }
  throw new ThreadInputError('link needs one of url (http/https), file (absolute path) or surface (id)')
}

/** Validate an agent's `workspace.threads.update` body. Throws ThreadInputError with a message the agent can act on. */
export function parseThreadUpdate(raw: Record<string, unknown>): ThreadUpdateInput {
  const rawThread = typeof raw.thread === 'string' ? raw.thread : typeof raw.id === 'string' ? raw.id : ''
  const thread = threadSlug(rawThread)
  if (!thread || !SLUG.test(thread)) throw new ThreadInputError('thread is required: a short slug such as "591-outlook-refresh"')
  const out: ThreadUpdateInput = { thread }
  if (raw.title !== undefined) { const t = cleanText(raw.title, PULSE_LIMITS.title); if (!t) throw new ThreadInputError('title must not be empty'); out.title = t }
  if (raw.area !== undefined) { if (!isThreadArea(raw.area)) throw new ThreadInputError(`area must be one of ${THREAD_AREAS.join(', ')}`); out.area = raw.area }
  if (raw.state !== undefined) {
    const s = raw.state === 'waiting' || raw.state === 'waiting_you' || raw.state === 'waiting-on-you' ? 'waiting-you' : raw.state
    if (!isThreadState(s)) throw new ThreadInputError(`state must be one of ${THREAD_STATES.join(', ')}`)
    out.state = s
  }
  if (raw.next !== undefined) out.next = cleanText(raw.next, PULSE_LIMITS.next)
  if (raw.blockedOn !== undefined) out.blockedOn = cleanText(raw.blockedOn, PULSE_LIMITS.blockedOn)
  if (raw.note !== undefined) out.note = cleanText(raw.note, PULSE_LIMITS.note)
  if (raw.eta !== undefined) out.eta = cleanText(raw.eta, PULSE_LIMITS.eta)
  if (raw.link !== undefined && raw.link !== null) out.link = parseLink(raw.link)
  if (raw.owner !== undefined) { if (typeof raw.owner !== 'string' || !raw.owner.trim()) throw new ThreadInputError('owner must be a pane id'); out.owner = raw.owner.trim() }
  if (raw.helpers !== undefined) {
    if (!Array.isArray(raw.helpers) || raw.helpers.some((h) => typeof h !== 'string' || !h.trim())) throw new ThreadInputError('helpers must be a list of pane ids')
    out.helpers = [...new Set((raw.helpers as string[]).map((h) => h.trim()))].slice(0, PULSE_LIMITS.helpers)
  }
  if (raw.lane !== undefined) { const l = cleanText(raw.lane, 80); if (!l) throw new ThreadInputError('lane must be a lane id'); out.lane = l }
  if (raw.expectEvery !== undefined) {
    if (raw.expectEvery === null) out.expectEveryMs = null
    else { const ms = parseDuration(raw.expectEvery); if (ms === null) throw new ThreadInputError('expectEvery must be a duration such as "6h" or "90m" (at most 30 days)'); out.expectEveryMs = ms }
  }
  return out
}

// ── ETA ────────────────────────────────────────────────────────────────────

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const endOfDay = (d: Date) => { const e = new Date(d); e.setHours(23, 59, 0, 0); return e.getTime() }
/**
 * The moment an agent's ETA words mean, in local time, relative to `now`: an ISO time or date, "HH:MM" (today, or
 * tomorrow when already past by more than an hour), "today" / "tonight" / "tomorrow" / a weekday (end of that day),
 * each optionally followed by "HH:MM". Null when the words are not a time ("soon", "after review"): never late.
 */
export function parseEta(raw: string, now: number): number | null {
  const s = raw.trim().toLowerCase()
  if (!s) return null
  if (/^\d{4}-\d{2}-\d{2}([t ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(z|[+-]\d{2}:?\d{2})?)?$/.test(s)) {
    if (s.length === 10) { const [y, m, d] = s.split('-').map(Number); return endOfDay(new Date(y!, m! - 1, d!)) }
    const t = Date.parse(s.replace(' ', 'T'))
    return Number.isFinite(t) ? t : null
  }
  const m = /^(today|tonight|tomorrow|tmrw|mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?(?:\s+(?:at\s+)?(\d{1,2}):(\d{2}))?$/.exec(s)
  const timeOnly = /^(?:at\s+)?(\d{1,2}):(\d{2})$/.exec(s)
  const base = new Date(now)
  if (timeOnly) {
    const h = Number(timeOnly[1]), mi = Number(timeOnly[2])
    if (h > 23 || mi > 59) return null
    const t = new Date(base); t.setHours(h, mi, 0, 0)
    // "09:00" said at 14:00 means tomorrow morning; "13:30" said at 14:00 means it is a little late.
    if (t.getTime() < now - 60 * 60_000) t.setDate(t.getDate() + 1)
    return t.getTime()
  }
  if (!m) return null
  const day = new Date(base)
  const word = m[1]!
  if (word === 'tomorrow' || word === 'tmrw') day.setDate(day.getDate() + 1)
  else if (word !== 'today' && word !== 'tonight') {
    const want = DAYS.indexOf(word.slice(0, 3))
    day.setDate(day.getDate() + (want - day.getDay() + 7) % 7)
  }
  if (m[2] !== undefined) {
    const h = Number(m[2]), mi = Number(m[3])
    if (h > 23 || mi > 59) return null
    day.setHours(h, mi, 0, 0)
    return day.getTime()
  }
  return endOfDay(day)
}

/** A lane's place on the 4-step bar (building → review → passed → staged); failed / escalated read as trouble. */
export function laneStep(state: string | undefined): { step: number; tone: '' | 'warn' | 'bad' } {
  switch (state) {
    case 'working': return { step: 1, tone: '' }
    case 'delivered': case 'reviewing': return { step: 2, tone: '' }
    case 'passed': return { step: 3, tone: '' }
    case 'staged': case 'shipped': return { step: 4, tone: '' }
    case 'failed': return { step: 2, tone: 'warn' }
    case 'escalated': return { step: 2, tone: 'bad' }
    default: return { step: 0, tone: '' }
  }
}

// ── ages ───────────────────────────────────────────────────────────────────

/** "now", "18 min", "2 h 10 min", "12 h", "3 d". */
export function ageWords(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000))
  if (m < 1) return 'now'
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60), r = m % 60
  if (h < 6) return r >= 10 ? `${h} h ${r} min` : `${h} h`
  if (h < 48) return `${Math.round(m / 60)} h`
  return `${Math.round(m / 1440)} d`
}

/** The ETA as the board shows it, relative to NOW: an agent's "tomorrow 12:00" written yesterday is today 12:00 by now.
 *  Words Workspace could not read are shown as written. */
export function etaWords(t: Pick<ThreadRecord, 'eta' | 'etaAt'>, now: number): string {
  if (t.etaAt === null) return t.eta
  const d = new Date(t.etaAt), today = new Date(now); today.setHours(0, 0, 0, 0)
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - today.getTime()) / 86_400_000)
  const endOfDay = d.getHours() === 23 && d.getMinutes() === 59
  const hhmm = endOfDay ? '' : ` ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const day = days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : Math.abs(days) < 7 ? d.toLocaleDateString('en-GB', { weekday: 'short' }) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
  return `${day}${hhmm}`
}


// ── stalls (design §4) ─────────────────────────────────────────────────────

export interface StallThresholds {
  /** Mid-turn with neither output nor transcript growth this long → hung (red). */
  hungMs: number
  /** No update and no output from owner or helpers this long while working → silent. */
  silentWorkingMs: number
  silentBlockedMs: number
  /** ETA passed by more than this → late. */
  lateGraceMs: number
  /** 694: unused. A count alone never stalls (rule 3); kept so a stored threshold set still reads. */
  parkedAmberCount: number
  /** 694 rule 3: no parked stall until the oldest message is this old AND the owner is not working. */
  parkedAmberAgeMs: number
  /** Red once past the age gate: this many parked, or the oldest this old. */
  parkedRedCount: number
  parkedRedAgeMs: number
  /** An archived owner with the thread open, this long after its last sign of life → owner gone. */
  archivedGoneMs: number
  /** 694 rule 4: a stalled thread with nobody on it this long (hours awake) is folded: paused, one event, one lead line. */
  foldMs: number
  /** 694 rule 1: an agent's own "waiting-you", with no human ask open, holds stalls off this long (awake); after it the
   *  thread is judged as working. */
  waitingYouGraceMs: number
}
export const STALL_DEFAULTS: StallThresholds = {
  hungMs: 20 * 60_000, silentWorkingMs: 3 * 3_600_000, silentBlockedMs: 24 * 3_600_000, lateGraceMs: 15 * 60_000,
  parkedAmberCount: 3, parkedAmberAgeMs: 30 * 60_000, parkedRedCount: 6, parkedRedAgeMs: 2 * 3_600_000, archivedGoneMs: 10 * 60_000,
  foldMs: 48 * 3_600_000, waitingYouGraceMs: 2 * 3_600_000,
}

/** A pane's state as Pulse reads it. 579: `hung` is a turn in progress here: the stall check needs `working`, so reading it as
 *  anything else would blind Pulse to the very turns it exists to find. */
export function paneLivenessState(raw: string | undefined): PaneLiveness['state'] {
  if (raw === 'working' || raw === 'idle' || raw === 'awaiting' || raw === 'blocked') return raw
  if (raw === 'hung') return 'working'
  return raw === 'monitoring' ? 'idle' : 'unknown'
}

/** What main measured about a pane (pty-manager, the draft inbox, the transcript file). Never the agent's own claim. */
export interface PaneLiveness {
  /** false: the pane is closed (no leaf has this id any more). */
  exists: boolean
  /** Asleep: no PTY, the recorded session wakes on delivery. */
  archived: boolean
  /** The agent exited back to its shell, or its PTY is gone while the leaf remains. */
  exited: boolean
  state: 'working' | 'idle' | 'awaiting' | 'blocked' | 'unknown'
  /** 571: a live child or a wakeup it armed is running for it (D30 evidence): it waits, it is not hung. */
  monitoring?: boolean
  /** Last agent output on the PTY (repaints excluded where pty-manager can tell). */
  lastOutputAt: number | null
  /** The conversation transcript's last write (Claude jsonl / Codex rollout); null when unknown. */
  transcriptAt: number | null
  /** When the current turn started (UserPromptSubmit / task_started), when known. */
  turnStartedAt: number | null
  /** The agent's last PROGRESS evidence: a hook boundary (UserPromptSubmit, PostToolUse, Stop) or Codex rollout turn
   *  evidence. PTY output is not progress: a mid-turn Claude repaints its spinner and timer every second, which is how a
   *  12 h hung pane looked busy to every signal (backlog 356). */
  progressAt: number | null
  /** Messages parked for this pane, delivery plumbing excluded. */
  parked: { count: number; oldestAt: number; draft: boolean } | null
}

export interface StallFacts {
  owner: PaneLiveness | null
  /** The newest sign of life from any helper pane. */
  helpersAliveAt: number | null
  /** The lane detector's reason for a lane linked to this thread, if any is stalled. */
  laneStall: string | null
  /** 694 rule 1: an ask to the human linked to this thread is unresolved now (a pending judge card, an open escalation;
   *  Pulse's own `pulse:` stall notices never count). The host reads it from the thread's own `asks`. Absent: false.
   *  `'unknown'` (the ask store could not be read): nothing is suppressed, no fold, and the service raises no new
   *  founder item from the thread until it is known. */
  openAsk?: boolean | 'unknown'
  /** 694 rule 4: the owner holds another open thread in this project, so its activity is not this thread's sign of
   *  life (a lead holding 8 threads is alive on none of them in particular). Absent means false. */
  ownerShared?: boolean
}

/** "seen alive": the newest PROGRESS from the owner or any helper: a hook boundary or a transcript write (M1: a mid-turn
 *  pane repaints its spinner every second, so PTY output says nothing). PTY output counts only for a pane that has never
 *  shown progress evidence at all (no hooks, no transcript: a shell-launched or brand-new agent). */
export function aliveAt(f: StallFacts): number | null {
  const o = f.owner
  const progress = [o?.progressAt, o?.transcriptAt].filter((x): x is number => typeof x === 'number' && x > 0)
  const ownerAt = progress.length ? Math.max(...progress) : o?.lastOutputAt && o.lastOutputAt > 0 ? o.lastOutputAt : null
  const xs = [ownerAt, f.helpersAliveAt].filter((x): x is number => typeof x === 'number' && x > 0)
  return xs.length ? Math.max(...xs) : null
}

/** The owner's state word for the board, from what main measured. */
export function ownerStateOf(o: PaneLiveness | null): OwnerState | null {
  if (!o) return null
  if (!o.exists || o.exited) return 'gone'
  if (o.archived) return 'asleep'
  return o.state
}

const parkedText = (p: NonNullable<PaneLiveness['parked']>, now: number) => `${p.count} parked · oldest ${ageWords(now - p.oldestAt)}`

/**
 * The one stall a thread shows, most serious first (owner gone, hung turn, red parked pile, lane stall, amber parked
 * pile, silent, late). Paused and done threads never stall. `since` is when the stall condition began, so an episode
 * keeps its identity across ticks (the service compares kinds, not texts).
 *
 * 431: "how long without progress" counts time awake (`asleep` gives the sleep inside an interval), so a sleep does not
 * turn every mid-turn agent into a hung turn at the wake. The texts keep the real ages. "Late" stays on the wall
 * clock: an ETA is a promise in real time.
 *
 * 694 (stall rules v2, tmp/next191/694-pulse-review/BRIEF-1.md):
 * Precedence (BRIEF-1-r2): owner gone → an open human ask (suppresses the rest) → hung turn → parked → lane → silent
 * → late. One stall per thread.
 * 1. Waiting on the founder is not a stall while a human ask on the thread is unresolved NOW (`openAsk === true`):
 *    only owner gone remains. The row sits in Needs you with its age. The state `waiting-you` with no open ask is the
 *    agent's word: it holds stalls off for `waitingYouGraceMs` (2 h awake from `stateSince`), then the thread is
 *    judged as `working` (silent included), so a stale self-report cannot hide a thread for ever.
 * 3. Parked messages stall only when the oldest is past `parkedAmberAgeMs` AND the owner is `idle` or `awaiting`
 *    (never working, starting/restoring = unknown, blocked, asleep, monitoring); a count alone never does.
 *    `founderDeadline` never brings a parked stall to the founder.
 * 4. Stalls end: see `readThreadStall`. This function returns null for a thread that is due to fold.
 * 5. Only a date can be late: `etaAt`, 15 min grace, on the wall clock, under rules 1 and 4.
 * (Rule 2, the ack across a flap, is the service's: `service.ts` tick.)
 */
export function detectThreadStall(t: Pick<ThreadRecord, 'state' | 'saidAt' | 'etaAt' | 'expectEveryMs' | 'stateSince'>, f: StallFacts, now: number, th: StallThresholds = STALL_DEFAULTS, asleep: Asleep = NO_SLEEP): PulseStall | null {
  const r = readThreadStall(t, f, now, th, asleep)
  return r.fold ? null : r.stall
}

/**
 * 694 rule 4, the fold (PM ruling, option C, 25 Nov): a stalled thread with nobody on it for `foldMs` hours awake (or its
 * own `expectEvery`, when longer) is folded: the service pauses it with one `hw` event and one line to the lead, then
 * it is silent. Every stall kind folds, owner gone included. Nothing is deleted.
 *
 * "Somebody on it" is the newest of:
 * - a `threads.update` on the thread (`saidAt`: its owner, a helper, the lead or the human);
 * - a change of its state (`stateSince`: the founder's Resume, a reopen), or a reopened thread folds again at once;
 * - a helper's progress (`helpersAliveAt`);
 * - the owner's progress (a monitoring owner counts as now), ONLY when this is the owner's one open thread in the
 *   project (`ownerShared` false, counted once per project at the start of the tick). An owner holding several open
 *   threads is alive on none of them in particular.
 * An open human ask means no stall, so no fold; an unknown one means no fold either. A lead's ack lease also holds the
 * fold off (the service checks it; this function cannot see episodes). A fold is reversible: see `foldedAt`.
 *
 * The risk, accepted: an owner with two or more open threads that really works one stalled thread for 48 h without a
 * single `threads.update` gets it folded. Its next update reopens it. A single-thread owner's own progress keeps the
 * thread open, so an owner that is idle and not waking (a parked pile) folds only after 48 h without progress of its
 * own: a fold does not hide a fresh wake fault.
 *
 * `stall` is the stall the thread would show without the fold (null: no stall, so nothing to fold).
 */
export function readThreadStall(t: Pick<ThreadRecord, 'state' | 'saidAt' | 'etaAt' | 'expectEveryMs' | 'stateSince'>, f: StallFacts, now: number, th: StallThresholds = STALL_DEFAULTS, asleep: Asleep = NO_SLEEP): { stall: PulseStall | null; fold: boolean } {
  const stall = stallOf(t, f, now, th, asleep)
  // No fold while a human ask is open (owner gone stays on the board beside it), nor while the ask store cannot say:
  // unknown evidence never judges.
  if (!stall || f.openAsk === true || f.openAsk === 'unknown') return { stall, fold: false }
  const life = foldLifeAt(t, f, now)
  const window = Math.max(th.foldMs ?? STALL_DEFAULTS.foldMs, t.expectEveryMs ?? 0)
  return { stall, fold: awakeNow(asleep, life, now) - life > window }
}

/** 694 rule 4: the last moment somebody was on the thread (see `readThreadStall`). */
export function foldLifeAt(t: Pick<ThreadRecord, 'saidAt' | 'stateSince'>, f: StallFacts, now: number): number {
  const o = f.owner
  let ownerAt: number | null = null
  if (o && !f.ownerShared) ownerAt = o.monitoring && o.exists && !o.exited && !o.archived ? now : aliveAt({ owner: o, helpersAliveAt: null, laneStall: null })
  return Math.max(t.saidAt, t.stateSince, f.helpersAliveAt ?? 0, ownerAt ?? 0)
}

function stallOf(t: Pick<ThreadRecord, 'state' | 'saidAt' | 'etaAt' | 'expectEveryMs' | 'stateSince'>, f: StallFacts, now: number, th: StallThresholds, asleep: Asleep): PulseStall | null {
  if (t.state === 'paused' || t.state === 'done') return null
  /** Ms awake since `at`. */
  const awakeSince = (at: number): number => awakeNow(asleep, at, now) - at
  const o = f.owner
  const alive = aliveAt(f)
  if (o && (!o.exists || o.exited)) return { kind: 'owner-gone', tone: 'red', text: o.exists ? 'Owner exited' : 'Owner pane closed', since: alive ?? t.saidAt }
  if (o && o.archived) {
    const last = Math.max(alive ?? 0, t.saidAt)
    if (awakeSince(last) > th.archivedGoneMs) return { kind: 'owner-gone', tone: 'red', text: 'Owner asleep with the thread open', since: last + th.archivedGoneMs }
  }
  // 694 rule 1: waiting on an unresolved human ask. Only owner gone (above) is still a stall.
  if (f.openAsk === true) return null
  // ... and an agent's own "waiting-you" holds for its first 2 h awake; then the thread is judged as working. An
  // unknown ask reading suppresses nothing, the grace included (694 r1).
  if (t.state === 'waiting-you' && f.openAsk !== 'unknown' && awakeSince(t.stateSince) <= (th.waitingYouGraceMs ?? STALL_DEFAULTS.waitingYouGraceMs)) return null
  // 694 rule 3: a parked pile counts only past the age gate, with an owner idle or at a prompt (not waking itself).
  // 694 r1: an archived (asleep) owner never qualifies, whatever its last session state says; a restoring one reads as
  // unknown from the host.
  const quietOwner = !!o && !o.archived && (o.state === 'idle' || o.state === 'awaiting') && !o.monitoring
  const pile = o?.parked && quietOwner && awakeSince(o.parked.oldestAt) > th.parkedAmberAgeMs ? o.parked : null
  const parkedRed = !!pile && (pile.count >= th.parkedRedCount || awakeSince(pile.oldestAt) > th.parkedRedAgeMs)
  // Hung: mid-turn, and neither a hook boundary nor a transcript write for hungMs. Unknown evidence never judges.
  const progress = o ? Math.max(o.progressAt ?? 0, o.transcriptAt ?? 0, o.turnStartedAt ?? 0) : 0
  if (o && o.state === 'working' && !o.monitoring && progress > 0 && awakeSince(progress) > th.hungMs) {
    const parked = o.parked?.count ? ` · ${o.parked.count} parked` : ''
    return { kind: 'hung-turn', tone: 'red', text: `Hung turn ${ageWords(now - (o.turnStartedAt ?? progress))}${parked}`, since: progress + th.hungMs }
  }
  if (pile) return { kind: 'parked', tone: parkedRed ? 'red' : 'amber', text: parkedText(pile, now), since: pile.oldestAt }
  if (f.laneStall) return { kind: 'lane', tone: 'amber', text: `Lane: ${f.laneStall}`, since: now }
  const quietLimit = t.expectEveryMs ?? (t.state === 'blocked' ? th.silentBlockedMs : th.silentWorkingMs)
  const lastWord = Math.max(t.saidAt, alive ?? 0)
  if (awakeSince(lastWord) > quietLimit) return { kind: 'silent', tone: 'amber', text: `Silent ${ageWords(now - lastWord)}`, since: lastWord + quietLimit }
  if (t.etaAt !== null && now > t.etaAt + th.lateGraceMs) return { kind: 'late', tone: 'amber', text: `Late ${ageWords(now - t.etaAt)}`, since: t.etaAt + th.lateGraceMs }
  return null
}

// ── stall routing (design §4: board now, lead first, founder only if nobody takes it) ──

export interface StallEpisode {
  /** `${threadKey}:${kind}:${since}` — a new episode only when the kind changes or the stall clears and returns. */
  id: string
  threadKey: string
  kind: StallKind
  tone: 'red' | 'amber'
  openedAt: number
  /** When the founder hears unless the lead acks first. */
  founderAt: number
  leadToldAt: number | null
  founderToldAt: number | null
  /** The escalation's attention key, to resolve it on recovery. */
  attentionKey: string | null
  ackedUntil: number | null
  ackedBy: string | null
  /** 694 rule 2: set when the stall cleared while a lead's ack lease ran. The episode is then kept, resolved and silent,
   *  until `ackedUntil`, so the same kind re-arming on the same thread inside the lease inherits the ack (no lead line,
   *  no founder item) without extending it. Null on an open episode; absent on files written before 694 (read as null). */
  recoveredAt?: number | null
}
export const PULSE_ROUTING = { leadAckMs: 30 * 60_000, hungFounderMs: 2 * 3_600_000, ackLeaseMs: 2 * 3_600_000 } as const

/** Amber stalls stay on the board and with the lead; only red ones (hung turn, owner gone) ever reach the founder.
 *  694 rule 3: a parked pile never does, red or not (a message waiting for its agent is not the founder's to answer). A hung turn is the founder's after two hours even with a lead, because only Esc + resume or a human
 *  click unsticks it. 431: those two hours are hours awake; a sleep inside the turn moves the deadline by its length. */
export function founderDeadline(kind: StallKind, tone: 'red' | 'amber', openedAt: number, turnStartedAt: number | null, hasLiveLead: boolean, asleep: Asleep = NO_SLEEP): number {
  if (tone !== 'red' || kind === 'parked') return Number.POSITIVE_INFINITY
  if (!hasLiveLead) return openedAt
  if (kind === 'hung-turn') {
    const turn = turnStartedAt ?? openedAt
    return Math.min(openedAt + PULSE_ROUTING.leadAckMs, turn + PULSE_ROUTING.hungFounderMs + (openedAt - awakeNow(asleep, turn, openedAt)))
  }
  return openedAt + PULSE_ROUTING.leadAckMs
}

/** Due now: the founder hears once, after the deadline, unless a lead's ack lease covers the moment. 431: a sleep since
 *  the stall opened does not use up the lead's time (`founderAt` is stored as it was; only the look is moved). */
export function founderDue(e: StallEpisode, now: number, asleep: Asleep = NO_SLEEP): boolean {
  // 694: a held episode never comes due; nor does a parked one, even with a finite deadline saved before 694 (r1).
  if (e.recoveredAt != null || e.kind === 'parked') return false
  if (e.founderToldAt !== null || !Number.isFinite(e.founderAt) || awakeNow(asleep, e.openedAt, now) < e.founderAt) return false
  return !(e.ackedUntil !== null && now < e.ackedUntil)
}

// ── digest (design §6) ─────────────────────────────────────────────────────

/** Local "HH:MM" slots. The default is 09:00 and 17:30. */
export const DIGEST_SLOTS_DEFAULT = ['09:00', '17:30'] as const
/** The latest slot at or before `now` (local), as epoch ms; null when none today yet and none yesterday is configured. */
export function lastDigestSlot(now: number, slots: readonly string[] = DIGEST_SLOTS_DEFAULT): number | null {
  const parsed = slots.map((s) => /^(\d{1,2}):(\d{2})$/.exec(s)).filter((m): m is RegExpExecArray => !!m).map((m) => [Number(m[1]), Number(m[2])] as const).filter(([h, mi]) => h < 24 && mi < 60)
  if (!parsed.length) return null
  let best: number | null = null
  for (const back of [0, 1]) {
    for (const [h, mi] of parsed) {
      const d = new Date(now); d.setDate(d.getDate() - back); d.setHours(h, mi, 0, 0)
      const t = d.getTime()
      if (t <= now && (best === null || t > best)) best = t
    }
    if (best !== null) return best
  }
  return best
}
export const digestRunId = (slotAt: number): string => {
  const d = new Date(slotAt)
  const p = (n: number) => String(n).padStart(2, '0')
  return `pulse-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

export interface PulseDigestData {
  projectId: string
  runId: string
  at: number
  severity: 'info' | 'bad'
  headline: string
  lines: Array<[string, string]>
  /** The red stall that made it bad (one incident per digest, so 338 dedupes the arrival). */
  incident?: string
  /** For the fallback document. */
  markdown: string
}

export interface DigestAsk { title: string; threadTitle?: string; at: number }
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/**
 * The twice-daily digest from the thread records alone (no LLM): stuck, waiting on you, done, newly blocked, due today,
 * moved. At most 6 lines. Bad when a red stall is open or an ask is older than 12 h (the only case it pops, via 338's
 * bad → arrival card); info otherwise. Null when nothing happened and nothing is open: no empty digest.
 */
export function buildDigest(input: { projectId: string; projectName: string; slotAt: number; sinceAt: number; threads: readonly ThreadRecord[]; asks: readonly DigestAsk[]; leadNote?: string }): PulseDigestData | null {
  const { threads, sinceAt, slotAt, asks } = input
  const open = threads.filter((t) => t.state !== 'done')
  // 694 r1: a parked pile is never the founder's: it is watched, never "Stuck", and never makes the digest bad.
  const stuck = open.filter((t) => t.stall?.tone === 'red' && t.stall.kind !== 'parked')
  const amber = open.filter((t) => t.stall && !stuck.includes(t))
  const done = threads.filter((t) => t.state === 'done' && t.stateSince > sinceAt && t.stateSince <= slotAt)
  const newBlocked = open.filter((t) => t.state === 'blocked' && t.stateSince > sinceAt)
  const dayEnd = new Date(slotAt); dayEnd.setHours(23, 59, 59, 999)
  // 694 r1: a thread Pulse folded is not due until it reopens.
  const due = open.filter((t) => t.etaAt !== null && t.etaAt <= dayEnd.getTime() && t.foldedAt == null)
  const moved = threads.filter((t) => t.state !== 'done' && t.events.some((e) => e.at > sinceAt && e.at <= slotAt && e.source !== 'hw') && !newBlocked.includes(t))
  if (!stuck.length && !asks.length && !done.length && !newBlocked.length && !due.length && !moved.length && !amber.length) return null
  const lines: Array<[string, string]> = []
  const names = (xs: readonly ThreadRecord[]) => xs.slice(0, 3).map((t) => t.title).join(' · ') + (xs.length > 3 ? ` · +${xs.length - 3}` : '')
  if (stuck.length) lines.push(['Stuck', stuck.slice(0, 2).map((t) => `${t.title}: ${t.stall!.text}`).join(' · ') + (stuck.length > 2 ? ` · +${stuck.length - 2}` : '')])
  if (asks.length) {
    const oldest = Math.min(...asks.map((a) => a.at))
    lines.push(['For you', `${asks.slice(0, 3).map((a) => a.threadTitle ?? a.title).join(' · ')}${asks.length > 3 ? ` · +${asks.length - 3}` : ''} (oldest ${ageWords(slotAt - oldest)})`])
  }
  if (done.length) lines.push(['Done', names(done)])
  if (newBlocked.length) lines.push(['New block', newBlocked.slice(0, 2).map((t) => `${t.title}${t.blockedOn ? `: ${t.blockedOn}` : ''}`).join(' · ')])
  if (due.length) lines.push(['Due today', due.slice(0, 3).map((t) => `${t.title} ${etaWords(t, slotAt)}`).join(' · ') + (due.length > 3 ? ` · +${due.length - 3}` : '')])
  if (moved.length && lines.length < 6) lines.push(['Moved', names(moved)])
  if (amber.length && lines.length < 6) lines.push(['Watch', amber.slice(0, 3).map((t) => `${t.title}: ${t.stall!.text}`).join(' · ')])
  const oldAsk = asks.some((a) => slotAt - a.at > 12 * 3_600_000)
  const severity: 'info' | 'bad' = stuck.length || oldAsk ? 'bad' : 'info'
  const head = [asks.length ? `${asks.length} for you` : '', stuck.length ? `${stuck.length} stuck` : '', done.length ? `${done.length} done` : ''].filter(Boolean)
  const headline = head.length ? head.join(' · ') : `${plural(open.length, 'thread')} moving`
  const when = new Date(slotAt)
  const hhmm = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`
  const markdown = [`# ${input.projectName} · Pulse · ${hhmm}`, '', `**${headline}**`, '', ...lines.map(([k, v]) => `- **${k}:** ${v}`), ...(input.leadNote ? ['', `_Lead: ${input.leadNote}_`] : [])].join('\n')
  return {
    projectId: input.projectId, runId: digestRunId(slotAt), at: slotAt, severity, headline, lines: lines.slice(0, 6),
    ...(stuck.length ? { incident: `pulse:${stuck.map((t) => `${t.id}:${t.stall!.kind}`).sort().join(',')}` } : {}),
    markdown,
  }
}
