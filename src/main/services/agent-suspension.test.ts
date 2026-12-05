import { describe, it, expect } from 'vitest'
import {
  HUMAN_DEMAND_IDLE_FLOOR_MS,
  pickSuspensionCandidates,
  refusalHistogram,
  suspensionFloorMs,
  suspensionOrder,
  SUSPEND_IDLE_FLOOR_MS,
  SUSPEND_MAX_PER_SWEEP,
  type SuspensionRow,
} from './agent-suspension'

/**
 * The live-agent budget's brain. The feature shipped as UI copy with no code
 * behind it (47 claudes vs a budget of 16); these lock the semantics the copy
 * promised: LRU IDLE agents suspend beyond the budget, nothing visible, busy,
 * or unresumable is ever touched, and 0 disables.
 *
 * And, since fleet continuity s1: nothing that OWES anything is touched
 * either. This sweep used to decide on `lastOutputAt` alone — the keystroke
 * clock — which is how it retired a reviewer owing three rulings and left the
 * lane behind her blocked for 2 h 15 m.
 */

const NOW = 1_000_000_000
const IDLE = NOW - SUSPEND_IDLE_FLOOR_MS - 1000 // comfortably past the floor
/** pty-manager stamps lastVisibleAt at SPAWN, so 0 is not a state production
 *  can produce — an unrevealed pane wears its creation time. The old `0`
 *  default here is what made #103 look like "never-visible sorts first". */
const SPAWNED = NOW - 60 * 60_000

function agent(over: Partial<SuspensionRow> & { sessionId: string }): SuspensionRow {
  return {
    kind: 'claude',
    visible: false,
    lastVisibleAt: SPAWNED,
    lastOutputAt: IDLE,
    busy: false,
    suspended: false,
    resumable: true,
    // Owes nothing, and we know it. Production fills this from
    // `agent-gc.evaluatePane`; a row without it fails closed (see the
    // obligations block below), so the default here is the explicit `[]`.
    obligations: [],
    ...over,
  }
}

