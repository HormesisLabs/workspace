import { waitingOn } from './board'
import { isOpenLane } from './machine'
import type { LaneRecord } from './schema'
import { heldByLead } from './stall'

/**
 * 482: "nothing done is lost, nothing incomplete is forgotten" — the per-project OPEN WORK model. Pure: lanes plus the
 * facts the host reads (queued panes, branches with unreleased commits) in, rows out. Every row says who owes the next
 * move and how long it has waited. Also the lead's nudge rules and the wake digest ("My lanes"), both from these rows.
 */

export type OpenWorkOwes = 'owner' | 'reviewer' | 'integrator' | 'lead' | 'human' | 'gate'

export interface OpenWorkRow {
  kind: 'lane' | 'queued-pane' | 'branch'
  /** Lane id, pane id or branch name. */
  id: string
  title: string
  project: string | null
  /** A lane's state; `queued` for a pane; `unreleased` for a branch. */
  state: string
  owes: OpenWorkOwes
  /** Who that is, by name when known. */
  owesName: string
  since: number
  ageMs: number
  /** One short clause: why it is open ("passed, not shipped", "no brief delivered", "3 unreleased commits"). */
  note: string
  /** 656: held by its lead or the human until this date (ms): no nudge and no "[my lanes]" line until then. */
  heldUntil?: number
}

export interface QueuedPaneFact {
  paneId: string
  name: string
  project: string | null
  /** When it was queued (spawned at a full budget). */
  since: number
  /** Lead that spawned it, when known. */
  leadName?: string | null
}

export interface BranchFact {
  project: string | null
  branch: string
  /** Commits nothing released reaches. */
  unreleased: number
  uncommitted?: number
  /** The lane that owns it, when any (an open lane's branch is covered by its lane row). */
  laneId: string | null
  /** The tip commit's time. */
  at: number
  leadName?: string | null
}

export interface OpenWorkInput {
  lanes: LaneRecord[]
  queuedPanes?: QueuedPaneFact[]
  branches?: BranchFact[]
  project?: string | null
  now: number
}

/** 656: the lane is held (`lanes.hold`) and the date has not come. */
export function isHeld(r: LaneRecord, now: number): boolean {
  return !!r.hold && now < r.hold.until
}

/** 656: "8 Dec" (UTC day), how a hold's date reads in a line. */
export function holdDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

const heldText = (r: LaneRecord) => `held until ${holdDate(r.hold!.until)} (${r.hold!.reason})`

/** A lane's brief reached its owner: a delivered owner brief, or the owner moved it (started, delivered, posted a card). */
export function ownerBriefed(r: LaneRecord): boolean {
  if (r.state !== 'assigned') return true
  if (r.deliveries) return true
  return r.events.some((e) => (e.kind === 'briefed' && /brief → owner .*: delivered/.test(e.detail ?? '')) || e.kind === 'working' || e.kind === 'judge-posted')
}

const who = (r: LaneRecord, owes: OpenWorkOwes): string => {
  switch (owes) {
    case 'owner': return r.owner.name ?? r.owner.paneId
    case 'reviewer': return r.reviewer.name ?? 'a reviewer'
    case 'integrator': return r.integrator?.name ?? r.lead?.name ?? 'the integrator'
    case 'lead': return r.lead?.name ?? 'the lead'
    case 'gate': return 'the gate'
    case 'human': return 'the human'
  }
}

