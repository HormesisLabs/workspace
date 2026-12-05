/**
 * ONE definition of what an agent pane is doing. `classifyAgentPane` is that
 * definition; everything else in this file — the quit/close guard, the status
 * bar's tallies, the sidebar dots — is derived from it and must stay derived.
 *
 * Why that rule exists: the guard used to answer the same question with its own
 * arithmetic (`hookBusy || now - lastOutputAt < windowMs`), and the two drifted
 * (#102). The guard called a pane busy that the UI drew as `starting`, and
 * called `blocked` "running" — so quit reported agents the human could not see,
 * in words that described a different situation. #93, #94, #100 and #102 are
 * all the same family: agent state inferred in more than one place, from
 * terminal bytes, with no single definition. Adding a second inference here is
 * how that family grows.
 */

/** Output-recency window that separates a working agent from an idle one (ms). */
export const AGENT_BUSY_WINDOW_MS = 2000

/** Panes that are agents at all. A long shell/ssh command is not work we can
 *  lose to a quit, so it never guards anything. */
export function isAgentKind(kind: string): boolean {
  return kind === 'claude' || kind === 'codex' || kind === 'antigravity'
}

/**
 * The states that must interrupt a quit or a pane close.
 *
 * `working` loses an in-flight response. `blocked` is paused at a prompt, so
 * quitting drops the request it is waiting on — different words, same answer to
 * "should we ask first".
 *
 * `awaiting` is deliberately NOT here, and that is not an oversight: the turn
 * has ENDED, the question is in the transcript, and a relaunch restores it
 * intact. Nothing is lost, so nothing needs consent. (This also matches what
 * the guard did before it was unified, so the change collapses the two
 * classifiers without quietly changing what quitting asks about.)
 */
export const BUSY_AGENT_STATES = ['working', 'blocked'] as const

export function isBusyAgentState(state: AgentPaneState): boolean {
  return (BUSY_AGENT_STATES as readonly string[]).includes(state)
}

/**
 * Does this pane's state warrant confirming before teardown? DERIVED from
 * classifyAgentPane — never a second opinion about the same facts.
 *
 * It takes the full fact set rather than a couple of scalars on purpose: the
 * old signature could not even express `hasOutput` or `alive`, so the guard was
 * structurally incapable of agreeing with the display. A pane that has produced
 * nothing since spawn reads `starting` and is not busy; a dead pane reads
 * `gone` and is not busy. Both used to count as busy here.
 */
export function isAgentBusy(
  kind: string,
  facts: AgentPaneFacts,
  now: number,
  windowMs: number = AGENT_BUSY_WINDOW_MS,
): boolean {
  if (!isAgentKind(kind)) return false
  return isBusyAgentState(classifyAgentPane(facts, now, windowMs))
}

/**
 * What an agent pane is doing, for display. The workspace kept reading
 * "unvisited" as "dead": panes only paint on first open, so a perfectly healthy
 * agent showed a blank rectangle and the human repeatedly concluded nothing had
 * started. Every state below is therefore distinguishable at a glance, and
 * "running but not yet drawn" (`starting`) is deliberately NOT the same as
 * `gone`.
 */
export type AgentPaneState =
  /** Process is alive but its TUI hasn't painted yet — booting, or never opened. */
  | 'starting'
  /** 308: no agent process yet: the live-agent budget is full and it waits for a slot (it starts by itself when one
   *  frees). Only the visible-status projection says this; the classifier never does. */
  | 'queued'
  /** Streaming a response right now. */
  | 'working'
  /** Stopped at a prompt only the human can answer. */
  | 'blocked'
  /** Turn ENDED on a question to you (#93). Distinct from `blocked`: Claude
   *  isn't paused at a prompt, it finished and handed the decision back — and
   *  distinct from `idle`, which is what this used to look like. Both amber:
   *  to the human they mean the same thing, "this one is on you". */
  | 'awaiting'
  /** Alive, drawn, quiet — waiting for you. */
  | 'idle'
  /** At its prompt with live background work of its own: a Monitor script,
   *  background task, poll loop or pending self-wakeup (D30). Live, not idle —
   *  it will act again without you. */
  | 'monitoring'
  /** Was starting, and nothing proved its prompt ready within
   *  STARTING_TIMEOUT_MS. Honest "we can't tell" instead of a forever
   *  'starting' (D30: ~25 resumed panes stuck there). */
  | 'unknown'
  /** 579: it reported `working` (OSC 7501), and for Pulse's hung-turn threshold has shown neither terminal output nor a
   *  transcript write. Not idle (nothing here may act on it as finished) and not busy (it holds no keep-awake). Only a report
   *  puts a pane here, so with the flag off no pane can read this. */
  | 'hung'
  /** No live PTY for this pane: it exited or failed to spawn. */
  | 'gone'

