/**
 * 277: wake an IDLE Claude agent with a waiting message, without typing anything.
 *
 * Claude Code runs an `async: true, asyncRewake: true` hook in the background and, when it exits with code 2, wakes
 * the agent and shows the hook's stderr to it as a system reminder (https://code.claude.com/docs/en/hooks, "Run hooks
 * in the background"). Workspace installs `hook-toast.js poll` that way on Stop, SessionStart and the idle_prompt
 * Notification; the script long-polls this module through POST /api/agent-inbox/poll.
 *
 * Measured on claude 2.1.285–2.1.287 (tmp/next191/277-hook-messaging/FEASIBILITY.md, VERDICT.md):
 *  - an idle agent wakes 2–3 s (haiku) / ~10 s (opus) after the release, and a draft in its composer stays intact;
 *  - a release into a BUSY turn was dropped in the phase-1 harness, queued and delivered mid-turn in the verifier's runs:
 *    so nothing is released on its own unless the last evidence says idle (a Stop that did not continue, Claude's
 *    idle_prompt, a resumed session, or Workspace seeing the idle prompt after an interrupt, which fires no hook), only
 *    after the turn has settled. Only the human's Deliver now releases into a busy turn (forceWake);
 *  - a release counts only on a RECEIPT: a model-facing transcript entry holding the envelope's token (the woken turn's
 *    `<task-notification>` user entry, or a mid-turn `queued_command` attachment). Without one the messages go back to
 *    the inbox, still for a hook — never typed (277 r2 F2/F3);
 *  - async hooks are not killed when a new turn starts: one poll per pane, a newer one from the pane's OWN Claude
 *    session answers the older "no". 320: they ARE killed at the hook's `timeout` — 600 s when none is set (measured on
 *    2.1.289), so the poll is installed with POLL_HOOK_TIMEOUT_SEC; a poll that still ends leaves the pane `nohook`
 *    (pollEnded), and the human's Deliver now may type (pty-manager clickMayType);
 *  - every hook carries Claude's `session_id`. A pane is bound to one session; another session's hooks (a nested
 *    `claude` the agent runs inside its pane inherits the pane id) never take, evict or release its poll and never move
 *    its idle/busy state (277 r2 F1).
 *
 * Pure state over injected effects (clock, timers, the inbox take/settle, the receipt probe), so it is tested without
 * a terminal. pty-manager owns the one instance.
 */

export interface WakeReply {
  /** true: the script prints `context` to stderr and exits 2 (the wake). */
  release: boolean
  context?: string
  /** true: nothing yet, poll again (the hold ran out); false/absent: exit quietly. */
  again?: boolean
}

/** Who ran a hook (F1): Claude's `session_id` from the payload and CLAUDE_PID from the hook's environment. */
export interface HookCaller {
  sessionId?: string
  claudePid?: number
}

export interface PollInfo extends HookCaller {
  /** hook_event_name of the hook that armed this poll: Stop, SessionStart, Notification. */
  event?: string
  /** SessionStart's `source` (startup | resume | clear | compact). */
  source?: string
  /** Notification's `notification_type`. */
  notificationType?: string
  transcriptPath?: string
}