/** Why a lane is still open, in a clause. */
function laneNote(r: LaneRecord): { owes: OpenWorkOwes; note: string } {
  if (r.state === 'dropped') return { owes: 'lead', note: `dropped with unreleased work kept${r.keptWork?.bundle ? ' (bundle)' : ''}: restore it or let it go` }
  if (r.state === 'staged') return { owes: r.integrator ? 'integrator' : 'lead', note: r.artifacts.merged ? `merged ${r.artifacts.merged.commit.slice(0, 9)}, not in a shipped release yet` : 'staged, not shipped' }
  if (r.state === 'assigned' && !ownerBriefed(r)) return { owes: 'lead', note: 'no brief delivered to its owner' }
  const w = waitingOn(r)
  const owes: OpenWorkOwes = w === null ? 'lead' : w
  const note = r.state === 'passed' ? (r.artifacts.readyToMerge ? 'passed, ready to merge in a checkout' : 'passed, not shipped')
    : r.state === 'failed' ? (r.rebase ? 'rebase owed' : `fix round ${r.round} owed`)
    : r.state === 'escalated' ? 'escalated: needs a decision'
    : r.state === 'delivered' || r.state === 'reviewing' ? 'in review'
    : r.state === 'working' ? 'being worked'
    : 'assigned'
  return { owes, note: r.stalled ? `${note}; stalled: ${r.stalled}` : note }
}

/** 656: the clause, with "held until … (reason)" first while a hold stands. */
function laneNoteAt(r: LaneRecord, now: number): { owes: OpenWorkOwes; note: string } {
  const n = laneNote(r)
  return isHeld(r, now) ? { owes: n.owes, note: `${heldText(r)}; ${n.note}` } : n
}

/** A dropped lane is still open work when it kept unreleased work. */
const keptOpen = (r: LaneRecord) => r.state === 'dropped' && !!r.keptWork && (r.keptWork.commits > 0 || r.keptWork.uncommitted > 0)

export function openWork(i: OpenWorkInput): OpenWorkRow[] {
  const inProject = (p: string | null) => i.project === undefined || p === i.project
  const rows: OpenWorkRow[] = []
  const openBranches = new Set<string>()
  for (const r of i.lanes) {
    if (!inProject(r.project)) continue
    if (!isOpenLane(r) && !keptOpen(r)) continue
    if (r.artifacts.branch) openBranches.add(r.artifacts.branch.name)
    if (r.auto && r.id.startsWith('auto/')) openBranches.add(`hw/${r.id.slice('auto/'.length)}`)
    const { owes, note } = laneNoteAt(r, i.now)
    rows.push({ kind: 'lane', id: r.id, title: r.title, project: r.project, state: r.state, owes, owesName: who(r, owes), since: r.stateSince, ageMs: Math.max(0, i.now - r.stateSince), note, ...(isHeld(r, i.now) ? { heldUntil: r.hold!.until } : {}) })
  }
  for (const q of i.queuedPanes ?? []) {
    if (!inProject(q.project)) continue
    rows.push({ kind: 'queued-pane', id: q.paneId, title: q.name, project: q.project, state: 'queued', owes: 'lead', owesName: q.leadName ?? 'the lead', since: q.since, ageMs: Math.max(0, i.now - q.since), note: 'queued at the live-agent budget; its brief goes when it starts' })
  }
  for (const b of i.branches ?? []) {
    if (!inProject(b.project) || openBranches.has(b.branch) || (b.unreleased <= 0 && !(b.uncommitted ?? 0))) continue
    const parts = [b.unreleased > 0 && `${b.unreleased} unreleased commit${b.unreleased === 1 ? '' : 's'}`, b.uncommitted && `${b.uncommitted} uncommitted`].filter(Boolean)
    rows.push({ kind: 'branch', id: b.branch, title: b.laneId ? `branch of ${b.laneId}` : 'branch with no open lane', project: b.project, state: 'unreleased', owes: 'lead', owesName: b.leadName ?? 'the lead', since: b.at, ageMs: Math.max(0, i.now - b.at), note: `${parts.join(', ')}: ship, keep or drop it on purpose` })
  }
  // Who acts first: the human and the lead's own moves, then the oldest.
  const rank: Record<OpenWorkOwes, number> = { human: 0, lead: 1, integrator: 2, reviewer: 3, gate: 4, owner: 5 }
  return rows.sort((a, b) => rank[a.owes] - rank[b.owes] || b.ageMs - a.ageMs)
}