/**
 * ── The resume-evidence constants (#100) ──────────────────────────────────
 *
 * The blocked latch is set by a Notification hook and cleared by a Stop hook
 * or by a PostToolUse hook (the FACT that the agent resumed executing — see
 * pty-manager.setAgentHookState). These constants back the FALLBACK for panes
 * whose claude process started before the PostToolUse hook was installed, and
 * for prompts answered in ways that fire no tool hook at all.
 *
 * MEASURED against claude 2.1.221 in an instrumented PTY (probe: park at a
 * real Bash permission prompt, answer it, record every chunk with timestamps;
 * 3 runs), because the obvious version of this fallback is WRONG:
 *
 *   A pane parked at a permission prompt is NOT silent. It blinks a single
 *   glyph — `⏺` ↔ ` ` — every ~0.61s, 48–50 bytes per repaint, indefinitely:
 *     parked:  101.5 / 120.0 / 130.0 B/s over 45s / 25s / 20s windows
 *              (≤98 B in any one second after the dialog's own paint;
 *               longest silent gap 1.21s — it never goes quiet)
 *
 *   So output RECENCY cannot tell parked from working — which is exactly why
 *   `hookBlocked` is tested before the working check and must stay there.
 *   Only output VOLUME separates them:
 *     resumed: 266–11 527 B/s (quiet "thinking" spinner → streaming text)
 *
 * The gap between the parked ceiling (~130 B/s) and the resumed floor
 * (~266 B/s) is narrow, so the threshold below is deliberately set an order of
 * magnitude above the parked rate rather than in the middle of the gap: 5 000
 * bytes per 5 s = 1 000 B/s sustained.
 *   • a parked pane accrues ~490 B in that window — 10.2x under the bar
 *   • a resumed, streaming pane accrued 36 314 B — 7.3x over it
 *   • a resumed pane that is only THINKING (~1 900 B/5 s) stays `blocked`
 *     until it starts emitting. That is the safe direction, and the
 *     PostToolUse hook already covers it with a fact.
 * A cumulative byte count would NOT work: at ~100 B/s a parked pane crosses
 * any fixed total eventually (5 000 B in ~50s). It must be a RATE.
 */
export const RESUME_EVIDENCE_WINDOW_MS = 5000
export const RESUME_EVIDENCE_BYTES = 5000

/**
 * How long after the Notification any resume evidence is ignored outright.
 * The dialog's OWN paint is a burst (~1 080 B inside the first 200 ms) and a
 * spinner tail can follow it; none of that is evidence that anyone answered.
 * Nothing may promote a pane out of `blocked` inside this window.
 */
export const RESUME_SETTLE_MS = 2000

export interface AgentPaneFacts {
  /** Is there a live PTY session for this pane? */
  alive: boolean
  /** Has this pane produced ANY output since spawn? A freshly restored pane is
   *  silent for a while — the boot pool paces resumes and a big transcript
   *  takes time to reprint — and silence is not evidence of anything. */
  hasOutput?: boolean
  /** Has the agent's own TUI painted at least once (main-side signal)? */
  painted?: boolean
  lastOutputAt: number
  /** Claude's Notification hook fired with no Stop since. */
  hookBlocked?: boolean
  /** Wall-clock ms the blocked latch was set (the Notification's arrival).
   *  Absent for panes latched before this was tracked — in which case the
   *  latch behaves exactly as it always did. */
  hookBlockedAt?: number
  /** Bytes this pane's PTY emitted over the last RESUME_EVIDENCE_WINDOW_MS.
   *  A RATE, not a total — a parked pane's blink accumulates without bound
   *  (see the constants above). */
  recentOutputBytes?: number
  /** The last Stop hook's final assistant message ended on a question
   *  (see shared/agent-question). Cleared the moment the human types. */
  hookAwaiting?: boolean
  /** The agent's prompt has been proven ready at least once (see
   *  isPromptReady). Paint and output are then no longer consulted: a resumed
   *  Claude paints no frame characters and may print nothing until its next
   *  turn, which used to pin it at 'starting' forever (D30). */
  promptReady?: boolean
}

