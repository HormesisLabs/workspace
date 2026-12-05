/**
 * Tasks on the Home map (founder.137 `tmp/next137/tasks-in-lead/SPEC.md` §2, reconciled 21 Sep).
 *
 * THE ONE DEFINITION OF A TASK. A task is a `WorkRow` grouped into a HOME ROW by this module, and nothing else in the
 * tree names a task. `workRows()` stays the single source of items; this is a pure grouping step over its output, so
 * Home and the Work rail can never disagree about what exists — they disagree only about cardinality:
 *
 *   - the Tasks section on a card  = `hostedTaskRows(rows, paneId)` — the rows this card is ACCOUNTABLE for;
 *   - the subject row on an agent  = `subjectOf(paneId, …)`        — the one row that agent is DOING.
 *
 * The second is the agent's per-agent SUBJECT row (`tmp/next177/DESIGN-card-sizing.md`, "Row content: what a working
 * agent is actually DOING"). Her resolution ladder is this module's row sources, which is why there is one ledger:
 *   a. open assignment / lane subject → `lane:` (a human-written `LaneRecord.title`), `obligation:`, `node:`
 *   b. the newest delegation received → `delivery:`
 *   c. a non-stale tab title          → NOT a task (`titleSubject`, below): it can never produce a Tasks row
 *   d. nothing                        → no row and no subject. Never a guess.
 *
 * SIZE IS NOT DECIDED HERE. The 14 Sep spec's §6 added a `tasksHeight` to the tile's height; that is a fourth authority
 * on how big a card is, which is exactly what `card-class.ts` exists to remove. A Tasks section is a ROW GROUP in the
 * card's row budget (`home/card-layout.ts`) and is drawn only as far as the budget allows — so a row count can never
 * move a rect. `taskCapacity()` is the only arithmetic here, and it answers "how many rows fit", never "how tall".
 */
import type { AgentInteraction } from '../../shared/agent-interactions'
import type { LaneRecord } from '../../shared/lanes'
import type { GraphRunView } from './graph-model'
import type { HomeAgent } from './home-map-model'
import { runCoordinator } from './home-overview-model'
import { WORK_GROUPS, cleanWorkText, workOwnerName, workTaskTitle, type WorkGroup, type WorkRow } from './home-work-model'

/** A row's state IS its most urgent member's `WorkGroup`: the spec's five values are the five groups renamed, and a
 *  second vocabulary for the same five things is how Home and Work drift apart. The rank is `WORK_GROUPS`' own order. */
export type TaskState = WorkGroup
export const taskStateRank = (state: TaskState) => WORK_GROUPS.indexOf(state)

/** The glyph SHAPE is what separates a task from an agent: every one is a square, where an agent's is a disc
 *  (`StateGlyph`). Shape, never colour alone — §7 (state is never carried by colour). */
export type TaskGlyph = 'needs-you' | 'working' | 'review' | 'waiting' | 'done'
const GLYPH: Record<WorkGroup, TaskGlyph> = {
  'Needs you': 'needs-you', Working: 'working', 'In review': 'review', Waiting: 'waiting', 'Done today': 'done',
}
/** The row's word, for the accessible name and the hover card. Never shown as colour alone. */
export const TASK_STATE_WORD: Record<WorkGroup, string> = {
  'Needs you': 'blocked on you', Working: 'running', 'In review': 'awaiting review', Waiting: 'queued', 'Done today': 'done today',
}

/** Why a row has no host card, so the Unassigned section can say which (spec §2.2). */
export type UnassignedReason = 'no lead' | 'no assignee' | 'owner gone'

