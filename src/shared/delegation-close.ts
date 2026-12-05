/**
 * 213 B: when a delegation is FINISHED, recorded once on the receipt (`AgentInteraction.closed`).
 *
 * Before this, a delegation or review closed only on a `reply` receipt carrying its `replyTo`, which no lane or verifier
 * ever sends (measured: 0 of 42 PM hand-offs on 25 Sep), so a lead's Tasks grew until the 200-receipt window pushed rows
 * out. A hand-off now closes on exactly three signals, and nothing else:
 *
 *   1. `pane-closed` — the assignee's pane is gone from the tab tree, or archived;
 *   2. `delivered`   — the assignee says so with an explicit marker: a line that STARTS with `DELIVERED` or `DONE`
 *                      (upper case, as the lane rules write it), in a message to the sender, its turn's final message,
 *                      or a toast;
 *   3. `sender`      — the sender (or the human, on its behalf) marks it done.
 *
 * r2 (PM ruling, 25 Sep 21:12, option a): the assignee's OWN `workspace_toast` at `info` severity (the default) closes
 * every open hand-off to it that predates the toast — whatever the toast says. Measured on the 25 Sep fleet, no verifier
 * or lane ever starts a line with the marker: they finish by toasting ("… passes", "F4d DELIVERED (the agent)"), so the
 * marker rule closed 1 of the PM's 42. A `warn`/`error` toast ("blocked", "need you") closes nothing. An early close from
 * a progress toast is the accepted cost; a stale open count is the bigger harm.
 *
 * 414 (founder, 11 Oct: stale rows in Work, "do it properly"). Every delegation / review Workspace sends from this
 * build on belongs to a TASK with an id (`task-id.ts`), and for those receipts:
 *
 *   a. the answer line is ONE rule (`answer-line.ts`), shared with Home: `NOT DELIVERED` and `VERDICT` close too (434e: a
 *      NOT DELIVERED that is work in flight, `notDeliveredInFlight`, closes nothing), the
 *      unhappy ones with `failed`. An `ACK` closes nothing (the work has only started);
 *   b. a line closes ONE task: the one it names, else the one that started the turn now ending, else the pane's only
 *      open task; otherwise nothing (`closesForAssigneeWords`). A task ends as one thing: every open receipt of it;
 *   c. `superseded` — the same sender sent the same pane a later brief with the structured `replaces` parameter naming
 *      that open task (`closesForFollowUps`). A brief's wording never replaces anything.
 *
 * A row closes on affirmative evidence only. A turn that merely ends without a question is not a report of completion
 * ("tests still running", "pausing for tonight"), and a later brief is not a replacement. A stale row that stays open
 * is acceptable; a live row that closes is not.
 *
 * r2 (review, 11 Oct): receipts WITHOUT a task id (sent by an earlier build) keep the three signals above and r2's
 * toast rule exactly as released: none of a, b, c applies to them.
 *
 * A message still needs an explicit line: "done with step 1" or "Delivered the brief?" sent to the sender close nothing.
 */
import { neverReached, type AgentInteraction, type InteractionAgent, type InteractionClose } from './agent-interactions'
import { closesTask, ownAnswers, type HandoffAnswer } from './answer-line'
import { taskIdsIn } from './task-id'

/** A line that starts with the marker, then ends or continues with punctuation / whitespace. Case-SENSITIVE. */
const MARKER = /^(?:[*_`>#\s-]*)(DELIVERED|DONE)(?=$|[\s:.,;!—–*_`-])/