/** The states the fact classifier produces. `monitoring` and `unknown` are
 *  only ever added by settleAgentState, from evidence the facts don't carry. */
/** 422: what a `monitoring` pane waits on, for its card. A fixed vocabulary; the evidence text itself never leaves main. */
export type MonitoringWait = 'background-task' | 'scheduled-check'

export type ClassifiedAgentState = Exclude<AgentPaneState, 'monitoring' | 'unknown' | 'queued' | 'hung'>

/** 'starting' this long without proof of a ready prompt becomes 'unknown'. */
export const STARTING_TIMEOUT_MS = 90_000
/** The agent must own the tty foreground this long, with output this quiet,
 *  before a silent prompt counts as ready. */
export const PROMPT_READY_FG_MS = 2_000
export const PROMPT_READY_QUIET_MS = 1_500

export interface PromptReadyEvidence {
  /** Queued input was delivered (the readiness gate proved it). */
  inputDelivered?: boolean
  /** The human typed into the pane. */
  humanTyped?: boolean
  /** A lifecycle hook (Stop/Notification/PostToolUse, or codex lifecycle)
   *  arrived from this agent: it ran, so it had a prompt. */
  hookSeen?: boolean
  /** The agent TUI painted and output has since been quiet. */
  paintedQuietMs?: number | null
  /** How long the agent process has continuously owned the tty foreground
   *  (null = does not own it / unknown). */
  foregroundOwnedMs?: number | null
  /** Time since the pane's last output of any kind. */
  quietMs: number
}

/**
 * Is the agent at a usable prompt? Positive evidence only; any one suffices.
 * The kernel's foreground-ownership answer plus quiet output is what settles a
 * resumed agent that paints nothing: it owns the terminal and is not busy
 * printing, so it is sitting at its prompt.
 */
export function isPromptReady(e: PromptReadyEvidence): boolean {
  if (e.inputDelivered || e.humanTyped || e.hookSeen) return true
  if (e.paintedQuietMs != null && e.paintedQuietMs >= PROMPT_READY_QUIET_MS) return true
  return e.foregroundOwnedMs != null && e.foregroundOwnedMs >= PROMPT_READY_FG_MS && e.quietMs >= PROMPT_READY_QUIET_MS
}

/**
 * The last word on a classified state: 'starting' past the timeout is
 * 'unknown'; 'idle' with live background work of its own is 'monitoring'.
 */
export function settleAgentState(
  classified: AgentPaneState,
  ctx: { now: number; startedAt: number; monitoring?: boolean },
): AgentPaneState {
  if (classified === 'starting' && ctx.now - ctx.startedAt >= STARTING_TIMEOUT_MS) return 'unknown'
  if (classified === 'idle' && ctx.monitoring) return 'monitoring'
  return classified
}

/**
 * Has this pane produced POSITIVE evidence that its permission prompt was
 * answered and the agent went back to work? (#100)
 *
 * The latch that `hookBlocked` reads is set by a Notification and cleared by a
 * Stop — and answering a prompt emits NEITHER, so a pane whose prompt was
 * answered (instantly, in auto mode) stayed `blocked` for the rest of its
 * turn while visibly streaming. The fix of record is the PostToolUse hook,
 * which clears the latch on the fact that a tool ran. This function is the
 * fallback for panes that hook cannot reach.
 *
 * It answers a DIFFERENT question than the working check below: not "did this
 * pane emit recently" (a parked pane emits every 0.61s — see the constants)
 * but "is it emitting at a volume a blinking cursor cannot produce".
 */
export function hasResumedSinceBlock(facts: AgentPaneFacts, now: number): boolean {
  // No stamp = a latch from before this was tracked. Never guess: stay blocked.
  if (facts.hookBlockedAt == null) return false
  if (now - facts.hookBlockedAt < RESUME_SETTLE_MS) return false
  return (facts.recentOutputBytes ?? 0) >= RESUME_EVIDENCE_BYTES
}

