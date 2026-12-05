import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { DEFAULT_CLAUDE_ACCOUNT_ID, loginExpiryOf, type AccountProfile } from '../../shared/accounts'
import { FEATURES } from '../../shared/feature-flags'
import { needsYouDismissAction } from '../../shared/needs-you-class'
import type { HealthSnapshot } from './workspace-health/invariants'
import { tabStore } from './tab-store'
import { ptyManager } from './pty-manager'
import { pushToast, resolveAttentionNotice } from './toast'
import { registerSenderCheckedToastActionPrefix } from './toast-actions'
import { accountStore } from './accounts/profiles'
import { liveAccountGroups, workingSiblingLive } from './accounts/account-groups-host'
import { sameAccount } from './accounts/account-groups'
import { nextFolderLogin, type LoginEvidence } from './accounts/login-health'
import { MAX_RESUME_ATTEMPTS, loginMovedText, loginResumeText, parseResumeRecords, planLoginResumes, queuedRecord, serializeResumeRecords, type ResumePane, type ResumeRecord, type StopConversation } from './accounts/login-resume'
import { loginNoticeActions, planLoginNotice, type ExpiredFolder, type StoppedPane } from './accounts/login-notice'
import { moveAgentToAccount } from './accounts/switch-host'
import { switchRefusal } from './accounts/switch'
import { setWorkingSiblingFinder } from './accounts/resolve'
import { readAgentLastMessage } from './agent-last-message'
import { getLogger } from './logger'

/**
 * 685 (founder, 23 Nov: "I login into alexmo@mail.test on one agent, yet another still requires me to relogin on the
 * same account!?"): Claude keeps one sign-in per config folder, and the founder's account sat in three. Every Health
 * pass (once a minute, its bounded transcript sweep) this:
 *  1. records each folder's sign-in from what its panes show (`login-health.ts`; saved on the profile, `profile.login`):
 *     a stop = "Please run /login" in a transcript or the agent's own sign-in block; a proof = a real reply or `/login`'s
 *     "Login successful". The folder is expired while its newest stop is newer than its newest proof;
 *  2. when a folder works again, every pane stopped by it carries on (726, `accounts/login-resume.ts`): its waiting
 *     messages (a retry of its own queue), else one labelled resume typed through the draft-safe inbox; once per stop.
 *     726f: only with `FEATURES.loginAutoResume`; while it is off (354), 685's rule: at the recovery edge each pane on
 *     the folder gets its waiting messages retried, nothing is typed, and no resume record is read or written;
 *  3. posts ONE notice per account with agents stopped on its expired folders (`login-notice.ts`): "Move them to <the
 *     same account's working folder>", else "Sign in <folder>" (types /login into one stopped pane there).
 * Never reads a credential: transcripts and Workspace's own records only.
 */
const logger = getLogger('accounts')
export const LOGIN_STOP_MOVE_ACTION = 'login-stop:move:'
export const LOGIN_STOP_SIGNIN_ACTION = 'login-stop:signin:'
export const loginStopKey = (account: string) => `login-stop:${account}`
/** Account key → what its notice on screen says (an update re-sends it in place). */
const shown = new Map<string, { text: string; paneIds: string[]; move: string | null; signIn: { paneId: string; profileId: string } }>()
const busy = new Set<string>()
let registered = false

/** 685 r1 (review item 2): the newest proof seen per folder this run (`profileId:dir`), so the order in which the
 *  bounded sweep reads panes never decides a folder's state. */
const seenOk = new Map<string, number>()
/** 685 r1 (review item 4), used while `FEATURES.loginAutoResume` is off (726f): each profile's expiry as of the last
 *  pass, so a recovery recorded by the store itself (an accepted login event, between passes) still hands the stopped
 *  panes their waiting messages. */
const lastExpired = new Map<string, boolean>()
const folderKey = (profileId: string, dir: string | null) => `${profileId}:${dir ?? '~'}`

/** 726: per pane, the stop it was last resumed for, when, and whether that resume reached the agent. Saved
 *  (`resumeFile`), so a delivered stop is resumed once across passes and restarts, and one that never reached it (lost
 *  at a quit) is tried again (review r1); until the saved records are read back, nothing is resumed. */
const resumeRecords = new Map<string, ResumeRecord>()
/** 726 review r1: panes whose resume is queued in this run and not settled (parked for a draft, waiting for a slot). */
const resumeInFlight = new Set<string>()
/** 726 review r1: each pane as Health last saw it, for the resume's `stillWanted`: its open stop (none once it replied
 *  or the human interrupted it) and whether it was working. */
const lastSeen = new Map<string, { openStop?: number; working: boolean }>()
/** 726 review r2: the newest real reply and human interrupt Health has read for each pane's current session. The bounded
 *  sweep keeps a transcript between scans only while it shows a stop, so a reading with only a reply or an interrupt can
 *  drop out of the next snapshot; what was seen still answers every stop before it (a later stop stands on its own). */
const answers = new Map<string, { sessionId: string; replyAt?: number; interruptAt?: number }>()
/** RC353 item 1 (Codex RC review): panes whose OWN queue was retried for a stop, in which PTY, and how many retries
 *  released something. A retry is never a delivery by itself: a Claude's forceWake can release nothing (no live poll), a
 *  release still needs its receipt, and the inbox can withdraw an item at its handover. The stop stays watched until the
 *  inbox DELIVERS one of the messages this recovery retried (r3: `ids`, the pane's own waiting messages at each retry,
 *  never Workspace's /login or the resume itself), at or after the wall-clock moment the first retry began (`startedAt`;
 *  Health's `at` is taken before its transcript reads, so a receipt settled meanwhile is not this recovery's), or the pane
 *  answers the stop. r2: never a hook that merely fired. A queue that empties with neither gets the one labelled resume.
 *  In memory: a restart is a new PTY, and its queue (if any) is retried afresh. */
const queueRetries = new Map<string, { sessionId: string; stopAt: number; at: number; startedAt: number; ids: Set<string>; released: number; conversationId: string | null }>()
/** RC353 item 2: panes with a recovery typed but not submitted (its Enter withheld, or the PTY went between the paste and
 *  the Enter), with the PTY and conversation it went to. Never pasted into that PTY again (it is in its composer, and
 *  Workspace may still send its Enter). Settled delivered only when that conversation's transcript shows a prompt
 *  submitted at or after the paste (r2: a hook that fired is not one); a reply or interrupt answers the stop anyway. Owed
 *  again in another PTY, and after a restart (the saved record stays `delivered: false`). */
const pastedIn = new Map<string, { sessionId: string; stopAt: number; typedAt: number; conversationId: string | null }>()
/** Open pane sign-in stops, recorded before a move or a recovery attempt and saved with the resume ledger. */
const openStops = new Map<string, number>()
/** 733: panes with the "moved and waiting" notice up, and the stop it is for. */
const movedNotice = new Map<string, number>()
/** K1 r2: the conversation (Claude session id) each open stop was read in, for that stop (`at`). Saved with the ledger.
 *  A moved pane's carry-on goes only to a hook of this conversation. */
const stopConversations = new Map<string, StopConversation>()
/** K1 r2: moved panes with their ONE carry-on queued for a stop: the PTY, the conversation it is bound to, its inbox
 *  item, and how it settled (undefined while the inbox has it). Never queued twice for a stop. */
const movedCarry = new Map<string, { stopAt: number; sessionId: string; conversation: string; itemId: string; queuedAt: number; outcome?: 'delivered' | 'not' }>()
/** K1 r3: a "moved and is waiting" notice raised after a carry-on was tried: when (Health's pass). What Health read
 *  before it (that carry-on's own woken turn) does not answer it; only what came after. */
const noticeFloor = new Map<string, number>()
/** K1 r2: a moved pane whose new Claude had not bound its hooks yet at a pass (its SessionStart comes seconds after the
 *  restart, a pass can land first): the stop and PTY it waits one pass for, before the notice. */
const hookWait = new Map<string, { stopAt: number; sessionId: string }>()
export const loginMovedKey = (paneId: string) => `login-moved:${paneId}`
const newest = (a: number | undefined, b: number | undefined): number | undefined => a === undefined ? b : b === undefined ? a : Math.max(a, b)
let resumeFile: string | null = null
let resumeLoaded = false
let retrySave = false
export const LOGIN_RESUME_SOURCE = 'login-resume'
/** Messages that are never the pane's own waiting work: Workspace's /login (the notice's Sign in) and the resume itself. */
const NOT_THE_PANES_QUEUE = new Set<string>([LOGIN_RESUME_SOURCE, 'account-login'])

