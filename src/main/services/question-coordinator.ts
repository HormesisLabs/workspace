import { routineOwner, helperBrief, isApprovalHelper } from './approval-helper-host'
import { shownRefusal, refusalWasRetired } from './permission-refusals'
import { heavyQuestionKind } from './heavy-question'
import { REFUSAL_RULE, refusalIncident } from '../../shared/permission-refusal'
import { randomUUID } from 'node:crypto'
import { routingLeadMembership } from '../../shared/lead-membership'
import {
  lapsedReason, nextClockDelayMs, OWNER_ANSWER_WINDOW_MS, ownerInboxContent, ownerOfQuestion, ownerRelayLine, handoverDetail, waitingLine,
  QUESTION_UPDATE_AUTHOR, type QuestionOwner, type QuestionPane, type QuestionReceipt, type QuestionRefusal,
} from '../../shared/question-routing'
import type { AgentNotice } from '../../shared/agent-notification-policy'
import { interactions } from './agent-interactions'
import { getLogger } from './logger'
import { acknowledgeOwnContextUpdates, listContextUpdatesByAuthor, memoryRequest } from './memory'
import { ptyManager } from './pty-manager'
import { getNotificationPrefsSync } from './settings'
import { tabStore } from './tab-store'
import { onFounderDiscarded, pushToast, resolveAttentionNotice, type ToastPayload } from './toast'
import { onQuestionSettled } from './question-settle'
import { movePaneWait, notePaneWait } from './pane-waits'
import { awakeNow } from '../../shared/awake-age'
import { asleepMs, onSleepSpansChanged } from './awake-clock'

/**
 * Live side of question routing: a question from a pane that HAS an owner
 * becomes that owner's obligation instead of a founder interrupt.
 *
 * Shape borrowed wholesale from `permission-coordinator.ts`, because that lane
 * already solved this: an episode, a pull-only inbox record for the owner, a
 * `stage` on the notice so the asking pane's card can say who it is waiting on,
 * and a timer. One difference decides everything else: a lead CANNOT answer a
 * native permission (193 supersedes this for Claude prompts: permission-approvals.ts),
 * and CAN answer a question. So the owner gets a way to act
 * (`workspace.questions.answer` / `.toHuman`), and the timer re-prompts the
 * OWNER first. The founder sees it when the owner hands it over, when the owner
 * is gone and no other owner resolves, or (192, reversing the 21 Sep ruling)
 * when the owner has not answered within `OWNER_ANSWER_WINDOW_MS`.
 *
 * DURABLE STATE LIVES IN THE OWNER'S INBOX, not in a second journal. The record
 * is already persisted, already serialized and already author-scoped, and it is
 * the same thing the owner reads — so there is no way for the journal and the
 * owner's view to disagree about whether a question is open. `recoverQuestions`
 * rebuilds this process's timers from it at boot.
 *
 * Every failure path here returns false / rethrows nothing and lets the caller's
 * existing founder-bound behaviour run. Losing an owner is acceptable; losing a
 * question is not.
 */

const log = () => getLogger('question-coordinator')
type Payload = Omit<ToastPayload, 'id' | 'createdAt'>

export interface QuestionEpisode {
  id: string
  /**
   * 397 r3: the asker is its PANE. `sessionId` is the PTY that pane had when this was last looked at; every use goes
   * through `askerSession`, which reads the pane's PTY now (a sleep and wake, a respawn or a restart gives it another).
   */
  asker: { paneId: string; sessionId: string; name: string }
  owner: QuestionOwner
  question: string
  askedAt: number
  /** 397 r3: its place among every ask (see `nextOrder`); a pane is parked on its highest one. */
  order: number
  nudges: number
  /**
   * 279: a worker's `workspace.tasks.escalate`, held by its owner first. It
   * lives until the owner answers or hands it over, the window lapses, or the
   * asking pane is gone — never closed by the asker's next tool boundary or
   * turn end, because the escalate call is itself a tool call and the asker
   * usually carries on or stops right after it.
   */
  escalation?: { incidentId?: string }
  refusal?: QuestionRefusal
}
type CloseMark = 'closed' | 'superseded' | 'answered'
type Closing = { why: string; mark: CloseMark; by?: string; writing: boolean; warned?: boolean }
type Entry = {
  episode: QuestionEpisode; payload: Payload; current: () => boolean; timer?: ReturnType<typeof setTimeout>; watch?: ReturnType<typeof setTimeout>
  /** 431: when the clock was last set and for how long, so a sleep in between is not taken for waiting. */
  armed?: { at: number; forMs: number }
  /** 397 r2: this question is being closed; it is gone only once its record is written (`closeRecorded`). */
  closing?: Closing
  retry?: ReturnType<typeof setTimeout>
  /** r3: an answer is being typed into the asking pane (a second answer must not be typed too). */
  answering?: boolean
}

/** Open questions of this process, by question id. */
const pending = new Map<string, Entry>()
/** Cap: beyond this the founder gets the question directly rather than a queue nobody reads. */
export const OPEN_QUESTION_CAPACITY = 64

const recipient = (paneId: string) => `pane:${paneId}`
const waitingKey = (id: string) => `question:${id}`
const nudgeKey = (id: string, n: number) => `question:${id}:nudge:${n}`

const paneRows = (): QuestionPane[] => tabStore.listActiveAgentPanes().map((p) => ({
  paneId: p.paneId,
  sessionId: p.sessionId,
  name: p.title || p.displayName || p.tabTitle,
  projectId: p.domainId ?? null,
  spawnedByPaneId: p.spawnedByPaneId ?? null,
  fleetId: p.fleetId ?? null,
  fleetRole: p.fleetRole ?? null,
  lead: routingLeadMembership(p) !== null || p.fleetRole === 'chief',
  lastActivityMs: p.lastActivityMs,
}))

/**
 * Upper bound on the ledger read before ownership is decided without it. The
 * same bound `agent-toast-routing` puts on its own history lookup, and for the
 * same reason: a stalled read must never hold a human's ask. A late answer is
 * ignored; the chain below the ledger still decides.
 */
export const LEDGER_LOOKUP_TIMEOUT_MS = 2000

function boundedLedger(): Promise<QuestionReceipt[]> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve([]), LEDGER_LOOKUP_TIMEOUT_MS)
    timer.unref?.()
    try {
      void interactions().list().then(
        (items) => { clearTimeout(timer); resolve(items as unknown as QuestionReceipt[]) },
        () => { clearTimeout(timer); resolve([]) },
      )
    } catch { clearTimeout(timer); resolve([]) }
  })
}

/** Ownership from live panes + the interactions ledger. Null = nobody owns it: the founder's, as today. */
export async function resolveQuestionOwner(askerPaneId: string): Promise<QuestionOwner | null> {
  const owner = ownerOfQuestion(askerPaneId, paneRows(), await boundedLedger())
  // 505: a Fable/Codex owner's routine asks go to its Opus approvals helper. A helper's own asks go to its owner
  // unrouted, never back to a helper (no loop).
  if (!owner || isApprovalHelper(askerPaneId)) return owner
  const routed = routineOwner(owner)
  return routed.paneId === askerPaneId ? owner : routed
}

/**
 * Synchronous eligibility, decidable before any IO: a real question from a real
 * pane, not a human-bound request.
 *
 * A DIRECT-USER pane is excluded for the same reason a lead pane has no owner —
 * the human declared that pane theirs, and the whole notification stack already
 * treats it that way. It is also what keeps a stalled ledger read off the path
 * of an ask the human has claimed.
 *
 * An UNREADABLE prefs file is not eligible either. The card's promise about a
 * pane the human talks to directly is absolute ("never taken off your desk"),
 * so a read that throws must not route the question away from him on the
 * assumption that it was not one: the safe answer degrades to 179's — every
 * question is the founder's — rather than to a quieter card he never asked for.
 */
