import { describe, it, expect } from 'vitest'
import {
  isAgentBusy,
  summarizeAgentStates,
  classifyAgentPane,
  isBlockingNotification,
  isQuestionNotification,
  isResumeIdleNudge,
  AGENT_BUSY_WINDOW_MS,
  hasResumedSinceBlock,
  RESUME_EVIDENCE_BYTES,
  isBusyAgentState,
  tallyAgentStates,
  type AgentPaneFacts,
  type AgentPaneState, type ClassifiedAgentState, isPromptReady, settleAgentState, STARTING_TIMEOUT_MS, PROMPT_READY_FG_MS, PROMPT_READY_QUIET_MS } from './agent-busy'

describe('isAgentBusy', () => {
  const now = 1_000_000

  /** A pane that has run and painted — the ordinary live-agent shape. Callers
   *  pass the SAME facts the display uses; the guard has no shorthand of its
   *  own any more, which is the whole point of #102. */
  const pane = (over: Partial<AgentPaneFacts> = {}): AgentPaneFacts => ({
    alive: true,
    hasOutput: true,
    painted: true,
    lastOutputAt: 0,
    ...over,
  })

  it('claude with output inside the window → busy', () => {
    expect(isAgentBusy('claude', pane({ lastOutputAt: now - 1 }), now)).toBe(true)
    expect(
      isAgentBusy('claude', pane({ lastOutputAt: now - (AGENT_BUSY_WINDOW_MS - 1) }), now),
    ).toBe(true)
  })

  it('claude quiet for >= the window → not busy (idle at a prompt)', () => {
    // Exactly at the window boundary is NOT busy (strict <).
    expect(isAgentBusy('claude', pane({ lastOutputAt: now - AGENT_BUSY_WINDOW_MS }), now)).toBe(
      false,
    )
    expect(isAgentBusy('claude', pane({ lastOutputAt: now - 10_000 }), now)).toBe(false)
  })

  it('non-agent panes are never "busy" (a long shell/ssh command is not an agent)', () => {
    expect(isAgentBusy('shell', pane({ lastOutputAt: now }), now)).toBe(false)
    expect(isAgentBusy('ssh', pane({ lastOutputAt: now }), now)).toBe(false)
  })

  it('codex panes ARE agents — the guard covers what the dots cover', () => {
    // It used to return false for codex while getAgentStates drew codex panes
    // as working: a pane shown green that quit never warned about.
    expect(isAgentBusy('codex', pane({ lastOutputAt: now }), now)).toBe(true)
  })

  it('honors a custom window', () => {
    expect(isAgentBusy('claude', pane({ lastOutputAt: now - 5000 }), now, 10_000)).toBe(true)
    expect(isAgentBusy('claude', pane({ lastOutputAt: now - 5000 }), now, 1000)).toBe(false)
  })

  // Regression for the paused-agent bug (#40): a claude agent blocked at a
  // permission / plan-approval prompt goes SILENT, so output-recency alone
  // declares it idle. The Notification hook sets hookBlocked → it stays busy.
  it('a hook-blocked pane stays busy through the silence (paused at a prompt)', () => {
    // Working-but-silent (output 3s ago, past the window) — the exact bug case.
    expect(isAgentBusy('claude', pane({ lastOutputAt: now - 3000 }), now)).toBe(false)
    expect(
      isAgentBusy('claude', pane({ lastOutputAt: now - 3000, hookBlocked: true }), now),
    ).toBe(true)
  })

  it('hookBlocked does not make non-agent panes busy', () => {
    expect(
      isAgentBusy('shell', pane({ lastOutputAt: now - 10_000, hookBlocked: true }), now),
    ).toBe(false)
  })

  it('recent output still counts as busy even without a hook signal', () => {
    expect(isAgentBusy('claude', pane({ lastOutputAt: now - 500 }), now)).toBe(true)
  })

  // #102, the cases the old signature could not even express.
  it('a pane that has produced NOTHING is starting, and starting is not busy', () => {
    // The old guard read `now - lastOutputAt` and called this busy while the
    // sidebar drew it as 'starting'. Quit warned about agents that had not run.
    expect(
      isAgentBusy('claude', { alive: true, hasOutput: false, lastOutputAt: now - 100 }, now),
    ).toBe(false)
    expect(
      classifyAgentPane({ alive: true, hasOutput: false, lastOutputAt: now - 100 }, now),
    ).toBe('starting')
  })

  it('a DEAD pane is not busy', () => {
    // isAgentBusy never took `alive`, so a gone pane read as busy from recency.
    expect(isAgentBusy('claude', pane({ alive: false, lastOutputAt: now - 100 }), now)).toBe(false)
  })

  it('an awaiting pane is NOT busy — its turn ended, nothing is in flight', () => {
    expect(
      isAgentBusy('claude', pane({ lastOutputAt: now - 60_000, hookAwaiting: true }), now),
    ).toBe(false)
  })
})