export interface HookWakeDeps {
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(t: unknown): void
  /** Take everything waiting for this pane, provisionally (settle decides its fate). `token` is the envelope's random
   *  boundary, unique per delivery, which the receipt looks for. Null: nothing to deliver. K1 r2: `info` is the poll being
   *  released (its session id says which conversation the wake reaches: a message bound to another is never taken). */
  take(paneId: string, info?: PollInfo): { context: string; token: string } | null
  /** 437 r11: may THIS registered poll be handed the inbox now? Checked synchronously right before `take`, in the same
   *  tick. False: the poll is answered `release: false` and dropped (its hook exits); the messages wait for a verified
   *  one. Absent: every registered poll may. */
  mayRelease?(paneId: string, info: PollInfo): boolean
  /** 437 r16: a HELD poll's proof may be old (an ancestor can exec into Claude/Codex while it waits, with no exit mark
   *  and no new generation). With messages waiting, the release first takes this live read of the poll's caller; a
   *  Promise of whether it passed. Undefined: no read needed (nothing waiting, or a poll with no CLAUDE_PID). After a
   *  pass, `mayRelease` is asked again and `take` runs in that same tick; a fail or an error drops the poll. */
  verifyRelease?(paneId: string, info: PollInfo): Promise<boolean> | undefined
  /** The release was received (true) or not (false: the messages go back to the head of the inbox). */
  settle(paneId: string, delivered: boolean): void
  /** Counts-only observer. Failure must never affect delivery. */
  observedWake?(paneId: string, at: number): void
  /** Does the transcript show this delivery, from byte `from` on? (the woken turn's `<task-notification>` entry, or a
   *  mid-turn `queued_command`, carries the token). */
  receipt(transcriptPath: string, token: string, from: number): boolean | Promise<boolean>
  /** r3 G3: the transcript's size at the release (0 when unreadable): the receipt is looked for from there on. */
  mark?(transcriptPath: string): number
  log?(msg: string): void
  /** L1 r2: log every poll arrival (each 230 s re-post too). Off in every build; the delivery soak's rig turns it on
   *  (HW_SOAK_LOG_WAKE_POLLS=1) so scenario W counts the renewals the APP received, not a helper's age. */
  logPolls?: boolean
}

export const WAKE = {
  /** A poll is held this long, then answered `again` (well inside node's and express's request limits). */
  pollHoldMs: 230_000,
  /** A release that shows no receipt within this window is taken back. Measured wake latency: 2–10 s. */
  receiptMs: 30_000,
  receiptCheckMs: 1_000,
  /** After a release with no receipt the pane is not woken on its own for a while (doubling per miss, up to the max),
   *  so a receipt that cannot be read never turns into a stream of repeats. Its messages stay for the agent's next
   *  PostToolUse/Stop meanwhile — never typed — and Deliver now still wakes it. */
  failedBackoffMs: 60_000,
  failedBackoffMaxMs: 10 * 60_000,
  /** r3 G3: after this many releases in a row with no receipt the pane is not woken on its own again (until a wake
   *  shows a receipt, or the session changes): its messages wait for its next hook, or Deliver now. A receipt that can
   *  never be read cannot repeat a message without end. */
  maxMisses: 3,
  /** A release this soon after the idle evidence could land while Claude is still finishing the turn (a release into
   *  a running turn is dropped), so a wake waits this long after it. */
  settleMs: 1_500,
}

interface Poll {
  seq: number
  reply: (r: WakeReply) => void
  info: PollInfo
  at: number
  hold: unknown
}

interface InFlight {
  idle: boolean
  token: string
  at: number
  path?: string
  /** r3 G3: the transcript's size at the release. */
  from: number
  check: unknown
  deadline: unknown
}

/** Verified founder relay: binding numbers, process-wide, so one is never given twice (PaneWake.generation). */
let bindingSeq = 0

interface PaneWake {
  /** A turn ended without continuing (Stop), Claude's idle_prompt, or a resumed session at its prompt. */
  idleAt?: number
  /** A turn is running: UserPromptSubmit, a tool, a Stop that continued. */
  turnAt?: number
  /** Which came last, idle or turn evidence (an event order, not a clock: two can share a millisecond). */
  idleSeq?: number
  turnSeq?: number
  /** This pane's agent runs the 277 hooks (it sent a poll or a turn start in this app run). */
  live: boolean
  /** The Claude session this pane is bound to (F1): only its hooks count. */
  session?: string
  /** Verified founder relay: counts every change of `session` (a /clear, a /resume, even back to an earlier one), so a
   *  record kept for one binding is never read under another (human-prompts.ts). */
  generation?: number
  /** CLAUDE_PID of the bound session's Claude (a /clear keeps it). */
  claudePid?: number
  /** r4 H1(b): every session the bound Claude process (claudePid) has been bound to here, oldest first. Any of them
   *  that runs a turn again takes the pane back (any process the agent runs inherits CLAUDE_PID and can claim a
   *  /clear, as often as it likes). Started over when the process changes. */
  pidSessions?: Set<string>
  transcriptPath?: string
  inFlight?: InFlight
  backoffUntil?: number
  /** Releases in a row that showed no receipt (the backoff doubles with each). */
  misses?: number
  /** 320: when this pane's last poll ended with none to replace it, and how (Workspace released it to wake the agent, or
   *  the hook process went away: its Claude exited, killed it, or an older poll script gave up). Cleared by a new poll. */
  pollEnded?: { at: number; how: 'released' | 'closed' }
  /** 437 r16: the poll whose release read (`verifyRelease`) is out: one per poll, never a second (r17: set before
   *  the read starts, cleared when its one chain settles). */
  verifying?: Poll
}

