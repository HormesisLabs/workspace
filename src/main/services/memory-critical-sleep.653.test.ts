import { afterEach, describe, expect, it } from 'vitest'
import {
  awakeReasons, obligationScope, pickSuspensionCandidates, suspensionFloorMs, suspensionOrder, SUSPEND_IDLE_FLOOR_MS,
  SUSPEND_MAX_PER_SWEEP, type SuspensionRow,
} from './agent-suspension'
import { effectiveLiveAgentBudget, memoryBudgetTarget, memoryCriticalNow, setAgentAdmissionHold } from './memory-budget'
import { evaluateAgentForArchive, type ArchiveSignals, type ArchiveSnapshot } from './pane-archive'
import type { GcPane, GcSnapshot } from './agent-gc'

/**
 * 653 (18 Nov, BirdBite BigLead): memory went CRITICAL at 04:40Z (swap 9.7 GB). The founder's log (main.log 06:40–06:49
 * local) shows the budget at live=30 lowered to 22 offering only the 4 idle panes off screen, all refused
 * (live-state=2 monitor-or-loop=2 keep-alive=1 focused-tab=1 last-used-in-project=1 pending-messages=1); the picker never
 * offers a pane on screen, and agents.prune refused every pane "visible: on screen right now". So the lead closed 8 idle
 * panes and lost their warm contexts.
 *
 * Now, at critical memory only (critical pressure or 642's recovery window), the memory pass may sleep idle panes on
 * screen: they stay where they are, asleep, keep their messages, and wake on a click, a key or a message. Never a lead, a
 * pane with a pending card, a working agent or a pane typed in within 2 min; off screen first, the focused pane last.
 */

const NOW = Date.parse('2026-11-18T04:45:00Z')
const MIN = 60_000

afterEach(() => setAgentAdmissionHold([]))

// ── The picker at the founder's shape ─────────────────────────────────────

const row = (id: string, over: Partial<SuspensionRow> = {}): SuspensionRow => ({
  sessionId: id, kind: 'claude', visible: false, busy: false, suspended: false, resumable: true,
  lastVisibleAt: NOW - 60 * MIN, lastOutputAt: NOW - 30 * MIN, lastHumanInputAt: 0, obligations: [], ...over,
})

/** 30 live at 04:45Z: 4 idle off screen (the ones the log shows offered), the BirdBite tab on screen with its lead and
 *  8 idle workers (one the human is in), and 17 others awake for their own reasons. */
function fleet0445(): SuspensionRow[] {
  return [
    ...['off-1', 'off-2', 'off-3', 'off-4'].map((id, i) => row(id, { lastOutputAt: NOW - (40 + i) * MIN })),
    row('bb-lead', { visible: true, lastOutputAt: NOW - 20 * MIN }),
    ...Array.from({ length: 7 }, (_, i) => row(`bb-w${i + 1}`, { visible: true, lastOutputAt: NOW - (12 + i) * MIN, lastVisibleAt: NOW - i * MIN })),
    row('bb-focused', { visible: true, focused: true, lastOutputAt: NOW - 25 * MIN, lastVisibleAt: NOW }),
    row('bb-typed', { visible: true, lastOutputAt: NOW - 15 * MIN, lastHumanInputAt: NOW - MIN }),
    row('bb-busy', { visible: true, busy: true, lastOutputAt: NOW - 2_000 }),
    ...Array.from({ length: 8 }, (_, i) => row(`busy-${i}`, { busy: true, lastOutputAt: NOW - 3_000 })),
    ...Array.from({ length: 4 }, (_, i) => row(`fresh-${i}`, { lastOutputAt: NOW - 2 * MIN })),
    ...Array.from({ length: 3 }, (_, i) => row(`owes-${i}`, { obligations: ['open-lane: owes the next move on a lane'] })),
  ]
}

