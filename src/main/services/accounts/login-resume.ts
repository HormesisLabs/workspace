/**
 * 726 (founder, 30 Nov: "me signing in to a claude account, but already open agents for that account ask me to
 * login"). 685 retried only the queues of panes stopped by a folder's sign-in; a pane stopped mid-task with nothing
 * queued sat at "Login reached its time limit · Please run /login" after the founder signed in again.
 *
 * Measured (tmp/next191/726-login-resume/DELIVERY.md, Claude Code 2.1.332, a throwaway folder, the Keychain never
 * reached): the stopped process needs only a NEW PROMPT. It reads its folder's Keychain item again (cached 30 s,
 * `KEYCHAIN_CACHE_MS`) and answers with the fresh sign-in; no restart, same conversation.
 *
 * Pure: which panes get their resume this Health pass. A pane qualifies when
 *  - its own sign-in stop is unanswered: the newest "Please run /login" error, or its agent's sign-in block, with no
 *    model reply and no human interrupt after it (review r1: a human who interrupted the pane since keeps it stopped;
 *    the host works this out);
 *  - its folder works again, shown by a proof NEWER than that stop (a "Login successful", a reply, an accepted login);
 *  - it is not working, and is awake (an asleep pane is not woken for this; it qualifies once it is awake again);
 *  - the stop is at least `KEYCHAIN_CACHE_MS` old, so the process re-reads the item instead of its cached dead copy
 *    (however old: review r1 removed a 24 h cap; every pane its sign-in stopped carries on);
 *  - no resume for this stop is on its way (`pending`, this run) or was handed to the agent (`records`, saved by the host,
 *    so once per stop across passes and restarts). One that never reached it (rejected, withdrawn, lost when Workspace
 *    quit) leaves the pane eligible again, at most `MAX_RESUME_ATTEMPTS` times for one stop (review r1);
 *  - and the last delivered resume took: a pane that stopped again after one, with no reply between, is left to the notice.
 * The host retries the pane's own queue when messages wait there (685), else types ONE labelled resume.
 */
export const KEYCHAIN_CACHE_MS = 30_000
/** Undelivered resumes for one stop (rejected, withdrawn, lost at a quit) before it is left to the notice. */
export const MAX_RESUME_ATTEMPTS = 3

/** What the host keeps per pane (saved across restarts): the stop it last resumed; when it queued the resume, or, once
 *  `delivered` (handed to the agent), when it was handed over; and how many tries this stop has had. */
export interface ResumeRecord { stopAt: number; at: number; delivered: boolean; attempts: number }

export interface ResumePane {
  paneId: string
  sessionId: string
  profileId: string
  /** The pane's own unanswered sign-in stop (wall-clock ms). */
  stopAt: number
  /** Its newest real model reply, when its transcript was read. */
  replyAt?: number
  /** Messages waiting in its inbox. */
  waiting: number
  working: boolean
  asleep: boolean
}

export type ResumeSkip = 'working' | 'expired' | 'no-newer-proof' | 'pending' | 'done' | 'gave-up' | 'did-not-take' | 'too-soon' | 'asleep'
export interface ResumeStep { paneId: string; sessionId: string; profileId: string; stopAt: number; via: 'waiting' | 'resume' }

export interface ResumeInput {
  now: number
  panes: ResumePane[]
  /** The folder's sign-in is known expired now. */
  expired: (profileId: string) => boolean
  /** The newest proof that the folder's sign-in works, or undefined. */
  okAt: (profileId: string) => number | undefined
  records: ReadonlyMap<string, ResumeRecord>
  /** Panes with a resume queued in this run and not settled yet (parked for a draft, waiting for a slot …). */
  pending?: ReadonlySet<string>
}

export function planLoginResumes(input: ResumeInput): { steps: ResumeStep[]; skipped: Array<{ paneId: string; why: ResumeSkip }> } {
  const steps: ResumeStep[] = []
  const skipped: Array<{ paneId: string; why: ResumeSkip }> = []
  for (const p of input.panes) {
    const why = skipReason(p, input)
    if (why) { skipped.push({ paneId: p.paneId, why }); continue }
    steps.push({ paneId: p.paneId, sessionId: p.sessionId, profileId: p.profileId, stopAt: p.stopAt, via: p.waiting > 0 ? 'waiting' : 'resume' })
  }
  return { steps, skipped }
}

function skipReason(p: ResumePane, input: ResumeInput): ResumeSkip | null {
  if (!Number.isFinite(p.stopAt)) return 'no-newer-proof'
  if (p.working) return 'working'
  if (input.expired(p.profileId)) return 'expired'
  const ok = input.okAt(p.profileId)
  if (ok === undefined || !(ok > p.stopAt)) return 'no-newer-proof'
  if (input.pending?.has(p.paneId)) return 'pending'
  const rec = input.records.get(p.paneId)
  // A resume queued after this stop was for it (the stop's two readings, transcript and agent block, differ by moments).
  if (rec && rec.at >= p.stopAt) {
    if (rec.delivered) return 'done'
    if (rec.attempts >= MAX_RESUME_ATTEMPTS) return 'gave-up'
  } else if (rec?.delivered && !(p.replyAt !== undefined && p.replyAt > rec.at)) {
    // A stop after the last delivered resume, and no reply between: that resume did not take. Never repeated by itself.
    return 'did-not-take'
  }
  if (input.now - p.stopAt < KEYCHAIN_CACHE_MS) return 'too-soon'
  if (p.asleep) return 'asleep'
  return null
}