/** Where a hook came from, for the session check (F1). */
export interface HookOrigin extends HookCaller {
  /** hook_event_name. r3 G1: only a SessionStart may move a bound pane to a new session. */
  event: string
  /** SessionStart's `source` (startup | resume | clear | compact). */
  source?: string
  /** Workspace's look at the process tree (paneClaudeVerdict): 'own' — the Claude that ran the hook is the pane's
   *  top-level Claude; 'nested' — it runs under another Claude (a `claude -p` an agent started), or outside this pane.
   *  Absent: not looked at (yet). */
  verdict?: 'own' | 'nested'
  /** r4 H2: it is a wake poll (its event is the hook that armed it), not the hook itself. */
  poll?: boolean
  /** 437 r8: Workspace's identity check says this pid is still the very process the pane is bound to (same start time
   *  and parent chain, checked for this hook; on a tool hook, the current owner in this lifecycle generation). false:
   *  the bound pid's privileges (same-process session moves, turn take-back) do not apply. Absent = not checked
   *  (HookWake's own unit tests); pty-manager always passes it. */
  identity?: boolean
}

let pollSeq = 0
let eventSeq = 0

/** r3 G1: the SessionStart sources that keep the Claude process and change the session. */
const SAME_PROCESS_SOURCES = new Set(['clear', 'resume', 'compact'])
/** r4 H2: the hooks that show a session running a turn — the only ones that take a pane back. A poll never does: the
 *  poll script re-posts its original body (after an `again` hold, or a retry), so a cleared session's poll can come late. */
const TURN_EVENTS = new Set(['UserPromptSubmit', 'PostToolUse', 'Stop'])
/** r4 H1(b): sessions remembered per Claude process (a /clear, /resume or /compact each adds one). */
const PID_SESSIONS_MAX = 16

export class HookWake {
  private polls = new Map<string, Poll>()
  private panes = new Map<string, PaneWake>()

  constructor(private readonly deps: HookWakeDeps) {}

  private pane(id: string): PaneWake {
    let p = this.panes.get(id)
    if (!p) { p = { live: false }; this.panes.set(id, p) }
    return p
  }

  /** The agent runs the 277 hooks, so a waiting message can wait for a hook instead of being typed. */
  live(paneId: string): boolean {
    return this.panes.get(paneId)?.live === true
  }

  /** Idle at its prompt: the last idle evidence is newer than the last turn evidence. */
  isIdle(paneId: string): boolean {
    const p = this.panes.get(paneId)
    return p?.idleSeq !== undefined && p.idleSeq > (p.turnSeq ?? -Infinity)
  }

  /** When this pane's agent was last seen idle, if ever. */
  idleAt(paneId: string): number | undefined {
    return this.panes.get(paneId)?.idleAt
  }

  /** A release here showed no receipt recently: no wake until the backoff ends. */
  backedOff(paneId: string): boolean {
    const until = this.panes.get(paneId)?.backoffUntil
    return until !== undefined && this.deps.now() < until
  }

  /** May this pane be woken on its own (idle aside)? A live poll, not backed off, fewer than WAKE.maxMisses misses in
   *  a row, and a transcript to read the receipt in (r3 G3: a wake that can never be confirmed is never sent on its
   *  own; Deliver now still can). */
  wakeable(paneId: string): boolean {
    const p = this.panes.get(paneId)
    return !!p && this.polls.has(paneId) && !this.backedOff(paneId) && (p.misses ?? 0) < WAKE.maxMisses && !!p.transcriptPath
  }

  /** When this pane's agent last showed a turn running, if ever. */
  turnAt(paneId: string): number | undefined {
    return this.panes.get(paneId)?.turnAt
  }

  hasPoll(paneId: string): boolean {
    return this.polls.has(paneId)
  }

