/**
 * Project Pulse streams (694 lane 2, BRIEF-2-r2): the board Workspace builds for a project from the records it already
 * holds, with no call from any agent. Pure: no clock (`now` is a parameter), no I/O, no import from main or renderer.
 *
 * IDENTITY. A stream is a project plus a ROOT: a delegation task (or, for lane-only work, a lane). Never a pane.
 * MEMBERSHIP. A task joins an earlier stream only on explicit evidence, in this order, and the member records the rule
 * and the ids that matched:
 *   1. `about`: a task id in the same project (`about: 'new'` makes a plain root);
 *   2. a link the base records: the same task id (retries, `continuesTask`), `replacesTask`, or a `replyTo` chain
 *      that ends at a task of the stream;
 *   3. a UNIQUE explicit reference main extracted from the brief: a task id of the stream, one of its lane ids, or a
 *      revision (9+ hex) recorded as delivered in one of its delegations' close evidence or on its lane.
 * Not evidence, anywhere: the same target pane, a pane title, a shared reviewer, a shared base, a short (7–8 hex)
 * revision, an integrator naming possible inclusions, time proximity.
 * A delegation nothing joins is a ROOT, unless its sender already rooted work at the same pane (then a PROVISIONAL
 * root: its own card, with those earlier roots as candidates; ruling 25 Nov) or its sender owns a stream (then, like
 * a linkless review, an UNLINKED item under its sender). Unlinked items are listed, never dropped, never guessed.
 *
 * STATE (BRIEF-2-r2 "Stalls"): section and stage are separate; one stall per stream, first match wins:
 * owner cannot run (gone, stopped, asleep, closed) → an open human ask (suppresses the rest) → hung turn → failed and
 * unaddressed → waiting on the lead → review not started → late → queue. Ages are awake time, except Late.
 * The card sentence is generated (`pulse-status-words.ts`): no brief text, pane title or agent line reaches an output.
 */
import type { ThreadRecord } from './pulse'
import { awakeNow, NO_SLEEP, type Asleep } from './awake-age'
import type { AgentInteraction, InteractionAgent } from './agent-interactions'
import { openTasks } from './delegation-close'
import { statusSentence, type QueueBlocker, type StatusInputs, type StatusKey, type StatusSentence } from './pulse-status-words'
import { TASK_ID } from './task-id'

export type ReceiptStatus = AgentInteraction['status']
export type CloseBy = 'pane-closed' | 'delivered' | 'sender' | 'superseded'
/** How a task ended. `answer`: which closing line the ledger recorded (answer-line.ts: DELIVERED/DONE, NOT DELIVERED
 *  or VERDICT; absent or null when not known). Only a DELIVERED/DONE answer delivers work: a VERDICT judges someone
 *  else's, whatever its polarity. `revisions` and `lanes`: the ids main found in the closing line (`closed.evidence`);
 *  `verdict`: PASS or FAIL when the line says which (absent: unknown). No text. */
export interface TaskClose { at: number; by: CloseBy; failed?: boolean; answer?: 'delivered' | 'not-delivered' | 'verdict' | null; revisions?: readonly string[]; lanes?: readonly string[]; verdict?: 'pass' | 'fail' }
export interface BriefRefs { tasks?: readonly string[]; lanes?: readonly string[]; revisions?: readonly string[] }
export interface PaneEnd { paneId: string; project: string | null }
export interface TaskFact {
  receiptId: string
  taskId: string
  kind: 'delegation' | 'review'
  at: number
  source: PaneEnd
  target: PaneEnd
  status: ReceiptStatus
  deliveredAt?: number | null
  replyTo?: string | null
  about?: string | null
  replaces?: string | null
  closed?: TaskClose | null
  refs?: BriefRefs | null
  due?: number | null
}
export interface ReplyFact { receiptId: string; replyTo: string; at: number; status: ReceiptStatus }
export interface LaneFact {
  id: string
  project: string
  ownerPaneId: string | null
  leadPaneId: string | null
  reviewerPaneId: string | null
  state: string
  round: number
  createdAt: number
  updatedAt: number
  stateSince: number
  /** The lane's own delivered head, and when it was delivered (unknown: `updatedAt` stands in, as a bound). */
  revision: string | null
  revisionAt?: number | null
  baseRevision?: string | null
  /** Evidence of where the work went, kept apart (review R1 #3): merged into the base branch (`shippedIn` with no
   *  release name is this), carried by a NAMED release commit, and deployed: affirmative proof the release was
   *  installed or deployed. Only `deployed` is Live. */
  merged: { at: number; revision: string | null } | null
  released?: { at: number; release: string; revision: string | null } | null
  deployed?: { at: number; artifact: string } | null
  release?: string | null
  due?: number | null
}
export type PaneState = 'starting' | 'working' | 'idle' | 'awaiting' | 'blocked' | 'monitoring' | 'asleep' | 'gone' | 'unknown'
export interface PaneFact {
  paneId: string
  project: string | null
  state: PaneState
  exists?: boolean
  exited?: boolean
  archived?: boolean
  stopped?: 'usage-limit' | 'sign-in' | null
  monitoring?: boolean
  waking?: boolean
  progressAt: number | null
  turnStartedAt?: number | null
  integrator?: boolean
}
export type AskKind = 'card' | 'question' | 'permission' | 'incident' | 'secret' | 'go' | 'other'
export interface AskFact { id: string; project: string; kind: AskKind; paneId: string | null; at: number; toHuman: boolean; toLead?: boolean; resolvedAt: number | null; taskId?: string | null; laneId?: string | null; pulse?: boolean }
export interface HeavyFact { id: string; project: string; paneId: string | null; kind: string; state: 'granted' | 'queued'; position: number | null; since: number; taskId?: string | null; blocker?: QueueBlocker | null }
export interface TrainFact { release: string; at: number }
export type StreamStage = 'build' | 'review' | 'tests' | 'release' | 'live' | 'doing' | 'delivered'
export interface StageHistoryFact { streamId: string; stage: StreamStage; at: number }
export interface StreamFacts {
  project: string
  tasks: readonly TaskFact[]
  replies?: readonly ReplyFact[]
  lanes?: readonly LaneFact[]
  panes?: readonly PaneFact[]
  asks?: readonly AskFact[] | null
  heavy?: readonly HeavyFact[]
  threads?: readonly ThreadRecord[]
  messages?: number
  trains?: readonly TrainFact[] | null
  history?: readonly StageHistoryFact[] | null
  asleep?: Asleep
}

export type JoinRule = 'root' | 'provisional' | 'lane' | 'about' | 'replaces' | 'reply' | 'ref-task' | 'ref-lane' | 'ref-revision' | 'ask-task' | 'ask-lane' | 'heavy-task' | 'thread-lane'
export type TaskState = 'pending' | 'failed-delivery' | 'withdrawn' | 'uncertain' | 'delivered' | 'closed' | 'closed-failed' | 'pane-closed' | 'superseded' | 'closed-by-sender' | 'replied'
/** `follows`: a task it names but does not join (a lone mention of a task out of view, or one that ended NOT
 *  DELIVERED, withdrawn or replaced): recorded, never a join. */
export interface StreamMember { kind: 'task' | 'lane' | 'ask' | 'heavy' | 'thread'; id: string; rule: JoinRule; evidence: string; state?: TaskState; follows?: string }
export type StreamSection = 'you' | 'stuck' | 'moving' | 'landed' | 'folded'
export type StreamStallKind = 'owner-gone' | 'hung-turn' | 'failed' | 'waiting-lead' | 'review-not-started' | 'late' | 'queue'
export interface StreamStall { kind: StreamStallKind; tone: 'red' | 'amber'; since: number; anchor: { kind: 'task' | 'ask' | 'lane' | 'heavy'; id: string; at: number } }
export interface StreamEta { at: number; source: 'due' | 'release' | 'thread' }
export type PersonRole = 'lead' | 'owner' | 'helper' | 'reviewer'
export interface PulseStream {
  id: string
  project: string
  root: { kind: 'task' | 'lane'; id: string; at: number }
  provisional: boolean
  /** A placeholder: the root is a task the facts do not hold (older than the window); lane 3 hydrates it. */
  rootMissing: boolean
  candidates: string[]
  candidateCount: number
  members: StreamMember[]
  people: Array<{ paneId: string; role: PersonRole }>
  section: StreamSection
  stage: StreamStage
  code: boolean
  round: number | null
  status: StatusSentence
  stall: StreamStall | null
  eta: StreamEta | null
  titleRef: { kind: 'task' | 'lane' | 'thread'; id: string }
  references: string[]
  referencedBy: string[]
  openAsks: string[]
  slot: { state: 'granted' | 'queued'; position: number | null; since: number } | null
  lastActivityAt: number
  /** What each capped list left out (review R1 #5). Any non-zero count also sets the board's `truncated`. */
  omitted: { members: number; people: number; references: number; referencedBy: number; openAsks: number; candidates: number }
}
export type UnlinkedWhy = 'no-reference' | 'several-streams' | 'about-other-project' | 'about-unlinked' | 'about-later' | 'names-unlinked'
/** A task no rule attaches. `candidates`: streams it may belong to (never joined); past `SENDER_CANDIDATES_MAX` of the
 *  sender's own streams none are listed, only `candidateCount`. `with`: unlinked tasks that name this one and travel
 *  with it (shown as one item). */