/**
 * Single source of truth for "what is this pane doing". Order matters:
 * a blocked pane often repainted its spinner moments ago, so recency alone
 * would call it working and bury the one thing needing a human.
 */
export function classifyAgentPane(
  facts: AgentPaneFacts,
  now: number,
  windowMs: number = AGENT_BUSY_WINDOW_MS,
): ClassifiedAgentState {
  if (!facts.alive) return 'gone'
  // A pane that has produced nothing since spawn is STARTING, whatever else we
  // think we know. It cannot be blocked: nothing has run yet to prompt anyone.
  // (Same lesson as the spawn curtain — absence of output proves nothing.)
  if (facts.hasOutput === false && !facts.promptReady) return 'starting'
  // BLOCKED STAYS FIRST. It is not demoted below the working check and must
  // never be: a pane parked at a permission prompt repaints continuously
  // (blink measured at ~1.6 chunks/s), so recency would call it working and
  // bury the one pane that needs a human — the #94-era bug. The ONLY thing
  // that gets past it is positive, volume-based evidence that the prompt was
  // already answered, which a parked pane cannot manufacture.
  if (facts.hookBlocked && !hasResumedSinceBlock(facts, now)) return 'blocked'
  // WORKING is positive evidence and must be tested BEFORE any heuristic that
  // could shadow it. Recent output is the same signal isAgentBusy uses for the
  // quit guard, which is known to work.
  //
  // This check used to sit below the `painted` one, and that made every live
  // agent read as idle: `painted` comes from box-drawing detection, and Claude's
  // current UI emits none (verified against real journals — a 2.4MB scrollback
  // of a working agent with zero frame characters). So panes fell to
  // 'starting', which the tallies count as idle: "35 idle / 0 running" while
  // an agent was mid-response.
  if (now - facts.lastOutputAt < windowMs) return 'working'
  // Turn over, and it ended on a question. BELOW `working` because a Stop hook
  // fires while the closing paragraph is still being painted — those two
  // seconds read as working and then settle here, which is honest. ABOVE the
  // `painted` check below, because Claude's current UI emits no box-drawing
  // characters at all: leaving it lower would bury every question in
  // 'starting' (the same trap that once made live agents read as idle).
  if (facts.hookAwaiting) return 'awaiting'
  // Alive, has emitted something, but never drew a UI and is quiet now — a
  // claude-KIND pane sitting at a shell prompt looks exactly like this.
  // Deliberately BELOW the working check: paint detection is a weak signal and
  // must never outrank a fact.
  if (facts.painted === false && !facts.promptReady) return 'starting'
  return 'idle'
}

/** How many agents are working, waiting on the human, and parked. Drives the
 *  status bar's always-on context line. */
export interface AgentStateCounts {
  /** Streaming a response right now (recent PTY output). */
  running: number
  /** Stopped at a prompt the HUMAN has to answer — Claude's Notification hook
   *  fired and no Stop has cleared it. These are the ones worth interrupting
   *  for, so the bar counts them separately from plain "working". */
  blocked: number
  /** Finished a turn by ASKING the human something (#93). Counted apart from
   *  `blocked` because the two need different words — one is paused at a
   *  prompt, the other handed you a decision — and apart from `idle` because
   *  landing there is precisely the bug: a parked question that looks done. */
  awaiting: number
  /** At a prompt with live background work (D30): live, NOT idle. */
  monitoring: number
  /** Alive but quiet — at a prompt with nothing pending (plus starting,
   *  unknown and gone, which have no work to show). */
  idle: number
}

/**
 * Bucket every claude pane into running / blocked / awaiting / idle. `blocked` wins over
 * `running` (a pane paused at a permission prompt often repainted its spinner
 * moments ago, so recency alone would call it running). Non-claude panes are
 * not agents and are ignored.
 */
export function summarizeAgentStates(
  panes: Array<{
    kind: string
    lastOutputAt: number
    hookBlocked?: boolean
    hookBlockedAt?: number
    recentOutputBytes?: number
    hookAwaiting?: boolean
    painted?: boolean
  }>,
  now: number,
  windowMs: number = AGENT_BUSY_WINDOW_MS,
): AgentStateCounts {
  // Built on classifyAgentPane so the bar's tallies and the per-pane dots can
  // never tell different stories.
  return tallyAgentStates(
    panes
      .filter((p) => p.kind === 'claude')
      .map((p) => classifyAgentPane({ ...p, alive: true }, now, windowMs)),
  )
}