  /** 320: can Workspace reach this agent through a hook without waiting for its next turn? A live poll, or a release in
   *  flight (its woken turn's hooks follow). False for a pane that runs the hooks but whose poll is gone. */
  listening(paneId: string): boolean {
    return this.polls.has(paneId) || this.inFlight(paneId)
  }

  /** 320: why and since when this pane has had no poll (undefined while one is held, or before any ended). */
  pollEnded(paneId: string): { at: number; how: 'released' | 'closed' } | undefined {
    return this.polls.has(paneId) ? undefined : this.panes.get(paneId)?.pollEnded
  }

  inFlight(paneId: string): boolean {
    return this.panes.get(paneId)?.inFlight !== undefined
  }

  /** 327: the bound session's transcript, as its last poll named it (a hook handover's receipt is read there). */
  transcriptPath(paneId: string): string | undefined {
    return this.panes.get(paneId)?.transcriptPath
  }

  /** The Claude session this pane is bound to, if any. */
  session(paneId: string): string | undefined {
    return this.panes.get(paneId)?.session
  }

  /** The session this pane is bound to and which binding it is (a new number at every change of session). */
  binding(paneId: string): { session: string; generation: number } | undefined {
    const p = this.panes.get(paneId)
    return p?.session ? { session: p.session, generation: p.generation ?? 0 } : undefined
  }

  /**
   * F1: is this hook from the pane's OWN Claude session? A pane is bound to one session; its hooks count, any other
   * session's never do (the caller answers a foreign poll "no" and ignores the rest). Measured on 2.1.285–2.1.287
   * (r2/probe/RESULT*.txt): a hook's CLAUDE_PID is the Claude that ran it; /clear keeps the process and changes the
   * session; a nested `claude -p` run by the agent's Bash tool runs every hook too, from a process under the pane's
   * Claude.
   *
   * r3 G1: neither the pid nor a session id is a secret inside the pane (every process the agent runs inherits
   * CLAUDE_PID), so a pid match alone never moves the pane. A bound pane changes session only on a SessionStart:
   *  - in the bound Claude's process, with source clear | resume | compact (/clear, /resume, /compact);
   *  - in a new process that Workspace's process check says is the pane's top-level Claude (Claude restarted there).
   * A false claim cannot type anything (the route stays on the hooks, see bind). r4: any session this process was bound
   * to takes the pane back at its next turn-carrying hook (UserPromptSubmit, PostToolUse, Stop; never a poll), however
   * many claims came first. Before any session is bound, the first one binds as in r2.
   */
  own(paneId: string, origin: HookOrigin): boolean {
    const sid = origin.sessionId
    if (!sid) return false
    const p = this.pane(paneId)
    if (p.session === sid) return true
    // 437 r8: a numeric pid match is not the same process: only one whose identity was checked for this hook.
    const sameProcess = origin.claudePid !== undefined && origin.claudePid === p.claudePid && origin.identity !== false
    if (p.session === undefined) {
      // Without a process verdict only a hook that carries no pid binds (one that does is looked at first). Every
      // Claude this was measured on gives its hooks CLAUDE_PID.
      if (origin.verdict === 'own' || (origin.verdict === undefined && origin.claudePid === undefined)) { this.bind(paneId, p, sid, origin.claudePid); return true }
      return false
    }
    // A session this process was bound to runs a turn again: the change away from it was a false claim (a really cleared
    // session never runs another turn). It takes the pane back.
    if (sameProcess && !origin.poll && TURN_EVENTS.has(origin.event) && p.pidSessions?.has(sid)) { this.bind(paneId, p, sid, origin.claudePid); return true }
    if (origin.event !== 'SessionStart') return false
    if (sameProcess ? SAME_PROCESS_SOURCES.has(origin.source ?? '') : origin.verdict === 'own') { this.bind(paneId, p, sid, origin.claudePid); return true }
    return false
  }