export interface UnlinkedItem { taskId: string; receiptIds: string[]; kind: 'delegation' | 'review'; at: number; why: UnlinkedWhy; candidates: string[]; candidateCount: number; with: string[]; withCount: number }
export interface PulseStreamBoard {
  project: string
  streams: PulseStream[]
  counts: Record<StreamSection, number> & { provisional: number }
  unlinked: Array<{ sender: string; items: UnlinkedItem[] }>
  unparentedAsks: Array<{ id: string; kind: AskKind; at: number; toHuman: boolean }>
  unboundHeavy: Array<{ id: string; paneId: string | null; state: 'granted' | 'queued'; position: number | null; since: number }>
  crossProject: Array<{ taskId: string; project: string | null }>
  denominator: { tasks: number; inStreams: number; provisional: number; unlinked: number; crossProject: number; messagesUnknown: number }
  asksKnown: boolean
  /** Something was left out: an input past its cap, or any output list clipped (counts in `omitted` and per stream). */
  truncated: boolean
  /** Output lists clipped, by list. Unresolved human asks are never clipped below the input cap. */
  omitted: { streams: number; unlinkedSenders: number; unlinkedItems: number; unparentedAsks: number; unboundHeavy: number; crossProject: number; clippedStreamAsks: number }
  /** The asks of streams past the stream cap, so none is lost with its card (review R2 #3): every human ask, then others
   *  up to `unparentedAsks`' cap. `counts` are taken before the cap. */
  clippedStreamAsks: Array<{ id: string; kind: AskKind; at: number; toHuman: boolean; stream: string }>
}


// ── windows and caps ───────────────────────────────────────────────────────

/** PM rulings (PROPOSAL §6, 25 Nov) and BRIEF-2-r2 "Stalls". A parameter, as `StallThresholds` is. */
export interface StreamWindows {
  leadAmberMs: number
  leadRedMs: number
  reviewStartMs: number
  failedMs: number
  hungMs: number
  lateGraceMs: number
  queueMs: number
  foldMs: number
  /** An asleep owner with work open, this long after its last sign of life → it cannot run (lane 1's owner-gone). */
  archivedGoneMs: number
}
export const STREAM_WINDOWS: StreamWindows = {
  leadAmberMs: 2 * 3_600_000, leadRedMs: 8 * 3_600_000, reviewStartMs: 45 * 60_000, failedMs: 2 * 3_600_000, hungMs: 20 * 60_000,
  lateGraceMs: 15 * 60_000, queueMs: 2 * 3_600_000, foldMs: 48 * 3_600_000, archivedGoneMs: 10 * 60_000,
}

/** Caps on every input read and every output list (as `PULSE_LIMITS`). Inputs past a cap set `truncated`. */
export const STREAM_LIMITS = {
  tasks: 20_000, replies: 20_000, lanes: 5_000, panes: 5_000, asks: 2_000, heavy: 1_000, threads: 200, refs: 32, id: 128, replyHops: 8,
  streams: 500, members: 200, people: 12, candidates: 12, references: 24, openAsks: 24,
  unlinkedSenders: 50, unlinkedPerSender: 50, unparentedAsks: 100, unboundHeavy: 100, crossProject: 100,
} as const

/** More of the sender's own streams than this and none are listed as an unlinked item's candidates, only the count. */
export const SENDER_CANDIDATES_MAX = 3

/** A revision is evidence only at 9 hex characters or more, with a digit and a letter (a 7-hex substring is not). */
export const REVISION_MIN = 9
const REVISION = /^[0-9a-f]{9,40}$/
const isRevision = (s: string) => REVISION.test(s) && /[0-9]/.test(s) && /[a-f]/.test(s)
/** Two spellings of one revision: the shorter (9+) starts the longer. */
export const sameRevision = (a: string, b: string): boolean => {
  const [sh, lo] = a.length <= b.length ? [a, b] : [b, a]
  return sh.length >= REVISION_MIN && lo.startsWith(sh)
}
const TASK_ONLY = new RegExp(`^${TASK_ID.source.replace(/\\b/g, '')}$`)
const okId = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= STREAM_LIMITS.id

/**
 * The reference tokens main extracts from a brief (BRIEF-2-r2 "Input"): task ids, lane ids and revisions, in order,
 * deduplicated and capped. Main calls this and passes only the tokens; the text itself never enters the facts.
 */
export function briefRefs(text: string | null | undefined): Required<BriefRefs> {
  const s = (text ?? '').slice(0, 16_000)
  const uniq = (xs: string[]) => [...new Set(xs)].slice(0, STREAM_LIMITS.refs)
  return {
    tasks: uniq([...s.matchAll(new RegExp(TASK_ID.source, 'g'))].map((m) => m[0])),
    lanes: uniq([...s.matchAll(/(?<![A-Za-z0-9_./\\-])(?:auto|lane\d*)\/[A-Za-z0-9][A-Za-z0-9._/-]*/g)].map((m) => m[0].replace(/[._/-]+$/, ''))),
    revisions: uniq([...s.matchAll(/(?<![A-Za-z0-9_/\\-])[0-9a-f]{9,40}(?![A-Za-z0-9_/\\-])/g)].map((m) => m[0]).filter(isRevision)),
  }
}

// ── internal shapes ────────────────────────────────────────────────────────

interface Task {
  taskId: string
  receipts: TaskFact[]
  at: number
  kind: 'delegation' | 'review'
  sender: string
  target: string
  project: string | null
  senderProject: string | null
  about: string | null
  replaces: string | null
  replyTos: string[]
  refs: { tasks: string[]; lanes: string[]; revisions: string[] }
  closed: TaskClose | null
  repliedAt: number | null
  deliveredAt: number | null
  due: number | null
  state: TaskState
  open: boolean
}
interface Build {
  id: string
  project: string
  root: { kind: 'task' | 'lane'; id: string; at: number }
  provisional: boolean
  candidates: string[]
  lead: string | null
  owner: string | null
  members: StreamMember[]
  tasks: Task[]
  lanes: LaneFact[]
  asks: AskFact[]
  heavy: HeavyFact[]
  thread: ThreadRecord | null
  references: Set<string>
  referencedBy: Set<string>
  integrator: boolean
  /** A lane-only stream folded into the task stream whose delivery named its lane. */
  absorbed: boolean
  into: Build | null
  rootMissing: boolean
  candidateCount: number
}
type Decision =
  | { to: 'stream'; build: Build; rule: JoinRule; evidence: string; follows?: string }
  | { to: 'root'; provisional: string[]; evidence: string; follows?: string }
  | { to: 'unlinked'; why: UnlinkedWhy; candidates: string[]; candidateCount?: number; follows?: string }

const HUMAN_BY_NATURE: ReadonlySet<AskKind> = new Set(['card', 'secret', 'go'])
/** Evidence that the task delivered work (review R2 #1): the ledger's DELIVERED/DONE answer, nothing weaker. */
const delivers = (c: TaskClose | null | undefined): boolean => !!c && c.by === 'delivered' && c.answer === 'delivered' && !c.failed && c.verdict === undefined
const isHumanAsk = (a: { kind: AskKind; toHuman: boolean }) => a.toHuman || HUMAN_BY_NATURE.has(a.kind)
const SECTION_ORDER: Record<StreamSection, number> = { you: 0, stuck: 1, moving: 2, landed: 3, folded: 4 }
const byAtId = <X extends { at: number }>(key: (x: X) => string) => (a: X, b: X) => a.at - b.at || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function stateOf(receipts: readonly TaskFact[], closed: TaskClose | null, repliedAt: number | null): TaskState {
  if (closed) {
    if (closed.by === 'pane-closed') return 'pane-closed'
    if (closed.by === 'superseded') return 'superseded'
    if (closed.by === 'sender') return 'closed-by-sender'
    return closed.failed || closed.verdict === 'fail' ? 'closed-failed' : 'closed'
  }
  if (repliedAt !== null) return 'replied'
  const st = new Set(receipts.map((r) => r.status))
  return st.has('delivered') ? 'delivered' : st.has('uncertain') ? 'uncertain' : st.has('pending') ? 'pending' : st.has('withdrawn') && !st.has('failed') ? 'withdrawn' : 'failed-delivery'
}