export interface HomeTaskRow {
  /** `run:<rootRunId>` · `lane:<id>` · `obligation:<id>` · `delivery:<receiptId>` · `needs-you:<workRowId>`. */
  id: string
  /** Every Work item folded into this row. The two-way Home ↔ Work match (§2.5) is built from these and nothing else. */
  workRowIds: string[]
  title: string
  state: TaskState
  glyph: TaskGlyph
  /** `out`: the host waits on someone. `in`: work came back to the host (or waits on the human). */
  direction: 'in' | 'out'
  /** The card accountable for the row. `undefined` → the row is unassigned, and `reason` says why. */
  hostPaneId?: string
  reason?: UnassignedReason
  /** Distinct assignee panes, first-seen order (spec §2.2 tie-break). */
  assignees: string[]
  projectId?: string | null
  /** The oldest open member's start; for a done row, the newest close. Age is formatted at render time. */
  at?: number
  /** A run row's stages, one pip per node, for the row's meter. */
  pips?: TaskGlyph[]
  /** E1 (357): the row's state in words when its lane's debtor is not working ("waiting: the agent (3) asleep since 28 Nov",
   *  "stopped: <hold reason>", "needs you"), read instead of `TASK_STATE_WORD[state]`. It names who, so no "waiting on". */
  word?: string
  /** The order key: `min(order[id])` over `workRowIds`, from the SAME order map the Work rail sorts by. */
  orderKey: number
}

export interface TaskRowsInput {
  /** Exactly what `workRows()` returned. This module never re-derives an item. */
  rows: readonly WorkRow[]
  runs: readonly GraphRunView[]
  agents: readonly HomeAgent[]
  lanes?: readonly LaneRecord[]
  receipts?: readonly AgentInteraction[]
  /** The Work rail's first-seen order map. Shared so a poll can never reshuffle Home (spec §2.4). */
  order?: Map<string, number>
  now: number
}
export interface TaskRowsResult {
  rows: HomeTaskRow[]
  /** `workRowId → homeRowId`. Selecting a Work item selects its Home row, and back (§2.5). */
  index: Map<string, string>
}

/** Items that are deliberately Work-only, so the coverage test can assert the set rather than trust the code. */
const WORK_ONLY = new Set<WorkRow['source']>(['activity'])

const rootOf = (runId: string, byId: Map<string, GraphRunView>): string => {
  const seen = new Set<string>()
  let id = runId
  for (;;) {
    const parent = byId.get(id)?.parentRunId
    if (!parent || seen.has(parent) || !byId.has(parent)) return id
    seen.add(parent)
    id = parent
  }
}
const parseNodeId = (id: string): { runId: string; nodeId: string } | undefined => {
  if (!id.startsWith('node:')) return undefined
  try {
    const [runId, nodeId] = JSON.parse(id.slice(5)) as [string, string]
    return typeof runId === 'string' && typeof nodeId === 'string' ? { runId, nodeId } : undefined
  } catch { return undefined }
}

/** An open lane is one the fleet is still acting on; a shipped or dropped lane is history, not a task. */
export const laneIsOpen = (lane: LaneRecord) => lane.state !== 'shipped' && lane.state !== 'dropped'

/**
 * A delegation the lane already accounts for. Without this the lead briefing its owner and the lane it opened are two
 * rows for one job — the exact "one piece of work appears three times" the founder rejected (spec §1, pin 4). Two exact
 * rules, no heuristics: the brief names the lane id (`workTaskTitle` already extracts it), or the delegation went to
 * the lane's owner during the lane's life.
 */
export function laneAbsorbs(lane: LaneRecord, receipt: AgentInteraction): boolean {
  if (!laneIsOpen(lane)) return false
  if (workTaskTitle(receipt.text) === lane.id) return true
  return receipt.target.paneId === lane.owner.paneId && receipt.at >= lane.createdAt
}