  /**
   * Bind the pane to `sid`. On a change (r3 G1): the pane stays `live`, so its messages keep going through its hooks
   * (never typed), and the change counts as turn evidence — nothing is woken until the new session shows idle (its
   * Stop, idle_prompt, or Workspace seeing its prompt), and a message meanwhile waits for its next hook. The old
   * session's poll is not answered here: the new session's own poll replaces it when it arrives. A wake in flight goes
   * back to the inbox (not a miss: the receipt would be looked for in the old transcript).
   */
  private bind(paneId: string, p: PaneWake, sid: string, claudePid?: number): void {
    if (p.session !== undefined && p.session !== sid) {
      this.deps.log?.(`[wake] ${paneId}: now session ${sid} (was ${p.session})`)
      if (p.inFlight) this.finish(paneId, false, false)
      p.transcriptPath = undefined
      p.idleAt = p.idleSeq = undefined
      p.turnAt = this.deps.now(); p.turnSeq = ++eventSeq
      p.backoffUntil = undefined; p.misses = 0
    }
    // r4 H1(b): the sessions of this Claude process; a new process (or none known) starts over.
    if (claudePid === undefined || claudePid !== p.claudePid || !p.pidSessions) p.pidSessions = new Set()
    p.pidSessions.delete(sid)
    p.pidSessions.add(sid)
    if (p.pidSessions.size > PID_SESSIONS_MAX) p.pidSessions.delete(p.pidSessions.values().next().value as string)
    if (p.session !== sid) p.generation = ++bindingSeq // never reused, even after drop() and a rebind to the same session
    p.session = sid
    p.claudePid = claudePid
  }

  /** CLAUDE_PID of the Claude process this pane is bound to, if known. */
  claudePid(paneId: string): number | undefined {
    return this.panes.get(paneId)?.claudePid
  }

  /** May a waiting message for this pane wake it now? */
  canWake(paneId: string): boolean {
    const p = this.panes.get(paneId)
    if (!p || p.inFlight || !this.isIdle(paneId) || !this.wakeable(paneId)) return false
    return this.deps.now() - (p.idleAt ?? 0) >= WAKE.settleMs
  }

  /** A poll arrived. Returns its cancel (the request closed: Claude killed the hook, or the agent exited). */
  poll(paneId: string, info: PollInfo, reply: (r: WakeReply) => void): () => void {
    const p = this.pane(paneId)
    p.live = true
    if (this.deps.logPolls) this.deps.log?.(`[wake] ${paneId}: poll registered (${info.event ?? '?'}${info.source ? `/${info.source}` : ''})`)
    if (info.transcriptPath) p.transcriptPath = info.transcriptPath
    // Idle evidence carried by the poll itself: Claude's idle_prompt fires only at an idle prompt, and a RESUMED
    // session starts at its prompt. A fresh startup is not (its brief is typed, with readiness and receipts), nor is
    // a clear/compact (it may be mid-turn); the turn's own Stop says idle there.
    if ((info.event === 'Notification' && info.notificationType === 'idle_prompt') || (info.event === 'SessionStart' && info.source === 'resume')) {
      p.idleAt = this.deps.now(); p.idleSeq = ++eventSeq
      this.settleThenKick(paneId)
    }
    this.answer(paneId, { release: false }) // one poll per pane: the newer one wins
    p.pollEnded = undefined
    const poll: Poll = { seq: ++pollSeq, reply, info, at: this.deps.now(), hold: null }
    poll.hold = this.deps.setTimer(() => {
      if (this.polls.get(paneId) !== poll) return
      // L1 r3: the hold ran its full time: the only proof a renewal cycle completed (a reconnect re-posts too).
      if (this.deps.logPolls) this.deps.log?.(`[wake] ${paneId}: poll held ${Math.round(WAKE.pollHoldMs / 1000)} s, answered again (${poll.info.event ?? '?'})`)
      this.answer(paneId, { release: false, again: true })
    }, WAKE.pollHoldMs)
    this.polls.set(paneId, poll)
    this.kick(paneId)
    return () => {
      if (this.polls.get(paneId) !== poll) return
      this.deps.clearTimer(poll.hold)
      this.polls.delete(paneId)
      // 320: the hook process went away unanswered. Until its next turn re-arms one, nothing can wake this agent.
      const q = this.panes.get(paneId)
      if (q) q.pollEnded = { at: this.deps.now(), how: 'closed' }
      this.deps.log?.(`[wake] ${paneId}: its wake poll (${poll.info.event ?? '?'}) ended without an answer; none listening until its next turn`)
    }
  }