// ── nudges (one per rule per state, to the lead) ─────────────────────────

export const NUDGE_PASSED_MS = 12 * 3_600_000
export const NUDGE_NO_BRIEF_MS = 6 * 3_600_000
export const NUDGE_NO_DELIVERY_MS = 24 * 3_600_000
/** 656: a passed lane with no hold after this long is due: its nudge wakes the lead (once per state). */
export const NUDGE_DUE_PASSED_MS = 48 * 3_600_000

export interface Nudge {
  key: string
  line: string
  /**
   * 656: who hears it and how. `wake`: due now (the lane waits on this lead, it passed > 48 h with no hold, or its hold's
   * date came), sent as a lane message. `inbox`: kept for the lead's next message for something else (a lane event, a
   * SessionStart), never a wake of its own. `human`: the next move is the human's: one Needs-you item, nothing to the lead.
   */
  to: 'wake' | 'inbox' | 'human' | 'integrator'
  /** Further rule keys this nudge stands for (marked sent with it, so a hold's end is ONE nudge). */
  covers?: string[]
}

const hours = (ms: number) => `${Math.round(ms / 3_600_000)} h`


/** 694 5a: the lane's integrator is a pane of its own, not its lead: the 48 h nudge is that pane's to hear. */
const separateIntegrator = (r: LaneRecord): boolean => !!r.integrator && r.integrator.paneId !== r.lead?.paneId

/** The nudges due for a lane that it has not had yet (`r.nudged` keys carry the state's start, so once per state). */
export function nudgesDue(r: LaneRecord, now: number): Nudge[] {
  if (!r.lead || !isOpenLane(r)) return []
  // 656: a held lane says nothing until its date.
  if (isHeld(r, now)) return []
  const age = now - r.stateSince
  const sent = new Set(r.nudged ?? [])
  const found: Array<{ key: string; line: string; due: boolean }> = []
  const add = (rule: string, line: string, due: boolean) => { const key = `${rule}@${r.stateSince}`; if (!sent.has(key)) found.push({ key, line, due }) }
  // 656 item 3: a lane only the human can move (passed, no integrator) is not the lead's to hear about. A judge card
  // already open is its Needs-you item: nothing more.
  const human = r.state === 'passed' && waitingOn(r) === 'human'
  if (human && !r.judgeCardId && age > NUDGE_PASSED_MS) add('human', `${r.id} passed ${hours(age)} ago and only the human can merge or stage it (no integrator)`, true)
  // 694 5a r2 (review fix 5): ONE nudge per passed episode, at 48 h, to its integrator (the lead when it is one); the
  // 12 h line of 482/656 is gone (it made two). r3: the nudge folds nothing; the lane stays in Pulse until it is closed.
  if (!human && r.state === 'passed' && age > NUDGE_DUE_PASSED_MS) add('passed-due', `${r.id} passed ${hours(age)} ago and is still not shipped: merge, stage or drop it, or hold it until a date (workspace.lanes.hold)`, true)
  if (r.state === 'assigned' && age > NUDGE_NO_BRIEF_MS && !ownerBriefed(r)) add('no-brief', `${r.id} assigned ${hours(age)} and no brief reached ${r.owner.name ?? 'its owner'}: brief it (a pane queued at the budget starts without one)`, true)
  const working = r.state === 'working' || (r.state === 'assigned' && ownerBriefed(r))
  // 591: a lane its lead reopened as a hold waits on the lead, not the owner: no "ask for a HANDOFF" line about it.
  if (working && !r.deliveries && age > NUDGE_NO_DELIVERY_MS && !heldByLead(r)) add('no-delivery', `${r.id}: ${r.owner.name ?? 'its owner'} has worked ${hours(age)} with no delivery: ask for a HANDOFF or a slice`, false)
  // 656: the hold's date came: ONE nudge that wakes the lead, standing for whatever else is due on the lane.
  if (r.hold) {
    const key = `hold-ended@${r.hold.until}`
    if (!sent.has(key)) {
      const rest = found.filter((f) => !f.key.startsWith('human@'))
      const what = laneNote(r).note
      return [{ key, line: `${r.id}: ${heldText(r).replace('held until', 'the hold until')} ended: ${what}${rest.length ? `; ${rest[0].line.slice(r.id.length).replace(/^[:\s]+/, '')}` : ''}`, to: human ? 'human' : 'wake', covers: found.map((f) => f.key) }]
    }
  }
  // 694 5a r2: a passed lane has only its 48 h nudge now (no 12 h line to cover or to filter).
  return found
    .map((f) => ({ key: f.key, line: f.line, to: f.key.startsWith('human@') ? 'human' as const : f.key.startsWith('passed-due@') && separateIntegrator(r) ? 'integrator' as const : f.due ? 'wake' as const : 'inbox' as const }))
}