describe('summarizeAgentStates', () => {
  const now = 1_000_000

  it('buckets panes into running / blocked / idle', () => {
    const counts = summarizeAgentStates(
      [
        { kind: 'claude', lastOutputAt: now - 100 },                     // streaming
        { kind: 'claude', lastOutputAt: now - 100, hookBlocked: true },  // at a prompt
        { kind: 'claude', lastOutputAt: now - 60_000 },                  // parked
        { kind: 'shell', lastOutputAt: now },                            // not an agent
        { kind: 'ssh', lastOutputAt: now - 60_000 },                     // not an agent
      ],
      now,
    )
    expect(counts).toEqual({ running: 1, blocked: 1, awaiting: 0, monitoring: 0, idle: 1 })
  })

  it('counts a blocked agent as blocked even while its spinner is repainting', () => {
    // A pane paused at a permission prompt often produced output moments ago;
    // recency alone would call it "running" and hide the thing needing a human.
    const counts = summarizeAgentStates(
      [{ kind: 'claude', lastOutputAt: now, hookBlocked: true }],
      now,
    )
    expect(counts).toEqual({ running: 0, blocked: 1, awaiting: 0, monitoring: 0, idle: 0 })
  })

  it('is all zeroes with no panes', () => {
    expect(summarizeAgentStates([], now)).toEqual({ running: 0, blocked: 0, awaiting: 0, monitoring: 0, idle: 0 })
  })

  it('honors a custom busy window', () => {
    const panes = [{ kind: 'claude', lastOutputAt: now - 5000 }]
    expect(summarizeAgentStates(panes, now, 10_000).running).toBe(1)
    expect(summarizeAgentStates(panes, now, 1000).idle).toBe(1)
  })
})

describe('classifyAgentPane', () => {
  const now = 1_000_000

  it('never reports a live-but-undrawn pane as gone', () => {
    // The bug this exists for: an unvisited pane paints nothing, and the human
    // concluded — repeatedly — that no agent had started.
    expect(classifyAgentPane({ alive: true, painted: false, lastOutputAt: 0 }, now)).toBe('starting')
    expect(classifyAgentPane({ alive: false, painted: false, lastOutputAt: 0 }, now)).toBe('gone')
  })

  it('blocked beats recent output', () => {
    expect(
      classifyAgentPane({ alive: true, painted: true, lastOutputAt: now, hookBlocked: true }, now),
    ).toBe('blocked')
  })

  it('separates working from idle on the output window', () => {
    expect(classifyAgentPane({ alive: true, painted: true, lastOutputAt: now - 100 }, now)).toBe('working')
    expect(classifyAgentPane({ alive: true, painted: true, lastOutputAt: now - 60_000 }, now)).toBe('idle')
  })

  it('assumes drawn when paint is not tracked', () => {
    expect(classifyAgentPane({ alive: true, lastOutputAt: now - 60_000 }, now)).toBe('idle')
  })
})