  /** UserPromptSubmit: a turn starts. Nothing is released until idle evidence newer than this arrives — a release
   *  into a running turn is dropped. The poll itself stays: an interrupted turn (Esc) fires no hook at all, so the poll
   *  armed before it is the only one there will be until the next turn ends (see idleObserved). */
  turnStarted(paneId: string): void {
    const p = this.pane(paneId)
    p.live = true
    p.turnAt = this.deps.now(); p.turnSeq = ++eventSeq
  }

  /** A tool ran (PostToolUse, a subagent's too): the pane is mid-turn. */
  turnActivity(paneId: string): void {
    const p = this.panes.get(paneId)
    if (!p) return
    p.turnAt = this.deps.now(); p.turnSeq = ++eventSeq
  }

  /** Workspace SAW the agent idle at its prompt with no hook saying so (a turn interrupted with Esc ends with no Stop;
   *  pty-manager reads Claude's screen and the pane's silence). Same as a Stop for the wake. */
  idleObserved(paneId: string): void {
    const p = this.panes.get(paneId)
    if (!p || this.isIdle(paneId)) return
    p.idleAt = this.deps.now(); p.idleSeq = ++eventSeq
    this.settleThenKick(paneId)
  }

  /** Stop. `continued`: the Stop hook handed messages over (or reminded), so the turn goes on. A Stop is never a wake's
   *  receipt (F3): only a model-facing transcript entry holding the token is. */
  turnEnded(paneId: string, continued: boolean): void {
    const p = this.pane(paneId)
    const now = this.deps.now()
    if (continued) { p.turnAt = now; p.turnSeq = ++eventSeq }
    else { p.idleAt = now; p.idleSeq = ++eventSeq; this.settleThenKick(paneId) }
  }

  private settleThenKick(paneId: string): void {
    this.deps.setTimer(() => { this.kick(paneId) }, WAKE.settleMs)
  }

  /** Deliver now if a poll is live and the pane idle. Returns whether it released. */
  kick(paneId: string): boolean {
    if (!this.canWake(paneId)) return false
    return this.release(paneId, () => this.canWake(paneId))
  }

  /** The human's Deliver now (F2): release through the live poll whatever the pane is doing — Claude queues a release
   *  that lands in a running turn and hands it to the model there (measured 2.1.285/2.1.286) — and past any backoff.
   *  The receipt still decides; without one the messages go back for the hook. False: no poll to release through. */
  forceWake(paneId: string): boolean {
    const p = this.panes.get(paneId)
    if (!p || !this.polls.has(paneId) || p.inFlight) return false
    p.backoffUntil = undefined
    return this.release(paneId, () => !p.inFlight)
  }