export function questionEligible(notice: AgentNotice): boolean {
  if (notice.kind !== 'question' || notice.humanRequest) return false
  return ownedPaneEligible(notice)
}

/**
 * 279: a worker's explicit escalation may go to its owner first. Same pane
 * rules as a question (a direct-user pane, or unreadable prefs, keeps it with
 * the human); the caller decides lead / founder-topic / no-owner.
 */
export function escalationEligible(notice: AgentNotice): boolean {
  if (notice.kind !== 'question' || notice.humanRequest?.basis !== 'explicit-escalation') return false
  return ownedPaneEligible(notice)
}

function ownedPaneEligible(notice: AgentNotice): boolean {
  if (!notice.paneId || !notice.sessionId) return false
  try { if (getNotificationPrefsSync().agentRelationships?.[`pane:${notice.paneId}`] === 'user') return false }
  catch (err) { log().warn('question: prefs unreadable; leaving the question with the human', err); return false }
  return true
}

/**
 * 397 r3 (review, probe P13): IDENTITY. A question belongs to its asking PANE. The PTY is only how the pane is reached
 * right now: a sleep and wake, a respawn, an account switch or an app restart gives the pane another one, and none of
 * those is an answer. So nothing here compares PTY ids (or spawn times) to decide whether the asker "is still there".
 */
function askerLeaf(episode: QuestionEpisode) {
  return tabStore.findPaneById(episode.asker.paneId)?.leaf
}
/** The PTY the asking pane has NOW. A change is recorded on the episode and its wait badge follows it. */
function askerSession(episode: QuestionEpisode): string {
  let now: string | null | undefined
  try { now = askerLeaf(episode)?.sessionId } catch { /* the last one known */ }
  if (now && now !== episode.asker.sessionId) {
    log().info(`question ${episode.id}: ${episode.asker.name}'s pane has a new PTY; the question stays with the pane`)
    episode.asker.sessionId = now
    try { notePaneWait(now, { kind: 'question', on: episode.owner.name, onPaneId: episode.owner.paneId, who: 'owner', since: episode.askedAt }) } catch { /* the badge only */ }
  }
  return episode.asker.sessionId
}
/** The asking pane is open (not closed, not archived). A pane list that cannot be read throws: the caller keeps the question. */
function askerStillThere(episode: QuestionEpisode): boolean {
  const leaf = askerLeaf(episode)
  return !!leaf && !leaf.archived
}

/**
 * The asking pane is still parked on this question (it has not moved on or
 * died). An escalation is not a parked turn: it stays open while the pane does.
 */
/** 389 r2: the asking pane is closed, or archived (asleep). A pane that is open and simply carried on has moved on. */
function askerGone(episode: QuestionEpisode): boolean {
  try { return !askerStillThere(episode) } catch { return false }
}
/** 389: an ask that just reached the founder from a gone agent is handed to its lead now, not at the next minute. */
let goneAskerPass: (() => void) | null = null
export function setGoneAskerPass(fn: (() => void) | null): void { goneAskerPass = fn }
function archivedAsksSoon(): void { try { goneAskerPass?.() } catch { /* the minute pass moves it */ } }

function askerStillWaiting(episode: QuestionEpisode): boolean {
  if (!askerStillThere(episode)) return false
  if (episode.escalation) return true
  const state = ptyManager.getAgentStates()[askerSession(episode)]
  return state === 'awaiting' || state === 'idle' || state === 'blocked'
}

const publish = async (params: { paneId: string; requestKey: string; content: string }) => {
  const result = await memoryRequest({
    action: 'publishUpdate',
    params: { recipientId: recipient(params.paneId), requestKey: params.requestKey, version: '1', author: QUESTION_UPDATE_AUTHOR, content: params.content },
  })
  // 434f: a question's closing record is written: every record of it is settled, so none stays in its owner's backlog.
  if (CLOSING_KEY.test(params.requestKey)) await settleRouterRecords()
  return result
}

/**
 * 434f (the agent, 15 Oct): the router's records are its own ledger (recovery rebuilds open questions from their request
 * keys) AND updates addressed to the owner's pane, and nothing ever acknowledged them: on 15 Oct 957 of them (480k
 * characters) stood `available` in 11 panes' inboxes (518 in one lead's), every one of a question already closed, so an
 * owner's readUpdates or listUpdates was mostly the router's history. Nothing reads their status (recovery reads every
 * record by author, whatever its status), so a record that nobody owes anything is marked acknowledged; never deleted.
 * Settled: every record of a question that has a closing record (answered, handed to the human, superseded or closed;
 * the same closes recovery honours: once handed to the human the owner no longer holds it), and the router's own
 * bookkeeping under its boot recipient (recovery stamps, clean-up marks). A record of an OPEN question never is.
 */
const CLOSING_KEY = /^question:[^:]+:(?:answered|handed-to-human|superseded|closed)$/
export function settledRouterRecordIds(records: ReadonlyArray<{ id: string; recipientId: string; requestKey: string }>): string[] {
  const closed = new Set(records.filter((r) => CLOSING_KEY.test(r.requestKey)).map((r) => r.requestKey.split(':')[1]))
  return records.filter((r) => {
    const q = /^question:([^:]+)(?::|$)/.exec(r.requestKey)?.[1]
    return q !== undefined ? closed.has(q) : r.recipientId === BOOT_RECIPIENT
  }).map((r) => r.id)
}
/** Never throws: a record left unsettled now is settled at the next close or the next start. */
async function settleRouterRecords(): Promise<void> {
  try {
    const n = await acknowledgeOwnContextUpdates(QUESTION_UPDATE_AUTHOR, settledRouterRecordIds)
    if (n) log().info(`${n} question-router record${n === 1 ? '' : 's'} of closed questions acknowledged`)
  } catch (err) { log().warn(`question-router records not acknowledged (${err instanceof Error ? err.message : String(err)}); retried at the next close or start`) }
}