describe('summarizeAgentStates ↔ classifyAgentPane', () => {
  const now = 1_000_000

  // A claude-KIND pane with no agent UI is usually not a booting agent — it's a
  // pane sitting at a shell prompt. Counting those as "running" is what put a
  // permanent phantom number in the status bar.
  it('does NOT count an unpainted pane as running', () => {
    const counts = summarizeAgentStates(
      [{ kind: 'claude', lastOutputAt: 0, painted: false }],
      now,
    )
    expect(counts).toEqual({ running: 0, blocked: 0, awaiting: 0, monitoring: 0, idle: 1 })
  })

  it('still counts a painted agent that is streaming', () => {
    const counts = summarizeAgentStates(
      [{ kind: 'claude', lastOutputAt: now - 100, painted: true }],
      now,
    )
    expect(counts).toEqual({ running: 1, blocked: 0, awaiting: 0, monitoring: 0, idle: 0 })
  })

  // TRADE-OFF, recorded deliberately. A shell printing inside a claude-KIND
  // pane now counts as running, because output-recency is the only reliable
  // signal we have and an actively-working agent showing as IDLE is the worse
  // failure by far (it made the bar read "35 idle / 0 running" mid-response).
  //
  // The previous discriminator was `painted`, and it was wrong: Claude's UI
  // emits no box-drawing characters, so it reported every live agent as
  // unpainted. A quiet shell pane — the common case, sitting at a prompt — is
  // still idle. Only one that actively prints can inflate the count.
  it('counts recent output as working, even without a paint signal', () => {
    const counts = summarizeAgentStates(
      [{ kind: 'claude', lastOutputAt: now, painted: false }],
      now,
    )
    expect(counts.running).toBe(1)
  })
})

/**
 * Right after a restart, agents showed as "needs input" when nothing had
 * prompted anyone. Two causes, both fixed here.
 */
describe('blocked requires evidence, not silence', () => {
  const now = 1_000_000

  it('a freshly restored pane with no output is starting, never needs-input', () => {
    // The pool paces resumes and a big transcript takes time to reprint, so a
    // healthy restored pane is silent for a while.
    expect(
      classifyAgentPane({ alive: true, hasOutput: false, lastOutputAt: 0 }, now),
    ).toBe('starting')
  })

  it('stays starting even if a hook entry somehow exists for it', () => {
    // Nothing has run in this pane yet, so nothing in it can be waiting on a
    // human — whatever a stale signal claims.
    expect(
      classifyAgentPane(
        { alive: true, hasOutput: false, lastOutputAt: 0, hookBlocked: true },
        now,
      ),
    ).toBe('starting')
  })

  it('a restored pane counts as idle, not blocked, in the status bar tallies', () => {
    const counts = summarizeAgentStates(
      [
        { kind: 'claude', lastOutputAt: 0, painted: false },
        { kind: 'claude', lastOutputAt: 0, painted: false },
      ],
      now,
    )
    expect(counts.blocked).toBe(0)
  })

  it('still reports blocked once the pane HAS run and the hook fires', () => {
    expect(
      classifyAgentPane(
        { alive: true, hasOutput: true, painted: true, lastOutputAt: now - 60_000, hookBlocked: true },
        now,
      ),
    ).toBe('blocked')
  })
})

describe('isBlockingNotification', () => {
  // Claude Code fires ONE Notification event for two very different things.
  it('treats a permission prompt as blocking', () => {
    expect(isBlockingNotification('Claude needs your permission to use Bash')).toBe(true)
    expect(isBlockingNotification('Claude is waiting for your approval to edit src/index.ts')).toBe(true)
  })

  it('does NOT treat the idle nudge as blocking', () => {
    // This is the one that turned every agent amber a minute after a restart.
    expect(isBlockingNotification('Claude is waiting for your input')).toBe(false)
    expect(isBlockingNotification('claude is WAITING FOR YOUR INPUT')).toBe(false)
  })

  it('defaults to blocking when there is no message', () => {
    // Safe direction: over-report attention rather than swallow a real prompt.
    expect(isBlockingNotification(undefined)).toBe(true)
    expect(isBlockingNotification('')).toBe(true)
  })

  it('an AskUserQuestion is blocking too — it is the KIND that differs', () => {
    expect(isBlockingNotification('Claude needs your permission to use AskUserQuestion')).toBe(true)
  })
})