/** The base's open rule (`openTasks`, delegation-close.ts), over receipts rebuilt from the facts: no text needed. */
function openTaskIds(tasks: readonly TaskFact[], replies: readonly ReplyFact[]): Set<string> {
  const end = (paneId: string): InteractionAgent => ({ sessionId: paneId, paneId, title: '' })
  const items: AgentInteraction[] = [
    ...tasks.map((t): AgentInteraction => ({
      id: t.receiptId, at: t.at, updatedAt: t.at, source: end(t.source.paneId), target: end(t.target.paneId), kind: t.kind, status: t.status, text: '', truncated: false, taskId: t.taskId,
      ...(t.replyTo ? { replyTo: t.replyTo } : {}),
      ...(t.closed ? { closed: { at: t.closed.at, by: t.closed.by, ...(t.closed.failed ? { failed: true as const } : {}) } } : {}),
    })),
    ...replies.map((r): AgentInteraction => ({ id: r.receiptId, at: r.at, updatedAt: r.at, source: end('reply'), target: end('reply'), kind: 'reply', status: r.status, text: '', truncated: false, replyTo: r.replyTo })),
  ]
  return new Set(openTasks(items).map((r) => r.taskId!).filter(Boolean))
}

// ── membership ─────────────────────────────────────────────────────────────