describe('pickSuspensionCandidates', () => {
  it('does nothing when both knobs are 0 — disabled means disabled', () => {
    const rows = Array.from({ length: 40 }, (_, i) => agent({ sessionId: `s${i}` }))
    expect(
      pickSuspensionCandidates(rows, { liveAgentBudget: 0, idleSuspendMinutes: 0 }, NOW),
    ).toEqual([])
  })

  it('suspends down to the budget, least-recently-VISIBLE first', () => {
    const rows = [
      agent({ sessionId: 'recently-seen', lastVisibleAt: NOW - 1000 }),
      agent({ sessionId: 'seen-yesterday', lastVisibleAt: NOW - 86_400_000 }),
      agent({ sessionId: 'spawned-10min-ago', lastVisibleAt: NOW - 600_000 }),
    ]
    const picks = pickSuspensionCandidates(rows, { liveAgentBudget: 1, idleSuspendMinutes: 0 }, NOW)
    // Two must go to reach the budget; the one the human saw a second ago
    // stays. The pane the human abandoned yesterday goes before the delegated
    // pane spawned ten minutes ago — spawn time IS this key's starting value.
    expect(picks).toEqual(['seen-yesterday', 'spawned-10min-ago'])
  })

  it('does NOT put a freshly agent-spawned pane at the front of the queue', () => {
    // #103 read the `0 = never` comment as "delegated panes suspend first".
    // Production never produces 0: pty-manager stamps lastVisibleAt at spawn,
    // so the newest delegated pane is the LAST thing this picker reaches for.
    // Measured against the running app — an agent-spawned pane nobody clicked
    // outlived 12 minutes and 8 suspensions with the fleet pinned at budget.
    const rows = [
      ...Array.from({ length: 4 }, (_, i) =>
        agent({ sessionId: `human-opened-${i}`, lastVisibleAt: NOW - (i + 2) * 60_000 }),
      ),
      agent({ sessionId: 'just-delegated', lastVisibleAt: NOW - 1000, lastOutputAt: IDLE }),
    ]
    const picks = pickSuspensionCandidates(rows, { liveAgentBudget: 4, idleSuspendMinutes: 0 }, NOW)
    expect(picks).not.toContain('just-delegated')
  })

  it('a pane woken by queued input carries its SUSPEND-time stamp, not a fresh one', () => {
    // The measured decay path (#103): only a reveal re-stamps lastVisibleAt,
    // so a delegated pane woken by workspace.agents.queueInput re-enters the
    // live pool wearing the timestamp it was suspended at — and is picked
    // again ahead of panes the human has actually looked at since.
    const rows = [
      agent({ sessionId: 'woken-by-queue', lastVisibleAt: NOW - 30 * 60_000 }),
      agent({ sessionId: 'human-opened-since', lastVisibleAt: NOW - 5 * 60_000 }),
    ]
    const picks = pickSuspensionCandidates(rows, { liveAgentBudget: 1, idleSuspendMinutes: 0 }, NOW)
    expect(picks).toEqual(['woken-by-queue'])
  })

  it('never touches a visible, busy, unresumable, or freshly-active pane', () => {
    const rows = [
      agent({ sessionId: 'on-screen', visible: true }),
      agent({ sessionId: 'mid-response', busy: true }),
      agent({ sessionId: 'no-session-id', resumable: false }),
      agent({ sessionId: 'just-spoke', lastOutputAt: NOW - 10_000 }), // under the idle floor
      agent({ sessionId: 'fair-game' }),
    ]
    const picks = pickSuspensionCandidates(rows, { liveAgentBudget: 1, idleSuspendMinutes: 0 }, NOW)
    // Only the eligible one is picked, even though the budget wants four gone:
    // protecting work always beats hitting the number.
    expect(picks).toEqual(['fair-game'])
  })

  it('already-suspended panes cost nothing and satisfy the budget', () => {
    const rows = [
      agent({ sessionId: 'a' }),
      agent({ sessionId: 'b', suspended: true }),
      agent({ sessionId: 'c', suspended: true }),
    ]
    // Live count is 1 (a), already within budget 1 → nothing to do.
    expect(
      pickSuspensionCandidates(rows, { liveAgentBudget: 1, idleSuspendMinutes: 0 }, NOW),
    ).toEqual([])
  })

  it('idleSuspendMinutes suspends on time alone, budget or none', () => {
    const rows = [
      agent({ sessionId: 'idle-3h', lastOutputAt: NOW - 3 * 3_600_000 }),
      agent({ sessionId: 'idle-2min', lastOutputAt: NOW - 2 * 60_000 }),
    ]
    const picks = pickSuspensionCandidates(
      rows,
      { liveAgentBudget: 0, idleSuspendMinutes: 30 },
      NOW,
    )
    expect(picks).toEqual(['idle-3h'])
  })

  it('converges over sweeps rather than storming — per-sweep cap', () => {
    const rows = Array.from({ length: 40 }, (_, i) => agent({ sessionId: `s${i}` }))
    const picks = pickSuspensionCandidates(rows, { liveAgentBudget: 4, idleSuspendMinutes: 0 }, NOW)
    expect(picks.length).toBe(SUSPEND_MAX_PER_SWEEP)
  })
})

