import { describe, expect, it } from 'vitest'
import { obligationScope, pickSuspensionCandidates, slotBlockers, suspensionFloorMs, suspensionOrder, type SuspensionDemand, type SuspensionRow } from './agent-suspension'

// 558: the sweep gathers obligations only for `obligationScope`'s rows. Every reader of `obligations` must decide the
// same whatever a row OUTSIDE the scope carries (absent, empty, or owing): the scope covers everything they read.

const NOW = 1_800_000_000_000
const MIN = 60_000

function rng(seed: number): () => number {
  let s = seed
  return () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff }
}

const AGES = [10_000, 50_000, 61_000, 4 * MIN, 5 * MIN, 6 * MIN, 9 * MIN, 10 * MIN, 11 * MIN, 29 * MIN, 30 * MIN, 31 * MIN, 59 * MIN, 61 * MIN, 3 * 60 * MIN, 30 * 60 * MIN]
const DEMANDS: SuspensionDemand[] = ['background', 'queued', 'spawn', 'human']

function fleet(r: () => number, n: number): SuspensionRow[] {
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)]
  return Array.from({ length: n }, (_, i) => ({
    sessionId: `s${i}`, kind: r() < 0.2 ? 'codex' : 'claude', visible: r() < 0.08, busy: r() < 0.25, suspended: r() < 0.3,
    resumable: r() < 0.9, lastVisibleAt: NOW - Math.floor(r() * 1000) * MIN, lastOutputAt: NOW - pick(AGES),
    lastHumanInputAt: r() < 0.5 ? 0 : NOW - pick(AGES),
    obligations: r() < 0.6 ? [] : r() < 0.9 ? ['open-lane: owes the next move'] : undefined,
  }))
}

/** What every reader decides from these rows. */
function decide(rows: SuspensionRow[], prefs: { liveAgentBudget: number; idleSuspendMinutes: number }, demand: SuspensionDemand, incoming: number) {
  const floor = suspensionFloorMs(prefs, demand)
  return {
    picks: pickSuspensionCandidates(rows, prefs, NOW, incoming, demand),
    offer: suspensionOrder(rows, floor, NOW, demand, { reclaim: true }).map((x) => x.sessionId),
    offerHousekeeping: suspensionOrder(rows, floor, NOW, demand).map((x) => x.sessionId),
    slot: slotBlockers(rows, []),
  }
}

describe('558: obligationScope covers every row the picker, the offer and the Health slot row read', () => {
  it('2,000 random fleets × every demand: rows outside the scope carrying nothing, nothing owed or a debt decide alike', () => {
    const r = rng(558)
    for (let k = 0; k < 2000; k++) {
      const rows = fleet(r, 4 + Math.floor(r() * 40))
      const prefs = { liveAgentBudget: Math.floor(r() * 30), idleSuspendMinutes: [0, 0, 1, 10, 30, 60][Math.floor(r() * 6)] }
      const demand = DEMANDS[Math.floor(r() * DEMANDS.length)]
      const incoming = Math.floor(r() * 3)
      const scope = obligationScope(rows, prefs, NOW, demand)
      const base = decide(rows, prefs, demand, incoming)
      for (const outside of [undefined, [] as string[], ['unanswered-handoff: x']]) {
        const masked = rows.map((x) => (scope.has(x.sessionId) ? x : { ...x, obligations: outside }))
        const got = decide(masked, prefs, demand, incoming)
        // The Health row is a waiter's only (the sweep records it for non-background passes).
        expect({ ...got, slot: demand === 'background' ? null : got.slot }).toEqual({ ...base, slot: demand === 'background' ? null : base.slot })
      }
    }
  }, 60_000) // 2,000 fleets: CPU-heavy under load (Codex saw 5 s exceeded at load 51), no timing asserted

  it('never a suspended, on-screen or working row; under the background, never one under the pass floor', () => {
    const rows = fleet(rng(1), 200)
    for (const demand of DEMANDS) {
      const prefs = { liveAgentBudget: 10, idleSuspendMinutes: 30 }
      const scope = obligationScope(rows, prefs, NOW, demand)
      for (const x of rows.filter((y) => scope.has(y.sessionId))) {
        expect(x.suspended || x.visible || x.busy).toBe(false)
        if (demand === 'background') expect(NOW - x.lastOutputAt).toBeGreaterThanOrEqual(30 * MIN)
      }
    }
  })
})
