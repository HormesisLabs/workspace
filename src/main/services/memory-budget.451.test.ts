import { describe, it, expect } from 'vitest'
import { pickSuspensionCandidates, SUSPEND_IDLE_FLOOR_MS, SUSPEND_MAX_PER_SWEEP, type SuspensionRow } from './agent-suspension'
import { effectiveLiveAgentBudget, memoryBudgetTarget } from './memory-budget'
import { acquire, createState, reconcile } from '../../shared/heavy-slots'
import { memoryLevelOf } from '../../shared/host-governor'

/**
 * 451 E (PM ruling A item 4): the live-agent budget scales with memory pressure. At red (r4: swap > 85 % AND RAM < 2 GB)
 * each governor sample asks for one batch below the live count; the budget's own picker then chooses idle agents that
 * owe nothing — every hard keep held — and the next sample asks again until memory is back to amber.
 */
const NOW = 1_000_000_000
const IDLE = NOW - SUSPEND_IDLE_FLOOR_MS - 1000

const agent = (sessionId: string, over: Partial<SuspensionRow> = {}): SuspensionRow => ({
  sessionId, kind: 'claude', visible: false, lastVisibleAt: NOW - 3_600_000, lastOutputAt: IDLE, busy: false,
  suspended: false, resumable: true, obligations: [], ...over,
})

describe('451 E · the memory target', () => {
  it('red: one batch below the live count (never below 1); amber or green: no target', () => {
    expect(memoryBudgetTarget('red', 38)).toBe(38 - SUSPEND_MAX_PER_SWEEP)
    expect(memoryBudgetTarget('red', 3)).toBe(1)
    expect(memoryBudgetTarget('amber', 38)).toBeNull()
    expect(memoryBudgetTarget('green', 38)).toBeNull()
    expect(memoryBudgetTarget(undefined, 38)).toBeNull()
  })

  it('it only ever lowers the configured budget, and a budget that is off (0) still sleeps at red', () => {
    expect(effectiveLiveAgentBudget(60, null)).toBe(60)
    expect(effectiveLiveAgentBudget(60, 30)).toBe(30)
    expect(effectiveLiveAgentBudget(20, 30)).toBe(20)
    expect(effectiveLiveAgentBudget(0, 30)).toBe(30)
    expect(effectiveLiveAgentBudget(0, null)).toBe(0)
  })

  it('21 Oct: 38 live agents at swap 95 % → the picker sleeps one batch of idle agents that owe nothing, never a working, visible or owing one', () => {
    const rows: SuspensionRow[] = [
      ...Array.from({ length: 30 }, (_, i) => agent(`idle-${i}`, { lastOutputAt: IDLE - i * 60_000 })),
      ...Array.from({ length: 4 }, (_, i) => agent(`busy-${i}`, { busy: true })),
      ...Array.from({ length: 2 }, (_, i) => agent(`shown-${i}`, { visible: true })),
      ...Array.from({ length: 2 }, (_, i) => agent(`owes-${i}`, { obligations: ['open-lane'] })),
    ]
    expect(rows).toHaveLength(38)
    const budget = effectiveLiveAgentBudget(60, memoryBudgetTarget('red', rows.length))
    const picked = pickSuspensionCandidates(rows, { liveAgentBudget: budget, idleSuspendMinutes: 0 }, NOW)
    expect(picked).toHaveLength(SUSPEND_MAX_PER_SWEEP)
    expect(picked.every((id) => id.startsWith('idle-'))).toBe(true)
    // The configured 60 alone would have slept nobody: that was the morning's gap.
    expect(pickSuspensionCandidates(rows, { liveAgentBudget: 60, idleSuspendMinutes: 0 }, NOW)).toEqual([])
  })

  it('21 Oct 07:48 exactly (load 14, 7 GB RAM, swap 21.1 of 22.5 GB = 94 %): a heavy ticket is granted; r4 (ruling 1): swap alone is amber, so nobody sleeps by memory', () => {
    const GB = 1024 ** 3
    const at0748 = { availableMem: 7 * GB, freeDisk: 200 * GB, swapUsed: 21083.12 * 1024 ** 2, swapTotal: 22528 * 1024 ** 2 }
    // The heavy gate: open (swap is high but RAM is not under 2 GB); headroom 7 + 1.4 − 2 = 6.4 GB ≥ 2 GB.
    const slots = reconcile(createState({ cores: 12 }), { procs: [], host: { ...at0748, memLevel: memoryLevelOf(at0748).level }, now: 0 }).state
    expect(acquire(slots, { kind: 'vitest', owner: { role: 'lane-451' } }, 0).result.granted).toBe(true)
    // The agents: swap alone is amber (r4) → no memory target, the configured budget alone decides, nobody sleeps.
    expect(memoryLevelOf(at0748).level).toBe('amber')
    expect(memoryBudgetTarget(memoryLevelOf(at0748).level, 37)).toBeNull()
    const rows = Array.from({ length: 37 }, (_, i) => agent(`claude-${i}`, { lastOutputAt: IDLE - i * 60_000 }))
    const budget = effectiveLiveAgentBudget(60, memoryBudgetTarget(memoryLevelOf(at0748).level, rows.length))
    expect(pickSuspensionCandidates(rows, { liveAgentBudget: budget, idleSuspendMinutes: 0 }, NOW)).toEqual([])
    // The same swap with 1.5 GB of RAM is real pressure: one batch sleeps.
    const pressed = { ...at0748, availableMem: 1.5 * GB }
    expect(memoryLevelOf(pressed).level).toBe('red')
    const lowered = effectiveLiveAgentBudget(60, memoryBudgetTarget(memoryLevelOf(pressed).level, rows.length))
    expect(pickSuspensionCandidates(rows, { liveAgentBudget: lowered, idleSuspendMinutes: 0 }, NOW)).toHaveLength(SUSPEND_MAX_PER_SWEEP)
  })
})