function loadResumeRecords(): void {
  if (resumeLoaded || !resumeFile) return
  let text: string
  try { text = readFileSync(resumeFile, 'utf8') } catch (err) {
    // None yet: no resume was ever sent. Any other failure keeps resumes off (retried each pass): never twice.
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') { logger.warn(`[login] resume records unreadable (${err}); stopped panes are not resumed until they are`); return }
    text = ''
  }
  for (const [id, r] of parseResumeRecords(text, openStops, stopConversations)) if ((resumeRecords.get(id)?.at ?? -Infinity) < r.at) resumeRecords.set(id, r)
  resumeLoaded = true
}

/** True when saved (or there is no file to keep: no ledger in this run). */
function saveResumeRecords(): boolean {
  if (!resumeFile || !resumeLoaded) return true
  const temp = `${resumeFile}.${process.pid}.tmp`
  try {
    writeFileSync(temp, serializeResumeRecords(resumeRecords, openStops, stopConversations), { mode: 0o600 })
    renameSync(temp, resumeFile)
    retrySave = false
    return true
  } catch (err) {
    retrySave = true
    try { unlinkSync(temp) } catch { /* our own temporary file */ }
    logger.warn(`[login] resume records not saved (${err}); after a restart a stop could be resumed again`)
    return false
  }
}

/** The live sibling lookup for resolve.ts (lineage and the default follow a working folder). Called at start, with
 *  where 726's resume records live (`<userData>/login-resume-v1.json`; 726f: never touched while the flag is off). */
export function startLoginStops(opts: { resumeFile?: string } = {}): void {
  setWorkingSiblingFinder((id) => workingSiblingLive(id))
  if (FEATURES.loginAutoResume) {
    if (opts.resumeFile !== undefined && opts.resumeFile !== resumeFile) { resumeFile = opts.resumeFile; resumeLoaded = false }
    loadResumeRecords()
  }
  if (registered) return
  registered = true
  if (!FEATURES.loginAutoResume) for (const p of accountStore().snapshot().profiles) lastExpired.set(p.id, loginExpiryOf(p) !== null)
  registerSenderCheckedToastActionPrefix(LOGIN_STOP_MOVE_ACTION, moveStopped, { completion: true })
  registerSenderCheckedToastActionPrefix(LOGIN_STOP_SIGNIN_ACTION, signInFromPane, { completion: true })
}

type Seen = { paneId: string; sessionId: string; title: string; profileId: string; dir: string | null; stopped: boolean; lastActivityMs: number
  /** 726: the pane's own unanswered sign-in stop, its newest real reply, and whether it is working or asleep. */
  openStop?: number; replyAt?: number; working: boolean; asleep: boolean
  /** RC353 r2 item 3: the conversation Health sampled this pane in (the one whose transcript supplied the stop), and that
   *  transcript's newest submitted prompt (item 2's evidence that a paste was sent). */
  conversationId: string | null; promptAt?: number
  /** K1 r3 (review r1 item 1): `openStop` came from that conversation's transcript (not only from the PTY's screen). */
  stopInTranscript?: true
  /** K1 r4 (review r2 item 1): the conversation whose transcript Health read (live-source), when it said. */
  readIn?: string | null }

/** Review r1 item 3: does this pane's Claude run in a folder other than its profile's current one? The PTY's launch
 *  folder decides when pty-manager knows it (every Claude spawn on a profile). Without it, after a re-sign adopted the
 *  current folder (`since`), only a process shown to have started since then counts as this folder's: unknown is not
 *  evidence, so it never expires the fresh folder. */
function runsElsewhere(p: HealthSnapshot['panes'][number], profile: AccountProfile): boolean {
  const launched = ptyManager.getAccountConfigDir?.(p.sessionId)
  if (launched !== undefined) return launched !== profile.configDir
  const since = profile.login && profile.login.dir === profile.configDir ? profile.login.since : undefined
  if (since === undefined) return false
  const started = p.agentStartedAt ?? p.spawnedAt
  return !(typeof started === 'number' && started > 0 && started >= since)
}

/** A human can move a pane before Health's bounded transcript sweep reaches it. Record the source evidence while it exists. */
export async function observeBeforeAccountMove(paneId: string): Promise<boolean> {
  if (!FEATURES.loginAutoResume) return false
  const leaf = tabStore.findPaneById(paneId)?.leaf
  if (!leaf || leaf.paneKind !== 'claude') return false
  const { sessionId, claudeSessionId } = leaf
  const message = await readAgentLastMessage(leaf, 200).catch(() => null)
  const current = tabStore.findPaneById(paneId)?.leaf
  if (!current || current.sessionId !== sessionId || current.claudeSessionId !== claudeSessionId) return false
  const transcript = message?.found ? message : undefined
  const block = ptyManager.capacityStopOf?.(sessionId)
  const read = transcript?.loginError?.at ?? 0
  const stop = Math.max(read, block?.kind === 'login' ? block.at : 0, openStops.get(paneId) ?? movedNotice.get(paneId) ?? 0)
  const answered = Math.max(transcript?.replyAt ?? 0, transcript?.interruptAt ?? 0, transcript?.turnStartedAt ?? 0)
  const rec = resumeRecords.get(paneId)
  if (!stop || answered >= stop || (rec?.delivered && rec.at >= stop)) {
    if (openStops.delete(paneId)) saveResumeRecords()
    return false
  }
  if (stop <= (current.accountMovedAt ?? 0)) return openStops.has(paneId) || movedNotice.has(paneId)
  // K1 r2: and its conversation. r3 (review r1 item 1): only from that stop's own evidence: the record kept with it
  // (Health's sample, or an earlier read), else this read's transcript when it supplied the stop (the conversation
  // `readAgentLastMessage` read, checked unchanged above). The leaf's conversation alone is no evidence: a stop seen only
  // on the PTY's screen has none. A record is never rewritten by another reading: two that disagree mark it unknown.
  const known = stopConversations.get(paneId)
  const kept = known?.at === stop ? known : undefined
  const fromRead = transcript && read === stop && transcript.conversationId ? transcript.conversationId : undefined
  const next: StopConversation | undefined = kept ? (fromRead !== undefined && fromRead !== kept.conversation ? { ...kept, conflict: true } : kept) : fromRead !== undefined ? { at: stop, conversation: fromRead } : undefined
  if (openStops.get(paneId) !== stop || next !== kept) {
    openStops.set(paneId, stop)
    if (next) stopConversations.set(paneId, next)
    else stopConversations.delete(paneId)
    saveResumeRecords()
  }
  return true
}