/** Members fold into a row in a fixed precedence so an item can never join two (the coverage test asserts ≤ 1). */
export function taskRows({ rows, runs, agents, lanes = [], receipts = [], order, now }: TaskRowsInput): TaskRowsResult {
  const byRunId = new Map(runs.map(r => [r.runId, r]))
  const live = new Set(agents.filter(a => a.paneId && !a.pending).map(a => a.paneId!))
  const receiptById = new Map(receipts.map(r => [r.id, r]))
  const openLanes = lanes.filter(laneIsOpen)

  /** Home row under construction. */
  interface Draft { id: string; title: string; hostPaneId?: string; projectId?: string | null; members: WorkRow[]; assigneeOrder: string[] }
  const drafts = new Map<string, Draft>()
  const claimed = new Map<string, string>()   // workRowId → draft id
  const draft = (id: string, seed: () => Omit<Draft, 'members' | 'assigneeOrder'>): Draft => {
    let d = drafts.get(id)
    if (!d) { d = { ...seed(), members: [], assigneeOrder: [] }; drafts.set(id, d) }
    return d
  }
  const join = (d: Draft, row: WorkRow) => {
    if (claimed.has(row.id)) return
    claimed.set(row.id, d.id)
    d.members.push(row)
    if (d.projectId == null && row.projectId != null) d.projectId = row.projectId
  }

  const byId = new Map(rows.map(r => [r.id, r]))

  // ── 1. Lane rows. A lane is the most task-shaped record we hold and the only one with a human-written title, so it
  //       claims its members before a run can. Its host is the lead that opened it.
  for (const lane of openLanes) {
    const row = byId.get(`lane:${lane.id}`)
    if (!row) continue
    const d = draft(`lane:${lane.id}`, () => ({ id: `lane:${lane.id}`, title: cleanWorkText(lane.title, 80) || lane.id, hostPaneId: lane.lead?.paneId, projectId: lane.project }))
    join(d, row)
    for (const r of rows)
      if (r.source === 'delivery' && r.receiptId && receiptById.has(r.receiptId) && laneAbsorbs(lane, receiptById.get(r.receiptId)!)) join(d, r)
  }

  // ── 2. Run rows: one per TOP-LEVEL run with ≥ 1 Work item. Members are every item of the run or any descendant.
  for (const row of rows) {
    const node = parseNodeId(row.id)
    if (!node) continue
    const root = rootOf(node.runId, byRunId)
    const run = byRunId.get(root)
    if (!run) continue
    const d = draft(`run:${root}`, () => {
      const c = runCoordinator(run, runs as GraphRunView[])
      return { id: `run:${root}`, title: cleanWorkText(run.graph, 80) || 'Graph run', hostPaneId: c?.paneId, projectId: run.domainId }
    })
    join(d, row)
  }
  // An obligation or a question belonging to a run in that set joins its run row rather than standing alone.
  for (const row of rows) {
    if (claimed.has(row.id)) continue
    if (!row.runId) continue
    const root = rootOf(row.runId, byRunId)
    const d = drafts.get(`run:${root}`)
    if (d) join(d, row)
  }

  // ── 3. Obligation rows: only when the obligation's run is archived or pruned, so it has no run row to join.
  for (const row of rows) {
    if (claimed.has(row.id) || row.source !== 'obligation') continue
    const d = draft(row.id, () => ({ id: row.id, title: row.task, hostPaneId: row.lead?.paneId, projectId: row.projectId }))
    join(d, row)
    // The wake receipt that delivered this obligation is the same piece of work, not a second one.
    if (row.receipt) { const delivery = byId.get(`delivery:${row.receipt}`); if (delivery) join(d, delivery) }
  }

  // ── 4. Delivery rows: a delegation or review the sender is accountable for.
  for (const row of rows) {
    if (claimed.has(row.id) || row.source !== 'delivery') continue
    const sender = row.sender?.paneId
    const d = draft(row.id, () => ({ id: row.id, title: row.task, hostPaneId: sender, projectId: row.projectId }))
    join(d, row)
  }

  // ── 5. Everything the human must answer — a question, a judge card, a parked message. It joins the row whose
  //       ASSIGNEE is the pane it came from (§2.2 rule 4), so it never creates a second row for work already listed.
  const assigneeOf = (d: Draft) => new Set(d.members.map(m => m.owner?.paneId).filter(Boolean) as string[])
  for (const row of rows) {
    if (claimed.has(row.id)) continue
    if (row.source !== 'prompt' && row.source !== 'inbox') continue
    const from = row.owner?.paneId
    const host = from ? [...drafts.values()].find(d => assigneeOf(d).has(from)) : undefined
    if (host) { join(host, row); continue }
    // Standalone: the pane's most recent open delegator is accountable; with none it is unassigned.
    const senderOf = from ? rows.find(r => r.source === 'delivery' && r.owner?.paneId === from)?.sender?.paneId : undefined
    const d = draft(`needs-you:${row.id}`, () => ({ id: `needs-you:${row.id}`, title: row.task, hostPaneId: senderOf, projectId: row.projectId }))
    join(d, row)
  }

  // ── Finish: state, direction, assignees, age, order, and the host's validity.
  const out: HomeTaskRow[] = []
  const index = new Map<string, string>()
  const keyOf = (id: string) => { if (order && !order.has(id)) order.set(id, order.size); return order?.get(id) ?? 0 }

  for (const d of drafts.values()) {
    if (!d.members.length) continue
    const open = d.members.filter(m => m.group !== 'Done today')
    const worst: TaskState = d.members.reduce<TaskState>((w, m) => (taskStateRank(m.group) < taskStateRank(w) ? m.group : w), 'Done today')
    // E1 r2/r3 (Codex r1 item 1, r2): an open lane's task takes the lane's own state, with or without debtor words. A
    // hand-off to its owner that the lane absorbed (a delivery row, Working while that owner is busy) never says
    // "running" over the party the lane waits on (a sleeping reviewer, the gate, the integrator); only a genuine human ask
    // among its members outranks the lane. A closed lane keeps the worst-first fold (its hand-offs may outlive it).
    const laneMember = d.id.startsWith('lane:') ? d.members.find(m => m.source === 'lane') : undefined
    const state: TaskState = laneMember && laneMember.group !== 'Done today' && worst !== 'Needs you' ? laneMember.group : worst
    const source = open.length ? open : d.members
    const assignees: string[] = []
    for (const m of source) { const p = m.owner?.paneId; if (p && p !== d.hostPaneId && !assignees.includes(p)) assignees.push(p) }
    // The host must be a card on the map, and the row must have somewhere to point.
    const reason: UnassignedReason | undefined =
      !d.hostPaneId ? 'no lead' : !live.has(d.hostPaneId) ? 'no lead'
      : !assignees.length ? 'no assignee' : !assignees.some(p => live.has(p)) ? 'owner gone' : undefined
    const at = state === 'Done today'
      ? d.members.reduce<number | undefined>((t, m) => (m.at != null && (t == null || m.at > t) ? m.at : t), undefined)
      : source.reduce<number | undefined>((t, m) => (m.at != null && (t == null || m.at < t) ? m.at : t), undefined)
    const workRowIds = d.members.map(m => m.id)
    for (const id of workRowIds) index.set(id, d.id)
    // E1: a lane row says what its debtor does when the lane is what decides the row's state (a Needs-you ask from its
    // owner outranks it, and says so itself). A live debtor between turns keeps the group's square, never "working".
    const debtor = laneMember && laneMember.group === state ? laneMember.debtor : undefined
    out.push({
      id: d.id, workRowIds, title: d.title || d.members[0].task, state, glyph: debtor?.kind === 'needs-you' ? GLYPH['Needs you'] : debtor && state === 'Working' ? 'waiting' : GLYPH[state],
      ...(debtor ? { word: debtor.text } : {}),
      direction: state === 'Needs you' || state === 'Done today' ? 'in' : 'out',
      hostPaneId: reason ? undefined : d.hostPaneId, reason,
      assignees: assignees.filter(p => live.has(p)), projectId: d.projectId,
      at, pips: d.id.startsWith('run:') ? d.members.map(m => GLYPH[m.group]) : undefined,
      orderKey: Math.min(...workRowIds.map(keyOf)),
    })
  }
  // State rank, then the shared order key. NEVER age — a poll must not reshuffle the map (§2.4).
  out.sort((a, b) => taskStateRank(a.state) - taskStateRank(b.state) || a.orderKey - b.orderKey || a.id.localeCompare(b.id))
  void now
  return { rows: out, index }
}