describe('653 · the budget picker at critical memory', () => {
  const rows = fleet0445()
  const budget = effectiveLiveAgentBudget(30, memoryBudgetTarget('red', rows.length))
  const prefs = { liveAgentBudget: budget, idleSuspendMinutes: 0 }
  const floor = suspensionFloorMs(prefs)

  it('the founder shape: 30 live, the memory target is 22', () => {
    expect(rows).toHaveLength(30)
    expect(budget).toBe(22)
  })

  it('plain red (no critical sample, no recovery window): the screen holds, as on 18 Nov (4 offered, all off screen)', () => {
    const offer = suspensionOrder(rows, floor, NOW, 'background', { reclaim: true }).map((r) => r.sessionId)
    expect(offer).toEqual(['off-1', 'off-2', 'off-3', 'off-4'])
    expect(awakeReasons(rows, floor, NOW)).toContain('visible=11')
  })

  it('critical: off screen first, then the idle panes on screen, the focused pane last; never busy, never typed in within 2 min', () => {
    const offer = suspensionOrder(rows, floor, NOW, 'background', { reclaim: true, critical: true }).map((r) => r.sessionId)
    expect(offer.slice(0, 4).sort()).toEqual(['off-1', 'off-2', 'off-3', 'off-4'])
    expect(offer.at(-1)).toBe('bb-focused')
    expect(offer).toEqual(expect.arrayContaining(['bb-lead', ...Array.from({ length: 7 }, (_, i) => `bb-w${i + 1}`)]))
    // The lead is offered: the picker cannot tell a lead; the archiver's `memory` rules keep it (below).
    expect(offer).not.toContain('bb-busy')
    expect(offer).not.toContain('bb-typed')
    expect(offer.filter((id) => id.startsWith('busy-') || id.startsWith('fresh-') || id.startsWith('owes-'))).toEqual([])
    expect(offer).toHaveLength(13)
    // One batch: the budget wants 8 (30 → 22); the picks follow the same order.
    const picks = pickSuspensionCandidates(rows, prefs, NOW, 0, 'background', { critical: true })
    expect(picks).toHaveLength(SUSPEND_MAX_PER_SWEEP)
    expect(picks).toEqual(offer.slice(0, SUSPEND_MAX_PER_SWEEP))
  })

  it('critical: the awake histogram has no "visible" bucket, and the obligations are read for panes on screen', () => {
    expect(awakeReasons(rows, floor, NOW, 'background', { critical: true })).not.toContain('visible=')
    expect(awakeReasons(rows, floor, NOW, 'background', { critical: true })).toContain('recent-human-input=1')
    const scope = obligationScope(rows, prefs, NOW, 'background', { critical: true })
    expect(scope.has('bb-w1')).toBe(true)
    expect(obligationScope(rows, prefs, NOW, 'background').has('bb-w1')).toBe(false)
  })

  it('only a background reclaim: a waiting spawn, a queued wake or a human ask never takes the screen', () => {
    for (const demand of ['spawn', 'queued', 'human'] as const) {
      const offer = suspensionOrder(rows, SUSPEND_IDLE_FLOOR_MS, NOW, demand, { reclaim: true, critical: true }).map((r) => r.sessionId)
      expect(offer.some((id) => id.startsWith('bb-')), demand).toBe(false)
    }
    // Idle-timer housekeeping (no reclaim) never does either.
    expect(suspensionOrder(rows, floor, NOW, 'background', { critical: true }).some((r) => r.visible)).toBe(false)
  })
})

describe('653 · memoryCriticalNow: critical pressure or the recovery window, never plain warn', () => {
  it('reads the agent admission holds the governor sets each sample', () => {
    expect(memoryCriticalNow()).toBeNull()
    setAgentAdmissionHold([{ signal: 'pressure-critical', detail: 'kernel memory pressure is critical' }])
    expect(memoryCriticalNow()).toBe('kernel memory pressure is critical')
    setAgentAdmissionHold([{ signal: 'recovery-window', detail: 'recovering from critical memory pressure at 04:40Z' }])
    expect(memoryCriticalNow()).toContain('recovering')
    setAgentAdmissionHold([{ signal: 'stale-governor', detail: 'no memory sample for 90 s' }])
    expect(memoryCriticalNow()).toBeNull()
  })
})

