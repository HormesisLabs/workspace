/**
 * 335 (verifier F1, then R2-F1): when a pane last really WORKED, kept apart from the sleep clock.
 *
 * Terminal output is never work evidence, at any age:
 *  - the archive stamp: agent-gc-host lists an archived pane with `lastAgentOutputAt = archivedAt` (it was idle until
 *    then), which is right for "idle since" but is the moment it was put to sleep, not work;
 *  - the restore repaint: a pane restored at boot prints its history at once (319: 27 BirdBite panes within 10 ms);
 *  - a later redraw: a resize or an idle prompt repaint, minutes after the spawn, advances `lastAgentOutputAt` with no
 *    human input, hook or turn (r2's 60 s window let it through; the verifier's repaint probe).
 * Work is what the PTY manager records as `lastWorkEvidenceAt`: a human keystroke (not a terminal report), a Claude turn
 * start or tool boundary, a Codex rollout turn seen working. It is persisted on the leaf (`LeafNode.lastWorkAt`) at sleep
 * and on the archive tier pass, so it survives a restart. Archive eligibility (idle since) reads `agentActivityAt` below.
 */
import { FEATURES } from './feature-flags'

export interface RuntimeClocks { lastWorkEvidenceAt?: number }

/** The work evidence seen in a live session (0 when none was). */
export function genuineWorkAt(rt: RuntimeClocks | null | undefined): number {
  return rt?.lastWorkEvidenceAt || 0
}

/** What `agentActivityAt` reads from one PTY session. */
export interface ActivityFacts {
  kind: string
  /** Any PTY output, repaints included. */
  lastOutputAt: number
  /** This run of the agent began (its launch in this PTY, else the PTY's spawn). */
  startedAt: number
  /** Its last turn hook: prompt, tool boundary or Stop (pty-manager `turnSeenAt`). */
  turnSeenAt?: number
  /** Its last proven SessionStart hook (startup, resume, clear, compact). */
  sessionStartAt?: number
  /** `lastWorkEvidenceAt`: the human's keys, turn starts, tool boundaries. */
  lastWorkEvidenceAt?: number
  /** L1 r2: the conversation file was read (fresh, after the last input into the pane) and its last turn had ENDED. The
   *  only proof `agentWorkClockAt` accepts that a hookless Claude run is at rest: silence alone is not (a silent tool). */
  restProven?: boolean
  /** L1 r3: the last read of the conversation file found the CURRENT turn unfinished (no end record yet). A hookless
   *  run in that state is mid-turn however long it has been silent (a long tool call): its clock reads `now`. */
  turnOpen?: boolean
  /** The time the clock is read at (needed for `turnOpen`). */
  now?: number
}

/**
 * 618: when an agent pane last DID something, for the idle clocks (the suspension sweep's idle timer and the archive's
 * idle floor, through `agent-gc.idleSince`). Raw PTY output is not that: Claude Code repaints its footer at rest
 * ("Checking for updates", then a clear) about every 30 min, so no idle Claude pane ever passed a 30 or 45 min timer.
 * On the founder's fleet (11 Nov) 44 of 53 journals written in the last hour ended on that paint, and every idle Claude
 * pane read under 30 min of output age while Codex panes read 4–10 h.
 *
 * L1 (3 Dec): which of the two clocks below this is follows `FEATURES.idleClockV2` (read at call time, so a test or a
 * founder copy can flip it). Mid-turn is not this clock's job: a working or blocked pane is `busy` and never offered.
 */
export function agentActivityAt(f: ActivityFacts): number {
  return FEATURES.idleClockV2 ? agentWorkClockAt(f) : agentActivityAtLegacy(f)
}

/**
 * The 618 clock, unchanged: a Claude run whose hooks have reported since its launch (a turn hook or its SessionStart)
 * reads its launch, those hooks, its SessionStart and its work evidence. Anything else (Codex, a run with no hook yet, a
 * pane whose hooks never arrive) keeps the output clock.
 *
 * Its two defects (L1, both lifecycle consults, 3 Dec): the wake poll is re-posted every 230 s with its original body
 * (`hook-toast-script.ts:301`, `hook-wake.ts:84,346`) and each SessionStart re-post stamps `sessionStartAt = now`
 * (`pty-manager.ts:4718`), so a pane whose last hook was a SessionStart (resumed, restored, moved, started, cleared) and
 * has had no turn since never reads more than 230 s idle. And a run with no hook falls back to raw output (the footer).
 */
export function agentActivityAtLegacy(f: ActivityFacts): number {
  if (f.kind !== 'claude') return f.lastOutputAt
  const hookAt = Math.max(f.turnSeenAt ?? -Infinity, f.sessionStartAt ?? -Infinity)
  if (hookAt < f.startedAt) return f.lastOutputAt
  return Math.max(f.startedAt, hookAt, f.lastWorkEvidenceAt ?? 0)
}

/**
 * L1 (`FEATURES.idleClockV2`): the idle clock reads only real work: this run's launch (the wake grace), a turn hook
 * (UserPromptSubmit, PostToolUse, Stop: `turnSeenAt`) and the work evidence (the human's keys, turn starts, tool
 * boundaries: `lastWorkEvidenceAt`).
 *  - Slice A: SessionStart is never an input. Its stamp is renewed by every wake-poll re-post, so it says only "this
 *    run's hooks work", which this clock does not need. `sessionStartAt` itself is unchanged (the terms accept reads it,
 *    `terms-accept.ts:244`), and so is `inboxPoll`.
 *  - Slice B: a hookless Claude run stops reading PTY output only once its rest is PROVEN (`restProven`: its
 *    conversation file, read after the last input, ends on a finished turn). Then it ages from its launch or its last
 *    human key, so a footer repaint no longer keeps it awake. Without that proof it keeps the output clock (the 618
 *    clock): the classifier reads idle after 2 s of silence, so a hookless turn paused in a silent tool would otherwise
 *    be offered (review r1 item 1). The file's growth is never activity: an account move copies transcripts.
 * Codex and antigravity keep the output clock (their rollout turns reach `lastWorkEvidenceAt`, but nothing proves their
 * redraws are rare enough; out of L1's scope).
 */
export function agentWorkClockAt(f: ActivityFacts): number {
  if (f.kind !== 'claude') return f.lastOutputAt
  const hooked = Math.max(f.turnSeenAt ?? -Infinity, f.sessionStartAt ?? -Infinity) >= f.startedAt
  // r3 (review r2 item 1): an unfinished turn on record holds the pane awake through any silence, timer or not.
  if (!hooked && f.turnOpen && !f.restProven) return Math.max(f.now ?? Date.now(), f.startedAt)
  if (!hooked && !f.restProven) return Math.max(f.startedAt, f.lastOutputAt, f.lastWorkEvidenceAt ?? 0)
  return Math.max(f.startedAt, f.turnSeenAt ?? 0, f.lastWorkEvidenceAt ?? 0)
}