/**
 * Bucket already-classified states. Callers that have computed a pane's state
 * once (pty-manager does, for the dots AND the guard AND the bar) tally it
 * here instead of re-deriving from re-shaped facts — the re-shaping was its own
 * drift surface, since it meant inventing fact values to steer the classifier
 * toward a state the caller had already decided on.
 *
 * `starting` counts as IDLE, not running. It reads like "an agent is coming
 * up", but the dominant real-world case is a claude-KIND pane sitting at a
 * shell prompt with no agent in it at all — 14 of one workspace's 35 were
 * exactly that. Counting those as running put a permanent phantom number in
 * the status bar, which is the precise failure this bar exists to end.
 * "Running" must mean an agent that is actually doing work.
 */
export function tallyAgentStates(states: Iterable<AgentPaneState>): AgentStateCounts {
  const counts: AgentStateCounts = { running: 0, blocked: 0, awaiting: 0, monitoring: 0, idle: 0 }
  for (const state of states) {
    switch (state) {
      case 'blocked':
        counts.blocked++
        break
      case 'awaiting':
        counts.awaiting++
        break
      case 'working':
        counts.running++
        break
      case 'monitoring':
        counts.monitoring++
        break
      default:
        counts.idle++
    }
  }
  return counts
}

/**
 * Does this Notification hook mean "a human must act NOW"?
 *
 * Claude Code fires one Notification event for two different situations: a
 * permission / plan-approval prompt (genuinely blocked ON you), and an
 * "I've been idle a while" nudge. Treating both as blocked meant every agent
 * went amber roughly a minute after a restart, when all that had happened was
 * that they resumed and sat at their prompts.
 *
 * This reads the hook payload's own `message` field, which is structured data
 * from Claude, not a guess about terminal bytes. If the wording changes we
 * degrade to today's behaviour (over-reporting blocked) rather than missing a
 * real permission prompt — the safe direction.
 */
export function isBlockingNotification(message: string | undefined | null): boolean {
  if (!message) return true
  return !/\bwaiting for (your|user) input\b/i.test(message)
}

/**
 * Is this Notification hook an agent ASKING something, rather than asking to be
 * allowed to do something?
 *
 * Claude Code's AskUserQuestion tool is a question — the agent has stopped and
 * wants an answer. But it reaches us down the same Notification hook as a
 * permission prompt, worded identically ("Claude needs your permission to use
 * AskUserQuestion"), so `isBlockingNotification` said "blocked" and the notice
 * was stamped `kind: 'permission'`. Everything downstream then described a
 * question in the language of approval: "Only you can approve this request",
 * "The request did not include the command" (there is no command — it is a
 * question), and, from the attention policy, "why: a native permission prompt".
 *
 * Both ARE blocking, so `isBlockingNotification` stays right; only the KIND was
 * wrong. Matching is on the tool name Claude itself puts in the message, not on
 * prose: an unrecognised wording falls through to `permission`, which is the
 * same safe direction the function above takes.
 */
export function isQuestionNotification(message: string | undefined | null): boolean {
  if (!message) return false
  return /\bAskUserQuestion\b/.test(message)
}

/** How long after a pane's PTY spawn Claude's idle nudge counts as a RESUME
 *  ECHO. A revived `claude --resume` lands at its composer and, ~60s later,
 *  fires the same "waiting for your input" Notification hook as a genuinely
 *  stalled agent — so every app relaunch rained one notification per revived
 *  pane, none of which the human had asked anything. Generous enough to cover
 *  slow fleet boots; an agent the human actually briefs runs a real turn
 *  first, so its genuine nudges land far outside this window (and its Stop
 *  toast fires regardless). */
export const RESUME_NUDGE_SUPPRESS_MS = 180_000

/** Is this hook notification just the boot-time echo of a resumed pane?
 *  Permission prompts (blocking) are NEVER suppressed, whatever the timing —
 *  the safe direction, same as isBlockingNotification's fallback. */
export function isResumeIdleNudge(
  message: string | undefined | null,
  spawnedAt: number | null,
  now: number,
): boolean {
  if (isBlockingNotification(message)) return false
  return spawnedAt != null && now - spawnedAt < RESUME_NUDGE_SUPPRESS_MS
}