/** Health's hook (workspace-health/index.ts `observe`). */
export function observeLoginStops(snap: HealthSnapshot): void {
  startLoginStops()
  const store = accountStore()
  const profiles = new Map(store.snapshot().profiles.map((p) => [p.id, p]))
  const evidence: LoginEvidence[] = []
  const seen: Seen[] = []
  for (const p of snap.panes) {
    if (p.kind !== 'claude') continue
    const leaf = tabStore.findPaneById(p.paneId)?.leaf
    if (!leaf || leaf.archived) continue
    // 685 r3 (review r2 item 3): Health samples, then awaits its transcript reads, then calls here. A pane replaced since
    // (moved, restarted) has a new session: what the old one showed is about the folder it ran in then, never this one.
    if (leaf.sessionId !== p.sessionId) continue
    const profileId = leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID
    const profile = profiles.get(profileId)
    if (!profile || runsElsewhere(p, profile)) continue
    const movedAt = leaf.accountMovedAt ?? 0
    // Only what happened after the pane came to this folder is this folder's (live-source filters too; checked here as well).
    const t = p.transcript ? { loginStop: p.transcript.loginStop && p.transcript.loginStop.at > movedAt ? p.transcript.loginStop : undefined,
      loginOkAt: p.transcript.loginOkAt !== undefined && p.transcript.loginOkAt > movedAt ? p.transcript.loginOkAt : undefined } : undefined
    const block = ptyManager.capacityStopOf?.(p.sessionId, snap.now)
    const ptyStop = block?.kind === 'login' && block.at > movedAt ? { at: block.at } : undefined
    // A transcript read after the stop that shows a later proof wins over its own older stop (the pane signed in).
    const tStop = t?.loginStop && (t.loginOkAt === undefined || t.loginStop.at > t.loginOkAt) ? t.loginStop : undefined
    // Review r1 item 2: whichever stop is newer, never the transcript's just because it was read.
    const stop = tStop && ptyStop ? (ptyStop.at > tStop.at ? ptyStop : tStop) : tStop ?? ptyStop
    if (t?.loginOkAt !== undefined) {
      const k = folderKey(profileId, profile.configDir)
      seenOk.set(k, Math.max(seenOk.get(k) ?? -Infinity, t.loginOkAt))
    }
    if (stop || t?.loginOkAt !== undefined) evidence.push({ profileId, dir: profile.configDir, paneId: p.paneId, ...(stop ? { stop } : {}), ...(t?.loginOkAt !== undefined ? { okAt: t.loginOkAt } : {}) })
    // 726f: with the typed resume off, 685's pane record; none of 726's per-pane resume state is read or kept. Its sampled
    // conversation is carried as on the flag-on path (RC353 r2 made it part of `Seen`); nothing off reads it.
    if (!FEATURES.loginAutoResume) {
      seen.push({ paneId: p.paneId, sessionId: p.sessionId, title: p.title, profileId, dir: profile.configDir, stopped: !!stop, lastActivityMs: p.lastAgentOutputAt ?? 0, working: p.state === 'working', asleep: p.suspended,
        conversationId: p.conversationId ?? null })
      continue
    }
    // 726: what stopped THIS pane, for its resume. Its newest sign-in error stays open until a real reply follows it: in
    // the pane where /login ran, "Login successful" proves the folder works, yet its task still waits. Review r1: a human
    // interrupt after a stop answers it too: the human stopped the pane, so recovery leaves it stopped.
    const error = p.transcript?.loginError && p.transcript.loginError.at > movedAt ? p.transcript.loginError : t?.loginStop
    const kept = answers.get(p.paneId)
    const known = kept && kept.sessionId === p.sessionId ? kept : undefined
    const replyAt = newest(p.transcript?.replyAt, known?.replyAt)
    const interruptAt = newest(p.transcript?.interruptAt, known?.interruptAt)
    if (replyAt !== undefined || interruptAt !== undefined) answers.set(p.paneId, { sessionId: p.sessionId, ...(replyAt !== undefined ? { replyAt } : {}), ...(interruptAt !== undefined ? { interruptAt } : {}) })
    const answered = (at: number) => (replyAt !== undefined && replyAt >= at) || (interruptAt !== undefined && interruptAt >= at)
    const tOpen = error && !answered(error.at) ? error.at : undefined
    // Review r2: the agent's own sign-in block can stay reported on an idle pane after a reply; a reply answers it too.
    const ptyOpen = ptyStop && !answered(ptyStop.at) ? ptyStop.at : undefined
    const openStop = tOpen !== undefined && ptyOpen !== undefined ? Math.max(tOpen, ptyOpen) : tOpen ?? ptyOpen
    seen.push({ paneId: p.paneId, sessionId: p.sessionId, title: p.title, profileId, dir: profile.configDir, stopped: !!stop, lastActivityMs: p.lastAgentOutputAt ?? 0,
      ...(openStop !== undefined ? { openStop } : {}), ...(openStop !== undefined && openStop === tOpen ? { stopInTranscript: true as const } : {}), ...(replyAt !== undefined ? { replyAt } : {}), working: p.state === 'working', asleep: p.suspended,
      conversationId: p.conversationId ?? null, ...(typeof p.transcript?.promptAt === 'number' ? { promptAt: p.transcript.promptAt } : {}),
      ...(p.transcript?.conversationId !== undefined ? { readIn: p.transcript.conversationId } : {}) })
    lastSeen.set(p.paneId, { ...(openStop !== undefined ? { openStop } : {}), working: p.state === 'working' })
  }
  for (const profile of profiles.values()) {
    const next = nextFolderLogin(profile, evidence.filter((e) => e.profileId === profile.id), seenOk.get(folderKey(profile.id, profile.configDir)))
    const was = loginExpiryOf(profile)
    if (next) {
      store.noteLogin(profile.id, next)
      const after = loginExpiryOf({ configDir: profile.configDir, login: next })
      if (after && !was) logger.warn(`[login] ${profile.id} (${profile.label}): the sign-in in its folder stopped working (${next.reason ?? 'unknown'}) at ${new Date(after.at).toISOString()}; new work and moves avoid it`)
      if (!after && was) logger.info(`[login] ${profile.id} (${profile.label}): the sign-in in its folder works again (proof at ${new Date(next.okAt ?? 0).toISOString()})`)
    }
    if (FEATURES.loginAutoResume) continue
    // 726f (flag off): 685's edge. Any path to recovery counts, this pass's evidence or the store's own record (an accepted login event).
    const expiredNow = next ? loginExpiryOf({ configDir: profile.configDir, login: next }) !== null : was !== null
    if (lastExpired.get(profile.id) === true && !expiredNow) resumeStoppedOn(profile.id, seen)
    lastExpired.set(profile.id, expiredNow)
  }
  if (FEATURES.loginAutoResume) resumeStopped(seen, snap.now)
  noticeAccounts(seen)
}

/** 685 (726f: the rule while `FEATURES.loginAutoResume` is off): the folder works again: each pane still stopped on it
 *  gets its waiting messages (its own queue, retried). Nothing is typed. */
function resumeStoppedOn(profileId: string, seen: Seen[]): void {
  for (const s of seen) {
    if (s.profileId !== profileId) continue
    const waiting = ptyManager.inboxPending?.(s.sessionId) ?? 0
    if (!waiting) continue
    try { ptyManager.retryFounderInput(s.sessionId) } catch (err) { logger.warn(`[login] resuming ${s.paneId} failed: ${err}`) }
    logger.info(`[login] ${s.paneId} (${s.title}): sign-in works again on ${profileId}; ${waiting} waiting message(s) retried`)
  }
}

/** The newest proof that `profile`'s folder works: saved on the profile (a pane's proof, an accepted login) or seen
 *  this run. */
function folderOkAt(profile: AccountProfile | null | undefined): number | undefined {
  if (!profile) return undefined
  const saved = profile.login && profile.login.dir === profile.configDir ? profile.login.okAt : undefined
  const run = seenOk.get(folderKey(profile.id, profile.configDir))
  const ok = Math.max(saved ?? -Infinity, run ?? -Infinity)
  return Number.isFinite(ok) ? ok : undefined
}

/**
 * 726: every pane stopped by its folder's sign-in carries on once the folder works again (any path to recovery: a pane's
 * "Login successful" or reply, or an accepted login the store recorded). Waiting messages go first (685's retry of its
 * own queue); a pane with none gets ONE labelled resume, typed through the draft-safe inbox (a human draft parks it).
 * Which panes, and when, is the pure rule's (`accounts/login-resume.ts`). Measured: the stopped process needs only this
 * new prompt; it reads its folder's Keychain item again.
 */