describe('isQuestionNotification', () => {
  // The founder's card read "Only you can approve this request · The request
  // did not include the command · why: a native permission prompt" for what was
  // an agent asking him a question. Nothing there is true of a question, and
  // none of it clears when you answer one.
  it('recognises AskUserQuestion behind the permission wording', () => {
    expect(isQuestionNotification('Claude needs your permission to use AskUserQuestion')).toBe(true)
  })

  it('leaves every real permission prompt alone', () => {
    for (const m of [
      'Claude needs your permission to use Bash',
      'Claude needs your permission to use Edit',
      'Claude is waiting for your approval to edit src/index.ts',
      'Claude is waiting for your input',
      undefined,
      '',
    ]) expect(isQuestionNotification(m)).toBe(false)
  })
})

/**
 * TASK X. An agent mid-conversation was counted as IDLE — "35 idle / 0 running"
 * while it was actively producing output. All three states are pinned together
 * here so they cannot collapse into one another again.
 */
describe('the three live states cannot collapse', () => {
  const now = 2_000_000

  it('recent output means WORKING, never idle', () => {
    expect(
      classifyAgentPane({ alive: true, hasOutput: true, lastOutputAt: now - 100 }, now),
    ).toBe('working')
  })

  it('WORKING wins even when the paint heuristic never fired', () => {
    // The actual regression: `painted` comes from box-drawing detection, and
    // Claude's current UI emits none — so a working agent had painted:false and
    // fell through to 'starting', which the tallies count as idle.
    expect(
      classifyAgentPane(
        { alive: true, hasOutput: true, painted: false, lastOutputAt: now - 100 },
        now,
      ),
    ).toBe('working')
  })

  it('silence past the window means IDLE', () => {
    expect(
      classifyAgentPane({ alive: true, hasOutput: true, painted: true, lastOutputAt: now - 60_000 }, now),
    ).toBe('idle')
  })

  it('a hook notification means BLOCKED, even mid-output', () => {
    expect(
      classifyAgentPane(
        { alive: true, hasOutput: true, painted: true, lastOutputAt: now - 100, hookBlocked: true },
        now,
      ),
    ).toBe('blocked')
  })

  it('the tallies agree with the classifier', () => {
    const counts = summarizeAgentStates(
      [
        { kind: 'claude', lastOutputAt: now - 100, painted: false }, // working
        { kind: 'claude', lastOutputAt: now - 60_000, painted: true }, // idle
        { kind: 'claude', lastOutputAt: now - 100, painted: true, hookBlocked: true }, // blocked
      ],
      now,
    )
    expect(counts).toEqual({ running: 1, blocked: 1, awaiting: 0, monitoring: 0, idle: 1 })
  })
})

describe('isResumeIdleNudge — relaunch must not rain notifications', () => {
  // Every revived `claude --resume` fires the same "waiting for your input"
  // Notification hook ~60s after boot as a genuinely stalled agent. One app
  // relaunch with a fleet = one notification per pane, none of which the
  // human asked anything. The nudge is a resume ECHO while the pane is young.
  const now = 1_000_000_000
  const justBooted = now - 90_000 // ~90s ago — inside the suppress window
  const longRunning = now - 60 * 60_000

  it('suppresses the idle nudge from a freshly-resumed pane', () => {
    expect(isResumeIdleNudge('Claude is waiting for your input', justBooted, now)).toBe(true)
  })

  it('lets the same nudge through once the pane has real tenure', () => {
    expect(isResumeIdleNudge('Claude is waiting for your input', longRunning, now)).toBe(false)
  })

  it('NEVER suppresses a permission prompt, whatever the timing', () => {
    expect(isResumeIdleNudge('Claude needs your permission to use Bash', justBooted, now)).toBe(false)
    // No message at all is treated as blocking (the safe direction) — so it
    // must surface too.
    expect(isResumeIdleNudge(undefined, justBooted, now)).toBe(false)
  })

  it('treats an unknown pane (no spawn stamp) as not suppressible', () => {
    expect(isResumeIdleNudge('Claude is waiting for your input', null, now)).toBe(false)
  })
})

/**
 * #93 — the fourth live state. An agent that ends its turn asking you a
 * question is neither `working` (its turn is over) nor `blocked` (nothing is
 * paused at a prompt) nor `idle` (something IS owed). It is `awaiting`.
 *
 * The guard that must survive this feature: `isBlockingNotification` is
 * unchanged, so the ~60s idle nudge still does NOT mark a pane blocked. The
 * fix is a new state, not a weaker guard — these tests assert both halves.
 */