describe('pickSuspensionCandidates: obligations', () => {
  /** An hour idle: past a 45-minute cap as well as the budget's 5-minute floor. */
  const HOUR_IDLE = NOW - 60 * 60_000
  const debt = (sessionId: string, ...obligations: string[]) => agent({ sessionId, obligations, lastOutputAt: HOUR_IDLE })

  it('THE TEST FROM THE BRIEF: an agent with an unanswered question is not retired at its cap; one with nothing outstanding is', () => {
    const rows = [
      debt('owes-a-ruling', 'unanswered-handoff: review 9f3a from Leo H. is still open'),
      debt('owes-nothing'),
    ]
    // Both are an hour idle — past the 45-minute cap — and both are LRU-eligible.
    const picks = pickSuspensionCandidates(rows, { liveAgentBudget: 0, idleSuspendMinutes: 45 }, NOW)
    expect(picks).toEqual(['owes-nothing'])
  })

  it('holds a pane open for each kind of debt the fleet can be waiting on', () => {
    const rows = [
      debt('owes-a-reply', 'unanswered-handoff: delegation 1a2b is still open'),
      debt('owes-a-lane-move', 'open-lane: owes the next move on lane 180/fleet-continuity as reviewer (reviewing)'),
      debt('holds-unstaged-work', 'unstaged-work: uncommitted changes in its working tree'),
      debt('owes-an-obligation', 'open-obligation: owes verify on assignment a1 (active)'),
      debt('free'),
    ]
    expect(pickSuspensionCandidates(rows, { liveAgentBudget: 0, idleSuspendMinutes: 45 }, NOW)).toEqual(['free'])
  })

  it('the BUDGET does not override a debt — it suspends fewer panes instead', () => {
    const rows = [
      debt('owes-a-ruling', 'unanswered-handoff: review 9f3a is still open'),
      debt('free-1'),
      debt('free-2'),
    ]
    // Budget 0 live agents: the picker wants all three gone and still may not
    // have the one that owes a ruling.
    const picks = pickSuspensionCandidates(rows, { liveAgentBudget: 1, idleSuspendMinutes: 0 }, NOW)
    expect(picks).toEqual(['free-1', 'free-2'])
    expect(picks).not.toContain('owes-a-ruling')
  })

  it('an obligated pane does not consume a slot from the per-sweep cap', () => {
    const owing = Array.from({ length: 30 }, (_, i) => debt(`owes-${i}`, 'unanswered-handoff: open'))
    const free = Array.from({ length: 30 }, (_, i) => debt(`free-${i}`))
    const picks = pickSuspensionCandidates([...owing, ...free], { liveAgentBudget: 1, idleSuspendMinutes: 0 }, NOW)
    expect(picks.length).toBe(SUSPEND_MAX_PER_SWEEP)
    expect(picks.every((id) => id.startsWith('free-'))).toBe(true)
  })

  it('fails CLOSED: a row whose obligations were never gathered is not suspended', () => {
    // `undefined` is a fact about the CALLER (the snapshot could not be built),
    // not about the agent. The rest of GC fails closed on an unreadable ledger
    // and so does this: a missed budget target costs memory, a wrong suspend
    // costs a blocked lane.
    const rows = [agent({ sessionId: 'ungathered', obligations: undefined, lastOutputAt: HOUR_IDLE }), debt('known-free')]
    expect(pickSuspensionCandidates(rows, { liveAgentBudget: 1, idleSuspendMinutes: 0 }, NOW)).toEqual(['known-free'])
  })

  it('still does nothing at all when both knobs are 0, debt or no debt', () => {
    const rows = [debt('free'), debt('owing', 'open-lane: x')]
    expect(pickSuspensionCandidates(rows, { liveAgentBudget: 0, idleSuspendMinutes: 0 }, NOW)).toEqual([])
  })
})


it('makes room for a wake at budget=1 without treating target zero as disabled', () => {
  const rows = [agent({ sessionId: 'old' })]
  expect(pickSuspensionCandidates(rows, { liveAgentBudget: 1, idleSuspendMinutes: 0 }, NOW, 1)).toEqual(['old'])
})