function resumeStopped(seen: Seen[], now: number): void {
  loadResumeRecords()
  if (!resumeLoaded) return
  const store = accountStore()
  let changed = false
  for (const id of [...resumeRecords.keys()]) if (!tabStore.findPaneById(id)) { resumeRecords.delete(id); changed = true }
  for (const id of [...lastSeen.keys()]) if (!tabStore.findPaneById(id)) lastSeen.delete(id)
  for (const id of [...answers.keys()]) if (!tabStore.findPaneById(id)) answers.delete(id)
  for (const id of [...stopConversations.keys()]) if (openStops.get(id) !== stopConversations.get(id)?.at) stopConversations.delete(id)
  // RC353 item 1: a pane whose own queue was retried. Settled only by the inbox's own word about the messages it retried,
  // after it began: one delivered (delivered), or one left typed with no Enter (held in that composer, like item 2).
  for (const [id, w] of [...queueRetries]) {
    if (tabStore.findPaneById(id)?.leaf.sessionId !== w.sessionId) { queueRetries.delete(id); continue }
    const got = w.ids.size ? ptyManager.inboxOutcome?.(w.sessionId, w.ids, w.startedAt) : undefined
    if (got?.deliveredAt !== undefined) {
      queueRetries.delete(id)
      // Recorded for that stop, so a stop after it with no reply between is "did not take", never a loop.
      resumeRecords.set(id, { stopAt: w.stopAt, at: got.deliveredAt, delivered: true, attempts: 1 })
      changed = true
    } else if (got?.pastedAt !== undefined) {
      queueRetries.delete(id)
      pastedIn.set(id, { sessionId: w.sessionId, stopAt: w.stopAt, typedAt: got.pastedAt, conversationId: w.conversationId })
    }
  }
  // RC353 item 2: a recovery pasted but not submitted is held while its PTY lives and the pane is still in the conversation
  // it was pasted for; settled by a prompt in that conversation's transcript.
  for (const [id, held] of [...pastedIn]) {
    const leaf = tabStore.findPaneById(id)?.leaf
    if (leaf?.sessionId !== held.sessionId) { pastedIn.delete(id); continue } // the composer went with its PTY
    // r3: a conversation replaced in the same PTY (725's fresh start, or the human's /clear) retires the hold. The
    // composer was emptied for that (nothing is typed over Workspace's own leftover), and the successor's own later stop
    // must get its own recovery. The predecessor's stop is not resumed in the successor (item 3's binding).
    if ((leaf.claudeSessionId ?? null) !== held.conversationId) { pastedIn.delete(id); continue }
    const s = seen.find((x) => x.paneId === id)
    if (!s || s.sessionId !== held.sessionId || s.conversationId !== held.conversationId || s.promptAt === undefined || s.promptAt < held.typedAt) continue
    pastedIn.delete(id)
    openStops.delete(id)
    // Sent: that stop's recovery was delivered (the resume's own record, or a waiting message's, item 1).
    const rec = resumeRecords.get(id)
    resumeRecords.set(id, { stopAt: held.stopAt, at: Math.max(rec?.at ?? -Infinity, s.promptAt), delivered: true, attempts: rec && rec.at >= held.stopAt ? rec.attempts : 1 })
    changed = true
  }
  for (const s of seen) {
    if (s.openStop === undefined || pastStop(s.paneId, s, s.openStop) || (openStops.get(s.paneId) ?? -Infinity) >= s.openStop) continue
    const rec = resumeRecords.get(s.paneId)
    if (rec?.delivered && rec.at >= s.openStop) continue
    openStops.set(s.paneId, s.openStop)
    // K1 r2: the conversation Health read this stop in. r3 (review r1 item 1): only when its transcript supplied it; a
    // stop seen only on the PTY's screen has no known conversation (the notice). r4: the transcript's own id, never the
    // sample's; a source that does not say has none. r5 (Codex review r3 item 1): Health sampled the pane in one
    // conversation and read another's transcript (a same-PTY switch between): the stop is kept, under the transcript's
    // conversation, but disputed, so it is owed the notice and never a carry-on. That conversation may never be read again.
    const disputed = s.readIn !== undefined && s.readIn !== s.conversationId
    if (s.readIn && s.stopInTranscript) stopConversations.set(s.paneId, { at: s.openStop, conversation: s.readIn, ...(disputed ? { conflict: true as const } : {}) })
    else stopConversations.delete(s.paneId)
    changed = true
  }
  const beforeCarry = openStops.size
  carryAfterMove(seen, now)
  if (beforeCarry !== openStops.size) changed = true
  const panes: ResumePane[] = seen.filter((s) => s.openStop !== undefined).map((s) => ({ paneId: s.paneId, sessionId: s.sessionId, profileId: s.profileId,
    stopAt: s.openStop!, ...(s.replyAt !== undefined ? { replyAt: s.replyAt } : {}), waiting: ptyManager.inboxPending?.(s.sessionId) ?? 0, working: s.working, asleep: s.asleep }))
  const pending = new Set([...resumeInFlight, ...pastedIn.keys()])
  const { steps } = planLoginResumes({ now, panes, records: resumeRecords, pending,
    expired: (id) => loginExpiryOf(store.get(id)) !== null, okAt: (id) => folderOkAt(store.get(id)) })
  for (const step of steps) {
    const observed = seen.find((s) => s.paneId === step.paneId)
    const title = observed?.title ?? step.paneId
    const label = store.get(step.profileId)?.label ?? step.profileId
    if (step.via === 'waiting') {
      // RC353 item 1: its own queue, retried: those messages are the resume, but only the inbox delivering one proves it
      // was taken (above). Retried each pass while they wait (a retry with no live poll releases nothing); at most
      // MAX_RESUME_ATTEMPTS releases a stop, then they wait in its inbox for its next hook or the human's Deliver now.
      const prior = queueRetries.get(step.paneId)
      const fresh = !(prior && prior.sessionId === step.sessionId && prior.at >= step.stopAt)
      const w = fresh ? { sessionId: step.sessionId, stopAt: step.stopAt, at: now, startedAt: Date.now(), ids: new Set<string>(), released: 0, conversationId: observed?.conversationId ?? null } : prior!
      if (w.released >= MAX_RESUME_ATTEMPTS) continue
      // r3: the messages this retry releases, named before it runs: only their receipts count for this recovery.
      for (const item of ptyManager.inboxPendingItems?.(step.sessionId) ?? []) if (!NOT_THE_PANES_QUEUE.has(item.source ?? '')) w.ids.add(item.id)
      let released: boolean
      try { released = ptyManager.retryFounderInput(step.sessionId) === true } catch (err) { logger.warn(`[login] resuming ${step.paneId} failed: ${err}`); continue }
      queueRetries.set(step.paneId, { ...w, released: w.released + (released ? 1 : 0) })
      if (fresh || released) logger.info(`[login] ${step.paneId} (${title}): sign-in works again on ${step.profileId}; its waiting message(s) ${released ? 'released to the agent (its receipt decides)' : 'retried (nothing released yet: tried again next pass)'}`)
      continue
    }
    queueRetries.delete(step.paneId) // its queue emptied with no turn taken: the one labelled resume
    // RC353 item 3: the resume is bound to the PTY and to the conversation Health sampled (the one whose transcript
    // supplied this stop). r2: Health awaits its transcript reads before this runs, and 725's fresh start keeps the PTY
    // and changes only the leaf's conversation; a pane that left that conversation meanwhile gets nothing for it now (the
    // next pass reads its new one), and a parked resume is withdrawn once it does (below). The successor gets its pointer.
    const conversation = observed?.conversationId ?? null
    const leafNow = tabStore.findPaneById(step.paneId)?.leaf
    if (!leafNow || leafNow.sessionId !== step.sessionId || (leafNow.claudeSessionId ?? null) !== conversation) continue
    const queuedAt = now
    // Withdrawn if, by the time it would be typed or handed to a hook, the pane left the folder, the folder's sign-in
    // ran out again, or (review r1) the pane is past this stop: Health saw it reply, saw the human interrupt it, or it is
    // working (it carries on by itself, or the human prompted it). RC353 item 3: or the pane is no longer in the PTY and
    // conversation this stop was read in, or Health has seen a newer stop than the one this resume was queued for.
    const stillWanted = () => {
      const leaf = tabStore.findPaneById(step.paneId)?.leaf
      if (!leaf || leaf.archived || (leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID) !== step.profileId || loginExpiryOf(accountStore().get(step.profileId))) return false
      if (leaf.sessionId !== step.sessionId || (leaf.claudeSessionId ?? null) !== conversation) return false
      const latest = lastSeen.get(step.paneId)
      if (latest && (latest.openStop === undefined || latest.openStop > queuedAt || latest.working)) return false
      return ptyManager.getMoveSnapshot?.(leaf.sessionId)?.state !== 'working'
    }
    let handle: ReturnType<typeof ptyManager.queueInput>
    try {
      handle = ptyManager.queueInput(step.sessionId, loginResumeText(label, step.stopAt), { source: LOGIN_RESUME_SOURCE, replaceKey: `${LOGIN_RESUME_SOURCE}:${step.paneId}`, stillWanted })
    } catch (err) { logger.warn(`[login] resume for ${step.paneId} (${title}) not queued: ${err}; tried again next pass`); continue }
    // Recorded as queued (not delivered) at once, and saved: a resume lost before it reached the agent (Workspace quit
    // while it was parked, a rejection) leaves the pane eligible again, in this run and after a restart (review r1).
    const queued = queuedRecord(resumeRecords.get(step.paneId), step.stopAt, now)
    resumeRecords.set(step.paneId, queued)
    resumeInFlight.add(step.paneId)
    changed = true
    void handle.decided.then((d) => logger.info(`[login] ${step.paneId} (${title}): sign-in works again on ${step.profileId}; resume ${d.parked ? `waits in its inbox (${d.reason ?? 'parked'})` : 'admitted'}`), () => {})
    void handle.delivery.then((r) => settleResume(step.paneId, step.sessionId, conversation, queued, r), (err) => settleResume(step.paneId, step.sessionId, conversation, queued, null, err))
  }
  if (changed || retrySave) saveResumeRecords()
}