// ── the lead's wake digest ("My lanes") ──────────────────────────────────

export const WAKE_DIGEST_MAX_LINES = 15

const ageText = (ms: number) => ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : ms < 48 * 3_600_000 ? `${Math.round(ms / 3_600_000)} h` : `${Math.round(ms / 86_400_000)} d`

/** 656: what the lead hears in "[my lanes]": the text, and a key that changes only when a row comes, goes, or changes state,
 *  owner or clause (ages are left out: a digest that only grew older is the same digest). */
export interface WakeDigest { text: string; key: string }

/** ≤ 15 lines: the project's open-work rows that the lead owes or watches, STATUS.md's age and the docs index.
 *  656: a held row is not listed; one line counts the held ones. */
export function wakeDigest(i: { rows: OpenWorkRow[]; status: { path: string; ageMs: number | null } | null; index: string | null; now: number }): string {
  return wakeDigestKeyed(i).text
}

export function wakeDigestKeyed(i: { rows: OpenWorkRow[]; status: { path: string; ageMs: number | null } | null; index: string | null; now: number }): WakeDigest {
  const held = i.rows.filter((r) => r.heldUntil !== undefined)
  const rows = i.rows.filter((r) => r.heldUntil === undefined)
  const lines: string[] = []
  const head = `[my lanes] ${rows.length} open${rows.length ? `, oldest ${ageText(Math.max(...rows.map((r) => r.ageMs)))}` : ''}${held.length ? ` (+${held.length} held)` : ''}:`
  lines.push(head)
  const footer: string[] = []
  if (held.length) footer.push(`held: ${held.length} lane${held.length === 1 ? '' : 's'}, first ends ${holdDate(Math.min(...held.map((r) => r.heldUntil!)))} (workspace.lanes.status({ openWork: true }))`)
  footer.push(i.status ? (i.status.ageMs === null ? `STATUS.md: missing (${i.status.path})` : `STATUS.md: ${ageText(i.status.ageMs)} old (${i.status.path})`) : 'STATUS.md: no project folder')
  footer.push(i.index ? `docs index: ${i.index}` : 'docs/INDEX.md: missing')
  const room = WAKE_DIGEST_MAX_LINES - lines.length - footer.length - 1
  const shown = rows.slice(0, rows.length > room ? room - 1 : room)
  for (const r of shown) lines.push(`- ${r.id} ${r.state} ${ageText(r.ageMs)} · ${r.owes === 'human' ? 'the human' : `${r.owes} ${r.owesName}`} · ${r.note}`.slice(0, 200))
  if (shown.length < rows.length) lines.push(`- … ${rows.length - shown.length} more: workspace.lanes.status({ openWork: true })`)
  lines.push(...footer)
  const key = JSON.stringify([rows.map((r) => [r.kind, r.id, r.state, r.owes, r.owesName, r.note]), held.map((r) => [r.id, r.heldUntil]), i.status ? i.status.ageMs === null : null, i.index])
  return { text: lines.slice(0, WAKE_DIGEST_MAX_LINES).join('\n'), key }
}