export function buildStreams(facts: StreamFacts, now: number, windows: StreamWindows = STREAM_WINDOWS): PulseStreamBoard {
  const project = facts.project
  const asleep = facts.asleep ?? NO_SLEEP
  let truncated = false
  const cap = <X>(xs: readonly X[] | null | undefined, n: number): X[] => { const a = [...(xs ?? [])]; if (a.length > n) { truncated = true; a.length = n } return a }

  const receipts = cap([...(facts.tasks ?? [])].filter((t) => okId(t?.taskId) && okId(t.receiptId) && okId(t.source?.paneId) && okId(t.target?.paneId) && Number.isFinite(t.at)).sort(byAtId((t) => `${t.taskId}|${t.receiptId}`)), STREAM_LIMITS.tasks)
  const replies = cap([...(facts.replies ?? [])].filter((r) => okId(r?.receiptId) && okId(r.replyTo)).sort(byAtId((r) => r.receiptId)), STREAM_LIMITS.replies)
  const lanes = cap([...(facts.lanes ?? [])].filter((l) => okId(l?.id) && l.project === project && Number.isFinite(l.createdAt)).sort((a, b) => a.createdAt - b.createdAt || cmp(a.id, b.id)), STREAM_LIMITS.lanes)
  const panes = new Map<string, PaneFact>()
  for (const p of cap([...(facts.panes ?? [])].filter((p) => okId(p?.paneId)).sort((a, b) => cmp(a.paneId, b.paneId)), STREAM_LIMITS.panes)) if (!panes.has(p.paneId)) panes.set(p.paneId, p)
  const asksKnown = facts.asks !== null
  const asks = cap([...(facts.asks ?? [])].filter((a) => okId(a?.id) && a.project === project).sort(byAtId((a) => a.id)), STREAM_LIMITS.asks)
  const heavy = cap([...(facts.heavy ?? [])].filter((h) => okId(h?.id) && h.project === project).sort((a, b) => a.since - b.since || cmp(a.id, b.id)), STREAM_LIMITS.heavy)
  const threads = cap([...(facts.threads ?? [])].filter((t) => t && t.projectId === project).sort((a, b) => cmp(a.id, b.id)), STREAM_LIMITS.threads)
  const awake = (from: number) => Math.max(0, awakeNow(asleep, from, now) - from)

  // Tasks: receipts of one task id are one task (retries, continuesTask).
  const open = openTaskIds(receipts, replies)
  const repliedAt = new Map<string, number>()
  const receiptTask = new Map<string, string>()
  for (const r of receipts) receiptTask.set(r.receiptId, r.taskId)
  const replyOf = new Map<string, string>()
  for (const r of replies) if (!replyOf.has(r.receiptId)) replyOf.set(r.receiptId, r.replyTo)
  for (const r of replies) {
    const t = receiptTask.get(r.replyTo)
    if (t && r.status === 'delivered' && !repliedAt.has(t)) repliedAt.set(t, r.at)
  }
  const grouped = new Map<string, TaskFact[]>()
  for (const r of receipts) { const g = grouped.get(r.taskId); if (g) g.push(r); else grouped.set(r.taskId, [r]) }
  const tasks = new Map<string, Task>()
  const ids = (xs: readonly string[] | undefined, ok: (s: string) => boolean) => [...new Set((xs ?? []).filter((x) => okId(x) && ok(x)))].sort().slice(0, STREAM_LIMITS.refs)
  for (const [taskId, rs] of grouped) {
    const first = rs[0]!
    const closed = rs.map((r) => r.closed).filter((c): c is TaskClose => !!c && Number.isFinite(c.at)).sort((a, b) => a.at - b.at)[0] ?? null
    const pick = (f: (r: TaskFact) => string | null | undefined) => rs.map(f).find((v): v is string => okId(v)) ?? null
    const delivered = rs.map((r) => r.deliveredAt).filter((d): d is number => typeof d === 'number' && Number.isFinite(d))
    const dues = rs.map((r) => r.due).filter((d): d is number => typeof d === 'number' && Number.isFinite(d))
    const replied = repliedAt.get(taskId) ?? null
    tasks.set(taskId, {
      taskId, receipts: rs, at: first.at, kind: first.kind, sender: first.source.paneId, target: first.target.paneId, project: first.target.project ?? null, senderProject: first.source.project ?? null,
      about: pick((r) => r.about), replaces: pick((r) => r.replaces), replyTos: [...new Set(rs.map((r) => r.replyTo).filter(okId))],
      refs: { tasks: ids(rs.flatMap((r) => [...(r.refs?.tasks ?? [])]), (x) => TASK_ONLY.test(x) && x !== taskId), lanes: ids(rs.flatMap((r) => [...(r.refs?.lanes ?? [])]), () => true), revisions: ids(rs.flatMap((r) => [...(r.refs?.revisions ?? [])]), () => true) },
      closed, repliedAt: replied, deliveredAt: delivered.length ? Math.min(...delivered) : null, due: dues.length ? Math.max(...dues) : null,
      state: stateOf(rs, closed, replied), open: open.has(taskId),
    })
  }

  // Events in time order: a lane (lane-only work) at its creation, a task at its first receipt.
  const builds: Build[] = []
  const streamOfTask = new Map<string, Build>()
  const unlinked = new Map<string, { task: Task; why: UnlinkedWhy; candidates: string[]; candidateCount: number; follows: string | null }>()
  /** Placeholder roots for task ids the facts name but do not hold (a parent older than the window). */
  const placeholders = new Map<string, Build>()
  const streamOfLane = new Map<string, Build>()
  /** Delivered revisions with the moment each was delivered, indexed by their first 9 characters (two spellings of
   *  one revision share them). A brief may only name what was delivered by the time it was sent. */
  const revisions = new Map<string, Array<{ rev: string; build: Build; from: string; at: number }>>()
  const rootsAt = new Map<string, Build[]>()
  const owns = new Map<string, Build[]>()
  const crossProject: Array<{ taskId: string; project: string | null }> = []
  /** Known shared bases, compared as revisions are (any spelling of 9+ characters), never by exact string. */
  const bases = [...new Set(lanes.flatMap((l) => [l.baseRevision, l.merged?.revision, l.released?.revision]).filter((r): r is string => typeof r === 'string' && isRevision(r)))]
  const isBase = (rev: string) => bases.some((x) => sameRevision(rev, x))
  const indexRevision = (rev: string | null | undefined, build: Build, from: string, at: number) => {
    if (!rev || !isRevision(rev) || isBase(rev) || !Number.isFinite(at)) return
    const k = rev.slice(0, REVISION_MIN), xs = revisions.get(k)
    if (xs) xs.push({ rev, build, from, at }); else revisions.set(k, [{ rev, build, from, at }])
  }
  const ledBy = new Map<string, Build[]>()
  const addOwner = (pane: string | null, b: Build) => { if (!pane) return; const xs = owns.get(pane); if (xs) { if (!xs.includes(b)) xs.push(b) } else owns.set(pane, [b]) }
  const newBuild = (root: Build['root'], lead: string | null, owner: string | null): Build => {
    const b: Build = { id: `${project}:${root.kind === 'lane' ? `lane:${root.id}` : root.id}`, project, root, provisional: false, candidates: [], lead, owner, members: [], tasks: [], lanes: [], asks: [], heavy: [], thread: null, references: new Set(), referencedBy: new Set(), integrator: false, absorbed: false, into: null, rootMissing: false, candidateCount: 0 }
    builds.push(b)
    addOwner(owner, b)
    if (lead) { const xs = ledBy.get(lead); if (xs) xs.push(b); else ledBy.set(lead, [b]) }
    return b
  }

  const events: Array<{ at: number; key: string; lane?: LaneFact; task?: Task; close?: Task }> = [
    ...lanes.filter((l) => l.state !== 'dropped').map((l) => ({ at: l.createdAt, key: `0|${l.id}`, lane: l })),
    ...[...tasks.values()].map((t) => ({ at: t.at, key: `1|${t.taskId}`, task: t })),
    ...[...tasks.values()].filter((t) => t.kind === 'delegation' && (t.closed?.lanes?.length ?? 0) > 0).map((t) => ({ at: t.closed!.at, key: `2|${t.taskId}`, close: t })),
  ].sort((a, b) => a.at - b.at || cmp(a.key, b.key))
  /** When a stream's lane merged or was released, its revisions became the base: naming one later is not evidence. */
  const sealedAt = (b: Build) => Math.min(...b.lanes.flatMap((l) => [l.merged?.at, l.released?.at, l.deployed?.at]).filter((x): x is number => typeof x === 'number'))
  const placeholderFor = (id: string, t: Task): Build => {
    const known = placeholders.get(id)
    if (known) return known
    const b = newBuild({ kind: 'task', id, at: t.at }, null, null)
    b.rootMissing = true
    placeholders.set(id, b)
    return b
  }
  /** A follower takes the candidates of the unlinked task it names, and travels with that task's leader. */
  const follow = (x: string, why: UnlinkedWhy): Decision => {
    const u = unlinked.get(x)!
    return { to: 'unlinked', why, candidates: u.candidates, candidateCount: u.candidateCount, follows: u.follows ?? x }
  }
  /** On the board at `at`: rooted by then, not landed by then, and alive inside the fold window before it. */
  const onBoardAt = (b: Build, at: number): boolean => {
    if (b.absorbed || b.root.at > at) return false
    if (b.lanes.some((l) => (l.merged && l.merged.at <= at) || (l.released && l.released.at <= at) || (l.deployed && l.deployed.at <= at))) return false
    const root = b.tasks.find((x) => x.taskId === b.root.id)
    if (root?.closed?.by === 'sender' && root.closed.at <= at) return false
    if (b.lanes.some((l) => l.createdAt <= at)) return true
    const last = Math.max(b.root.at, ...b.tasks.filter((x) => x.at <= at).flatMap((x) => [x.at, endOf(x) !== null && endOf(x)! <= at ? endOf(x)! : at]))
    return awake(last) - awake(at) <= windows.foldMs
  }
  /** The sender's own streams as candidates: the ones it owns, else (a lead) the ones it leads. */
  const senderCandidates = (t: Task): { candidates: string[]; candidateCount: number } => {
    const owned = owns.get(t.sender) ?? []
    const pool = owned.length ? owned : (ledBy.get(t.sender) ?? [])
    const on = [...new Set(pool)].filter((b) => onBoardAt(b, t.at)).sort((a, b) => b.root.at - a.root.at || cmp(a.id, b.id))
    return on.length > SENDER_CANDIDATES_MAX ? { candidates: [], candidateCount: on.length } : { candidates: on.map((b) => b.id), candidateCount: on.length }
  }

  // A task id the facts do not hold is a missing parent only when two or more tasks name it.
  const mentions = new Map<string, Set<string>>()
  for (const t of tasks.values()) {
    if (t.project !== project) continue
    for (const x of [t.about, t.replaces, ...t.refs.tasks]) if (x && TASK_ONLY.test(x) && !tasks.has(x)) { const m = mentions.get(x); if (m) m.add(t.taskId); else mentions.set(x, new Set([t.taskId])) }
  }
  const shared = (x: string) => (mentions.get(x)?.size ?? 0) >= 2
  /** A named task that ended without the work (NOT DELIVERED, withdrawn, replaced) is followed, never joined. */
  const ended = (x: Task) => x.state === 'withdrawn' || x.state === 'superseded' || (x.state === 'closed-failed' && x.closed?.verdict !== 'fail')

  const decide = (t: Task): Decision => {
    const d = decideLinks(t)
    if (d.to === 'unlinked' || d.follows) return d
    const follows = [t.about, t.replaces, ...t.refs.tasks].find((x): x is string => !!x && TASK_ONLY.test(x) && ((!tasks.has(x) && !shared(x)) || (tasks.has(x) && ended(tasks.get(x)!))))
    return follows ? { ...d, follows } : d
  }
  const decideLinks = (t: Task): Decision => {
    // 1. about (or 'new'); 2a. replacesTask. Both name a task; a name that does not resolve is not a root.
    for (const [field, rule] of [['about', 'about'], ['replaces', 'replaces']] as const) {
      const x = t[field]
      if (!x) continue
      if (field === 'about' && x === 'new') return { to: 'root', provisional: [], evidence: 'about new' }
      const named = tasks.get(x)
      if (!named) {
        // A lone mention of a task out of view is recorded (`follows`) and joins nothing.
        if (!TASK_ONLY.test(x) || !shared(x)) continue
        return { to: 'stream', build: placeholderFor(x, t), rule, evidence: `${field} ${x} (not in view)` }
      }
      if (named.project !== t.project) return { to: 'unlinked', why: 'about-other-project', candidates: [] }
      const s = streamOfTask.get(x)
      if (s) return { to: 'stream', build: s, rule, evidence: `${field} ${x}` }
      if (unlinked.has(x)) return follow(x, 'about-unlinked')
      return { to: 'unlinked', why: 'about-later', candidates: [] }
    }
    // 2b. replyTo chain to a task receipt (through reply receipts).
    for (const start of t.replyTos) {
      let r: string | undefined = start
      const chain: string[] = []
      for (let hop = 0; r && hop < STREAM_LIMITS.replyHops; hop++) {
        chain.push(r)
        const tid = receiptTask.get(r)
        if (tid && tid !== t.taskId) {
          const s = streamOfTask.get(tid)
          if (s && tasks.get(tid)?.project === t.project) return { to: 'stream', build: s, rule: 'reply', evidence: `replyTo ${chain.join(' → ')} (${tid})` }
          if (unlinked.has(tid)) return follow(tid, 'names-unlinked')
          break
        }
        r = replyOf.get(r)
      }
    }
    // 3. A unique explicit reference. An integrator's brief only references what it names.
    const found = new Map<Build, { rule: JoinRule; evidence: string[] }>()
    const add = (b: Build, rule: JoinRule, ev: string) => {
      const f = found.get(b)
      if (!f) { found.set(b, { rule, evidence: [ev] }); return }
      f.evidence.push(ev)
      const rank: Record<string, number> = { 'ref-task': 0, 'ref-lane': 1, 'ref-revision': 2 }
      if ((rank[rule] ?? 9) < (rank[f.rule] ?? 9)) f.rule = rule
    }
    const namesUnlinked: string[] = []
    const missing: string[] = []
    for (const x of t.refs.tasks) {
      const named = tasks.get(x)
      if (named && ended(named)) continue
      const s = streamOfTask.get(x)
      if (s && named?.project === t.project) add(s, 'ref-task', `names ${x}`)
      else if (placeholders.has(x)) add(placeholders.get(x)!, 'ref-task', `names ${x} (not in view)`)
      else if (unlinked.has(x)) namesUnlinked.push(x)
      else if (!named && shared(x)) missing.push(x)
    }
    for (const x of t.refs.lanes) { const s = streamOfLane.get(x); if (s) add(s, 'ref-lane', `names lane ${x}`) }
    for (const x of t.refs.revisions) {
      if (!isRevision(x) || isBase(x)) continue
      for (const r of revisions.get(x.slice(0, REVISION_MIN)) ?? []) if (sameRevision(x, r.rev) && r.at <= t.at && t.at <= sealedAt(r.build)) add(r.build, 'ref-revision', `names ${x}, delivered in ${r.from}`)
    }
    if (panes.get(t.target)?.integrator && t.kind === 'delegation') return linkless(t, [...found.keys()])
    if (found.size + missing.length === 1 && !namesUnlinked.length) {
      const existing = [...found][0]
      // The pane may only doubt: a brief from a sender who already rooted other work at this pane may be about that work.
      const mine = t.kind === 'delegation' ? (rootsAt.get(`${t.sender}|${t.target}`) ?? []).filter((x) => x !== existing?.[0]) : []
      if (mine.length) return { to: 'unlinked', why: 'several-streams', candidates: [...(existing ? [existing[0].id] : []), ...mine.map((x) => x.id)].sort() }
      // A named task the facts do not hold is a missing parent: a placeholder root, joined by the same rule.
      if (!existing) return { to: 'stream', build: placeholderFor(missing[0]!, t), rule: 'ref-task', evidence: `names ${missing[0]} (not in view)` }
      return { to: 'stream', build: existing[0], rule: existing[1].rule, evidence: existing[1].evidence.join('; ') }
    }
    if (found.size + missing.length >= 2) return { to: 'unlinked', why: 'several-streams', candidates: [...found.keys()].map((b) => b.id).sort() }
    if (found.size >= 1) return { to: 'unlinked', why: 'several-streams', candidates: [...found.keys()].map((b) => b.id).sort() }
    if (namesUnlinked.length === 1) return follow(namesUnlinked[0]!, 'names-unlinked')
    if (namesUnlinked.length) return { to: 'unlinked', why: 'names-unlinked', candidates: [] }
    return linkless(t, [])
  }
  /** 4. Nothing links it. Reviews and an owner's own tasks are unlinked; a repeat brief to a pane is provisional. */
  const references = new Map<string, Build[]>()
  const linkless = (t: Task, refsTo: Build[]): Decision => {
    if (refsTo.length) references.set(t.taskId, refsTo)
    if (t.kind === 'review' || owns.has(t.sender)) return { to: 'unlinked', why: 'no-reference', ...senderCandidates(t) }
    const earlier = rootsAt.get(`${t.sender}|${t.target}`) ?? []
    return earlier.length ? { to: 'root', provisional: earlier.map((b) => b.id), evidence: `repeat brief from ${t.sender} to ${t.target}` } : { to: 'root', provisional: [], evidence: `first brief from ${t.sender} to ${t.target}` }
  }

  for (const e of events) {
    if (e.lane) {
      const l = e.lane
      const b = newBuild({ kind: 'lane', id: l.id, at: l.createdAt }, l.leadPaneId, l.ownerPaneId)
      b.lanes.push(l)
      b.members.push({ kind: 'lane', id: l.id, rule: 'lane', evidence: `lane ${l.id}` })
      streamOfLane.set(l.id, b)
      // Only the lane's own delivered head. A merge or ship commit is the base everything after it is built on.
      indexRevision(l.revision, b, `lane ${l.id}`, l.revisionAt ?? l.updatedAt)
      continue
    }
    if (e.close) {
      // A lane is this work's only when a SUCCESSFUL delivery (a DELIVERED or DONE line: not NOT DELIVERED, not a
      // VERDICT, not a pane closing) names exactly one lane AND delivered that lane's own head revision. The lane-only
      // stream then folds in with whatever already joined it by explicit reference (a review of that head). A close
      // that merely mentions someone else's lane absorbs nothing.
      const t = e.close, s = streamOfTask.get(t.taskId), c = t.closed!
      if (!s || !delivers(c)) continue
      const named = [...new Set((c.lanes ?? []).filter((x) => streamOfLane.has(x)))]
      const lb = named.length === 1 ? streamOfLane.get(named[0]!) : undefined
      const head = lb?.lanes.find((l) => l.id === named[0])?.revision ?? null
      const rev = head ? (c.revisions ?? []).find((r) => isRevision(r) && sameRevision(r, head)) : undefined
      if (lb && rev && lb !== s && lb.root.kind === 'lane' && !lb.absorbed) {
        lb.absorbed = true
        lb.into = s
        for (const id of lb.referencedBy) s.referencedBy.add(id)
        for (const l of lb.lanes) { s.lanes.push(l); streamOfLane.set(l.id, s) }
        s.members.push({ kind: 'lane', id: named[0]!, rule: 'ref-lane', evidence: `close of ${t.taskId} names lane ${named[0]} and delivers its head ${rev}` })
        for (const m of lb.members) if (m.kind !== 'lane') s.members.push(m)
        for (const x of lb.tasks) { s.tasks.push(x); streamOfTask.set(x.taskId, s) }
        for (const xs of revisions.values()) for (const r of xs) if (r.build === lb) r.build = s
        for (const xs of owns.values()) for (let i = 0; i < xs.length; i++) if (xs[i] === lb) xs[i] = s
      }
      continue
    }
    const t = e.task!
    if (t.project !== project) {
      if (t.senderProject === project || (t.project === null && t.senderProject === project)) crossProject.push({ taskId: t.taskId, project: t.project })
      continue
    }
    const d = decide(t)
    if (d.to === 'unlinked') { unlinked.set(t.taskId, { task: t, why: d.why, candidates: d.candidates.slice(0, STREAM_LIMITS.candidates), candidateCount: d.candidateCount ?? d.candidates.length, follows: d.follows ?? null }); continue }
    let b: Build
    if (d.to === 'root') {
      b = newBuild({ kind: 'task', id: t.taskId, at: t.at }, t.sender, t.target)
      b.provisional = d.provisional.length > 0
      b.candidates = d.provisional
      b.candidateCount = d.provisional.length
      b.integrator = !!panes.get(t.target)?.integrator
      b.members.push({ kind: 'task', id: t.taskId, rule: b.provisional ? 'provisional' : 'root', evidence: d.evidence, state: t.state, ...(d.follows ? { follows: d.follows } : {}) })
      const k = `${t.sender}|${t.target}`
      const xs = rootsAt.get(k); if (xs) xs.push(b); else rootsAt.set(k, [b])
      for (const child of references.get(t.taskId) ?? []) if (child !== b) { b.references.add(child.id); child.referencedBy.add(b.id) }
    } else {
      b = d.build
      b.members.push({ kind: 'task', id: t.taskId, rule: d.rule, evidence: d.evidence, state: t.state, ...(d.follows ? { follows: d.follows } : {}) })
      // The lead handing the work to another pane makes that pane the owner (an owner hand-off).
      if (t.kind === 'delegation' && t.sender === b.lead && t.target !== b.owner) { b.owner = t.target; addOwner(t.target, b) }
    }
    b.tasks.push(t)
    streamOfTask.set(t.taskId, b)
    // A delivery's revisions only: a VERDICT line (even on a delegation) judges someone else's revision, it delivers none.
    if (t.kind === 'delegation' && delivers(t.closed)) for (const rev of t.closed!.revisions ?? []) indexRevision(rev, b, t.taskId, t.closed!.at)
  }

  // Asks, heavy runs and threads join only by an explicit id.
  const unparentedAsks: PulseStreamBoard['unparentedAsks'] = []
  for (const a of asks) {
    if (a.resolvedAt !== null || a.pulse) continue
    const b = (a.taskId ? streamOfTask.get(a.taskId) : undefined) ?? (a.laneId ? streamOfLane.get(a.laneId) : undefined)
    if (b) { b.asks.push(a); b.members.push({ kind: 'ask', id: a.id, rule: a.taskId && streamOfTask.has(a.taskId) ? 'ask-task' : 'ask-lane', evidence: a.taskId && streamOfTask.has(a.taskId) ? `task ${a.taskId}` : `lane ${a.laneId}` }) }
    else unparentedAsks.push({ id: a.id, kind: a.kind, at: a.at, toHuman: a.toHuman })
  }
  const unboundHeavy: PulseStreamBoard['unboundHeavy'] = []
  for (const h of heavy) {
    const b = h.taskId ? streamOfTask.get(h.taskId) : undefined
    if (b) { b.heavy.push(h); b.members.push({ kind: 'heavy', id: h.id, rule: 'heavy-task', evidence: `task ${h.taskId}` }) }
    else unboundHeavy.push({ id: h.id, paneId: h.paneId, state: h.state, position: h.position, since: h.since })
  }
  for (const th of threads) {
    const hit = [...new Set(th.lanes.map((l) => streamOfLane.get(l)).filter((b): b is Build => !!b))]
    const b = hit.length === 1 ? hit[0]! : undefined
    if (b && !b.thread) { b.thread = th; b.members.push({ kind: 'thread', id: th.id, rule: 'thread-lane', evidence: `lane ${th.lanes.find((l) => streamOfLane.get(l) === b)}` }) }
  }

  // ── state ──
  const live = builds.filter((b) => !b.absorbed)
  const buildById = new Map(builds.map((b) => [b.id, b]))
  const resolveId = (id: string): string => { let b = buildById.get(id); while (b?.into) b = b.into; return b?.id ?? id }
  for (const b of live) { b.candidates = [...new Set(b.candidates.map(resolveId))]; b.candidateCount = b.candidates.length; b.references = new Set([...b.references].map(resolveId)) }
  for (const u of unlinked.values()) u.candidates = [...new Set(u.candidates.map(resolveId))].sort()
  const rootAt = new Map(live.map((b) => [b.id, b.root.at]))
  // A pane's progress is evidence for a stream only when it owns no other open stream (review R2 #2; the same
  // one-open-stream rule as lane 1's option C). Counted once, before any stream's state is read.
  const openOwned = new Map<string, Set<string>>()
  for (const b of live) {
    const open = b.tasks.some((t) => t.open) || b.lanes.some((l) => isOpenLane(l))
    if (!open) continue
    for (const p of new Set([b.owner, ...b.lanes.map((l) => l.ownerPaneId)])) if (p) { const xs = openOwned.get(p); if (xs) xs.add(b.id); else openOwned.set(p, new Set([b.id])) }
  }
  // Exactly one open stream, and it is this one (review R3): an empty set attributes nothing, or one timestamp would
  // clear every closed stream's failure at once.
  const soleOwner = (pane: string, streamId: string) => { const xs = openOwned.get(pane); return !!xs && xs.size === 1 && xs.has(streamId) }
  const streams = live.map((b) => streamState(b, { now, awake, panes, windows, asksKnown, trains: facts.trains ?? null, rootAt, soleOwner }))
  const byId = new Map(streams.map((s) => [s.id, s]))
  for (const s of streams) { s.references = s.references.filter((id) => byId.has(id)); s.referencedBy = s.referencedBy.filter((id) => byId.has(id)) }
  streams.sort((a, b) => SECTION_ORDER[a.section] - SECTION_ORDER[b.section] || Number(b.stall?.tone === 'red') - Number(a.stall?.tone === 'red') || (a.stall?.since ?? Infinity) - (b.stall?.since ?? Infinity) || b.lastActivityAt - a.lastActivityAt || cmp(a.id, b.id))
  const omitted = { streams: Math.max(0, streams.length - STREAM_LIMITS.streams), unlinkedSenders: 0, unlinkedItems: 0, unparentedAsks: 0, unboundHeavy: 0, crossProject: 0, clippedStreamAsks: 0 }
  const counts = { you: 0, stuck: 0, moving: 0, landed: 0, folded: 0, provisional: 0 }
  for (const x of streams) { counts[x.section]++; if (x.provisional) counts.provisional++ }
  const clippedAll = streams.slice(STREAM_LIMITS.streams).flatMap((x) => (buildById.get(x.id)?.asks ?? []).map((a) => ({ id: a.id, kind: a.kind, at: a.at, toHuman: a.toHuman, stream: x.id })))
  const clippedStreamAsks = [...clippedAll].sort((a, b) => Number(isHumanAsk(b)) - Number(isHumanAsk(a)) || a.at - b.at || cmp(a.id, b.id)).filter((a, i) => isHumanAsk(a) || i < STREAM_LIMITS.unparentedAsks)
  omitted.clippedStreamAsks = clippedAll.length - clippedStreamAsks.length
  if (omitted.streams) streams.length = STREAM_LIMITS.streams
  if (streams.some((x) => Object.values(x.omitted).some((n) => n > 0))) truncated = true

  // Unlinked items, once each, under their sender; a follower travels inside its leader's item.
  const groups = new Map<string, UnlinkedItem[]>()
  const items = new Map<string, UnlinkedItem>()
  const ordered = [...unlinked.values()].sort((a, b) => a.task.at - b.task.at || cmp(a.task.taskId, b.task.taskId))
  for (const { task: t, why, candidates, candidateCount, follows } of ordered) {
    if (follows && unlinked.has(follows)) continue
    const item: UnlinkedItem = { taskId: t.taskId, receiptIds: t.receipts.map((r) => r.receiptId), kind: t.kind, at: t.at, why, candidates: candidates.slice(0, STREAM_LIMITS.candidates), candidateCount, with: [], withCount: 0 }
    items.set(t.taskId, item)
    const g = groups.get(t.sender); if (g) g.push(item); else groups.set(t.sender, [item])
  }
  for (const { task: t, follows } of ordered) if (follows && items.has(follows)) { const it = items.get(follows)!; it.withCount++; if (it.with.length < STREAM_LIMITS.candidates) it.with.push(t.taskId) }
  const sortedGroups = [...groups].sort((a, b) => cmp(a[0], b[0]))
  const unlinkedOut = sortedGroups.slice(0, STREAM_LIMITS.unlinkedSenders).map(([sender, items]) => ({ sender, items: items.slice(0, STREAM_LIMITS.unlinkedPerSender) }))
  omitted.unlinkedSenders = Math.max(0, sortedGroups.length - STREAM_LIMITS.unlinkedSenders)
  omitted.unlinkedItems = sortedGroups.reduce((n, [, xs], i) => n + (i < STREAM_LIMITS.unlinkedSenders ? Math.max(0, xs.length - STREAM_LIMITS.unlinkedPerSender) : xs.length), 0)
  if ([...items.values()].some((i) => i.withCount > i.with.length)) truncated = true
  // Unresolved human asks are never clipped below the input cap (they are what the founder must act on); others are.
  const humanFirst = [...unparentedAsks].sort((a, b) => Number(isHumanAsk(b)) - Number(isHumanAsk(a)) || a.at - b.at || cmp(a.id, b.id))
  const keptAsks = humanFirst.filter((a, i) => isHumanAsk(a) || i < STREAM_LIMITS.unparentedAsks)
  omitted.unparentedAsks = humanFirst.length - keptAsks.length
  omitted.unboundHeavy = Math.max(0, unboundHeavy.length - STREAM_LIMITS.unboundHeavy)
  omitted.crossProject = Math.max(0, crossProject.length - STREAM_LIMITS.crossProject)
  if (Object.values(omitted).some((n) => n > 0)) truncated = true

  if ([...unlinked.values()].some((u) => u.candidates.length > 0 && u.candidates.length < u.candidateCount)) truncated = true
  const provisional = live.filter((b) => b.provisional).length
  const inProject = [...tasks.values()].filter((t) => t.project === project).length
  return {
    project, streams, counts,
    unlinked: unlinkedOut,
    unparentedAsks: keptAsks,
    unboundHeavy: unboundHeavy.slice(0, STREAM_LIMITS.unboundHeavy),
    crossProject: crossProject.slice(0, STREAM_LIMITS.crossProject),
    denominator: { tasks: inProject, inStreams: streamOfTask.size - provisional, provisional, unlinked: unlinked.size, crossProject: crossProject.length, messagesUnknown: Math.max(0, Math.floor(facts.messages ?? 0)) },
    asksKnown, truncated, omitted, clippedStreamAsks,
  }
}