  /** `still`: after a release read, does the reason to release hold (kick: the pane still wakeable; Deliver now: no
   *  wake out)? `verified`: this call follows a passed release read (no second read). True: released, or its read is
   *  out (the release follows it). */
  private release(paneId: string, still: () => boolean, verified = false): boolean {
    const poll = this.polls.get(paneId)
    if (poll && this.deps.mayRelease && !this.deps.mayRelease(paneId, poll.info)) {
      this.deps.log?.(`[wake] ${paneId}: its poll (${poll.info.event ?? '?'}) lost its proof (the Claude exited or was replaced): dropped, nothing released`)
      this.answer(paneId, { release: false })
      return false
    }
    // 437 r16: a held poll is not released on its arrival's proof alone: with messages waiting, its caller's chain is
    // read live first (`verifyRelease`). The take follows that read synchronously, after `mayRelease` again (the
    // generation re-checked); a fail or an error drops the poll and the messages stay queued.
    // r17: `verifying` is checked and set BEFORE the read starts, so a second attempt never starts (or discards) one.
    if (poll && !verified && this.deps.verifyRelease) {
      const p = this.pane(paneId)
      if (p.verifying === poll) return true // its one read is out: the release follows it
      p.verifying = poll
      let read: Promise<boolean> | undefined
      try { read = this.deps.verifyRelease(paneId, poll.info) } catch (err) { read = Promise.reject(err) }
      if (read) {
        // Answered, replaced or released meanwhile: this read decides nothing.
        const current = () => this.panes.get(paneId) === p && this.polls.get(paneId) === poll && !p.inFlight
        const drop = (why: string) => {
          if (!current()) return
          this.deps.log?.(`[wake] ${paneId}: its poll (${poll.info.event ?? '?'}) ${why}: dropped, nothing released`)
          this.answer(paneId, { release: false })
        }
        // The ONE chain that owns this read: a pass takes synchronously (generation re-checked by `mayRelease`); a
        // fail, or an error anywhere (the read or the take), drops the poll and the messages stay queued.
        void read
          .then((ok) => {
            if (!current()) return
            if (!ok) return drop('failed its release read (its Claude is no longer the pane\'s own)')
            if (still()) this.release(paneId, still, true)
          })
          .catch(() => drop('could not finish its release read'))
          .finally(() => { if (p.verifying === poll) p.verifying = undefined })
        return true
      }
      p.verifying = undefined // nothing to read (an empty inbox, or no CLAUDE_PID): release as before
    }
    const taken = this.deps.take(paneId, poll?.info)
    if (!taken) return false
    const p = this.pane(paneId)
    const now = this.deps.now()
    const idle = this.isIdle(paneId)
    p.turnAt = now; p.turnSeq = ++eventSeq // the woken turn starts: nothing else is released into it
    const path = p.transcriptPath
    let from = 0
    try { from = path ? this.deps.mark?.(path) ?? 0 : 0 } catch { from = 0 }
    const inFlight: InFlight = { idle, token: taken.token, at: now, path, from, check: null, deadline: null }
    p.inFlight = inFlight
    const check = async (): Promise<void> => {
      if (this.panes.get(paneId) !== p || p.inFlight !== inFlight) return
      let seen = false
      try { seen = !!inFlight.path && await this.deps.receipt(inFlight.path, inFlight.token, inFlight.from) } catch { seen = false }
      if (this.panes.get(paneId) !== p || p.inFlight !== inFlight) return
      if (seen) return this.finish(paneId, true)
      inFlight.check = this.deps.setTimer(() => { void check() }, WAKE.receiptCheckMs)
    }
    inFlight.check = this.deps.setTimer(() => { void check() }, WAKE.receiptCheckMs)
    inFlight.deadline = this.deps.setTimer(() => { if (p.inFlight === inFlight) this.finish(paneId, false) }, WAKE.receiptMs)
    this.deps.log?.(`[wake] ${paneId}: released to its poll (${this.polls.get(paneId)?.info.event ?? '?'})`)
    this.answer(paneId, { release: true, context: taken.context })
    p.pollEnded = { at: now, how: 'released' }
    return true
  }

  /** The pane is gone: answer its poll and forget it (its in-flight messages are the inbox's to drop). */
  drop(paneId: string): void {
    this.answer(paneId, { release: false })
    const p = this.panes.get(paneId)
    if (p?.inFlight) { this.deps.clearTimer(p.inFlight.check); this.deps.clearTimer(p.inFlight.deadline) }
    this.panes.delete(paneId)
  }

  /** `miss`: false when the wake is abandoned for a reason other than a missing receipt (a session change). */
  private finish(paneId: string, delivered: boolean, miss = true): void {
    const p = this.panes.get(paneId)
    const f = p?.inFlight
    if (!p || !f) return
    this.deps.clearTimer(f.check)
    this.deps.clearTimer(f.deadline)
    p.inFlight = undefined
    if (delivered) p.misses = 0
    else if (miss) {
      p.misses = (p.misses ?? 0) + 1
      p.backoffUntil = this.deps.now() + Math.min(WAKE.failedBackoffMs * 2 ** (p.misses - 1), WAKE.failedBackoffMaxMs)
      this.deps.log?.(`[wake] ${paneId}: no receipt within ${WAKE.receiptMs} ms; the messages wait for its next hook${p.misses >= WAKE.maxMisses ? ` (${p.misses} misses in a row: no more wakes on its own)` : ''}`)
    }
    this.deps.settle(paneId, delivered)
    if (delivered && f.idle) { try { this.deps.observedWake?.(paneId, f.at) } catch { /* telemetry cannot break wake delivery */ } }
  }

  private answer(paneId: string, r: WakeReply): void {
    const poll = this.polls.get(paneId)
    if (!poll) return
    this.polls.delete(paneId)
    this.deps.clearTimer(poll.hold)
    try { poll.reply(r) } catch { /* a closed request cannot be answered */ }
  }
}