// ── The archive policy's `memory` rules ───────────────────────────────────

function pane(id: string, o: Partial<GcPane> = {}): GcPane {
  return {
    paneId: id, sessionId: `s-${id}`, tabId: 't-bb', kind: 'claude', title: id, projectId: 'bb', group: 'Backend',
    state: 'idle', suspended: false, visible: true, pinned: false, conversationId: `conv-${id}`,
    lastAgentOutputAt: NOW - 30 * MIN, lastHumanInputAt: 0, lastOutputAt: NOW - 30 * MIN, ...o,
  }
}

function snap(panes: GcPane[], signals: Record<string, ArchiveSignals> = {}, o: Partial<GcSnapshot> & { cardsUnverified?: string } = {}): ArchiveSnapshot {
  const { cardsUnverified, ...gcOver } = o
  const gc: GcSnapshot = { now: NOW, panes, runs: [], interactions: [], assignments: [], isResumable: () => true, ...gcOver }
  const sigs = new Map<string, ArchiveSignals>()
  for (const p of panes) sigs.set(p.paneId, { monitor: { active: false, evidence: [] }, focusedTab: true, lastUsedInProject: true, ...(signals[p.paneId] ?? {}) })
  return { gc, signals: sigs, shells: [], archived: [], ...(cardsUnverified ? { cardsUnverified } : {}) }
}

const judge = (s: ArchiveSnapshot, id: string, rules: 'memory' | 'suspend' = 'memory') =>
  evaluateAgentForArchive(s, s.gc.panes.find((p) => p.paneId === id)!, { olderThanMs: SUSPEND_IDLE_FLOOR_MS, rules, wakeYields: true })
const codes = (s: ArchiveSnapshot, id: string, rules: 'memory' | 'suspend' = 'memory') => judge(s, id, rules).keeps.map((k) => k.code)

