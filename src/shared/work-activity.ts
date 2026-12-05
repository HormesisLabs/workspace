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
}

/**
 * 618: when an agent pane last DID something, for the idle clocks (the suspension sweep's idle timer and the archive's
 * idle floor, through `agent-gc.idleSince`). Raw PTY output is not that: Claude Code repaints its footer at rest
 * ("Checking for updates", then a clear) about every 30 min, so no idle Claude pane ever passed a 30 or 45 min timer.
 * On the founder's fleet (11 Nov) 44 of 53 journals written in the last hour ended on that paint, and every idle Claude
 * pane read under 30 min of output age while Codex panes read 4–10 h.
 *
 * A Claude run whose hooks have reported since its launch (a turn hook or its SessionStart) reads its launch, those
 * hooks and its work evidence. Anything else (Codex, a run with no hook yet, a pane whose hooks never arrive) keeps the
 * output clock. Mid-turn is not this clock's job: a working or blocked pane is `busy` and never offered.
 */
export function agentActivityAt(f: ActivityFacts): number {
  if (f.kind !== 'claude') return f.lastOutputAt
  const hookAt = Math.max(f.turnSeenAt ?? -Infinity, f.sessionStartAt ?? -Infinity)
  if (hookAt < f.startedAt) return f.lastOutputAt
  return Math.max(f.startedAt, hookAt, f.lastWorkEvidenceAt ?? 0)
}