/** Work items that are deliberately not Home rows. Exported so the coverage test asserts the set instead of the code. */
export const workOnlySources = () => new Set(WORK_ONLY)

/** The rows a card is accountable for, in Home order. */
export const hostedTaskRows = (rows: readonly HomeTaskRow[], paneId: string | undefined): HomeTaskRow[] =>
  paneId ? rows.filter(r => r.hostPaneId === paneId) : []

/** The rows with no host, per project — the only task-derived node the map keeps (spec §3.3, slice C). */
export const unassignedTaskRows = (rows: readonly HomeTaskRow[], projectId: string | null | undefined): HomeTaskRow[] =>
  rows.filter(r => !r.hostPaneId && (r.projectId ?? null) === (projectId ?? null))

export interface TaskSummary {
  count: number
  /** 213 B: rows closed today (`Done today`) — still listed until midnight, never counted as open work. */
  done: number
  /** Rows blocked on the human. The collapsed header leads with this. */
  needsYou: number
  /** Distinct assignee panes of open OUTGOING rows — "Waiting on N", the same count the lead's state line uses. */
  waitingOn: number
  /** The most urgent state present, for the header glyph. */
  state?: TaskState
}
/** The collapsed form: what the header says when the budget has no room for rows (§3.1). */
export function taskSummary(rows: readonly HomeTaskRow[]): TaskSummary {
  const waiting = new Set<string>()
  for (const r of rows) if (r.direction === 'out' && r.state !== 'Done today') for (const p of r.assignees) waiting.add(p)
  return {
    count: rows.length,
    done: rows.filter(r => r.state === 'Done today').length,
    needsYou: rows.filter(r => r.state === 'Needs you').length,
    waitingOn: waiting.size,
    state: rows.length ? rows.reduce<TaskState>((worst, r) => (taskStateRank(r.state) < taskStateRank(worst) ? r.state : worst), 'Done today') : undefined,
  }
}