/** Carry an unanswered pre-move stop on. K1 r2: through the moved agent's own hook, bound to the stopped conversation
 *  (`carryMoved`); else, or when that is not confirmed, the notice. A stopped target goes through its own account login
 *  notice. */
function carryAfterMove(seen: Seen[], now: number): void {
  const store = accountStore()
  for (const [paneId, at] of [...movedNotice]) {
    // The notice stands until the pane is past that stop (it answered, the human prompted it) or is gone. K1 r3: after a
    // carry-on was tried, only what came after the notice (that carry-on's own woken turn came before it).
    const leaf = tabStore.findPaneById(paneId)?.leaf
    const s = seen.find((x) => x.paneId === paneId)
    if (leaf && !(s && s.sessionId === leaf.sessionId && pastStop(paneId, s, Math.max(at, noticeFloor.get(paneId) ?? at)))) continue
    movedNotice.delete(paneId)
    noticeFloor.delete(paneId)
    resolveAttentionNotice(loginMovedKey(paneId))
  }
  for (const [paneId, stopAt] of openStops) {
    const leaf = tabStore.findPaneById(paneId)?.leaf
    if (!leaf) { openStops.delete(paneId); withdrawCarry(paneId); continue }
    const rec = resumeRecords.get(paneId)
    if (rec?.delivered && rec.at >= stopAt) { openStops.delete(paneId); continue }
    // Past its stop wherever Health read it now (it replied, the human interrupted or prompted it): nothing is owed, so a
    // later move never raises a notice for a stop long answered. K1 r2: a carry-on still waiting is taken back.
    const s = seen.find((x) => x.paneId === paneId && x.sessionId === leaf.sessionId)
    if (s && pastMovedStop(paneId, s, stopAt)) { openStops.delete(paneId); withdrawCarry(paneId); continue }
    // A restart on the same folder still follows the ordinary recovery path.
    if ((leaf.accountMovedAt ?? 0) <= stopAt) continue
    if (leaf.archived || !s || s.asleep || s.working) continue // asleep: never woken for this; decided once awake and idle
    const profile = store.get(leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID)
    if (!profile) continue
    if (loginExpiryOf(profile)) {
      s.stopped = true // noticeAccounts reads this pass next. The old stop is never evidence against the new folder.
      continue
    }
    // K1 r2 (founder, judge card 1d3b6585, 3 Dec: "it should be automagical"; PM ruling the same day, superseding 733c's
    // notice-only gate): it carries on by itself, through its own hook, only in the conversation it stopped in. Never typed.
    if (carryMoved(paneId, leaf, s, stopAt, profile.label, now, seen)) continue
    // 733c: the fallback. One notice; clicking it opens the pane (its `source`). Owed no more only once that notice is
    // out (733c review r1: no window yet, or notices muted, emits nothing): until then each eligible pass tries again.
    const tried = movedCarry.get(paneId)?.stopAt === stopAt || (stopConversations.get(paneId)?.at === stopAt && stopConversations.get(paneId)?.carriedAt !== undefined)
    if (noticeMovedWaiting(paneId, s.title, profile.label, stopAt)) {
      if (tried) noticeFloor.set(paneId, now)
      openStops.delete(paneId); movedCarry.delete(paneId); hookWait.delete(paneId)
    }
  }
}

/**
 * K1 r2: a moved pane stopped mid-task (its turn cut off by "Please run /login", unanswered) carries on by itself, with
 * ONE carry-on per stop, handed over only through its own hook and only in the conversation the stop was read in.
 *
 * Why this binding holds where 733b's could not (REVIEW-733b-r1..r3: a typed or handed-over carry-on could reach another
 * conversation, because a fresh reading of the process could still go stale before the bytes landed): nothing is typed
 * and no process is read. The carry-on is an inbox message bound to that conversation (`conversation`, draft-inbox.ts):
 * the inbox hands it over only to a Stop or tool hook whose own session id is that conversation's while the pane is bound
 * to it and whose process proof is its own and current (pty-manager), withdraws it for any other taker, never types it and
 * never gives it to a read. Such a hook runs inside that conversation's turn, which waits for its answer. r3 (Codex
 * review r1 item 4): a wake's answer cannot be taken back, and a /clear or resume before Claude reads it would put it in
 * another conversation, so the carry-on never rides a wake: the wake carries WAKE_NUDGE (no task), and the woken turn's
 * own Stop hook takes the carry-on. `claude --resume <id>` keeps the id (2.1.335 offers `--fork-session` to get a new
 * one), so the resumed agent's hooks carry the stopped conversation's id; a /clear or a forked resume does not.
 *
 * True while the carry-on is in hand (queued, with a hook, delivered); false: fall back to the notice. That is when the
 * stop's conversation is not known (r3 item 1: only from the stop's own evidence), or is not the pane's, Health's or its
 * hooks' now, another pane is in it (r3 item 2), a carry-on was queued for this stop before (r3 item 3: saved first, so
 * a restart counts it), or the carry-on was withdrawn or not confirmed: one still not taken at the next pass is taken
 * back, and one handed over with no receipt is never handed again (r3 item 3). Nothing more is delivered then.
 */
function carryMoved(paneId: string, leaf: { sessionId: string; claudeSessionId?: string | null; paneKind?: string }, s: Seen, stopAt: number, label: string, now: number, seen: Seen[]): boolean {
  const c = movedCarry.get(paneId)
  if (c && c.stopAt === stopAt) {
    if (c.outcome !== undefined) return c.outcome === 'delivered'
    let w: ReturnType<typeof ptyManager.withdrawInboxItem> | undefined
    try { w = ptyManager.withdrawInboxItem?.(c.sessionId, { itemId: c.itemId }, 'workspace') } catch { w = undefined }
    // With a hook now (its receipt decides), or being settled: left to its verdict.
    if (w && !w.ok && (w.code === 'handed' || w.code === 'in-flight')) return true
    c.outcome = 'not'
    logger.info(`[login] ${paneId}: its carry-on after the move was not taken by a hook of conversation ${c.conversation} in time${w?.ok ? ' (taken back)' : ''}; nothing more is delivered`)
    return false
  }
  const known = stopConversations.get(paneId)
  // r3 (review r1 item 3): one carry-on per stop, ever. One queued before (before a restart, its fate unknown here): the notice.
  if (known && known.at === stopAt && known.carriedAt !== undefined) {
    logger.info(`[login] ${paneId}: a carry-on for its stop was already queued at ${new Date(known.carriedAt).toISOString()}; never a second one`)
    return false
  }
  // r3 (review r1 item 1): a conversation two readings disagree on is not known.
  const conversation = known && known.at === stopAt && !known.conflict ? known.conversation : undefined
  const hook = ptyManager.hookSessionOf?.(leaf.sessionId)
  const bindable = !!conversation && leaf.paneKind === 'claude' && s.conversationId === conversation && (leaf.claudeSessionId ?? null) === conversation
  if (bindable && hook === undefined) {
    // No hook bound in this PTY yet: its Claude may not have reached its SessionStart. One Health pass for it; a Claude
    // without Workspace's hooks never binds, and gets the notice then.
    const w = hookWait.get(paneId)
    if (!w || w.stopAt !== stopAt || w.sessionId !== leaf.sessionId) { hookWait.set(paneId, { stopAt, sessionId: leaf.sessionId }); return true }
    // Spent (kept, so a notice that could not be emitted is not another wait).
  } else hookWait.delete(paneId)
  if (!bindable || hook !== conversation) {
    logger.info(`[login] ${paneId}: moved before its resume; no hook of the stopped conversation ${conversation ?? '(unknown)'} to hand a carry-on to (pane ${leaf.claudeSessionId ?? '-'}, Health ${s.conversationId ?? '-'}, hooks ${hook ?? 'none'})`)
    return false
  }
  const sessionId = leaf.sessionId
  // r3 (review r1 item 2): no other live pane, Health sample or PTY's hooks in that conversation: two owners, neither.
  if (!soleOwner(paneId, sessionId, conversation, seen)) {
    logger.info(`[login] ${paneId}: moved before its resume; another pane is in conversation ${conversation} too, so no carry-on`)
    return false
  }
  const profileId = tabStore.findPaneById(paneId)?.leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID
  // r3 (review r1 item 3): recorded as sent, and saved, BEFORE it is queued: a restart never queues a second.
  stopConversations.set(paneId, { at: stopAt, conversation, carriedAt: now })
  if (!saveResumeRecords()) {
    logger.warn(`[login] ${paneId}: its carry-on after the move could not be recorded first, so it is not queued`)
    return false
  }
  const queuedAt = now
  // Withdrawn if, by the time a hook would take it, the pane left that PTY, that conversation or that account, the
  // account's sign-in ran out, the stop is answered (no longer owed), the founder typed into it (he took over; r3: the
  // turn the carry-on's own wake starts is not that), or (r3, item 2) another pane is in that conversation now.
  const stillWanted = () => {
    const leafNow = tabStore.findPaneById(paneId)?.leaf
    if (!leafNow || leafNow.archived || leafNow.sessionId !== sessionId || (leafNow.claudeSessionId ?? null) !== conversation) return false
    if ((leafNow.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID) !== profileId || loginExpiryOf(accountStore().get(profileId))) return false
    if (openStops.get(paneId) !== stopAt) return false
    if ((ptyManager.humanTypedAt?.(sessionId) ?? -Infinity) > queuedAt) return false
    return soleOwner(paneId, sessionId, conversation)
  }
  let handle: ReturnType<typeof ptyManager.queueInput>
  try {
    handle = ptyManager.queueInput(sessionId, loginMovedText(label, stopAt), { source: LOGIN_RESUME_SOURCE, replaceKey: `${LOGIN_RESUME_SOURCE}:${paneId}`, conversation, stillWanted })
  } catch (err) { logger.warn(`[login] ${paneId}: its carry-on after the move was not queued (${err})`); return false }
  const carry = { stopAt, sessionId, conversation, itemId: handle.itemId, queuedAt }
  movedCarry.set(paneId, carry)
  void handle.delivery.then((r) => settleCarry(paneId, carry, r), () => settleCarry(paneId, carry, null))
  logger.info(`[login] ${paneId}: moved before its resume; its carry-on waits for a hook of conversation ${conversation} (never typed)`)
  return true
}