// 191: `[budget] sweep live=60 budget=60 incoming=1 candidates=0` while 226 panes
// had been idle over 8 days. The founder's PM was refused behind them.
describe('human demand', () => {
  const DAY = 86_400_000
  const BUDGET = { liveAgentBudget: 60, idleSuspendMinutes: 0 }
  /** His fleet's shape: 60 live, every idle one holding SOME protection. */
  const fleet = () => Array.from({ length: 60 }, (_, i) => agent({
    sessionId: `s${i}`,
    lastVisibleAt: NOW - (i + 1) * DAY / 4,
    lastOutputAt: NOW - 8 * DAY,
    obligations: [i % 2 ? 'unstaged-work: uncommitted changes in shared working tree (244 panes)' : 'unanswered-handoff: review from PM'],
  }))

  it('the background still refuses every owing pane — the founder log, reproduced', () => {
    expect(pickSuspensionCandidates(fleet(), BUDGET, NOW, 1)).toEqual([])
    expect(pickSuspensionCandidates(fleet(), BUDGET, NOW, 1, 'background')).toEqual([])
  })

  it('a human ask evicts exactly one: the least recently seen idle pane', () => {
    // s59 was last on screen 15 days ago — the oldest.
    expect(pickSuspensionCandidates(fleet(), BUDGET, NOW, 1, 'human')).toEqual(['s59'])
  })

  it('a pane that owes nothing goes before any pane that owes, whatever the LRU says', () => {
    const rows = fleet()
    rows[0] = { ...rows[0], obligations: [] } // the most recently seen, but free
    expect(pickSuspensionCandidates(rows, BUDGET, NOW, 1, 'human')).toEqual(['s0'])
  })

  it('never the pane on screen, never one mid-turn, never one that cannot resume — not even for a human', () => {
    const rows = [
      agent({ sessionId: 'focused', visible: true, lastVisibleAt: NOW - 30 * DAY, obligations: ['x'] }),
      agent({ sessionId: 'mid-turn', busy: true, lastVisibleAt: NOW - 29 * DAY, obligations: ['x'] }),
      agent({ sessionId: 'no-resume', resumable: false, lastVisibleAt: NOW - 28 * DAY, obligations: ['x'] }),
      agent({ sessionId: 'just-spoke', lastOutputAt: NOW - HUMAN_DEMAND_IDLE_FLOOR_MS + 1000, lastVisibleAt: NOW - 27 * DAY, obligations: ['x'] }),
      agent({ sessionId: 'idle-owing', lastVisibleAt: NOW - DAY, obligations: ['x'] }),
    ]
    expect(pickSuspensionCandidates(rows, { liveAgentBudget: 5, idleSuspendMinutes: 0 }, NOW, 1, 'human')).toEqual(['idle-owing'])
  })

  it('under budget a human ask evicts nothing', () => {
    expect(pickSuspensionCandidates(fleet().slice(0, 30), BUDGET, NOW, 1, 'human')).toEqual([])
  })
})