/** The first line carrying an explicit DELIVERED / DONE marker, trimmed and capped — or undefined. */
export function doneMarker(text: string | null | undefined): string | undefined {
  for (const raw of (text ?? '').split('\n')) {
    const line = raw.trim()
    if (MARKER.test(line)) return line.replace(/^[>#\s-]+/, '').replace(/[*_`]/g, '').trim().slice(0, 200)
  }
  return undefined
}

/** A hand-off that is still open: a delegation or review that reached its target (not failed or withdrawn), not replied to, not already closed.
 *  414 r2: a TASK ends as one thing. When any receipt of a task is closed or replied to (a completion line, Mark done
 *  or a reply on its newest brief), every receipt of that task is no longer open, on every surface. */
export function openHandoffs(items: readonly AgentInteraction[]): AgentInteraction[] {
  const replied = new Set(items.filter(r => r.kind === 'reply' && r.replyTo && r.status === 'delivered').map(r => r.replyTo!))
  const ended = new Set(items.filter(r => !!r.taskId && (!!r.closed || replied.has(r.id))).map(r => r.taskId!))
  return items.filter(r => (r.kind === 'delegation' || r.kind === 'review') && !neverReached(r.status) && !r.closed && !replied.has(r.id) && !(r.taskId && ended.has(r.taskId)))
}

/**
 * 414: the open set as every surface counts it (Work rail, top chips, agent cards, the Tasks drawer): one entry per open
 * TASK, its newest open brief; an open hand-off from before 414 (no task id) is its own entry. Ledger only: nothing a
 * window remembers or a last message says changes it.
 */
export function openTasks(items: readonly AgentInteraction[]): AgentInteraction[] {
  const open = openHandoffs(items), newest = new Map<string, string>()
  for (const r of open) if (r.taskId) newest.set(r.taskId, r.id)
  return open.filter(r => !r.taskId || newest.get(r.taskId) === r.id)
}

/** Pane identity: a receipt records both the leaf id and the PTY session; a caller may know either. */
export interface PaneRef { paneId?: string | null; sessionId?: string | null }
export const sameEndpoint = (a: Pick<InteractionAgent, 'paneId' | 'sessionId'>, b: PaneRef): boolean =>
  (!!b.paneId && a.paneId === b.paneId) || (!!b.sessionId && a.sessionId === b.sessionId)

/**
 * r3 (VERDICT-216-tasks-r2): who spoke, as the PANE. A toast or a Stop hook knows only the caller's CURRENT PTY session,
 * and a workspace restart gives every pane a new one — so a hand-off received before the restart (recorded on the old
 * session) could never be matched: 33 of the PM's 42 on 25 Sep. The pane id survives restarts; resolve it from the live
 * tree (`paneOf` = the leaf holding that session) whenever the caller gave only a session.
 */
export function resolveAssignee(from: PaneRef, paneOf: (sessionId: string) => string | null | undefined): PaneRef {
  if (from.paneId || !from.sessionId) return from
  const paneId = paneOf(from.sessionId)
  return paneId ? { paneId, sessionId: from.sessionId } : from
}

export interface CloseDecision { id: string; closed: InteractionClose }

/**
 * 414: which task the assignee's words are about. `mine` is the task receipts (with a `taskId`) that are open,
 * delivered to the assignee before the words, and from the addressed sender when there is one.
 *
 *   1. A completion line that NAMES a task closes that task and no other. The name is the id right after the word
 *      (`DELIVERED T-4F2A9K: …`); a line with no id there may carry one elsewhere. A line that names TWO ids does not
 *      say which it answers and closes nothing (r2). A named id that is not among `mine` (closed already, another
 *      pane's, made up) closes nothing. Once any line of the text names a task, a bare line in it is not used.
 *   2. No id anywhere: the task that STARTED the turn now ending, when exactly one did (`TurnWindow`).
 *   3. No id anywhere: the pane's ONLY open task.
 *
 * r2: a brief handed over AT a Stop reached the agent after that turn's last message was written, so that message is
 * not its answer. Rules 2 and 3 use such a receipt only when the host KNOWS it was handed over before this turn end
 * (`handedBefore`); elapsed time is never evidence. Rule 1 has no such condition: the agent can only name an id it
 * was given.
 */
export interface TurnWindow {
  /** When this pane's previous turn ended, if this host saw it (memory: not after a restart). */
  prevStopAt?: number
  /** Receipts handed over at a Stop that this host recorded BEFORE the words were said. */
  handedBefore?: ReadonlySet<string>
  /** Of those, the ones handed over at the pane's previous turn end: they started the turn now ending. */
  handedThisTurn?: ReadonlySet<string>
}
/** Receipts a line WITHOUT an id may be about (rules 2 and 3). */
const bareCandidates = (mine: readonly AgentInteraction[], turn: TurnWindow | undefined) => mine.filter(r => !r.delivery?.atStop || !!turn?.handedBefore?.has(r.id))
function boundBare(mine: readonly AgentInteraction[], turn: TurnWindow | undefined): string | undefined {
  const candidates = bareCandidates(mine, turn)
  const since = turn?.prevStopAt
  const startedIt = (r: AgentInteraction) => r.delivery?.mode === 'turn-start' && (r.delivery.atStop ? !!turn?.handedThisTurn?.has(r.id) : since !== undefined && r.delivery.at > since)
  const started = [...new Set(candidates.filter(startedIt).map(r => r.taskId!))]
  if (started.length === 1) return started[0]
  if (started.length > 1) return undefined // two briefs began this turn: the line does not say which
  const tasks = [...new Set(candidates.map(r => r.taskId!))]
  // The only open task: counted over ALL of the pane's open tasks, so one still waiting on an unproven handover keeps
  // the line ambiguous instead of handing the close to the other.
  return tasks.length === 1 && new Set(mine.map(r => r.taskId!)).size === 1 ? tasks[0] : undefined
}
/** The id a completion line names: exactly one right after the word (before the first colon), else exactly one in the
 *  whole line. `many` = the line names two or more and so says nothing. */
function namedIn(a: HandoffAnswer): { id?: string; many?: true } {
  const head = taskIdsIn(a.summary.split(':')[0])
  const ids = head.length ? head : taskIdsIn(a.summary)
  return ids.length > 1 ? { many: true } : ids.length === 1 ? { id: ids[0] } : {}
}
const answerable = (r: AgentInteraction, at: number) => r.status === 'delivered' && r.updatedAt <= at

/**
 * The assignee spoke. `to` is set for a message (only the SENDER's hand-offs close: telling a third pane you are done
 * says nothing about this one); absent for a turn's final message. Only hand-offs received before the words were said
 * can be answered by them.
 *
 * 414: receipts with a task id close per TASK (`boundBare`, `namedIn`), every open receipt of it, and read the words
 * the writer wrote as its own (a quoted line is evidence, not an answer). A NOT DELIVERED line or a FAIL verdict for
 * the task is the unhappy end even when a DELIVERED line follows.
 * Receipts from before 414 (no task id) keep the released 213 rule exactly: a DELIVERED / DONE line closes every open
 * hand-off to the assignee, and no other word closes any (r2: the 398 rules are not applied to them).
 */
export function closesForAssigneeWords(items: readonly AgentInteraction[], e: { from: PaneRef; to?: PaneRef; text: string | null | undefined; at: number; via: 'message' | 'turn' | 'toast'; turn?: TurnWindow }): CloseDecision[] {
  const mine = openHandoffs(items).filter(r => sameEndpoint(r.target, e.from) && (!e.to || sameEndpoint(r.source, e.to)) && r.at <= e.at)
  const out: CloseDecision[] = []
  const marker = doneMarker(e.text)
  if (marker) for (const r of mine) if (!r.taskId) out.push({ id: r.id, closed: { at: e.at, by: 'delivered', evidence: `${e.via}: ${marker}` } })
  const tasked = mine.filter(r => !!r.taskId && answerable(r, e.at))
  // 434e: a NOT DELIVERED that is work in flight (a wait, a run still going) is a report, never the end of the task.
  const answers = ownAnswers(e.text).filter(closesTask)
  if (!tasked.length || !answers.length) return out
  const close = (taskId: string | undefined, lines: HandoffAnswer[]) => {
    if (!taskId) return
    const failed = lines.some(a => a.kind === 'not-delivered')
    const line = (lines.find(a => a.kind === 'not-delivered') ?? lines[0]).line
    for (const r of tasked) if (r.taskId === taskId) out.push({ id: r.id, closed: { at: e.at, by: 'delivered', ...(failed ? { failed: true as const } : {}), evidence: `${e.via}: ${line}` } })
  }
  const named = answers.map(a => ({ a, ...namedIn(a) }))
  if (named.some(n => n.id || n.many)) {
    const open = new Set(tasked.map(r => r.taskId!))
    for (const id of new Set(named.map(n => n.id))) if (id && open.has(id)) close(id, named.filter(n => n.id === id).map(n => n.a))
    return out
  }
  close(boundBare(tasked, e.turn), answers)
  return out
}

/**
 * 414: the assignee's turn ended with NO completion line. Nothing closes. When the turn can be bound to one task (rules
 * 2 and 3: there is no line to name an id) and it did not end on a question, that task's open receipts get the note
 * "reported, not marked done" with the turn's last line. A turn that ended on a question removes the note from the
 * pane's tasks: it is waiting on someone, not reporting.
 */
export interface ReportNote { id: string; reported?: { at: number; line: string } }
export function notesForTurnEnd(items: readonly AgentInteraction[], e: { from: PaneRef; text: string | null | undefined; asked: boolean; at: number; turn?: TurnWindow }): ReportNote[] {
  // 434e: an in-flight NOT DELIVERED closes nothing, so its turn is a report like any other.
  if (doneMarker(e.text) || ownAnswers(e.text).some(closesTask)) return []
  const mine = openHandoffs(items).filter(r => !!r.taskId && sameEndpoint(r.target, e.from) && answerable(r, e.at))
  const last = (e.text ?? '').split('\n').map(l => l.trim()).filter(Boolean).pop()
  if (e.asked || !last) return mine.filter(r => r.reported).map(r => ({ id: r.id }))
  const task = boundBare(mine, e.turn)
  const line = last.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 200)
  return mine.filter(r => r.taskId === task).map(r => ({ id: r.id, reported: { at: e.at, line } }))
}

const endpointKey = (a: Pick<InteractionAgent, 'paneId' | 'sessionId'>) => a.paneId ?? a.sessionId ?? ''

/**
 * 414: an EXPLICIT replacement of one task by a later brief. Only the structured `replaces` parameter replaces a task
 * (r4, PM ruling 11 Oct: the wording of a brief NEVER replaces anything, with or without an id in it). A delivered
 * delegation (or review) with a task id and `replaces` supersedes that task when it is an earlier open task of the same
 * kind from the same sender to the same pane, and not the brief's own; otherwise nothing is replaced. Work an agent
 * replaces by words stays open until its completion line, Mark done or its pane closing.
 * Every open receipt of a replaced task closes; its history stays. A brief that failed or is still pending replaces
 * nothing. Receipts WITHOUT a task id (from before 414) take no part, as replacement or as replaced.
 */
export function closesForFollowUps(items: readonly AgentInteraction[], at: number): CloseDecision[] {
  const key = (r: AgentInteraction) => `${r.kind}\u0001${endpointKey(r.source)}\u0001${endpointKey(r.target)}`
  const open = new Set(openHandoffs(items).map(r => r.id))
  const out = new Map<string, CloseDecision>()
  items.forEach((next, index) => {
    if ((next.kind !== 'delegation' && next.kind !== 'review') || next.status !== 'delivered' || !next.taskId) return
    const earlier = items.slice(0, index).filter(r => !!r.taskId && r.taskId !== next.taskId && open.has(r.id) && !out.has(r.id) && key(r) === key(next))
    if (!next.replaces || next.replaces === next.taskId) return
    const replaced = earlier.filter(r => r.taskId === next.replaces)
    for (const r of replaced) out.set(r.id, { id: r.id, closed: { at, by: 'superseded', evidence: `replaced by ${next.taskId}` } })
  })
  return [...out.values()]
}

/**
 * r2: the assignee's own toast (never a hook's — the route decides that). `info` closes every open hand-off TO the
 * assignee received before it; `warn` and `error` close nothing, whatever their words.
 * 414: that reach is for receipts from before 414 only. A receipt with a task id closes when the toast is bound to its
 * task as a completion line is: the title names exactly ONE id (two name none), else the turn's task, else the only
 * open task.
 */
export function closesForAssigneeToast(items: readonly AgentInteraction[], e: { from: PaneRef; severity?: string | null; title: string; at: number; turn?: TurnWindow }): CloseDecision[] {
  if ((e.severity ?? 'info') !== 'info') return []
  const said = e.title.replace(/\s+/g, ' ').trim().slice(0, 160)
  const mine = openHandoffs(items).filter(r => sameEndpoint(r.target, e.from) && r.at <= e.at)
  const tasked = mine.filter(r => !!r.taskId && answerable(r, e.at))
  const ids = taskIdsIn(e.title)
  const task = ids.length > 1 ? undefined : ids.length === 1 ? ids[0] : boundBare(tasked, e.turn)
  return [...mine.filter(r => !r.taskId), ...tasked.filter(r => r.taskId === task)]
    .map(r => ({ id: r.id, closed: { at: e.at, by: 'delivered', evidence: `toast: ${said}` } }))
}

/**
 * The pane sweep. `panes` is every leaf the tab tree holds, with its archive flag. A pane missing from it must be
 * missing on TWO consecutive sweeps (`goneBefore`) before it counts: a pane moving between tabs, or a tree read racing a
 * restore, is absent for an instant and must never close a live lane's work. An archived pane closes at once — the
 * archive is a recorded decision, not a race. An empty tree closes nothing (the store is not loaded yet).
 */
export function closesForPanes(items: readonly AgentInteraction[], panes: ReadonlyMap<string, { archived: boolean }>, goneBefore: ReadonlySet<string>, at: number): { decisions: CloseDecision[]; gone: Set<string> } {
  const gone = new Set<string>()
  if (!panes.size) return { decisions: [], gone }
  const decisions: CloseDecision[] = []
  for (const r of openHandoffs(items)) {
    const paneId = r.target.paneId
    if (!paneId) continue
    const pane = panes.get(paneId)
    if (pane?.archived) { decisions.push({ id: r.id, closed: { at, by: 'pane-closed', evidence: 'assignee pane archived' } }); continue }
    if (pane) continue
    gone.add(paneId)
    if (goneBefore.has(paneId)) decisions.push({ id: r.id, closed: { at, by: 'pane-closed', evidence: 'assignee pane closed' } })
  }
  return { decisions, gone }
}

/** The sender marks it done. Only an open hand-off, and only by its sender — or the human (`by: undefined`). */
export function closeBySender(items: readonly AgentInteraction[], id: string, caller: PaneRef | undefined, at: number): CloseDecision | { error: string } {
  const r = items.find(x => x.id === id)
  if (!r || (r.kind !== 'delegation' && r.kind !== 'review')) return { error: 'not a delegation or review' }
  if (caller && !sameEndpoint(r.source, caller)) return { error: 'only the sender can mark this done' }
  if (!openHandoffs(items).some(x => x.id === id)) return { error: 'already closed' }
  return { id, closed: { at, by: 'sender', evidence: caller ? 'marked done by the sender' : 'marked done by you' } }
}
/** 414 r2: marking a task's brief done ends the TASK. The same check, then the same record on every open receipt of
 *  that task (the marked one first), so no older brief of it stays open in the ledger. */
export function closesBySender(items: readonly AgentInteraction[], id: string, caller: PaneRef | undefined, at: number): CloseDecision[] | { error: string } {
  const d = closeBySender(items, id, caller, at)
  if ('error' in d) return d
  const taskId = items.find(x => x.id === id)?.taskId
  return [d, ...(taskId ? openHandoffs(items).filter(x => x.id !== id && x.taskId === taskId).map(x => ({ id: x.id, closed: d.closed })) : [])]
}