/** K1 r3 (review r1 item 2): `paneId` (PTY `sessionId`) is the only pane in `conversation`: no other live pane's leaf or
 *  Health sample is in it, and no other PTY's hooks are bound to it. */
function soleOwner(paneId: string, sessionId: string, conversation: string, seen?: Seen[]): boolean {
  for (const p of tabStore.listActiveAgentPanes?.() ?? []) {
    if (p.paneId === paneId) continue
    if (p.claudeSessionId === conversation || (p.sessionId !== sessionId && ptyManager.hookSessionOf?.(p.sessionId) === conversation)) return false
  }
  if (seen?.some((x) => x.paneId !== paneId && x.conversationId === conversation)) return false
  return !(ptyManager.hookSessionsBoundTo?.(conversation) ?? []).some((id) => id !== sessionId)
}

/** K1 r3: is a moved pane past its stop? Once a carry-on was queued for it, the turn that carry-on's own wake starts (its
 *  task notification and its reply, which Health reads as a prompt and a reply) answers nothing: only the founder's own
 *  text typed into that PTY since it was queued, with the pane still in the stop's conversation (r4) by its hooks too (r5).
 *  Its verdict decides the rest (delivered: answered; not: the notice).
 *  One queued before a restart has no verdict here: nothing but the notice. */
function pastMovedStop(paneId: string, s: Seen, stopAt: number): boolean {
  const c = movedCarry.get(paneId)
  if (c && c.stopAt === stopAt) {
    // r4 (Codex review r2 item 2): a /clear or /resume is the founder's text and Enter too. It answers the stop only if the
    // pane is still in the stop's conversation at this pass; in another one the carry-on is withdrawn (its hook is not
    // that conversation's) and the notice stays owed.
    if ((ptyManager.humanTypedAt?.(c.sessionId) ?? -Infinity) <= c.queuedAt) return false
    // r5 (Codex review r3 item 2): the PTY's hooks outrank the pane record. The carry-on was queued only with them bound
    // to its conversation, so any other binding now (or none) is a switch since then, which the record (Health samples
    // it, live-source) may not show yet: that text answers nothing here, and the notice stays owed.
    if (ptyManager.hookSessionOf?.(c.sessionId) !== c.conversation) return false
    return s.conversationId === c.conversation && (tabStore.findPaneById(paneId)?.leaf.claudeSessionId ?? null) === c.conversation
  }
  const known = stopConversations.get(paneId)
  if (known && known.at === stopAt && known.carriedAt !== undefined) return false
  return pastStop(paneId, s, stopAt)
}

/** K1 r2: the carry-on settled. Delivered only through a hook, on its receipt (`method: 'hook'`): the stop is answered.
 *  Anything else (withdrawn, refused, lost): nothing more is delivered; the next pass falls back to the notice unless
 *  the pane is past its stop by then. */
function settleCarry(paneId: string, carry: NonNullable<ReturnType<typeof movedCarry.get>>, r: { typed?: boolean; method?: string; withdrawn?: boolean } | null): void {
  if (movedCarry.get(paneId) !== carry || carry.outcome !== undefined) return
  if (r && r.method === 'hook' && !r.typed && !r.withdrawn) {
    carry.outcome = 'delivered'
    if (openStops.get(paneId) === carry.stopAt) openStops.delete(paneId)
    resumeRecords.set(paneId, { stopAt: carry.stopAt, at: Date.now(), delivered: true, attempts: 1 })
    saveResumeRecords()
    logger.info(`[login] ${paneId}: moved; carried on through its own hook in conversation ${carry.conversation}; nothing typed`)
    return
  }
  carry.outcome = 'not'
  logger.info(`[login] ${paneId}: its carry-on after the move was not delivered${r?.withdrawn ? ' (withdrawn)' : ''}; nothing more is delivered`)
}

/** K1 r2: the stop needs no carry-on any more (answered, or the pane is gone): take a waiting one back. */
function withdrawCarry(paneId: string): void {
  hookWait.delete(paneId)
  const c = movedCarry.get(paneId)
  if (!c) return
  movedCarry.delete(paneId)
  if (c.outcome !== undefined) return
  try { ptyManager.withdrawInboxItem?.(c.sessionId, { itemId: c.itemId }, 'workspace') } catch { /* gone with its PTY */ }
}

/** 733: the pane is past the stop at `stopAt` in the PTY Health read it in: it replied, or the human interrupted it or sent
 *  it a prompt. */
function pastStop(paneId: string, s: Seen, stopAt: number): boolean {
  if ((s.replyAt ?? -Infinity) > stopAt || (s.promptAt ?? -Infinity) > stopAt) return true
  const a = answers.get(paneId)
  return !!a && a.sessionId === s.sessionId && ((a.replyAt ?? -Infinity) > stopAt || (a.interruptAt ?? -Infinity) > stopAt)
}

/** K1: where a notice about a pane points: its tab, its pane, and the tab's project (the click's destination; Home's row
 *  reads the pane by the shared rule, shared/notice-pane.ts). */
function sourceOf(tabId: string, paneId: string): { tabId: string; paneId: string; domainId?: string } {
  let domainId: string | undefined
  try { domainId = tabStore.getTabDomainId?.(tabId) ?? undefined } catch { /* the pane alone still opens it */ }
  return { tabId, paneId, ...(domainId ? { domainId } : {}) }
}

/** 733: the moved pane's carry-on cannot be bound to its conversation: say so once, on the pane, and type nothing. */
function noticeMovedWaiting(paneId: string, title: string, label: string, stopAt: number): boolean {
  if (movedNotice.get(paneId) === stopAt) return true
  const found = tabStore.findPaneById(paneId)
  // 282: a notice always names its agent; Health's title, else the pane's own id.
  const name = found?.leaf.userTitle || title || paneId
  const d = new Date(stopAt)
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const emitted = pushToast({ severity: 'warn', title: `${name} moved to ${label} and is waiting: say carry on`,
    // Needs you lists the detail alone: it names the agent first.
    detail: `${name} moved to ${label} and is waiting: say carry on. It stopped at "Please run /login" at ${hhmm}; Workspace types nothing into a moved agent.`,
    ttlMs: 0, actions: [{ label: 'Dismiss', action: needsYouDismissAction(loginMovedKey(paneId)) }],
    // Its stop is not over: like the login notice, it reaches Needs you (`human:capacity-stop`), not the digest.
    attentionKey: loginMovedKey(paneId), attentionClass: 'capacity', capacityStop: true,
    // K1: its pane AND project, as every agent notice's source has them: a click from outside Home lands in the right project.
    ...(found ? { source: sourceOf(found.tabId, paneId) } : {}),
    intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'Only you can confirm what this agent should continue with' } })
  if (!emitted) { logger.info(`[login] ${paneId} (${name}) was moved before its resume reached it; nothing typed, notice not emitted yet (tried again next pass)`); return false }
  movedNotice.set(paneId, stopAt)
  logger.info(`[login] ${paneId} (${name}) was moved before its resume reached it; nothing typed, notice shown`)
  return true
}