// ── state ──────────────────────────────────────────────────────────────────

interface StateCtx {
  now: number
  awake: (from: number) => number
  panes: ReadonlyMap<string, PaneFact>
  windows: StreamWindows
  asksKnown: boolean
  trains: readonly TrainFact[] | null
  rootAt: ReadonlyMap<string, number>
  soleOwner: (pane: string, streamId: string) => boolean
}
/** An open lane: not merged, released, deployed, shipped or dropped. */
const isOpenLane = (l: LaneFact) => !l.merged && !l.released && !l.deployed && l.state !== 'dropped' && l.state !== 'shipped'
const endOf = (t: Task): number | null => t.closed?.at ?? t.repliedAt
const ROLE_RANK: Record<PersonRole, number> = { lead: 0, owner: 1, reviewer: 2, helper: 3 }
/** A brief that reached its pane (pending, failed and withdrawn receipts did not). */
const reached = (t: Task) => t.state === 'delivered' || t.state === 'uncertain'

function streamState(b: Build, c: StateCtx): PulseStream {
  const { now, awake, panes, windows: w } = c
  const tasks = b.tasks, lanes = b.lanes, bound = b.heavy
  const openNow = tasks.filter((t) => t.open)
  const reviews = tasks.filter((t) => t.kind === 'review')
  const deployed = lanes.find((l) => l.deployed)
  const released = lanes.find((l) => l.released)
  const merged = lanes.find((l) => l.merged)
  const code = lanes.length > 0 || reviews.length > 0 || tasks.some((t) => (t.closed?.revisions?.length ?? 0) > 0)
  const verdicts = reviews
    .filter((t) => t.closed?.by === 'delivered')
    .map((t) => ({ t, at: t.closed!.at, v: t.closed!.verdict ?? (t.closed!.failed ? 'fail' as const : null) }))
    .filter((x): x is { t: Task; at: number; v: 'pass' | 'fail' } => x.v !== null)
    .sort((x, y) => x.at - y.at || cmp(x.t.taskId, y.t.taskId))
  const lastVerdict = verdicts.at(-1)?.v ?? null
  const openReview = openNow.some((t) => t.kind === 'review')
  const humanAsks = b.asks.filter(isHumanAsk)
  const leadQuestions = b.asks.filter((a) => a.kind === 'question' && a.toLead && !a.toHuman)
  // An open lane (not merged, released, deployed or dropped) is alive while its owner shows progress (review R1 #4).
  const openLanes = lanes.filter(isOpenLane)
  const ownerProgress = (p: string | null | undefined) => (p && c.soleOwner(p, b.id) ? panes.get(p)?.progressAt ?? null : null)
  const laneLife = openLanes.flatMap((l) => [l.updatedAt, ownerProgress(l.ownerPaneId) ?? 0])
  const lastActivityAt = Math.max(b.root.at, ...tasks.flatMap((t) => [t.at, endOf(t) ?? 0]), ...lanes.map((l) => l.updatedAt), ...laneLife, ...b.asks.map((a) => a.at), ...bound.map((h) => h.since))
  const rootTask = b.root.kind === 'task' ? tasks.find((t) => t.taskId === b.root.id) : undefined
  const landed: StatusKey | null = deployed ? 'shipped' : released ? 'released' : merged ? 'merged' : !openNow.length && rootTask?.state === 'closed-by-sender' ? 'closed-by-lead' : null
  const ended = tasks.filter((t) => endOf(t) !== null).sort((x, y) => endOf(x)! - endOf(y)! || cmp(x.taskId, y.taskId))
  const last = ended.at(-1)
  const lastEnd = last ? endOf(last)! : null
  /** The lead acted after `at`: a later brief on the stream, a release naming it, or a lane the lead moved on. */
  const answeredAfter = (at: number) => tasks.some((t) => t.at > at) || [...b.referencedBy].some((id) => (c.rootAt.get(id) ?? -Infinity) > at)
    || lanes.some((l) => ((l.state === 'staged' || l.state === 'shipped') && l.stateSince > at) || (l.merged !== null && l.merged.at > at) || (!!l.released && l.released.at > at))
  /** Someone took up a failure after `at`: the lead acted, the stream's lane received a new delivery, or its owner made
   *  progress since, counted only when that owner has no other open stream (ambiguous pane activity explains nothing). */
  const addressedAfter = (at: number) => answeredAfter(at) || lanes.some((l) => (l.revisionAt ?? -Infinity) > at)
    || [b.owner, ...lanes.map((l) => l.ownerPaneId)].some((p) => (ownerProgress(p) ?? -Infinity) > at)

  // Stage: what the work has reached. Section (below) is what someone has to do about it.
  let stage: StreamStage
  if (!code) stage = !openNow.length && last && (last.state === 'closed' || last.state === 'replied') ? 'delivered' : 'doing'
  // Live needs deployment proof; a merge into the base or a named release commit is Release (review R1 #3).
  else if (deployed) stage = 'live'
  else if (released || merged) stage = 'release'
  else if (openReview || lastVerdict === 'fail' || lanes.some((l) => l.state === 'delivered' || l.state === 'reviewing' || l.state === 'failed')) stage = 'review'
  else if (lastVerdict === 'pass' || lanes.some((l) => l.state === 'passed' || l.state === 'staged')) stage = bound.length ? 'tests' : 'release'
  else stage = 'build'
  let round: number | null = null
  if (code) {
    const perReviewer = new Map<string, number>()
    for (const v of verdicts) perReviewer.set(v.t.target, (perReviewer.get(v.t.target) ?? 0) + 1)
    const n = Math.max(0, ...perReviewer.values())
    round = Math.max(0, ...lanes.map((l) => (Number.isFinite(l.round) ? l.round : 0)), lastVerdict === 'pass' && !openReview ? Math.max(1, n) : n + 1)
  }

  // A date only from a typed commitment or a named release; else none ("No date yet").
  const dueTask = openNow.filter((t) => t.due !== null).sort((x, y) => y.at - x.at || cmp(x.taskId, y.taskId))[0]
  const dueLane = lanes.find((l) => typeof l.due === 'number' && Number.isFinite(l.due))
  const train = (() => { const r = lanes.map((l) => l.release).find((x): x is string => okId(x)); return r ? c.trains?.find((t) => t.release === r) : undefined })()
  const eta: StreamEta | null = landed ? null
    : dueTask ? { at: dueTask.due!, source: 'due' }
    : dueLane ? { at: dueLane.due!, source: 'due' }
    : train && Number.isFinite(train.at) ? { at: train.at, source: 'release' }
    : b.thread && b.thread.etaAt !== null ? { at: b.thread.etaAt, source: 'thread' }
    : null

  // One stall, first match wins (BRIEF-2-r2): owner cannot run → open human ask → hung → failed → lead → review → late → queue.
  let stall: StreamStall | null = null
  let key: StatusKey = 'unknown'
  let inputs: StatusInputs = {}
  const set = (st: StreamStall, k: StatusKey, i: StatusInputs) => { stall = st; key = k; inputs = i }
  const anchorOf = (t: Task) => ({ kind: 'task' as const, id: t.taskId, at: t.at })
  if (!landed) {
    for (const t of openNow) {
      if (!reached(t)) continue
      const p = panes.get(t.target)
      if (!p) continue
      const since = Math.max(t.deliveredAt ?? t.at, p.progressAt ?? 0)
      if (p.exists === false || p.exited || p.state === 'gone') { set({ kind: 'owner-gone', tone: 'red', since, anchor: anchorOf(t) }, 'owner-gone', {}); break }
      if (p.stopped === 'usage-limit') { set({ kind: 'owner-gone', tone: 'red', since, anchor: anchorOf(t) }, 'owner-stopped', {}); break }
      if ((p.archived || p.state === 'asleep') && !p.waking && awake(since) > w.archivedGoneMs) { set({ kind: 'owner-gone', tone: 'red', since: since + w.archivedGoneMs, anchor: anchorOf(t) }, 'owner-asleep', {}); break }
    }
    if (!stall && !openNow.length && last?.state === 'pane-closed' && !tasks.some((t) => t.at > lastEnd!)) set({ kind: 'owner-gone', tone: 'red', since: lastEnd!, anchor: anchorOf(last) }, 'owner-closed', {})
  }
  const waitingOnYou = c.asksKnown && humanAsks.length > 0
  if (!stall && !waitingOnYou && !landed) {
    for (const t of openNow) {
      const p = reached(t) ? panes.get(t.target) : undefined
      if (!p || p.state !== 'working' || p.monitoring) continue
      const progress = Math.max(p.progressAt ?? 0, p.turnStartedAt ?? 0)
      if (progress > 0 && awake(progress) > w.hungMs) { set({ kind: 'hung-turn', tone: 'red', since: progress + w.hungMs, anchor: anchorOf(t) }, 'hung-turn', { age: now - progress }); break }
    }
    // Failed and unaddressed: the latest close failed, and nothing since shows anyone took it up, even with older work
    // still open (review R1 #4).
    if (!stall && last && lastEnd !== null && last.state === 'closed-failed' && !addressedAfter(lastEnd) && awake(lastEnd) >= w.failedMs) {
      set({ kind: 'failed', tone: 'red', since: lastEnd + w.failedMs, anchor: anchorOf(last) }, last.kind === 'review' ? 'failed-review' : 'not-delivered', { age: now - lastEnd })
    }
    if (!stall) {
      const asks = leadQuestions.map((a) => ({ at: a.at, anchor: { kind: 'ask' as const, id: a.id, at: a.at }, key: 'waiting-lead-question' as const }))
      const delivery = !openNow.length && last && lastEnd !== null && (last.state === 'closed' || last.state === 'replied') && !answeredAfter(lastEnd)
        ? [{ at: lastEnd, anchor: anchorOf(last), key: 'waiting-lead-delivery' as const }] : []
      const r = [...asks, ...delivery].sort((x, y) => x.at - y.at)[0]
      if (r && awake(r.at) >= w.leadAmberMs) set({ kind: 'waiting-lead', tone: awake(r.at) >= w.leadRedMs ? 'red' : 'amber', since: r.at + w.leadAmberMs, anchor: r.anchor }, r.key, { age: now - r.at })
    }
    if (!stall) {
      for (const t of openNow) {
        if (t.kind !== 'review' || t.state !== 'delivered' || t.deliveredAt === null) continue
        const p = panes.get(t.target)
        if (!p || p.state === 'unknown') continue
        const began = p.state === 'working' || (p.turnStartedAt ?? -Infinity) >= t.deliveredAt || (p.progressAt ?? -Infinity) >= t.deliveredAt
        if (!began && awake(t.deliveredAt) >= w.reviewStartMs) { set({ kind: 'review-not-started', tone: 'amber', since: t.deliveredAt + w.reviewStartMs, anchor: anchorOf(t) }, 'review-not-started', { age: now - t.deliveredAt }); break }
      }
    }
    if (!stall && eta && (eta.source === 'due' || eta.source === 'release') && now > eta.at + w.lateGraceMs) {
      const anchor = dueTask ? anchorOf(dueTask) : { kind: 'lane' as const, id: (dueLane ?? lanes[0])?.id ?? b.root.id, at: (dueLane ?? lanes[0])?.createdAt ?? b.root.at }
      set({ kind: 'late', tone: 'amber', since: eta.at + w.lateGraceMs, anchor }, 'late', { age: now - eta.at })
    }
    if (!stall) {
      for (const h of bound) {
        if (h.state !== 'queued' || !h.blocker || awake(h.since) < w.queueMs) continue
        set({ kind: 'queue', tone: 'amber', since: h.since + w.queueMs, anchor: { kind: 'heavy', id: h.id, at: h.since } }, 'queue-blocked', { age: now - h.since, blocker: h.blocker }); break
      }
    }
  }

  // Folded: nothing open, no ask, no run, nobody on it for 48 awake hours. A provisional card never folds.
  const folded = !b.provisional && !openNow.length && !b.asks.length && !bound.length && awake(lastActivityAt) >= w.foldMs
  if (folded) { stall = null; key = 'folded'; inputs = { age: now - lastActivityAt } }
  const st = stall as StreamStall | null
  const section: StreamSection = folded ? 'folded' : st?.kind === 'owner-gone' ? 'stuck' : waitingOnYou ? 'you' : st ? 'stuck' : landed ? 'landed' : 'moving'
  const slot = bound.find((h) => h.state === 'granted') ?? [...bound].sort((x, y) => (x.position ?? Infinity) - (y.position ?? Infinity) || cmp(x.id, y.id))[0]
  if (!folded && !st) {
    if (waitingOnYou) { key = 'waiting-you'; inputs = { count: humanAsks.length, age: now - Math.min(...humanAsks.map((a) => a.at)) } }
    else if (landed) key = landed
    else if (tasks.length && tasks.every((t) => t.state === 'pending' || t.state === 'failed-delivery' || t.state === 'withdrawn')) key = 'pending'
    else if (stage === 'live') key = 'shipped'
    else if (stage === 'release') key = released ? 'released' : merged ? 'merged' : 'ready-for-release'
    else if (stage === 'tests') { key = slot?.state === 'granted' ? 'tests-running' : 'tests-queued'; if (slot?.state === 'queued' && slot.position) inputs = { position: slot.position } }
    else if (stage === 'review') { key = lastVerdict === 'fail' && !openReview ? 'fixing' : 'in-review'; inputs = { round: round ?? 1 } }
    else if (stage === 'build') { key = (round ?? 1) > 1 ? 'fixing' : 'building'; if (key === 'fixing') inputs = { round: round! } }
    else if (stage === 'doing') key = 'doing'
    else { key = last?.state === 'replied' ? 'answered' : 'delivered'; inputs = { age: now - (lastEnd ?? now) } }
  }

  const roles = new Map<string, PersonRole>()
  const put = (pane: string | null | undefined, role: PersonRole) => { if (!pane) return; const prev = roles.get(pane); if (!prev || ROLE_RANK[role] < ROLE_RANK[prev]) roles.set(pane, role) }
  put(b.lead, 'lead'); put(b.owner, 'owner')
  for (const t of tasks) put(t.target, t.kind === 'review' ? 'reviewer' : 'helper')
  for (const l of lanes) { put(l.leadPaneId, 'lead'); put(l.ownerPaneId, 'owner'); put(l.reviewerPaneId, 'reviewer') }

  const over = (n: number, cap: number) => Math.max(0, n - cap)
  return {
    id: b.id, project: b.project, root: b.root,
    provisional: b.provisional, rootMissing: b.rootMissing, candidates: b.candidates.slice(0, STREAM_LIMITS.candidates), candidateCount: b.candidateCount,
    members: b.members.slice(0, STREAM_LIMITS.members),
    people: [...roles].map(([paneId, role]) => ({ paneId, role })).sort((x, y) => ROLE_RANK[x.role] - ROLE_RANK[y.role] || cmp(x.paneId, y.paneId)).slice(0, STREAM_LIMITS.people),
    section, stage, code, round,
    status: statusSentence(key, inputs),
    stall: st, eta,
    titleRef: b.thread ? { kind: 'thread', id: b.thread.id } : { kind: b.root.kind, id: b.root.id },
    references: [...b.references].sort().slice(0, STREAM_LIMITS.references),
    referencedBy: [...b.referencedBy].sort().slice(0, STREAM_LIMITS.references),
    // Human asks first and never clipped (what the founder must act on); other asks fill the rest of the cap.
    openAsks: [...humanAsks.map((a) => a.id), ...b.asks.filter((a) => !isHumanAsk(a)).slice(0, Math.max(0, STREAM_LIMITS.openAsks - humanAsks.length)).map((a) => a.id)],
    slot: slot ? { state: slot.state, position: slot.position, since: slot.since } : null,
    lastActivityAt,
    omitted: { members: over(b.members.length, STREAM_LIMITS.members), people: over(roles.size, STREAM_LIMITS.people), references: over(b.references.size, STREAM_LIMITS.references), referencedBy: over(b.referencedBy.size, STREAM_LIMITS.references), openAsks: Math.max(0, b.asks.length - humanAsks.length - Math.max(0, STREAM_LIMITS.openAsks - humanAsks.length)), candidates: over(b.candidates.length, STREAM_LIMITS.candidates) },
  }
}