/** The push half. Parked (a human is typing there) is fine: the pull record stands either way. */
async function relay(entry: Entry, nudge: number): Promise<void> {
  const { episode } = entry
  const line = ownerRelayLine({ askerName: episode.asker.name, summary: episode.question, paneId: episode.asker.paneId, nudge, escalation: !!episode.escalation })
  try {
    // 318: the owner is its PANE; its PTY id is whatever that pane holds now (a lead's sleep/wake or restart re-mints it).
    const handle = ptyManager.queueInput(ownerSession(episode), helperBrief(ownerSession(episode), line), { source: QUESTION_SOURCE })
    const decision = await handle.decided
    if (decision.parked) void handle.delivery.catch(() => {})
    log().info(`question ${episode.id} → ${episode.owner.name}: ${decision.parked ? `parked (${decision.reason ?? 'draft'})` : 'queued'}`)
  } catch (err) {
    // The owner's inbox record is the durable half; a failed relay never loses the question.
    log().warn(`question ${episode.id}: relay to ${episode.owner.name} failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}
export const QUESTION_SOURCE = 'question'

function disarm(entry: Entry): void {
  clearTimeout(entry.timer)
  entry.timer = undefined
  clearTimeout(entry.watch)
  entry.watch = undefined
}

/** 279 r3 (verdict F5): how often a held escalation checks that its owner pane is still open. */
export const ESCALATION_OWNER_WATCH_MS = 60_000
/** 318: "still open" is the owner's PANE, whatever PTY it holds now. Keyed on the PTY id, a lead that slept and woke (or
 *  restarted) read as closed and its escalation was handed back to the human. */
const ownerLive = (episode: QuestionEpisode): boolean => !!tabStore.findPaneById(episode.owner.paneId)
/**
 * 387 r2: an answer is the recorded owner's, and reaches the asker as that pane's: its identity from the pane list by
 * the owner's current session (never from the `by` name or the answer text), with the relation Workspace recorded
 * when it routed the question. The founder's own answer does not come through here (toast.ts), so it is never given
 * an agent's identity, and no agent's answer is given the founder's.
 */
const answerFrom = (episode: QuestionEpisode): { sessionId: string; kind: string; what: string; relation: string } => ({
  sessionId: ownerSession(episode), kind: 'reply', what: 'an answer to your question', relation: 'the agent Workspace routed your question to',
})
const ownerSession = (episode: QuestionEpisode): string => tabStore.findPaneById(episode.owner.paneId)?.leaf.sessionId ?? episode.owner.sessionId

/** An owner closed or archived after taking an escalation does not sit on it until the 15-min nudge. */
function watchOwner(entry: Entry): void {
  entry.watch = setTimeout(() => {
    entry.watch = undefined
    if (pending.get(entry.episode.id) !== entry) return
    if (ownerLive(entry.episode)) { watchOwner(entry); return }
    disarm(entry)
    void onNudge(entry)
  }, ESCALATION_OWNER_WATCH_MS)
  entry.watch.unref?.()
}

/**
 * The clock: re-prompt the owner, and at the end of its window hand the
 * question to the founder (192). If the owner pane is gone, ownership is
 * re-resolved, and a question with NO owner is the founder's by the rule that
 * was always true.
 */
function arm(entry: Entry, remaining?: number): void {
  disarm(entry)
  const now = Date.now()
  // 431: the owner's window and its nudges are WORKING time. The Mac's sleep since the question was asked is not counted.
  const delay = Math.max(0, remaining ?? nextClockDelayMs(entry.episode.nudges, entry.episode.askedAt, awakeNow(asleepMs, entry.episode.askedAt, now)))
  entry.armed = { at: now, forMs: delay }
  entry.timer = setTimeout(() => { onClock(entry) }, delay)
  entry.timer.unref?.()
  if (entry.episode.escalation) watchOwner(entry)
}

/** 431: how much of the armed delay is still to wait, counting only time awake. */
function leftAwake(entry: Entry): number {
  const a = entry.armed
  if (!a) return 0
  return a.forMs - (awakeNow(asleepMs, a.at, Date.now()) - a.at)
}

/**
 * 431: the clock's timer fired. If the Mac slept since it was armed, the delay has not been waited awake (whether a
 * timer counts a sleep or stands still through it is the runtime's business, not this rule's): wait the rest.
 */
function onClock(entry: Entry): void {
  const left = leftAwake(entry)
  if (left > 0 && pending.get(entry.episode.id) === entry && !entry.closing) { arm(entry, left); return }
  void onNudge(entry)
}

/** 431: a sleep began or ended (428's record says so): every running clock is set again for what is left of it awake. */
onSleepSpansChanged(() => {
  for (const entry of pending.values()) {
    if (entry.timer && !entry.closing) arm(entry, Math.max(0, leftAwake(entry)))
  }
})

/** A clock cannot transfer a refusal whose action has no human-only authority. */
function refusalNeedsOwner(entry: Entry): boolean {
  return !!entry.episode.refusal && !entry.episode.refusal.founderOnly
}

async function onNudge(entry: Entry): Promise<void> {
  if (pending.get(entry.episode.id) !== entry || entry.closing) return
  let waiting = true // Unreadable evidence keeps the question open rather than dropping it.
  // 397: an asker that is open and working on a turn Workspace started still waits on this question; only the human
  // speaking in its pane (settleQuestionsFor), or the pane respawning, means it moved on.
  try { waiting = entry.current() && (askerStillWaiting(entry.episode) || (askerStillThere(entry.episode) && !humanSpokeSince(entry.episode))) } catch { /* keep */ }
  // 460: a refusal is an exact incident, never merely a pane that still exists.
  if (entry.episode.refusal) {
    const refusal = entry.episode.refusal
    const session = refusal.sessionId
    const current = shownRefusal(session)
    const superseded = !!current && refusalIncident(current) !== refusal.incident
    const retired = refusalWasRetired(session, refusal.incident.slice('refusal:'.length))
    if (!entry.current() || superseded || retired) {
      await closeRecorded(entry, 'the refused incident is no longer current')
      return
    }
    // A newer delivered brief supersedes this alert, not the underlying action/task.
    // A relay or mere working/idle state is not supersession evidence.
    const newerBrief = (await boundedLedger()).some(r => r.kind === 'delegation' && r.status === 'delivered'
      && r.at > entry.episode.askedAt && r.target.paneId === entry.episode.asker.paneId
      && r.target.sessionId === askerSession(entry.episode))
    if (pending.get(entry.episode.id) !== entry || entry.closing) return
    if (newerBrief) { await closeRecorded(entry, 'newer delivered delegation; refusal alert retired'); return }
    // No runtime record after restart is unknown, not completion or supersession.
    waiting = true
  }
  // An escalation is never dropped: its asking pane gone, it is the founder's, as it would have been before 279.
  if (!waiting && entry.episode.escalation) { await handToHuman(entry.episode.id, `${entry.episode.asker.name}'s pane closed before ${entry.episode.owner.name} answered`, 'workspace'); archivedAsksSoon(); return }
  // 389 r2: a plain question whose asking pane is closed or asleep is unanswered, not moved on: it takes the same path
  // (the founder's card, which the archived-asks pass hands back to this owner to hold with no window, or keeps his).
  if (!waiting && askerGone(entry.episode)) { await handToHuman(entry.episode.id, `${entry.episode.asker.name}'s pane closed before ${entry.episode.owner.name} answered`, 'workspace'); archivedAsksSoon(); return }
  if (!waiting) { await closeRecorded(entry, 'the asking agent moved on'); return }

  if (!ownerLive(entry.episode)) {
    let replacement: QuestionOwner | null = null
    try { replacement = await resolveQuestionOwner(entry.episode.asker.paneId) } catch { /* to the founder */ }
    if (pending.get(entry.episode.id) !== entry) return
    if (!replacement) { await handToHuman(entry.episode.id, `${entry.episode.owner.name} is no longer open and this pane has no other owner`, 'workspace'); return }
    entry.episode.owner = replacement
    // The asking pane's badge names the holder, and its provider mark resolves from `onPaneId`: re-point both (197).
    movePaneWait(askerSession(entry.episode), { on: replacement.name, onPaneId: replacement.paneId, who: 'owner' })
    log().info(`question ${entry.episode.id}: owner re-resolved to ${replacement.name} (${replacement.via})`)
  }

  // The owner's window is over: the founder gets it, saying whose it was.
  if (!refusalNeedsOwner(entry) && awakeNow(asleepMs, entry.episode.askedAt, Date.now()) - entry.episode.askedAt >= OWNER_ANSWER_WINDOW_MS) {
    await handToHuman(entry.episode.id, lapsedReason(entry.episode.owner), 'workspace:owner-window')
    return
  }

  entry.episode.nudges += 1
  try {
    await publish({ paneId: entry.episode.owner.paneId, requestKey: nudgeKey(entry.episode.id, entry.episode.nudges), content: inboxContent(entry.episode) })
  } catch (err) { log().warn(`question ${entry.episode.id}: nudge record failed: ${err instanceof Error ? err.message : String(err)}`) }
  if (pending.get(entry.episode.id) !== entry) return
  await relay(entry, entry.episode.nudges)
  if (pending.get(entry.episode.id) === entry) arm(entry, refusalNeedsOwner(entry) ? 15 * 60_000 : undefined)
}

const inboxContent = (e: QuestionEpisode): string => ownerInboxContent({
  questionId: e.id, askerName: e.asker.name, askerPaneId: e.asker.paneId, askerSessionId: e.asker.sessionId,
  question: e.question, askedAt: e.askedAt, order: e.order, via: e.owner.via, nudges: e.nudges, escalation: !!e.escalation,
  ownerName: e.owner.name, refusal: e.refusal,
})

function settle(entry: Entry, why: string): void {
  disarm(entry)
  clearTimeout(entry.retry)
  entry.retry = undefined
  if (pending.get(entry.episode.id) === entry) pending.delete(entry.episode.id)
  log().info(`question ${entry.episode.id} closed: ${why}`)
}

/**
 * 397: a close that nobody answered (the human spoke in the asking pane, the pane respawned) used to leave NO record, so
 * the owner's inbox kept the question as open for ever. 389 r2's restart recovery then read every such record whose
 * asking pane was closed as unanswered: the first release287 boot handed 181 questions, asked since 22 Sep, to the
 * founder in one minute. Every close now writes its record; the content is the journal (who, what, when, why).
 *
 * r2 (review, probe P4) and r3 (probe P17): WRITE, THEN ACT. A question leaves this process only once the record that
 * says why is in the ledger: `closed`, `superseded` and `answered` all go through `closeRecorded`. A refused write
 * keeps the question (kept for its record only: off its owner's list, no nudges and no window, never handed on), the
 * write is retried every `CLOSE_RETRY_MS` and at the next evidence, and a restart before it lands restores the
 * question rather than losing it. An answer outranks a `closed` or `superseded` still waiting for its record.
 * Records for questions this process does not hold (a hand-over, a displaced in-flight ask, recovery's own closes) go
 * through `recordClose`: written now, or kept and retried.
 */
export const CLOSE_RETRY_MS = 30_000
const closeRecord = (episode: QuestionEpisode, mark: CloseMark, why: string, by?: string): string => JSON.stringify(
  mark === 'superseded' ? { status: 'superseded', questionId: episode.id, at: Date.now() }
    : mark === 'answered' ? { status: 'answered', questionId: episode.id, by, at: Date.now() }
      : { status: 'closed', questionId: episode.id, why, from: episode.asker.name, askerPaneId: episode.asker.paneId, question: episode.question, askedAt: episode.askedAt, at: Date.now() })

function closeRecorded(entry: Entry, why: string, mark: CloseMark = 'closed', by?: string): Promise<boolean> {
  if (pending.get(entry.episode.id) !== entry) return Promise.resolve(false)
  if (!entry.closing || (mark === 'answered' && entry.closing.mark !== 'answered')) entry.closing = { why, mark, by, writing: false }
  return writeClose(entry)
}

async function writeClose(entry: Entry): Promise<boolean> {
  const { episode } = entry
  const closing = entry.closing
  if (!closing || closing.writing || pending.get(episode.id) !== entry) return false
  closing.writing = true
  let refused: unknown
  try {
    await publish({ paneId: episode.owner.paneId, requestKey: `${waitingKey(episode.id)}:${closing.mark}`, content: closeRecord(episode, closing.mark, closing.why, closing.by) })
  } catch (err) { refused = err ?? new Error('refused') }
  closing.writing = false
  if (pending.get(episode.id) !== entry) return !refused
  // An answer arrived while a close was being written: its record is the one that counts.
  if (entry.closing !== closing) return writeClose(entry)
  if (!refused) { settle(entry, closing.why); return true }
  disarm(entry)
  if (!closing.warned) {
    closing.warned = true
    log().warn(`question ${episode.id}: its "${closing.mark}" record could not be written (${refused instanceof Error ? refused.message : String(refused)}); the question is kept and the write retried`)
  }
  if (!entry.retry) {
    entry.retry = setTimeout(() => { entry.retry = undefined; void writeClose(entry) }, CLOSE_RETRY_MS)
    entry.retry.unref?.()
  }
  return false
}

/** A closing record for a question this process does not hold (recovery, a displaced ask): written now, or kept and retried. */
let unwritten: Array<{ paneId: string; requestKey: string; content: string }> = []
let unwrittenTimer: ReturnType<typeof setTimeout> | undefined
async function recordClose(rec: { paneId: string; requestKey: string; content: string }): Promise<void> {
  try { await publish(rec) } catch (err) {
    unwritten.push(rec)
    log().warn(`${rec.requestKey} could not be written (${err instanceof Error ? err.message : String(err)}); kept and retried`)
    retryUnwritten()
  }
}
function retryUnwritten(): void {
  if (unwrittenTimer || !unwritten.length) return
  unwrittenTimer = setTimeout(() => {
    unwrittenTimer = undefined
    void (async () => {
      const batch = unwritten; unwritten = []
      for (const rec of batch) { try { await publish(rec) } catch { unwritten.push(rec) } }
      retryUnwritten()
    })()
  }, CLOSE_RETRY_MS)
  unwrittenTimer.unref?.()
}

/** 397: the human typed in the asking pane (or sent it a message from a Workspace control) after it asked. Unknown reads false. */
function humanSpokeSince(episode: QuestionEpisode): boolean {
  try { const at = ptyManager.humanKeyAt?.(askerSession(episode)); return at !== undefined && at > episode.askedAt } catch { return false }
}

/**
 * The asking pane reached a tool boundary or the end of a turn. That used to close its question ("the asking agent
 * moved on"), whoever started the turn.
 * 397 (PM ruling, 10 Oct): a turn Workspace started (a hook-delivered message, a wake, a relay from another agent) is
 * no answer, and the worker's question was lost while its lead still owed it. The question now closes here only when
 * the HUMAN spoke in the asking pane after it was asked. Otherwise it stays the owner's: the owner answers or closes
 * it, a newer ask from the pane replaces it, or the owner's window hands it to the founder.
 */
export function settleQuestionsFor(sessionId: string): void {
  // r3: the boundary names a PTY; the questions are its PANE's (the PTY that asked may have been replaced since).
  let paneId: string | undefined
  try { paneId = tabStore.findPaneBySessionId(sessionId)?.leaf.id } catch { /* by the PTY last known */ }
  for (const entry of [...pending.values()]) {
    // An escalation is answered by its owner (or the founder), never by the asker's own next boundary (279).
    if (entry.episode.escalation) continue
    if (paneId ? entry.episode.asker.paneId !== paneId : entry.episode.asker.sessionId !== sessionId) continue
    if (humanSpokeSince(entry.episode)) void closeRecorded(entry, 'the human spoke in the asking pane')
  }
}

/**
 * 421: a permission refusal held by an owner is over when the refused call itself later ran in the asking pane (its
 * retry worked). `refusal` is that ask's identity (`turnWait.tail`); any other question of the pane stays.
 */
export function closeRefusalQuestion(sessionId: string, refusal: string): void {
  let paneId: string | undefined
  try { paneId = tabStore.findPaneBySessionId(sessionId)?.leaf.id } catch { /* by the PTY last known */ }
  for (const entry of [...pending.values()]) {
    if (entry.episode.escalation || entry.payload.agentNotice?.turnWait?.tail !== refusal) continue
    if (paneId ? entry.episode.asker.paneId !== paneId : entry.episode.asker.sessionId !== sessionId) continue
    void closeRecorded(entry, 'the refused call ran on a later attempt')
  }
}

/** 441 r3: does an owner hold this refusal of the asking pane (`refusal`: its `turnWait.tail`)? */
export function refusalHeldByOwner(sessionId: string, refusal: string): boolean {
  let paneId: string | undefined
  try { paneId = tabStore.findPaneBySessionId(sessionId)?.leaf.id } catch { /* by the PTY last known */ }
  return [...pending.values()].some((entry) => !entry.closing && !entry.episode.escalation && entry.payload.agentNotice?.turnWait?.tail === refusal
    && (paneId ? entry.episode.asker.paneId === paneId : entry.episode.asker.sessionId === sessionId))
}

// Subscribed on import: `toast.resolvePaneQuestion` runs at the asking pane's
// next tool boundary and at the end of its turn, which is exactly when the
// question it was parked on stops being open.
onQuestionSettled(settleQuestionsFor)

/** Open questions this owner may act on, newest first. */
export function questionsForOwner(ownerPaneId: string): Array<QuestionEpisode & { waitingFor: string }> {
  // A handed-over question is not listed (it is no longer the owner's to hold), but stays answerable by its id (341 r2).
  return [...pending.values()]
    .filter((e) => e.episode.owner.paneId === ownerPaneId && !e.closing)
    .map((e) => ({ ...e.episode, waitingFor: waitingLine(e.episode.owner, e.episode.askedAt, Date.now()) }))
    .sort((a, b) => b.askedAt - a.askedAt)
}

/** 428: how many questions an owner agent still holds (not yet the founder's): while one waits the fleet is not idle. */
export function questionsHeldByOwners(): number {
  return [...pending.values()].filter((e) => !e.closing).length
}

export function openQuestion(id: string): QuestionEpisode | undefined {
  return pending.get(id)?.episode ?? handedQuestion(id)?.episode
}

/**
 * 341 r2 (the agent 6 Oct: the agent's escalation, handed to the founder by the owner window at 18:58, was answered later
 * by the PM, and the founder's card still said "Open to answer" 12 h on). A question handed to the founder stays
 * answerable by its owner for a day: the answer is typed into the asking pane as before, and the founder's card closes
 * (whoever answers first wins; the founder's own answer closes it through toast.ts as before).
 */
const handed = new Map<string, { episode: QuestionEpisode; attentionKey?: string; at: number }>()
export const HANDED_ANSWERABLE_MS = 24 * 60 * 60 * 1000

function handedQuestion(id: string): { episode: QuestionEpisode; attentionKey?: string; at: number } | undefined {
  const h = handed.get(id)
  if (h && Date.now() - h.at > HANDED_ANSWERABLE_MS) { handed.delete(id); return undefined }
  return h
}

/** N1 r2 (review 2): the founder discarded the card of a question handed to him: it is over. Its owner can no longer
 *  answer it (a late `workspace.questions.answer` would type into the asking pane for an item he closed). */
export function retireHandedByCard(attentionKey: string): number {
  let n = 0
  for (const [id, h] of handed) {
    if (h.attentionKey !== attentionKey) continue
    handed.delete(id); n++
    log().info(`question ${id} retired: the founder discarded its card; a late answer from ${h.episode.owner.name} is refused`)
  }
  return n
}
try { onFounderDiscarded(retireHandedByCard) } catch { /* a test's toast stand-in */ }

function rememberHanded(episode: QuestionEpisode, attentionKey: string | undefined): void {
  handed.delete(episode.id); handed.set(episode.id, { episode, attentionKey, at: Date.now() })
  if (handed.size > 200) handed.delete(handed.keys().next().value!)
}

/**
 * The owner answers. The answer is typed into the ASKING pane through the same
 * draft-safe gate every other agent-to-agent message uses — the owner is
 * answering the agent, not reporting to the founder, so nothing surfaces to him.
 */
export async function answerQuestion(id: string, answer: string, by: string): Promise<{ ok: boolean; parked?: boolean; reason?: string; error?: string }> {
  const entry = pending.get(id)
  const text = answer.trim()
  if (!entry && handedQuestion(id)) {
    if (!text) return { ok: false, error: 'answer must not be empty' }
    return answerHanded(id, text, by)
  }
  if (!entry) return { ok: false, error: 'unknown or already-closed question' }
  if (!text) return { ok: false, error: 'answer must not be empty' }
  // r3: one answer per question. A second call while the first is being typed, or while its record is still being
  // written, types nothing.
  if (entry.answering || entry.closing?.mark === 'answered') return { ok: false, error: 'already answered: its record is being written' }
  entry.answering = true
  try {
    const handle = ptyManager.queueInput(askerSession(entry.episode), `[answer from ${by}] ${text}`, { source: QUESTION_SOURCE, from: answerFrom(entry.episode) })
    const decision = await handle.decided
    if (decision.parked) void handle.delivery.catch(() => {})
    // r3 (review, probe P17): the answer is typed; the question leaves once its "answered" record is written. Refused,
    // it is kept for that record (never typed again) and the write retried until it lands.
    await closeRecorded(entry, `answered by ${by}`, 'answered', by)
    return { ok: true, parked: decision.parked, reason: decision.reason }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally { entry.answering = false }
}

/** 341 r2: an answer to a question the founder holds: typed into the asker as any answer, then his card closes. */
async function answerHanded(id: string, text: string, by: string): Promise<{ ok: boolean; parked?: boolean; reason?: string; error?: string }> {
  const h = handed.get(id)!
  // r3: taken off the answerable list before the answer is typed, so a second call types nothing; put back if typing fails.
  handed.delete(id)
  try {
    const handle = ptyManager.queueInput(askerSession(h.episode), `[answer from ${by}] ${text}`, { source: QUESTION_SOURCE, from: answerFrom(h.episode) })
    const decision = await handle.decided
    if (decision.parked) void handle.delivery.catch(() => {})
    // Its hand-over record already closes it for a restart; the "answered" record is the journal (written, or retried).
    await recordClose({ paneId: h.episode.owner.paneId, requestKey: `${waitingKey(id)}:answered`, content: closeRecord(h.episode, 'answered', '', by) })
    if (h.attentionKey) resolveAttentionNotice(h.attentionKey)
    log().info(`question ${id} answered by ${by} after it was handed to the founder: his card closed`)
    return { ok: true, parked: decision.parked, reason: decision.reason }
  } catch (err) {
    if (!handed.has(id)) handed.set(id, h)
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * The owner hands the question to the founder. This is the ONLY path from an
 * owned question to the human — there is no timer that does it — so the reason
 * is required and travels on the card.
 */
export async function handToHuman(id: string, reason: string, by: string): Promise<{ ok: boolean; error?: string }> {
  const entry = pending.get(id)
  if (!entry) return { ok: false, error: 'unknown or already-closed question' }
  // r3: an answered question whose record is still being written is answered: it is not handed on.
  if (entry.answering || entry.closing?.mark === 'answered') return { ok: false, error: 'already answered: its record is being written' }
  if (by.startsWith('workspace') && refusalNeedsOwner(entry)) {
    // Keep its queue entry and owner badge, even when re-resolution found no live replacement.
    // The next nudge rechecks exact refusal evidence and retries owner resolution.
    arm(entry, 15 * 60_000)
    return { ok: false, error: 'this refusal stays with its lead until an explicit human-action handoff' }
  }
  const { episode, payload } = entry
  settle(entry, `handed to the human by ${by}`)
  movePaneWait(askerSession(episode), { on: 'you', who: 'founder', why: by === 'workspace:owner-window' ? reason : handoverDetail(episode.owner, reason) })
  // r3: the founder gets his card whatever the ledger says (never dropped); the record is written, or kept and retried.
  // Until it lands a restart restores the question to its owner: held twice at worst, never lost.
  await recordClose({ paneId: episode.owner.paneId, requestKey: `${waitingKey(id)}:handed-to-human`, content: JSON.stringify({ status: 'handed-to-human', questionId: id, by, reason: reason.slice(0, 500), at: Date.now() }) })
  // r4 (review, probe P18): the card is about the PTY the asking pane has NOW, not the one it asked on: that is the
  // terminal the founder answers in, and where toast.ts looks for his typing.
  const notice = { ...payload.agentNotice, sessionId: askerSession(episode) }
  const detail = handoverDetail(episode.owner, reason)
  const attentionKey = pushToast({
    ...payload,
    detail: payload.detail ? `${payload.detail} · ${detail}` : detail,
    quiet: false,
    ttlMs: 0,
    agentNotice: { ...notice, kind: 'question', ...(!by.startsWith('workspace') ? { humanRequest: { basis: 'founder-route', reason: detail } } : {}), questionCoordinator: { ...episode.owner, stage: 'handed-to-human', handedBy: by.startsWith('workspace') ? 'workspace' : 'owner' } } as AgentNotice,
  })
  rememberHanded(episode, attentionKey ?? undefined)
  return { ok: true }
}

/**
 * Route a question to its owner. Returns true when the owner now holds it and
 * the caller must not emit its own founder-bound toast; false when the caller's
 * existing path should run unchanged (no owner, capacity, storage failure).
 */
export async function routeQuestionToOwner(payload: Payload, owner: QuestionOwner, notice: AgentNotice, isCurrent?: () => boolean, opts: { escalation?: boolean; skipHeavy?: boolean } = {}): Promise<boolean> {
  if (!(opts.escalation ? escalationEligible(notice) : questionEligible(notice))) return false
  const askedAt = Date.now()
  const current = () => !isCurrent || isCurrent()
  if (!current()) return false
  if (!opts.escalation && !opts.skipHeavy && !notice.turnWait?.denial && notice.sessionId) {
    const text = payload.detail?.trim() || payload.title || ''
    if (heavyQuestionKind(text)) {
      try {
        const { answerHeavyQuestion } = await import('./heavy-question-host')
        if (await answerHeavyQuestion(text, notice.sessionId, current, () => { void routeQuestionToOwner(payload, owner, notice, isCurrent, { ...opts, skipHeavy: true }) })) return true
      } catch { /* Existing visible owner route on service failure. */ }
    }
  }
  // A pane is parked on its LATEST turn only. A new ask from the same pane
  // supersedes the old one, so the owner is never nudged twice for one wait.
  // Escalations are separate items: only a retry of the SAME incident replaces
  // one, and a later question never closes it (279).
  // r2 (review, probe P6): two asks from one pane can both be between this point and their publication. Each takes a
  // number here; whichever is not the latest of its kind when its publication returns is the displaced one.
  // r3: the pane, not the PTY, is who asks; and the number is the ask's ORDER, written into its record.
  const kind = `${notice.paneId}|${opts.escalation ? `escalation:${notice.incidentId ?? ''}` : 'question'}`
  const turn = nextOrder()
  latestAsk.delete(kind); latestAsk.set(kind, turn)
  if (latestAsk.size > 512) latestAsk.delete(latestAsk.keys().next().value!)
  for (const prior of [...pending.values()]) {
    if (prior.episode.asker.paneId !== notice.paneId || prior.closing) continue
    if (!!prior.episode.escalation !== !!opts.escalation) continue
    if (opts.escalation && prior.episode.escalation?.incidentId !== notice.incidentId) continue
    // Its record first (r2): refused, the displaced question is kept for its record only and the write retried.
    await closeRecorded(prior, 'superseded by a newer ask from the same pane', 'superseded')
  }
  if (!current()) return false
  if (pending.size >= OPEN_QUESTION_CAPACITY) { log().warn('open-question capacity reached; this one goes to the human'); return false }
  const pane = tabStore.findPaneBySessionId(notice.sessionId!)
  const askerName = pane?.leaf.userTitle ?? pane?.leaf.agentIdentity?.name ?? payload.source?.tabName ?? 'an agent'
  const question = ((payload.detail && payload.detail.trim()) || payload.title || '').slice(0, 500)
  const episode: QuestionEpisode = {
    id: randomUUID(),
    asker: { paneId: notice.paneId!, sessionId: notice.sessionId!, name: askerName },
    owner, question, askedAt, order: turn, nudges: 0,
    ...(notice.turnWait?.rule === REFUSAL_RULE && typeof notice.turnWait.tail === 'string' ? { refusal: { incident: notice.turnWait.tail, sessionId: notice.sessionId!, ...(notice.turnWait.founderOnly ? { founderOnly: true as const } : {}) } } : {}),
    ...(opts.escalation ? { escalation: { incidentId: notice.incidentId } } : {}),
  }
  const waiting: AgentNotice = { ...notice, questionCoordinator: { ...owner, stage: 'waiting' } }
  const entry: Entry = { episode, payload: { ...payload, agentNotice: waiting }, current }
  // Publication first: the owner's record is the durable half, and a question
  // the owner cannot see must not be taken off the founder's desk.
  try {
    await publish({ paneId: owner.paneId, requestKey: waitingKey(episode.id), content: inboxContent(episode) })
  } catch (err) {
    log().warn(`question inbox publication failed; it goes to the human: ${err instanceof Error ? err.message : String(err)}`)
    return false
  }
  if (latestAsk.get(kind) !== turn) {
    // A newer ask from this pane started while this one was being published: this one is not held, and says so.
    log().info(`question ${episode.id} superseded by a newer ask from the same pane before it was held`)
    await recordClose({ paneId: owner.paneId, requestKey: `${waitingKey(episode.id)}:superseded`, content: closeRecord(episode, 'superseded', '') })
    return true
  }
  // 441 r4 (review, the agent's race probe): the caller's predicate is read again AFTER the awaited publication, right before
  // the question is installed. Over meanwhile (answered, or a refusal retired as the agent moved on): it is not held, and
  // the waiting record just published is withdrawn, so neither a live nor a durable open ask outlives it.
  if (!current()) {
    log().info(`question ${episode.id} was over before it was held; its waiting record is withdrawn`)
    await recordClose({ paneId: owner.paneId, requestKey: `${waitingKey(episode.id)}:closed`, content: closeRecord(episode, 'closed', 'over before the owner held it') })
    return true
  }
  pending.set(episode.id, entry)
  notePaneWait(askerSession(episode), { kind: notice.turnWait?.kind ?? 'question', on: owner.name, onPaneId: owner.paneId, who: 'owner', since: askedAt, denial: notice.turnWait?.denial })
  await relay(entry, 0)
  if (pending.get(episode.id) !== entry) return true
  // The founder's copy: visible on the board, never a native interrupt, and it
  // says who it is waiting on rather than asking him for anything.
  pushToast({
    ...entry.payload,
    quiet: true,
    nativeFallback: false,
    ttlMs: payload.ttlMs === 0 ? 20_000 : payload.ttlMs,
    detail: [payload.detail, waitingLine(owner, askedAt, Date.now())].filter(Boolean).join(' · '),
  })
  arm(entry)
  return true
}

/** 397 r2: the latest ask each pane started, per kind (a plain question; an escalation by incident), by its order. */
const latestAsk = new Map<string, number>()
/**
 * 397 r3 (review, probes P14 and P15): ORDER. Every ask takes a number that only grows: the clock in microseconds, or
 * one more than the last number given when the clock has not moved (two asks in one millisecond) or went back; recovery
 * raises it above every number in the ledger. It is written into the ask's record, so "which ask of this pane is the
 * latest" never depends on timestamps, on the order records are listed in, or on whether the latest is still open.
 */
let lastOrder = 0
const nextOrder = (): number => (lastOrder = Math.max(lastOrder + 1, Date.now() * 1000))
const recordedOrder = (q: { order?: unknown; askedAt?: unknown }): number => Number(q.order) || (Number(q.askedAt) || 0) * 1000

/**
 * 397b: the first release287 boot (10 Oct 2026, 10:49) handed the founder 181 plain questions asked between 22 Sep and
 * 8 Oct by panes that no longer exist: closes an older build never recorded, read as unanswered by 389 r2's recovery.
 * 397 stops that from happening again; this closes the ones already handed over. Once (a mark in the same ledger), at
 * the first boot of a build that has this step: every plain question asked before that boot whose hand-over record
 * says Workspace's recovery handed it over ("<name>'s pane did not come back after the restart"), and that has no
 * answer and no closing record, gets `question:<id>:closed` and a journal line (id, asker, question, asked at). Nothing
 * is deleted: the question and its hand-over record stay in the lead's inbox.
 * r2 (review): taking it back is BOOKKEEPING only. Removing a closing record this step wrote returns that question to
 * its hand-over state and, with the mark kept, it is not written again; it does NOT reopen the question: recovery
 * reads `handed-to-human` as closed, and nothing here re-raises one.
 */
export const RESURRECTED_BEFORE_MS = Date.parse('2026-10-10T10:49:00+03:00')
export const RESURRECTED_WHY = 'closed: resurrected by the 287 upgrade'
const RESURRECTED_DONE_KEY = 'cleanup:287-resurrected'
const RESURRECTED_REASON = /'s pane did not come back after the restart$/
type InboxRecord = { recipientId: string; requestKey: string; content: string; status: string }
/** r2 (review, B7): a record's ask time when it IS one: a finite positive number, digits, or a date string that parses.
 *  Anything else (missing, null, "", a boolean, 0, a list) is unknown, and an unknown age is never "before the cut-off". */
function knownAskTime(v: unknown): number | undefined {
  const text = typeof v === 'string' ? v.trim() : ''
  const at = typeof v === 'number' ? v : !text ? NaN : /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : Date.parse(text)
  return Number.isFinite(at) && at > 0 ? at : undefined
}

async function closeResurrected(records: InboxRecord[]): Promise<void> {
  if (records.some((r) => r.requestKey === RESURRECTED_DONE_KEY)) return
  const over = new Set(records.map((r) => /^question:([^:]+):(?:answered|closed)$/.exec(r.requestKey)?.[1]).filter(Boolean))
  const asked = new Map<string, InboxRecord>()
  for (const r of records) { const m = /^question:([^:]+)$/.exec(r.requestKey); if (m) asked.set(m[1], r) }
  let closed = 0, failed = 0
  for (const r of records) {
    const id = /^question:([^:]+):handed-to-human$/.exec(r.requestKey)?.[1]
    const base = id ? asked.get(id) : undefined
    if (!id || !base || over.has(id)) continue
    let how: ReturnType<typeof JSON.parse>, q: ReturnType<typeof JSON.parse>
    try { how = JSON.parse(r.content); q = JSON.parse(base.content) } catch { continue }
    if (how?.by !== 'workspace' || typeof how?.reason !== 'string' || !RESURRECTED_REASON.test(how.reason)) continue
    const askedAt = knownAskTime(q?.askedAt)
    if (q?.kind === 'escalation' || askedAt === undefined || askedAt >= RESURRECTED_BEFORE_MS) continue
    const from = String(q.from ?? 'an agent'), question = String(q.question ?? '')
    try {
      await memoryRequest({ action: 'publishUpdate', params: { recipientId: base.recipientId, requestKey: `${waitingKey(id)}:closed`, version: '1', author: QUESTION_UPDATE_AUTHOR, content: JSON.stringify({
        status: 'closed', questionId: id, why: RESURRECTED_WHY, from, askerPaneId: q.askerPaneId, question, askedAt, handedAt: Number(how.at) || undefined, at: Date.now(),
      }) } })
      closed++
      log().info(`question ${id} ${RESURRECTED_WHY} | asker ${from} | asked ${new Date(askedAt).toISOString()} | held for ${base.recipientId} | "${question.replace(/\s+/g, ' ').trim()}"`)
    } catch (err) {
      failed++
      log().warn(`question ${id}: its "${RESURRECTED_WHY}" record could not be written (${err instanceof Error ? err.message : String(err)}); retried at the next start`)
    }
  }
  // The mark is written only when every close was: a failed one leaves the step to run again (closed ones are skipped).
  if (failed) { log().warn(`287 clean-up: ${closed} questions closed, ${failed} could not be recorded; it runs again at the next start`); return }
  try {
    await memoryRequest({ action: 'publishUpdate', params: { recipientId: BOOT_RECIPIENT, requestKey: RESURRECTED_DONE_KEY, version: '1', author: QUESTION_UPDATE_AUTHOR, content: JSON.stringify({ closed, at: Date.now() }) } })
    log().info(`287 clean-up done: ${closed} question${closed === 1 ? '' : 's'} resurrected by the 287 upgrade closed (each has a "closed" record and a line above)`)
  } catch { /* no mark: it runs again, and finds them closed */ }
}

let recovery: Promise<void> | undefined
/** 397: where each recovery leaves its time, and how far back a first run without one reaches. */
const BOOT_RECIPIENT = 'workspace:question-router'
export const LEGACY_RECOVERY_REACH_MS = 24 * 60 * 60 * 1000
/**
 * Rebuild this process's open questions from the owner inbox at boot. A record
 * whose asking pane is no longer parked on it is closed; one that is still open
 * resumes its nudge clock. Nothing is invented and nothing is handed to the
 * human here: an unreadable inbox simply leaves the questions closed, which is
 * the state the workspace was already in before this lane existed.
 */
export function recoverQuestions(): Promise<void> {
  return recovery ??= (async () => {
    let records: Array<{ recipientId: string; requestKey: string; content: string; status: string }> = []
    try { records = await listContextUpdatesByAuthor(QUESTION_UPDATE_AUTHOR) } catch {
      log().warn('question inbox unavailable; nothing restored')
      return
    }
    const closed = new Set(records.filter((r) => /:(answered|handed-to-human|superseded|closed)$/.test(r.requestKey)).map((r) => r.requestKey.split(':')[1]))
    // 397: when this process's PREVIOUS run recovered (its stamp in the same ledger). A plain question with no closing
    // record that was asked before that is a close an older build never recorded, not an unanswered question: it is
    // never raised again. With no stamp yet (the first boot of a build that writes them), a day stands in for it.
    const stamps = records.map((r) => /^boot:(\d+)$/.exec(r.requestKey)?.[1]).filter(Boolean).map(Number)
    const lastBoot = stamps.length ? Math.max(...stamps) : Date.now() - LEGACY_RECOVERY_REACH_MS
    void memoryRequest({ action: 'publishUpdate', params: { recipientId: BOOT_RECIPIENT, requestKey: `boot:${Date.now()}`, version: '1', author: QUESTION_UPDATE_AUTHOR, content: 'question recovery ran' } }).catch(() => {})
    // r2/r3: a pane is parked on its LATEST plain question only, by ORDER, counting every recorded ask of the pane,
    // open or not: an open one below the pane's highest was displaced (its "superseded" record was refused, or the
    // app stopped first) and gets that record now, also when the ask that displaced it has since been answered.
    const latest = new Map<string, number>()
    for (const record of records) {
      if (!/^question:[^:]+$/.test(record.requestKey)) continue
      try {
        const q = JSON.parse(record.content)
        if (q?.closes !== 'recorded') continue
        lastOrder = Math.max(lastOrder, recordedOrder(q))
        if (q.kind !== 'escalation' && typeof q.askerPaneId === 'string') latest.set(q.askerPaneId, Math.max(latest.get(q.askerPaneId) ?? 0, recordedOrder(q)))
      } catch { /* skipped below too */ }
    }
    for (const record of records) {
      const m = /^question:([^:]+)$/.exec(record.requestKey)
      if (!m || closed.has(m[1]) || pending.has(m[1])) continue
      let parsed: ReturnType<typeof JSON.parse>
      try { parsed = JSON.parse(record.content) } catch { continue }
      if (typeof parsed?.askerPaneId !== 'string' || typeof parsed?.askerSessionId !== 'string') continue
      const escalation = parsed.kind === 'escalation'
      // r2 (review, probes P3 and P12): a record this build wrote says every close of its question is recorded, so with
      // no closing record it is still OPEN, whatever its asking pane is doing now and whatever PTY the restart gave that
      // pane. A record an earlier build wrote keeps the old reading (that build closed "the asking agent moved on" with
      // no record, so only an asker still parked on the PTY that asked, or a gone one, says it is unanswered).
      const recorded = parsed.closes === 'recorded'
      if (recorded && !escalation && recordedOrder(parsed) < (latest.get(parsed.askerPaneId) ?? 0)) {
        await recordClose({ paneId: record.recipientId.replace(/^pane:/, ''), requestKey: `${waitingKey(m[1])}:superseded`, content: JSON.stringify({ status: 'superseded', questionId: m[1], at: Date.now() }) })
        continue
      }
      const owner = paneRows().find((p) => recipient(p.paneId) === record.recipientId)
      const episode: QuestionEpisode = {
        id: m[1],
        asker: { paneId: parsed.askerPaneId, sessionId: parsed.askerSessionId, name: String(parsed.from ?? 'an agent') },
        owner: owner ? { paneId: owner.paneId, sessionId: owner.sessionId, name: owner.name, via: 'ledger-delegation' }
          : { paneId: record.recipientId.replace(/^pane:/, ''), sessionId: '', name: typeof parsed.ownerName === 'string' && parsed.ownerName ? parsed.ownerName : 'its lead', via: 'ledger-delegation' },
        question: String(parsed.question ?? ''), askedAt: Number(parsed.askedAt) || Date.now(), order: recordedOrder(parsed), nudges: Number(parsed.nudges) || 0,
        ...(escalation ? { escalation: {} } : {}),
        ...(parsed.refusal && typeof parsed.refusal.incident === 'string' && parsed.refusal.incident.startsWith('refusal:') && typeof parsed.refusal.sessionId === 'string' ? { refusal: { incident: parsed.refusal.incident, sessionId: parsed.refusal.sessionId, ...(parsed.refusal.founderOnly === true ? { founderOnly: true as const } : {}) } } : {}),
      }
      const gone = askerGone(episode)
      let askerWaiting: boolean
      if (recorded) askerWaiting = !gone
      else {
        // An earlier build's record: its asker is "waiting" only on the very PTY that asked (an escalation: while that
        // PTY's pane is open; a plain question: while it is parked there).
        let samePty = false
        try { samePty = tabStore.findPaneBySessionId(parsed.askerSessionId)?.leaf.id === parsed.askerPaneId } catch { /* not waiting */ }
        const state = samePty ? ptyManager.getAgentStates()[parsed.askerSessionId] : undefined
        askerWaiting = !gone && samePty && (escalation || state === 'awaiting' || state === 'idle' || state === 'blocked')
      }
      // 389 r2: with no owner left, an earlier build's plain question is kept only when its asker is closed or asleep.
      if (!owner && !escalation && !recorded && !gone) continue
      // 389 r2: an earlier build's plain question is dropped when its asker is open and has moved on; one whose pane is
      // closed or asleep is still unanswered and goes the escalation's way below (the founder's card, then its lead's hold).
      if (!askerWaiting && !escalation && !gone) continue
      // 397: see `lastBoot`: only for a record an earlier build wrote. Its closing record is written now (r2: or kept
      // and retried), so the ledger says what happened and when.
      if (gone && !escalation && !recorded && episode.askedAt < lastBoot) {
        await recordClose({ paneId: record.recipientId.replace(/^pane:/, ''), requestKey: `${waitingKey(episode.id)}:closed`,
          content: closeRecord(episode, 'closed', 'asked before the previous restart and never recorded as closed: not raised again') })
        continue
      }
      if (askerWaiting) askerSession(episode) // bound to the PTY its pane has now
      const agentNotice: AgentNotice = { kind: 'question', sourceEvent: 'question-recovery', paneId: episode.asker.paneId, sessionId: episode.asker.sessionId,
        ...(episode.refusal ? { turnWait: { kind: 'refusal' as const, rule: REFUSAL_RULE, tail: episode.refusal.incident, summary: episode.question, ask: episode.question, ...(episode.refusal.founderOnly ? { founderOnly: true as const } : {}) } } : {}),
        ...(episode.escalation ? { humanRequest: { basis: 'explicit-escalation' as const, reason: episode.question || 'escalated' } } : {}) }
      const entry: Entry = { episode, payload: { title: `${episode.asker.name} asked a question`, detail: episode.question, severity: 'info', agentNotice } as Payload, current: () => true }
      pending.set(episode.id, entry)
      // 279 r3 (verdict F4): a restart never drops an escalation. Its asker gone → the founder's; its
      // owner gone → re-resolved from the asker's pane, else the founder's (as at the nudge clock).
      // r2: the same for a recorded plain question whose owner did not come back.
      if (((escalation || recorded) && (!askerWaiting || !owner)) || gone) {
        let replacement: QuestionOwner | null = null
        if (askerWaiting) { try { replacement = await resolveQuestionOwner(episode.asker.paneId) } catch { /* to the founder */ } }
        if (pending.get(episode.id) !== entry) continue
        if (!replacement) {
          await handToHuman(episode.id, askerWaiting ? `${episode.owner.name} is no longer open and this pane has no other owner`
            : `${episode.asker.name}'s pane did not come back after the restart`, 'workspace')
          continue
        }
        episode.owner = replacement
      }
      notePaneWait(askerSession(episode), { kind: 'question', on: episode.owner.name, onPaneId: episode.owner.paneId, who: 'owner', since: episode.askedAt })
      arm(entry)
    }
    await closeResurrected(records).catch(() => {})
    // 434f: the one-time clean-up, safe at every start: every record of a question already closed, and the router's own
    // bookkeeping, is acknowledged (never deleted); a record of an open question is left as it is.
    await settleRouterRecords()
  })().catch(() => { log().warn('question recovery failed; open questions were not restored') })
}