describe('awaiting — a turn that ended on a question', () => {
  const now = 3_000_000

  it('a quiet pane whose last turn asked something is AWAITING, not idle', () => {
    expect(
      classifyAgentPane(
        { alive: true, hasOutput: true, painted: true, lastOutputAt: now - 60_000, hookAwaiting: true },
        now,
      ),
    ).toBe('awaiting')
  })

  it('a quiet pane whose last turn did NOT ask is still idle', () => {
    expect(
      classifyAgentPane(
        { alive: true, hasOutput: true, painted: true, lastOutputAt: now - 60_000 },
        now,
      ),
    ).toBe('idle')
  })

  it('survives the paint heuristic never firing (Claude draws no frame chars)', () => {
    // The trap that once buried every live agent in 'starting'. `awaiting` sits
    // ABOVE the painted check for exactly this reason.
    expect(
      classifyAgentPane(
        { alive: true, hasOutput: true, painted: false, lastOutputAt: now - 60_000, hookAwaiting: true },
        now,
      ),
    ).toBe('awaiting')
  })

  it('BLOCKED still outranks awaiting — a permission prompt is the louder fact', () => {
    expect(
      classifyAgentPane(
        {
          alive: true,
          hasOutput: true,
          painted: true,
          lastOutputAt: now - 60_000,
          hookBlocked: true,
          hookAwaiting: true,
        },
        now,
      ),
    ).toBe('blocked')
  })

  it('WORKING outranks awaiting while the closing paragraph is still painting', () => {
    // The Stop hook fires before the last bytes land; two seconds of 'working'
    // then settling to 'awaiting' is honest, and never the reverse.
    expect(
      classifyAgentPane(
        { alive: true, hasOutput: true, lastOutputAt: now - 100, hookAwaiting: true },
        now,
      ),
    ).toBe('working')
  })

  it('a pane that has never produced output cannot be awaiting', () => {
    // Same rule as blocked: nothing has run, so nothing can be owed.
    expect(
      classifyAgentPane({ alive: true, hasOutput: false, lastOutputAt: 0, hookAwaiting: true }, now),
    ).toBe('starting')
  })

  it('a dead pane is gone, whatever it last asked', () => {
    expect(
      classifyAgentPane({ alive: false, hasOutput: true, lastOutputAt: 0, hookAwaiting: true }, now),
    ).toBe('gone')
  })

  it('the tallies count it apart from blocked AND from idle', () => {
    const counts = summarizeAgentStates(
      [
        { kind: 'claude', lastOutputAt: now - 100, painted: true }, // working
        { kind: 'claude', lastOutputAt: now - 60_000, painted: true }, // idle
        { kind: 'claude', lastOutputAt: now - 60_000, painted: true, hookBlocked: true }, // blocked
        { kind: 'claude', lastOutputAt: now - 60_000, painted: true, hookAwaiting: true }, // asked
      ],
      now,
    )
    expect(counts).toEqual({ running: 1, blocked: 1, awaiting: 1, monitoring: 0, idle: 1 })
  })

  // THE HARD CONSTRAINT. The 60s "waiting for your input" nudge fires for every
  // parked agent; honouring it would mark all finished work as needing
  // attention. Adding `awaiting` must not have relaxed this by a hair.
  it('the idle nudge is STILL not a blocking notification', () => {
    expect(isBlockingNotification('Claude is waiting for your input')).toBe(false)
    expect(isBlockingNotification('Claude is waiting for user input')).toBe(false)
  })

  it('a permission prompt is STILL blocking', () => {
    expect(isBlockingNotification('Claude needs your permission to use Bash')).toBe(true)
    expect(isBlockingNotification(undefined)).toBe(true)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// #100 — the latch clears on a resume, but only on EVIDENCE of one.
//
// Claude Code fires no hook when a permission prompt is ANSWERED; only ending
// the turn does. So the Notification latch held for the whole rest of a turn
// and panes read `blocked` while visibly streaming. The fix of record is the
// PostToolUse hook (pty-manager.clearAgentBlockedOnToolUse); this describe
// covers the FALLBACK, whose constants are measured — see the derivation on
// RESUME_EVIDENCE_BYTES in agent-busy.ts.
//
// The measurement that shapes every case below: a pane PARKED at a real
// permission prompt in claude 2.1.221 is not silent. It blinks `⏺`↔` ` every
// ~0.61s at 48–50 bytes a repaint — 101.5 / 120.0 / 130.0 B/s across three
// instrumented runs, never a gap longer than 1.21s. Recency therefore cannot
// tell parked from working, which is why `hookBlocked` is still tested FIRST.
// Only volume can: a resumed pane ran 266–11 527 B/s.
describe('#100 — a latch answered is a latch cleared', () => {
  const now = 1_000_000
  const blockedAt = now - 30_000 // parked well past the settling window
  const parked = { alive: true as const, hasOutput: true, painted: true, hookBlocked: true }

  // Parked pane's own blink over a 5s window: ~130 B/s x 5s at the measured
  // ceiling = 650. Nothing near the 5 000 threshold.
  const BLINK_5S = 650

  it('notification then SUSTAINED output → working (the reported bug)', () => {
    // A streaming agent produced 36 314 bytes in the 5s window it was measured
    // over; anything at that volume is a pane doing work, not a blinking dot.
    expect(
      classifyAgentPane(
        {
          ...parked,
          lastOutputAt: now - 100,
          hookBlockedAt: blockedAt,
          recentOutputBytes: 36_314,
        },
        now,
      ),
    ).toBe('working')
  })

  it('notification then SILENCE → still blocked (the #94-era regression guard)', () => {
    expect(
      classifyAgentPane(
        { ...parked, lastOutputAt: now - 60_000, hookBlockedAt: blockedAt, recentOutputBytes: 0 },
        now,
      ),
    ).toBe('blocked')
  })

  it('notification then a BRIEF SPINNER TAIL → blocked through the settling window', () => {
    // The dialog's own paint is a burst (~1 080 B inside 200ms) and a spinner
    // tail follows it. Neither means anyone answered, so neither may promote
    // the pane — per the ordering rationale at classifyAgentPane.
    const justNotified = now - 500 // inside RESUME_SETTLE_MS
    expect(
      classifyAgentPane(
        {
          ...parked,
          lastOutputAt: now - 50,
          hookBlockedAt: justNotified,
          // Even a volume that WOULD clear the latch later cannot clear it here.
          recentOutputBytes: RESUME_EVIDENCE_BYTES * 2,
        },
        now,
      ),
    ).toBe('blocked')
  })

  it('the blink of a parked pane can never reach the threshold', () => {
    // The whole fix rests on this margin: 650 vs 5 000, ~7.7x. Measured
    // parked rate would have to grow an order of magnitude to cross it.
    expect(BLINK_5S).toBeLessThan(RESUME_EVIDENCE_BYTES)
    expect(
      classifyAgentPane(
        {
          ...parked,
          lastOutputAt: now - 100, // blinked 100ms ago — recency says "working"
          hookBlockedAt: blockedAt,
          recentOutputBytes: BLINK_5S,
        },
        now,
      ),
    ).toBe('blocked')
  })

  it('a latch with no timestamp behaves exactly as it always did', () => {
    // Panes latched before hookBlockedAt was tracked must not be guessed about.
    expect(
      classifyAgentPane(
        { ...parked, lastOutputAt: now - 100, recentOutputBytes: 1_000_000 },
        now,
      ),
    ).toBe('blocked')
    expect(hasResumedSinceBlock({ alive: true, lastOutputAt: 0, recentOutputBytes: 1e6 }, now)).toBe(
      false,
    )
  })

  it('the status-bar tallies move with it — no pane is blocked and running at once', () => {
    const counts = summarizeAgentStates(
      [
        // answered and streaming: counts as running, not blocked
        {
          kind: 'claude',
          lastOutputAt: now - 100,
          painted: true,
          hookBlocked: true,
          hookBlockedAt: blockedAt,
          recentOutputBytes: 36_314,
        },
        // genuinely parked, blinking: still blocked
        {
          kind: 'claude',
          lastOutputAt: now - 100,
          painted: true,
          hookBlocked: true,
          hookBlockedAt: blockedAt,
          recentOutputBytes: BLINK_5S,
        },
      ],
      now,
    )
    expect(counts).toEqual({ running: 1, blocked: 1, awaiting: 0, monitoring: 0, idle: 0 })
  })
})

// ─────────────────────────────────────────────────────────────────────────
// #102 — THE INVARIANT. Not a set of cases: a statement about every state.
//
// The guard and the display must answer the same question the same way. They
// used to be two implementations — `hookBusy || now - lastOutputAt < windowMs`
// for quit, classifyAgentPane for the UI — and they disagreed, so quit reported
// "1 agent running" with nothing on screen running. #93, #94, #100 and #102 are
// all this family: agent state inferred in more than one place from terminal
// bytes. Adding a second opinion is what these tests exist to make fail.
describe('#102 — the guard and the display cannot contradict each other', () => {
  const now = 1_000_000

  /** Facts that produce each state classifyAgentPane can return. Every state
   *  must appear here — the exhaustiveness check below fails if one is added
   *  to the union and not covered, so a new state can't slip past the guard. */
  const FACTS: Record<ClassifiedAgentState, AgentPaneFacts> = {
    working: { alive: true, hasOutput: true, painted: true, lastOutputAt: now - 100 },
    blocked: {
      alive: true,
      hasOutput: true,
      painted: true,
      lastOutputAt: now - 60_000,
      hookBlocked: true,
    },
    awaiting: {
      alive: true,
      hasOutput: true,
      painted: true,
      lastOutputAt: now - 60_000,
      hookAwaiting: true,
    },
    idle: { alive: true, hasOutput: true, painted: true, lastOutputAt: now - 60_000 },
    starting: { alive: true, hasOutput: false, lastOutputAt: 0 },
    gone: { alive: false, hasOutput: true, lastOutputAt: now - 100 },
  }

  const ALL_STATES = Object.keys(FACTS) as ClassifiedAgentState[]

  it('covers every state the classifier can produce', () => {
    // If this fails, a state was added without deciding what quit does about
    // it — which is exactly how the two classifiers drifted apart.
    for (const [state, facts] of Object.entries(FACTS)) {
      expect(classifyAgentPane(facts, now)).toBe(state)
    }
    expect(ALL_STATES.sort()).toEqual(
      ['awaiting', 'blocked', 'gone', 'idle', 'starting', 'working'].sort(),
    )
  })

  it('THE INVARIANT: the guard busies exactly the states the UI shows as needing you', () => {
    for (const state of ALL_STATES) {
      const guard = isAgentBusy('claude', FACTS[state], now)
      // The guard's answer IS the displayed state's answer — one derivation,
      // no second opinion. Stated as an equality rather than a list of cases
      // so it holds for states that don't exist yet.
      expect({ state, guard }).toEqual({ state, guard: isBusyAgentState(state) })
    }
  })

  it('no pane is ever "busy" while the UI shows it doing nothing', () => {
    // The founder's report, as an assertion: a state that reads as inert on
    // screen must never be what blocks a quit.
    for (const state of ['idle', 'starting', 'gone'] as AgentPaneState[]) {
      expect(isAgentBusy('claude', FACTS[state], now)).toBe(false)
    }
  })

  it('and nothing in flight is ever lost silently', () => {
    // The converse, which matters just as much: a pane the UI shows as
    // working or blocked must always stop a quit to ask.
    for (const state of ['working', 'blocked'] as AgentPaneState[]) {
      expect(isAgentBusy('claude', FACTS[state], now)).toBe(true)
    }
  })

  it('the tallies agree with the guard, pane for pane', () => {
    // Third consumer, same source. The status bar cannot say "0 running" while
    // quit counts one, because both now read classifyAgentPane's answer.
    const states = ALL_STATES.map((s) => classifyAgentPane(FACTS[s], now))
    const counts = tallyAgentStates(states)
    const guarded = ALL_STATES.filter((s) => isAgentBusy('claude', FACTS[s], now)).length
    expect(counts.running + counts.blocked).toBe(guarded)
  })

  it('holds under a custom window too — one window, or a fourth way to drift', () => {
    for (const windowMs of [500, AGENT_BUSY_WINDOW_MS, 30_000]) {
      for (const state of ALL_STATES) {
        const displayed = classifyAgentPane(FACTS[state], now, windowMs)
        expect(isAgentBusy('claude', FACTS[state], now, windowMs)).toBe(
          isBusyAgentState(displayed),
        )
      }
    }
  })
})

// ─────────────────────────────────────────────────────────────────────────
// D30 — truthful state for resumed and monitoring agents.
describe('D30: a resumed agent that paints nothing settles out of starting', () => {
  const now = 5_000_000
  const quietUnpainted: AgentPaneFacts = { alive: true, hasOutput: true, painted: false, lastOutputAt: now - 60_000 }

  it('without proof it is starting; with a ready prompt it is idle', () => {
    expect(classifyAgentPane(quietUnpainted, now)).toBe('starting')
    expect(classifyAgentPane({ ...quietUnpainted, promptReady: true }, now)).toBe('idle')
    expect(classifyAgentPane({ alive: true, hasOutput: false, lastOutputAt: 0, promptReady: true }, now)).toBe('idle')
  })

  it('a ready prompt never shadows facts: working, blocked and awaiting still win', () => {
    expect(classifyAgentPane({ ...quietUnpainted, promptReady: true, lastOutputAt: now - 100 }, now)).toBe('working')
    expect(classifyAgentPane({ ...quietUnpainted, promptReady: true, hookBlocked: true }, now)).toBe('blocked')
    expect(classifyAgentPane({ ...quietUnpainted, promptReady: true, hookAwaiting: true }, now)).toBe('awaiting')
  })

  it('isPromptReady: any positive evidence; foreground ownership needs maturity AND quiet', () => {
    const quiet = { quietMs: 60_000 }
    expect(isPromptReady(quiet)).toBe(false)
    expect(isPromptReady({ ...quiet, inputDelivered: true })).toBe(true)
    expect(isPromptReady({ ...quiet, humanTyped: true })).toBe(true)
    expect(isPromptReady({ ...quiet, hookSeen: true })).toBe(true)
    expect(isPromptReady({ ...quiet, paintedQuietMs: PROMPT_READY_QUIET_MS })).toBe(true)
    expect(isPromptReady({ ...quiet, paintedQuietMs: PROMPT_READY_QUIET_MS - 1 })).toBe(false)
    expect(isPromptReady({ ...quiet, foregroundOwnedMs: PROMPT_READY_FG_MS })).toBe(true)
    expect(isPromptReady({ ...quiet, foregroundOwnedMs: PROMPT_READY_FG_MS - 1 })).toBe(false)
    // Owning the terminal while still printing its reprint is not a ready prompt.
    expect(isPromptReady({ foregroundOwnedMs: 10_000, quietMs: PROMPT_READY_QUIET_MS - 1 })).toBe(false)
    expect(isPromptReady({ foregroundOwnedMs: null, quietMs: 60_000 })).toBe(false)
  })

  it('settleAgentState: starting times out to unknown; idle with background work is monitoring', () => {
    expect(settleAgentState('starting', { now, startedAt: now - STARTING_TIMEOUT_MS + 1 })).toBe('starting')
    expect(settleAgentState('starting', { now, startedAt: now - STARTING_TIMEOUT_MS })).toBe('unknown')
    expect(settleAgentState('idle', { now, startedAt: 0, monitoring: true })).toBe('monitoring')
    expect(settleAgentState('idle', { now, startedAt: 0 })).toBe('idle')
    // Background work never hides a fact that needs the human, or real work.
    for (const s of ['working', 'blocked', 'awaiting', 'gone'] as const) {
      expect(settleAgentState(s, { now, startedAt: 0, monitoring: true })).toBe(s)
    }
  })

  it('tallies count monitoring as live, apart from idle; unknown stays out of the live tallies', () => {
    const c = tallyAgentStates(['monitoring', 'monitoring', 'idle', 'unknown', 'starting', 'working'])
    expect(c).toEqual({ running: 1, blocked: 0, awaiting: 0, monitoring: 2, idle: 3 })
  })

  it('the quit guard is unchanged: neither settled state is busy', () => {
    expect(isBusyAgentState('monitoring')).toBe(false)
    expect(isBusyAgentState('unknown')).toBe(false)
  })
})