/** 726 review r1: a queued resume settled. RC353 item 2: delivered only once SUBMITTED (its Enter went in) or handed to
 *  the agent's hook on a receipt (`method: 'hook'`); then the stop is answered. Typed with no Enter: held in that PTY
 *  (`pastedIn`), still owed. Anything else (withdrawn, held, rejected, lost at a quit): eligible again at a later pass. */
function settleResume(paneId: string, sessionId: string, conversationId: string | null, queued: ResumeRecord, r: { typed: boolean; submitted: boolean; method?: string; typedAt?: number } | null, err?: unknown): void {
  resumeInFlight.delete(paneId)
  if (resumeRecords.get(paneId) !== queued) return // a newer record owns the pane
  if (r && (r.method === 'hook' || r.submitted)) {
    if ((openStops.get(paneId) ?? -Infinity) <= queued.at) openStops.delete(paneId)
    resumeRecords.set(paneId, { ...queued, at: Math.max(queued.at, r.typedAt ?? queued.at), delivered: true })
    saveResumeRecords()
    return
  }
  if (r?.typed) {
    pastedIn.set(paneId, { sessionId, stopAt: queued.stopAt, typedAt: r.typedAt ?? Date.now(), conversationId })
    logger.info(`[login] resume for ${paneId} was typed but not submitted; it stays in that composer (never pasted there again) and is owed again in a new terminal (try ${queued.attempts})`)
    return
  }
  logger.info(`[login] resume for ${paneId} did not reach the agent${err ? ` (${err instanceof Error ? err.message : String(err)})` : ''}; it may be tried again (try ${queued.attempts})`)
}

function noticeAccounts(seen: Seen[]): void {
  const groups = liveAccountGroups()
  const profiles = accountStore().snapshot().profiles
  const byId = new Map(profiles.map((p) => [p.id, p]))
  const live = new Set<string>()
  for (const [canonical, members] of groups.members) {
    const expired: ExpiredFolder[] = []
    for (const id of members) {
      const p = byId.get(id)
      const e = loginExpiryOf(p)
      if (p && e) expired.push({ profileId: id, label: p.label, at: e.at, ...(e.reason ? { reason: e.reason } : {}) })
    }
    if (!expired.length) continue
    const stopped: StoppedPane[] = seen.filter((s) => s.stopped && expired.some((f) => f.profileId === s.profileId))
      .map(({ paneId, sessionId, title, profileId, lastActivityMs }) => ({ paneId, sessionId, title, profileId, lastActivityMs }))
    const workingProfile = byId.get(canonical)
    const working = workingProfile && !loginExpiryOf(workingProfile) ? { profileId: canonical, label: workingProfile.label } : null
    const notice = planLoginNotice({ expired, stopped, working })
    // The account's key: its fingerprint group, stable while folders flip between working and expired.
    const key = accountKeyOf(groups, canonical)
    if (!notice) continue
    live.add(key)
    const actions = loginNoticeActions(notice, {
      move: (target) => LOGIN_STOP_MOVE_ACTION + encodeURIComponent(JSON.stringify({ key, target })),
      signIn: (paneId) => LOGIN_STOP_SIGNIN_ACTION + encodeURIComponent(JSON.stringify({ key, paneId, profileId: notice.signIn.profileId })),
      dismiss: needsYouDismissAction(loginStopKey(key)),
    })
    const text = `${notice.paneIds.join(',')}\n${notice.title}\n${notice.detail}\n${actions.map((a) => a.action).join(' ')}`
    if (shown.get(key)?.text === text) continue
    const leaf = tabStore.findPaneById(notice.signIn.paneId)
    const emitted = pushToast({ severity: 'warn', title: notice.title, detail: notice.detail, ttlMs: 0, actions,
      attentionKey: loginStopKey(key), attentionClass: 'capacity', capacityStop: true, ...(shown.has(key) ? { updateOnly: true } : {}),
      ...(leaf ? { source: sourceOf(leaf.tabId, notice.signIn.paneId) } : {}),
      intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'Only you can sign Claude in again, or choose where these agents continue' } })
    if (emitted) shown.set(key, { text, paneIds: notice.paneIds, move: notice.move?.target ?? null, signIn: { paneId: notice.signIn.paneId, profileId: notice.signIn.profileId } })
  }
  for (const key of [...shown.keys()]) {
    if (live.has(key)) continue
    shown.delete(key)
    resolveAttentionNotice(loginStopKey(key))
  }
}

function fromApp(sender: unknown): boolean {
  const e = sender as IpcMainInvokeEvent
  const win = e?.sender && BrowserWindow.fromWebContents(e.sender)
  return !!win && win.webContents === e.sender && e.senderFrame === e.sender.mainFrame
}

/** Review r1 item 5: is `target` still the same Claude account as `from`, by the folders' CURRENT identities? A folder
 *  signed into another account since the notice was drawn must never receive these agents. */
function stillSameAccount(from: string, target: string): boolean {
  try { return sameAccount(liveAccountGroups(), from, target) } catch { return false }
}

/** The notice key of the account `profileId`'s folder is signed in to now: its fingerprint group (the members' first id
 *  when the group has none). The notice is drawn with it, so a move can be held to the account it was offered for. */
function accountKeyOf(groups: ReturnType<typeof liveAccountGroups>, profileId: string): string {
  const fp = groups.groups.find((x) => x.profileIds.includes(profileId))?.fp
  if (fp) return fp
  return ([...groups.members.values()].find((m) => m.includes(profileId)) ?? [profileId]).slice().sort()[0]
}

/** Review r3 item 1: are `from` and `target` both still signed in to the account the clicked notice (`key`) was for?
 *  Two folders that now match each other under another login are not that account. */
function stillOnNoticeAccount(key: string, from: string, target: string): boolean {
  try { const g = liveAccountGroups(); return accountKeyOf(g, from) === key && accountKeyOf(g, target) === key } catch { return false }
}

/** Review r3 item 2: Claude's sign-in screen is open in a live pane on `profileId`'s folder: it needs a sign-in now,
 *  whether or not Health has recorded the expiry yet. */
function signInScreenOn(profileId: string): boolean {
  for (const p of tabStore.listActiveAgentPanes?.() ?? []) {
    if (p.kind !== 'claude' || (p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID) !== profileId) continue
    if (ptyManager.agentDialog?.(p.sessionId)?.kind === 'login') return true
  }
  return false
}

/** "Move them to <working folder>": every pane still in the notice, one by one, each re-checked; its waiting messages go
 *  with it. A click on a notice that has changed since it was drawn, or whose destination is no longer the same account
 *  or no longer works, moves nobody (review r1 item 5). */
export async function moveStopped(encoded: string, _toastId: string, sender: unknown): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!fromApp(sender)) return { ok: false, reason: 'Only the app window can move these agents' }
  let input: { key: string; target: string }
  try { input = JSON.parse(decodeURIComponent(encoded.slice(LOGIN_STOP_MOVE_ACTION.length))) } catch { return { ok: false, reason: 'Invalid action' } }
  if (!input || typeof input.key !== 'string' || typeof input.target !== 'string') return { ok: false, reason: 'Invalid action' }
  const current = shown.get(input.key)
  if (!current?.paneIds.length) return { ok: false, reason: 'No agent is stopped there any more' }
  if (current.move !== input.target) return { ok: false, reason: 'This notice has changed since it was shown; use its new choices' }
  const target = accountStore().get(input.target)
  if (!target || loginExpiryOf(target)) return { ok: false, reason: 'That folder can no longer take them: its sign-in ran out too' }
  const froms = current.paneIds.map((id) => tabStore.findPaneById(id)?.leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID)
  if (froms.some((from) => !stillSameAccount(from, target.id) || !stillOnNoticeAccount(input.key, from, target.id))) return { ok: false, reason: `${target.label} is no longer signed in to the same account; nothing moved` }
  if (signInScreenOn(target.id)) return { ok: false, reason: `${target.label} is at Claude's sign-in screen; nothing moved` }
  const failed: string[] = []
  for (const paneId of current.paneIds) {
    const r = await movePane(paneId, target, input.key)
    if (!r.ok) failed.push(r.reason)
  }
  return failed.length ? { ok: false, reason: `${current.paneIds.length - failed.length} of ${current.paneIds.length} moved: ${failed[0]}` } : { ok: true }
}