/** Distinct assignee monograms for a row, capped; the remainder is a `+N`. */
export function monograms(paneIds: readonly string[], agents: readonly HomeAgent[], max: number): { initials: string[]; extra: number } {
  const byPane = new Map(agents.filter(a => a.paneId).map(a => [a.paneId!, a]))
  const initials = paneIds.map(p => {
    const name = workOwnerName(byPane.get(p))
    // 191: words are letters/numbers only — a title's progress glyph (⠸, ✳) or separator (·, |) is not an initial.
    const parts = name.split(/\s+/).map(w => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean)
    return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?'
  })
  return { initials: initials.slice(0, max), extra: Math.max(0, initials.length - max) }
}

/** `<1m` · `4m` · `3h` · `2d`. Text only, so a minute's tick can never change a rect (§2.4). */
export function taskAge(at: number | undefined, now: number): string {
  if (at == null || !Number.isFinite(at)) return ''
  const m = Math.floor(Math.max(0, now - at) / 60_000)
  if (m < 1) return '<1m'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`
}

// ── The subject row (the agent's per-agent version of the same ledger) ─────────────────────────────────────────────

export type SubjectSource = 'assignment' | 'delegation' | 'title'
export interface Subject {
  /** One line, ellipsised by CSS at the card's width; `full` is the tooltip and the aria-label. */
  text: string
  full: string
  source: SubjectSource
  /** When the subject's evidence was recorded, so the row updates on an assignment change and not on a tool call. */
  at?: number
}

/** Sources that record an ASSIGNMENT — work someone gave this pane and is tracking. */
const ASSIGNMENT_SOURCES = new Set<WorkRow['source']>(['lane', 'obligation', 'graph'])

/**
 * A pane title only a BRIEF would have set. `workOwnerName`'s own exclusions plus the shapes panes acquire on their
 * own — a bare id, a provider's default, an attention prefix.
 */
const titleLooksBriefed = (title: string | undefined | null): boolean => {
  const t = (title ?? '').trim()
  if (t.length < 3 || t.length > 120) return false
  if (/^\s*\[|action required|permission required|needs your|^agent\b|^claude\b|^codex\b|^zsh\b|^bash\b|^untitled/i.test(t)) return false
  return true
}

/**
 * What one agent is working on (`DESIGN-card-sizing.md`, founder 21 Sep). Resolved from the SAME rows as the Tasks
 * section, in the founder's order, taking the first that is fresh — and returning `undefined` rather than a guess.
 *
 * Rule (c) is the one with teeth. Panes are reused and titles rot: the founder's example was a pane titled
 * "142 · Restart-resume" that had been briefed on 173 pcb-routing. So a title counts ONLY for a pane with no recorded
 * assignment of any kind. If the pane has an OPEN one, (a) or (b) already answered; if all of them are CLOSED, the
 * title is at best last round's and this row says nothing instead of saying something stale.
 */
export function subjectOf(paneId: string | undefined, input: {
  rows: readonly HomeTaskRow[]
  /** The Work items themselves — a subject is one agent's own item, not the row its lead hosts. */
  items: readonly WorkRow[]
  agents: readonly HomeAgent[]
}): Subject | undefined {
  if (!paneId) return undefined
  const mine = input.items.filter(i => i.owner?.paneId === paneId)
  const open = mine.filter(i => i.group !== 'Done today')
  const pick = (candidates: WorkRow[]) => candidates.sort((a, b) =>
    WORK_GROUPS.indexOf(a.group) - WORK_GROUPS.indexOf(b.group) || (b.at ?? 0) - (a.at ?? 0))[0]

  // (a) its open assignment / lane subject.
  const assignment = pick(open.filter(i => ASSIGNMENT_SOURCES.has(i.source)))
  if (assignment) return { text: cleanWorkText(assignment.task, 80), full: assignment.task, source: 'assignment', at: assignment.at }
  // (b) the newest delegation it received.
  const delegation = pick(open.filter(i => i.source === 'delivery'))
  if (delegation) return { text: cleanWorkText(delegation.task, 80), full: delegation.task, source: 'delegation', at: delegation.at }
  // (c) a tab title, only where nothing has ever been recorded for this pane.
  if (mine.length) return undefined
  const agent = input.agents.find(a => a.paneId === paneId)
  // 471 A: a named agent's role is not work. Only its colon note may use fallback (c).
  const rawTitle = agent?.title
  const roleAt = rawTitle?.indexOf(' — ') ?? -1
  const noteAt = roleAt > 0 ? rawTitle!.indexOf(':', roleAt + 3) : -1
  const title = roleAt > 0 ? (noteAt > 0 ? rawTitle!.slice(noteAt + 1).trim() : undefined) : rawTitle
  if (!titleLooksBriefed(title)) return undefined
  const text = cleanWorkText(title!, 80)
  return text ? { text, full: title!, source: 'title' } : undefined
}

// ── The row budget's task slot (no heights: see the module note) ──────────────────────────────────────────────────

/** Screen px one task row occupies, and the header above them. Consumed by `card-layout.ts`, which owns the budget. */
export const TASK_ROW_PX = { row: 26, head: 29, more: 24, subject: 15, chip: 14 } as const
/** The most rows a card ever draws, however big it is made: past this it is a list, and the list lives in Work. */
export const MAX_TASK_ROWS = 8

export type TaskMode = 'rows' | 'count' | 'chip' | 'none'
/**
 * How many task rows fit in `availablePx` — the four named forms, largest first (the agent, 21 Sep):
 *
 * `'rows'`  — the header and ≥ 1 row: the section as the mock draws it. Reached when the founder has given the card
 *             the room (the resize factor), never by a task arriving.
 * `'count'` — the header alone: `TASKS 5 · ◆1 · Waiting on 3` and the monograms (§3.1's collapsed form). **This is
 *             the default**: a Near lead has 29.7 px spare against the 29 this needs.
 * `'chip'`  — a count-only chip: the most urgent glyph and a number. What a Mid card has room for.
 * `'none'`  — nothing: the count rides on the existing work badge (§5 rule 5), and nothing is lost.
 *
 * The ladder never skips a step downward and never clips: a form is drawn whole or replaced by the next one down,
 * which is why there is a chip at all — a half-drawn header is worse than a number.
 *
 * This is the whole of the reconciliation with `card-class.ts`. Nothing here returns a height, so a row appearing or
 * leaving cannot change a rect — it changes which rows are drawn inside a box whose size the class already fixed.
 */
export function taskCapacity(availablePx: number, count: number, cap = MAX_TASK_ROWS): { mode: TaskMode; shown: number; hidden: number } {
  if (count <= 0) return { mode: 'none', shown: 0, hidden: 0 }
  if (availablePx < TASK_ROW_PX.chip) return { mode: 'none', shown: 0, hidden: count }
  if (availablePx < TASK_ROW_PX.head) return { mode: 'chip', shown: 0, hidden: count }
  const room = availablePx - TASK_ROW_PX.head
  let shown = Math.min(count, cap, Math.floor(room / TASK_ROW_PX.row))
  // A "+N more" row has to fit too, or the remainder would be silent.
  if (shown > 0 && shown < count && room - shown * TASK_ROW_PX.row < TASK_ROW_PX.more) shown -= 1
  return shown > 0 ? { mode: 'rows', shown, hidden: count - shown } : { mode: 'count', shown: 0, hidden: count }
}

// ── Row ports (slice B's contract with slice A — Kip G., 21 Sep) ──────────────────────────────────────────────────

/** What a card actually drew, which is the only thing a port may be resolved against. */
export interface DrawnTasks {
  mode: TaskMode
  /** The row ids drawn, in drawn order. Empty in `count` and `none` mode. */
  rowIds: readonly string[]
  /** A `+N more` row was drawn under them. */
  more: boolean
}
/** The id of the header's own port. A collapsed section has no row ports, so a circuit starts here (SPEC §3.4). */
export const TASKS_HEAD_ROW = 'tasks:head'
/**
 * The id of the `+N more` row's port: where a circuit to a hidden row starts (SPEC §2.5). Confirmed to Kip G. as the
 * middle rung of the fallback ladder — `'tasks:more'`, not an index and not derived from a task.
 *
 * GUARANTEE for slice B: every port `taskRowPorts` returns is DRAWABLE. Heights come from `TASK_ROW_PX` and are never
 * 0 or negative, and a row that is not drawn gets no port at all rather than a zero-height one. `portHeightsAreDrawable`
 * is the test that keeps that true.
 */
export const TASKS_MORE_ROW = 'tasks:more'

export interface TaskRowPort {
  rowId: string
  /** The row's vertical CENTRE in world units — not its top: a port sits level with the middle of its row (SPEC §3.4). */
  centre: number
  height: number
}

/**
 * Where each drawn row sits on the card's vertical axis, in WORLD units.
 *
 * The section is the bottom band of the card, so it is measured up from the card's bottom edge: the header first, then
 * the rows, then `+N more`. `screenPerWorld` converts the section's screen-px constants into the card's world units —
 * the card's box is world, the row pitch is screen (a row must stay legible at every stop), and this is the one place
 * the two meet.
 *
 * It returns a port ONLY for something actually drawn. A row in the model but not on screen has no port, deliberately:
 * the caller then walks `rowId → TASKS_MORE_ROW → TASKS_HEAD_ROW → the card anchor`, which is SPEC §2.5's own rule for
 * a selection that lands on a hidden row.
 */
export function taskRowPorts(card: { top: number; height: number }, drawn: DrawnTasks, screenPerWorld = 1): TaskRowPort[] {
  if (drawn.mode === 'none') return []
  const w = (px: number) => px / Math.max(screenPerWorld, 1e-6)
  const bottom = card.top + card.height
  // The chip is the header's smallest form, so it keeps the header's port: a circuit drawn to `tasks:head` survives
  // zooming out to the chip and only disappears with the section itself.
  const rowH = w(TASK_ROW_PX.row), moreH = w(TASK_ROW_PX.more), headH = w(drawn.mode === 'chip' ? TASK_ROW_PX.chip : TASK_ROW_PX.head)
  const used = drawn.rowIds.length * rowH + (drawn.more ? moreH : 0)
  let y = bottom - used
  const ports: TaskRowPort[] = [{ rowId: TASKS_HEAD_ROW, centre: y - headH / 2, height: headH }]
  for (const rowId of drawn.rowIds) { ports.push({ rowId, centre: y + rowH / 2, height: rowH }); y += rowH }
  if (drawn.more) ports.push({ rowId: TASKS_MORE_ROW, centre: y + moreH / 2, height: moreH })
  return ports
}

/** SPEC §2.5: a selected row that is not drawn hands its circuit to `+N more`, then to the header. Never to nothing. */
export function portFor(ports: readonly TaskRowPort[], rowId: string): TaskRowPort | undefined {
  const at = (id: string) => ports.find(p => p.rowId === id)
  return at(rowId) ?? at(TASKS_MORE_ROW) ?? at(TASKS_HEAD_ROW)
}