describe('653 · the `memory` rules (the budget at critical memory, and agents.prune suspend then)', () => {
  it('an idle worker in the focused tab, on screen: kept under `suspend`, asleep under `memory`, with what was set aside', () => {
    const s = snap([pane('w1')])
    expect(codes(s, 'w1', 'suspend')).toEqual(expect.arrayContaining(['visible', 'focused-tab', 'last-used-in-project']))
    const e = judge(s, 'w1')
    expect(e.keeps).toEqual([])
    expect(e.yielded).toEqual(expect.arrayContaining(['visible', 'focused-tab', 'last-used-in-project']))
  })

  it('the exceptions: a lead, a pending card, a worker\'s question waiting, unreadable cards, working: never', () => {
    const s = snap([
      pane('lead', { group: 'Lead' }), pane('carded'), pane('asked'), pane('working', { state: 'working' }),
    ], {
      carded: { decisionPending: 'a judge card or Needs-you item of its own waits on the founder' },
      asked: { needsYou: 1 },
    })
    expect(codes(s, 'lead')).toContain('lead')
    expect(codes(s, 'carded')).toContain('needs-you')
    expect(codes(s, 'asked')).toContain('needs-you')
    expect(codes(s, 'working')).toContain('live-state')
    // Cards unreadable: no pane can be shown card-free, so nothing widens (judged as under `suspend`: the screen holds).
    const blind = snap([pane('w1')], {}, { cardsUnverified: 'judge cards / Needs-you asks unreadable (EIO)' })
    expect(codes(blind, 'w1')).toContain('visible')
    expect(judge(blind, 'w1').criticalExempt).toContain('unreadable')
  })

  it('r2 (review): a lead or a carded pane OFF screen is never put to sleep at critical memory either; since 724 plain red keeps them too', () => {
    const off = { focusedTab: false, lastUsedInProject: false }
    const s = snap([pane('lead', { group: 'Lead', visible: false }), pane('carded', { visible: false }), pane('w', { visible: false })], {
      lead: off, carded: { ...off, decisionPending: 'a judge card of its own waits on the founder' }, w: off,
    })
    expect(judge(s, 'lead').keeps).toEqual([{ code: 'lead', detail: 'a lead: never put to sleep at critical memory' }])
    expect(codes(s, 'carded')).toEqual(['needs-you'])
    expect(codes(s, 'w')).toEqual([])
    // 724 (founder, 28 Nov: "putting leads to sleep that shouldn't"): the plain-red pass (`suspend` rules) now keeps
    // an idle lead and a pane with a card of its own too; only the critical-memory last resort may take a lead.
    expect(codes(s, 'lead', 'suspend')).toEqual(['lead'])
    expect(codes(s, 'carded', 'suspend')).toEqual(['needs-you'])
    // Cards unreadable: an idle worker off screen is judged as at plain red (642 sleeps it); the lead stays.
    const blind = snap([pane('lead', { group: 'Lead', visible: false }), pane('w', { visible: false })], { lead: off, w: off }, { cardsUnverified: 'judge cards / Needs-you asks unreadable (EIO)' })
    expect(codes(blind, 'w')).toEqual([])
    expect(codes(blind, 'lead')).toEqual(['lead'])
  })

  it('the human\'s keys hold a pane 2 min at critical memory (2 h otherwise); a draft always', () => {
    // `draft: false`: the composer was read empty (480), so the keystrokes are "you typed here", not a draft.
    const s = snap([
      pane('typed-1m', { lastHumanInputAt: NOW - MIN, draft: false }),
      pane('typed-6m', { lastHumanInputAt: NOW - 6 * MIN, draft: false }),
      pane('draft', { draft: true }),
    ])
    expect(codes(s, 'typed-1m')).toContain('recent-human-input')
    expect(codes(s, 'typed-6m')).toEqual([])
    expect(codes(s, 'typed-6m', 'suspend')).toContain('recent-human-input')
    expect(codes(s, 'draft')).toContain('human-input')
  })

  it('keeps that protect work or messages still hold on screen: undelivered messages, a monitor, keep-alive, own dirt, not resumable', () => {
    const s = snap([pane('msgs'), pane('loop'), pane('alive'), pane('dirty'), pane('lost')], {
      msgs: { pendingMessages: 2 },
      loop: { monitor: { active: true, evidence: ['ScheduleWakeup in 20 min'] } },
      alive: { keepAlive: { reason: 'watching a deploy', at: NOW - MIN, by: 'agent' } },
    }, {
      hasUnstagedWork: (p) => p.paneId === 'dirty',
      unstagedWorkSharers: () => 1,
      isResumable: (p) => p.paneId !== 'lost',
    })
    expect(codes(s, 'msgs')).toContain('pending-messages')
    expect(codes(s, 'loop')).toContain('monitor-or-loop')
    expect(codes(s, 'alive')).toContain('keep-alive')
    // agent-gc asks about the pane's own edits only when nothing cheaper excluded it: under `memory` it is judged off
    // screen, so the question is put and the answer holds.
    expect(codes(s, 'dirty')).toContain('unstaged-work')
    expect(codes(s, 'lost')).toContain('not-resumable')
  })

  it('a pane woken a minute ago may sleep again at critical memory (the wake grace yields to the machine)', () => {
    const s = snap([pane('woken')], { woken: { wokeAt: NOW - MIN } })
    expect(evaluateAgentForArchive(s, s.gc.panes[0], { olderThanMs: SUSPEND_IDLE_FLOOR_MS, rules: 'memory' }).keeps).toEqual([])
  })
})