/** The resume typed into a pane stopped mid-task (one line; it says who sent it and why). */
export function loginResumeText(label: string, stopAt: number): string {
  const d = new Date(stopAt)
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `[Workspace] The Claude sign-in for "${label}" works again (you stopped at "Please run /login" at ${hhmm}); carry on with what you were doing.`
}

/** K1 r2: what a moved agent stopped mid-task is handed through its own hook (login-stop-host `carryMoved`): where it
 *  was moved, why, and to carry on only if there is something to carry on with (founder, judge card 1d3b6585: "if she
 *  has something to do she should continue if not no"). */
export function loginMovedText(label: string, stopAt: number): string {
  const d = new Date(stopAt)
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `[Workspace] You were moved to the Claude account "${label}" after "Please run /login" stopped you at ${hhmm}. It works: carry on with what you were doing (if that was finished, there is nothing to do).`
}

/** K1 r2: the conversation (Claude session id) an open stop was read in, for the stop at `at`. */
export interface StopConversation {
  at: number
  conversation: string
  /** K1 r3 (review r1 item 1): another reading put this stop in another conversation: its conversation is not known. */
  conflict?: true
  /** K1 r3 (review r1 item 3): when a carry-on for this stop was queued. Saved before it is: never a second one, in this
   *  run or after a restart. */
  carriedAt?: number
}

/** The next record when a resume for `stopAt` is queued now: a further try at the same stop counts on, a new stop starts at 1. */
export function queuedRecord(prior: ResumeRecord | undefined, stopAt: number, now: number): ResumeRecord {
  const same = prior && !prior.delivered && prior.at >= stopAt
  return { stopAt, at: now, delivered: false, attempts: same ? prior.attempts + 1 : 1 }
}

/** Records on disk: `{ version: 1, panes: { [paneId]: { stopAt, at, delivered, attempts } } }`. A row without
 *  `delivered` reads as delivered (never a second resume). New ledgers also record unanswered stops before a queue attempt. */
export function parseResumeRecords(text: string, openStops?: Map<string, number>, conversations?: Map<string, StopConversation>): Map<string, ResumeRecord> {
  const out = new Map<string, ResumeRecord>()
  try {
    const saved = JSON.parse(text) as { version?: unknown; panes?: unknown; openStops?: unknown; stopConversations?: unknown }
    if (saved?.version !== 1 || !saved.panes || typeof saved.panes !== 'object') return out
    if (openStops && saved.openStops && typeof saved.openStops === 'object') {
      for (const [id, at] of Object.entries(saved.openStops)) if (typeof at === 'number' && Number.isFinite(at)) openStops.set(id, at)
    }
    // K1 r2: absent in older ledgers: such a stop has no known conversation, so a move falls back to the notice.
    if (conversations && saved.stopConversations && typeof saved.stopConversations === 'object') {
      for (const [id, c] of Object.entries(saved.stopConversations as Record<string, unknown>)) {
        const v = c as Partial<StopConversation> | null
        if (v && typeof v.at === 'number' && Number.isFinite(v.at) && typeof v.conversation === 'string' && v.conversation) {
          conversations.set(id, { at: v.at, conversation: v.conversation, ...(v.conflict === true ? { conflict: true } : {}),
            ...(typeof v.carriedAt === 'number' && Number.isFinite(v.carriedAt) ? { carriedAt: v.carriedAt } : {}) })
        }
      }
    }
    for (const [id, r] of Object.entries(saved.panes as Record<string, unknown>)) {
      const rec = r as Partial<ResumeRecord> | null
      if (rec && typeof rec.stopAt === 'number' && Number.isFinite(rec.stopAt) && typeof rec.at === 'number' && Number.isFinite(rec.at)) {
        // founder.356 saved queued attempts before a move, but had no separate list of outstanding notices.
        if (saved.openStops === undefined && rec.delivered === false) openStops?.set(id, rec.stopAt)
        out.set(id, { stopAt: rec.stopAt, at: rec.at, delivered: rec.delivered !== false, attempts: typeof rec.attempts === 'number' && Number.isFinite(rec.attempts) ? rec.attempts : 1 })
      }
    }
  } catch { /* unreadable: none */ }
  return out
}

export function serializeResumeRecords(records: ReadonlyMap<string, ResumeRecord>, openStops?: ReadonlyMap<string, number>, conversations?: ReadonlyMap<string, StopConversation>): string {
  // K1 r2: only the conversation of a stop still open (the same stop), so the ledger never keeps an answered one's.
  const open = conversations && openStops ? [...conversations].filter(([id, c]) => openStops.get(id) === c.at) : []
  return JSON.stringify({ version: 1, panes: Object.fromEntries(records), ...(openStops ? { openStops: Object.fromEntries(openStops) } : {}), ...(open.length ? { stopConversations: Object.fromEntries(open) } : {}) })
}