// 257 · the founder's fleet at 60/60: the picker offers what the archiver will take, and a lane pane woken by
// queued input (never revealed, so it wears an old lastVisibleAt) is not first in line while it is working.
describe('257 · picker and archiver agree; recent work is not first', () => {
  const H = 3_600_000
  it('a pane with human input inside 2 h is not offered to the budget', () => {
    const rows = [agent({ sessionId: 'touched', lastHumanInputAt: NOW - 30 * 60_000 }), agent({ sessionId: 'quiet', lastHumanInputAt: NOW - 7 * H })]
    expect(suspensionOrder(rows, SUSPEND_IDLE_FLOOR_MS, NOW, 'background', { reclaim: true }).map((r) => r.sessionId)).toEqual(['quiet'])
  })
  it('a delegated lane pane with recent output ranks after long-idle panes, whatever its lastVisibleAt', () => {
    const rows = [
      agent({ sessionId: 'lane', lastVisibleAt: NOW - 10 * H, lastOutputAt: NOW - 6 * 60_000 }),
      agent({ sessionId: 'idle', lastVisibleAt: NOW - 3 * H, lastOutputAt: NOW - 5 * H }),
    ]
    expect(suspensionOrder(rows, SUSPEND_IDLE_FLOOR_MS, NOW, 'background', { reclaim: true }).map((r) => r.sessionId)).toEqual(['idle', 'lane'])
  })
  it('a fleet of 60: the offer starts with long-untouched idle panes and never holds busy, visible or owing ones', () => {
    const rows: SuspensionRow[] = []
    for (let i = 0; i < 44; i++) rows.push(agent({ sessionId: `idle${i}`, lastVisibleAt: NOW - (20 - i / 4) * H, lastOutputAt: NOW - 3 * H, lastHumanInputAt: NOW - (5 + i / 4) * H }))
    for (let i = 0; i < 6; i++) rows.push(agent({ sessionId: `lane${i}`, lastVisibleAt: NOW - 30 * H, lastOutputAt: NOW - 8 * 60_000 }))
    for (let i = 0; i < 4; i++) rows.push(agent({ sessionId: `recent${i}`, lastHumanInputAt: NOW - 20 * 60_000 }))
    rows.push(agent({ sessionId: 'busy', busy: true }), agent({ sessionId: 'seen', visible: true }), agent({ sessionId: 'owes', obligations: [{ code: 'open-obligation', detail: 'x' }] as never }))
    for (let i = 0; i < 3; i++) rows.push(agent({ sessionId: `x${i}` }))
    expect(rows).toHaveLength(60)
    const order = suspensionOrder(rows, SUSPEND_IDLE_FLOOR_MS, NOW, 'background', { reclaim: true }).map((r) => r.sessionId)
    expect(order[0]).toMatch(/^idle/)
    expect(order.indexOf('lane0')).toBeGreaterThan(order.indexOf('idle43'))
    for (const never of ['busy', 'seen', 'owes', 'recent0']) expect(order).not.toContain(never)
  })
  it('r2: idle-timeout housekeeping and a human ask keep the plain LRU and the old offer', () => {
    const rows = [
      agent({ sessionId: 'lane', lastVisibleAt: NOW - 10 * H, lastOutputAt: NOW - 6 * 60_000 }),
      agent({ sessionId: 'touched', lastVisibleAt: NOW - 5 * H, lastOutputAt: NOW - 3 * H, lastHumanInputAt: NOW - 30 * 60_000 }),
      agent({ sessionId: 'idle', lastVisibleAt: NOW - 3 * H, lastOutputAt: NOW - 5 * H }),
    ]
    expect(suspensionOrder(rows, SUSPEND_IDLE_FLOOR_MS, NOW).map((r) => r.sessionId)).toEqual(['lane', 'touched', 'idle'])
    expect(suspensionOrder(rows, SUSPEND_IDLE_FLOOR_MS, NOW, 'human', { reclaim: true }).map((r) => r.sessionId)).toEqual(['lane', 'touched', 'idle'])
  })
  it('refusals are summarised for the log', () => {
    expect(refusalHistogram([
      { paneId: 'a', outcome: 'skipped', detail: 'kept', keeps: [{ code: 'monitor-or-loop', detail: '' }] },
      { paneId: 'b', outcome: 'skipped', detail: 'kept', keeps: [{ code: 'monitor-or-loop', detail: '' }, { code: 'keep-alive', detail: '' }] },
      { paneId: 'c', outcome: 'failed', detail: 'could not re-check: x' },
    ])).toBe('monitor-or-loop=2 keep-alive=1 failed=1')
  })
})

describe('257 r3 · the idle-timeout branch of the picker keeps its old offer', () => {
  it('budget disabled, idle timeout on: recent work and a recent touch are still offered, plain LRU', () => {
    const H = 3_600_000
    const rows = [
      agent({ sessionId: 'lane', lastVisibleAt: 1, lastOutputAt: NOW - 6 * 60_000 }),
      agent({ sessionId: 'touch', lastVisibleAt: 2, lastOutputAt: NOW - 3 * H, lastHumanInputAt: NOW - 30 * 60_000 }),
      agent({ sessionId: 'idle', lastVisibleAt: 3, lastOutputAt: NOW - 5 * H }),
    ]
    expect(pickSuspensionCandidates(rows, { liveAgentBudget: 0, idleSuspendMinutes: 5 }, NOW)).toEqual(['lane', 'touch', 'idle'])
  })
})