// ── replay output ──────────────────────────────────────────────────────────

/** Per task: the stream it is in (root id), the rule and evidence, the provisional flag and the candidates. This is
 *  what `scripts/pulse-streams-replay.mjs` writes for the reviewers to score; it carries ids only. */
/** `candidateList`: 'all' (every candidate listed), 'partial' (clipped at the cap: `candidateCount` is the truth) or
 *  'count-only' (by rule, a sender with more than 3 streams lists none). */
export interface TaskMembership { taskId: string; stream: string | null; root: string | null; rootMissing: boolean; rule: JoinRule | 'unlinked' | 'elsewhere'; evidence: string; provisional: boolean; candidates: string[]; candidateCount: number; candidateList: 'all' | 'partial' | 'count-only'; follows: string | null }
/** The rows, and whether they are the whole board: `complete` is false when anything was clipped, `omittedTasks` says
 *  how many tasks the rows lack and `partialCandidates` how many rows list fewer candidates than they have, so no
 *  scorer can read a clipped result as complete. */
export interface MembershipReport { rows: TaskMembership[]; complete: boolean; omittedTasks: number; partialCandidates: number }
const listOf = (shown: number, count: number): TaskMembership['candidateList'] => (shown >= count ? 'all' : shown === 0 ? 'count-only' : 'partial')
export function taskMembership(board: PulseStreamBoard): MembershipReport {
  const out: TaskMembership[] = []
  for (const s of board.streams) {
    for (const m of s.members) {
      if (m.kind !== 'task') continue
      const isRoot = m.rule === 'root' || m.rule === 'provisional'
      out.push({ taskId: m.id, stream: s.id, root: s.root.kind === 'lane' ? `lane:${s.root.id}` : s.root.id, rootMissing: s.rootMissing, rule: m.rule, evidence: m.evidence, provisional: isRoot && s.provisional, candidates: isRoot ? s.candidates : [], candidateCount: isRoot ? s.candidateCount : 0, candidateList: isRoot ? listOf(s.candidates.length, s.candidateCount) : 'all', follows: m.follows ?? null })
    }
  }
  for (const g of board.unlinked) {
    for (const i of g.items) {
      out.push({ taskId: i.taskId, stream: null, root: null, rootMissing: false, rule: 'unlinked', evidence: i.why, provisional: false, candidates: i.candidates, candidateCount: i.candidateCount, candidateList: listOf(i.candidates.length, i.candidateCount), follows: null })
      for (const f of i.with) out.push({ taskId: f, stream: null, root: null, rootMissing: false, rule: 'unlinked', evidence: `follows ${i.taskId}`, provisional: false, candidates: i.candidates, candidateCount: i.candidateCount, candidateList: listOf(i.candidates.length, i.candidateCount), follows: i.taskId })
    }
  }
  for (const x of board.crossProject) out.push({ taskId: x.taskId, stream: null, root: null, rootMissing: false, rule: 'elsewhere', evidence: `project ${x.project ?? 'unknown'}`, provisional: false, candidates: [], candidateCount: 0, candidateList: 'all', follows: null })
  const rows = out.sort((a, b) => cmp(a.taskId, b.taskId))
  const d = board.denominator
  const omittedTasks = Math.max(0, d.inStreams + d.provisional + d.unlinked + d.crossProject - new Set(rows.map((r) => r.taskId)).size)
  const partialCandidates = rows.filter((r) => r.candidateList === 'partial').length
  return { rows, complete: !board.truncated && omittedTasks === 0 && partialCandidates === 0, omittedTasks, partialCandidates }
}