async function movePane(paneId: string, target: AccountProfile, key: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (busy.has(paneId)) return { ok: false, reason: 'already moving' }
  busy.add(paneId)
  let restore: ((target: string | null, contextFirst?: boolean) => void) | null = null
  try {
    const found = tabStore.findPaneById(paneId)
    if (!found || found.leaf.archived) return { ok: false, reason: 'the pane is gone' }
    const fromId = found.leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID
    const from = accountStore().get(fromId)
    if (!loginExpiryOf(from)) return { ok: false, reason: `${found.leaf.userTitle ?? paneId} runs again where it is` }
    // 685 r3 (review r2 item 1): asked here, then by the switch right before the release and again after it, before
    // anything is copied or the inbox handed on: this is a recovery to a working folder of the account the clicked
    // notice was for, and stops (copying nothing) once it is not. Review r3: that account by its notice key, not only
    // the two folders matching each other; and a folder whose pane shows Claude's sign-in screen needs a sign-in now,
    // before Health records it.
    const stillWanted = (): string | null => {
      if (!loginExpiryOf(accountStore().get(fromId))) return `${found.leaf.userTitle ?? paneId} runs again where it is`
      const t = accountStore().get(target.id)
      if (!t || loginExpiryOf(t)) return `${target.label}'s sign-in ran out too`
      if (!stillSameAccount(fromId, target.id) || !stillOnNoticeAccount(key, fromId, target.id)) return `${target.label} is no longer signed in to the same account`
      if (signInScreenOn(target.id)) return `${target.label} is at Claude's sign-in screen`
      return null
    }
    // Again right before the move: an earlier pane's move awaited, and identities can change meanwhile.
    const early = stillWanted()
    if (early) return { ok: false, reason: early }
    const live = ptyManager.getMoveSnapshot(found.leaf.sessionId)
    const refusal = switchRefusal(live?.suspended ? { ...live, state: 'idle' } : live, false)
    if (refusal) return { ok: false, reason: refusal.message }
    restore = ptyManager.holdInboxForReplacement(found.leaf.sessionId)
    if (!restore) return { ok: false, reason: 'a message is being delivered; retry when it finishes' }
    const r = await moveAgentToAccount({ paneId, callerHoldsInbox: true, account: target.id, stillWanted, human: true })
    if (!r.ok) return { ok: false, reason: r.error }
    const wake = tabStore.revealPane(paneId)
    if (!wake.ok) return { ok: false, reason: wake.error ?? 'the moved agent could not start' }
    const next = tabStore.findPaneById(paneId)?.leaf.sessionId
    if (!next) return { ok: false, reason: 'the moved pane was not found' }
    restore(next); restore = null
    logger.info(`[login] moved ${paneId} off its expired folder to ${target.id} (same account, working sign-in)`)
    return { ok: true }
  } catch (err) { return { ok: false, reason: err instanceof Error ? err.message : String(err) } }
  finally { restore?.(tabStore.findPaneById(paneId)?.leaf.sessionId ?? null); busy.delete(paneId) }
}

/** Panes a /login is on its way to (not typed yet), so a second click neither doubles it nor reads as started. */
const signInQueued = new Set<string>()
export const SIGN_IN_WAIT_MS = 20_000

/**
 * "Sign in <folder>": the founder's click types /login into one stopped pane on that folder. One sign-in renews the
 * folder for every pane on it; the next Health pass sees "Login successful" and resumes the rest. Review r1 items 5–6:
 * a click is refused when the notice changed or the pane left that folder or the folder works again; the answer says
 * what really happened (typed, already on the sign-in screen, withdrawn, failed, still waiting), and the notice stays
 * until the folder works, so recovery remains one click away.
 */
export async function signInFromPane(encoded: string, _toastId: string, sender: unknown): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!fromApp(sender)) return { ok: false, reason: 'Only the app window can start a sign-in' }
  let input: { key: string; paneId: string; profileId: string }
  try { input = JSON.parse(decodeURIComponent(encoded.slice(LOGIN_STOP_SIGNIN_ACTION.length))) } catch { return { ok: false, reason: 'Invalid action' } }
  if (!input || typeof input.paneId !== 'string' || typeof input.profileId !== 'string') return { ok: false, reason: 'Invalid action' }
  const current = shown.get(input.key)
  if (!current || current.signIn.paneId !== input.paneId || current.signIn.profileId !== input.profileId) return { ok: false, reason: 'This notice has changed since it was shown; use its new choices' }
  const leaf = tabStore.findPaneById(input.paneId)?.leaf
  if (!leaf || leaf.archived) return { ok: false, reason: 'the pane is gone' }
  const name = leaf.userTitle ?? input.paneId
  const onFolder = () => {
    const l = tabStore.findPaneById(input.paneId)?.leaf
    const profile = accountStore().get(l?.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID)
    if (!l || l.archived || (l.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID) !== input.profileId || !profile || !loginExpiryOf(profile)) return false
    const launched = ptyManager.getAccountConfigDir?.(l.sessionId)
    return launched === undefined || launched === profile.configDir
  }
  if (!onFolder()) return { ok: false, reason: `${name} is no longer on that folder, or its sign-in works again; nothing was typed` }
  if (ptyManager.agentDialog?.(leaf.sessionId)?.kind === 'login') return { ok: false, reason: `Claude's sign-in screen is already open in ${name}: finish it there` }
  if (signInQueued.has(input.paneId)) return { ok: false, reason: `A /login is already on its way to ${name}; it has not been typed yet` }
  signInQueued.add(input.paneId)
  // neverPark: a slash command is only ever typed at an idle prompt; wherever it would wait, it is withdrawn instead.
  let handle: ReturnType<typeof ptyManager.queueInput>
  try {
    handle = ptyManager.queueInput(leaf.sessionId, '/login', { source: 'account-login', neverPark: true, stillWanted: onFolder })
  } catch (err) {
    // 685 r3 (review r2 item 5): refused before it was queued (no PTY session): nothing is on its way, so the next click tries again.
    signInQueued.delete(input.paneId)
    return { ok: false, reason: `/login could not be typed in ${name}: ${err instanceof Error ? err.message : String(err)}; click Sign in again to retry` }
  }
  const settled = handle.delivery.then((r) => ({ r }), (err: unknown) => ({ err })).finally(() => signInQueued.delete(input.paneId))
  const timeout = new Promise<'timeout'>((res) => { const t = setTimeout(() => res('timeout'), SIGN_IN_WAIT_MS); (t as { unref?: () => void }).unref?.() })
  const out = await Promise.race([settled, timeout])
  if (out === 'timeout') return { ok: false, reason: `/login has not been typed in ${name} yet; this notice stays until it is` }
  if ('err' in out) return { ok: false, reason: `/login could not be typed in ${name}: ${out.err instanceof Error ? out.err.message : String(out.err)}` }
  if (!out.r.typed || !out.r.submitted) {
    const why = await handle.decided.then((d) => d.reason, () => undefined)
    return { ok: false, reason: `/login was not typed in ${name}${why ? `: ${why}` : ''}` }
  }
  ptyManager.printNotice(leaf.sessionId, '[Workspace] Signing this folder in again: finish /login in the browser; every agent on this folder continues after.')
  logger.info(`[login] /login typed in ${input.paneId} at the founder's click`)
  return { ok: true }
}

/** Test hook. Resume records are kept in memory only until a test names a file (`startLoginStops({ resumeFile })`). */
export function __resetLoginStops(): void { shown.clear(); busy.clear(); seenOk.clear(); lastExpired.clear(); signInQueued.clear(); resumeRecords.clear(); resumeInFlight.clear(); lastSeen.clear(); answers.clear(); queueRetries.clear(); pastedIn.clear(); openStops.clear(); movedNotice.clear(); stopConversations.clear(); movedCarry.clear(); hookWait.clear(); noticeFloor.clear(); resumeFile = null; resumeLoaded = true; retrySave = false; registered = false }