describe('308: a waiting spawn (demand `spawn`) puts idle agents to sleep to admit it', () => {
  const MIN = 60_000
  const prefs = { liveAgentBudget: 3, idleSuspendMinutes: 60 } // the background waits an hour here
  const rows = [
    agent({ sessionId: 'quiet', lastOutputAt: NOW - 31 * MIN, lastVisibleAt: SPAWNED }),
    agent({ sessionId: 'owes', lastOutputAt: NOW - 90 * MIN, lastVisibleAt: SPAWNED - 1, obligations: ['open-lane: owes the next move'] }),
    agent({ sessionId: 'answered', lastOutputAt: NOW - 2 * MIN, lastVisibleAt: SPAWNED - 2 }),
  ]

  it('idle past the slot floor (548; 669: 5 min) and owing nothing: offered; a debt or a recent answer: never', () => {
    expect(pickSuspensionCandidates(rows, prefs, NOW, 1, 'spawn')).toEqual(['quiet'])
    // The background alone would offer nothing here (an hour's floor); a human's ask yields the debt too (191).
    expect(pickSuspensionCandidates(rows, prefs, NOW, 1, 'background')).toEqual([])
    expect(new Set(pickSuspensionCandidates(rows, { ...prefs, liveAgentBudget: 1 }, NOW, 1, 'human'))).toEqual(new Set(['quiet', 'answered', 'owes']))
  })

  // 669 (PM ruling 20 Nov, measured on the founder's app: 33 of 45 queued pane-minutes had a plain idle pane idle 5–10 min
  // to take) supersedes 548 r2's 10 min: the slot floor is 5 min, for a spawn and a queued wake alike.
  it('669: the slot floor is 5 min: a pane idle 6 min is taken for a spawn or a queued wake; one idle 4 min never', () => {
    const defaults = { liveAgentBudget: 1, idleSuspendMinutes: 0 } // background floor 5 min
    const six = [agent({ sessionId: 'six', lastOutputAt: NOW - 6 * MIN })]
    const four = [agent({ sessionId: 'four', lastOutputAt: NOW - 4 * MIN })]
    expect(suspensionFloorMs(defaults, 'spawn')).toBe(5 * MIN)
    expect(suspensionFloorMs(defaults, 'queued')).toBe(5 * MIN)
    expect(pickSuspensionCandidates(six, defaults, NOW, 1, 'spawn')).toEqual(['six'])
    expect(pickSuspensionCandidates(six, defaults, NOW, 1, 'queued')).toEqual(['six'])
    expect(pickSuspensionCandidates(four, defaults, NOW, 1, 'spawn')).toEqual([])
    expect(pickSuspensionCandidates(four, defaults, NOW, 1, 'queued')).toEqual([])
    expect(suspensionOrder(rows, 5 * MIN, NOW, 'spawn', { reclaim: true }).map(r => r.sessionId)).toEqual(['quiet'])
  })

  it('the human window holds for a spawn: idle 31 min but typed in 9 min ago is never offered (r2; 548: 10 min, was 2 h)', () => {
    const typed = [agent({ sessionId: 'typed', lastOutputAt: NOW - 31 * MIN, lastHumanInputAt: NOW - 9 * MIN })]
    expect(pickSuspensionCandidates(typed, { liveAgentBudget: 1, idleSuspendMinutes: 0 }, NOW, 1, 'spawn')).toEqual([])
  })
})

describe('669 · rule 4: queued work takes an idle slot at 5 min, never a pane the human just typed in, owes work in, or is looking at', () => {
  const MIN = 60_000
  const prefs = { liveAgentBudget: 2, idleSuspendMinutes: 20 }
  it('RED on 928dfdcf: a reviewer\'s brief waking it at a full budget (queued demand) takes the pane idle 7 min; the founder\'s pane idle 7 min but typed in 4 min ago, a debt and the screen hold', () => {
    const rows = [
      agent({ sessionId: 'idle7', lastOutputAt: NOW - 7 * MIN }),
      agent({ sessionId: 'typed', lastOutputAt: NOW - 7 * MIN, lastHumanInputAt: NOW - 4 * MIN }),
      agent({ sessionId: 'owes', lastOutputAt: NOW - 7 * MIN, obligations: ['open-lane: owes the next move on lane x as integrator (reviewing)'] }),
      agent({ sessionId: 'seen', lastOutputAt: NOW - 7 * MIN, visible: true }),
    ]
    expect(pickSuspensionCandidates(rows, prefs, NOW, 1, 'queued')).toEqual(['idle7'])
    expect(pickSuspensionCandidates(rows, prefs, NOW, 1, 'spawn')).toEqual(['idle7'])
    // The idle timer's own pass is unchanged: 20 min.
    expect(pickSuspensionCandidates(rows, { ...prefs, liveAgentBudget: 0 }, NOW, 0, 'background')).toEqual([])
  })
})
