/** 594: the pure pieces the live side feeds: which reading a week % came from, the floor, and the move target. */
import { describe, expect, it } from 'vitest'
import type { CapacityLevel } from '../../../shared/capacity-levels'
import type { AccountFacts } from './host'
import { GAUGE_ROOM_FLOOR_PERCENT, moveFixWords, moveTargetFor, weekReadingAt } from './fleet-hold'

const T0 = 1_794_050_000_000
const H = 3600_000
const acct = (id: string, over: Partial<AccountFacts>): AccountFacts => ({ id, label: id, tokensLeft: null, tokensPerHour: null, hoursToReset: null, wallAt: null, weekLeftPercent: null, pctPerHour: null, resetsAt: null, readingAt: T0 - 60_000, ...over })

describe('594 · weekReadingAt: the stamp of the reading the week % came from', () => {
  const gauge = { observedAt: T0 - 5 * 60_000, stale: false, weekResetSince: null }
  it('the capacity snapshot\'s gauge first; stale or with a reset inferred since → none', () => {
    expect(weekReadingAt({ weekLeftPercent: 91, gauge }, null)).toBe(T0 - 5 * 60_000)
    expect(weekReadingAt({ weekLeftPercent: 91, gauge: { ...gauge, stale: true } }, { weekLeftPercent: 91, stale: false, observedAt: T0 })).toBeNull()
    expect(weekReadingAt({ weekLeftPercent: 100, gauge: { ...gauge, weekResetSince: T0 - 60_000 } }, null)).toBeNull()
  })
  it('the session reading when the snapshot has no week value; none when that is stale or absent', () => {
    expect(weekReadingAt({ weekLeftPercent: null, gauge }, { weekLeftPercent: 40, stale: false, observedAt: T0 - 1000 })).toBe(T0 - 1000)
    expect(weekReadingAt(null, { weekLeftPercent: 40, stale: true, observedAt: T0 - 1000 })).toBeNull()
    expect(weekReadingAt(null, null)).toBeNull()
  })
})

describe('594 · moveTargetFor: where a refused lane\'s owner can go so the lane starts', () => {
  const levels = (m: Record<string, CapacityLevel>) => new Map(Object.entries(m))
  it('the most % left among accounts whose own lanes are not held, fresh, at or above the floor, nothing blocking', () => {
    const accounts = [acct('held', { weekLeftPercent: 10 }), acct('a', { weekLeftPercent: 60 }), acct('b', { weekLeftPercent: 85, pctPerHour: 0.2, resetsAt: T0 + 50 * H }), acct('c', { weekLeftPercent: 95 })]
    const t = moveTargetFor('held', accounts, levels({ held: 'tight', a: 'normal', b: 'watch', c: 'tight' }), new Map(), T0)
    expect(t).toMatchObject({ id: 'b', weekLeftPercent: 85, measured: true, words: 'has 85 % of its week left, at 0.2 %/h by its gauge' })
    expect(moveTargetFor('held', accounts, levels({ held: 'tight', a: 'normal', b: 'watch', c: 'tight' }), new Map([['b', { code: 'terms', words: 'x' }]]), T0)?.id).toBe('a')
  })
  it('never below the floor, on an old reading, or when its own measured burn empties it before its reset', () => {
    const lv = levels({ held: 'wall', low: 'normal', old: 'normal', burning: 'normal' })
    expect(moveTargetFor('held', [acct('low', { weekLeftPercent: GAUGE_ROOM_FLOOR_PERCENT - 1 })], lv, new Map(), T0)).toBeNull()
    expect(moveTargetFor('held', [acct('old', { weekLeftPercent: 90, readingAt: T0 - 2 * H })], lv, new Map(), T0)).toBeNull()
    expect(moveTargetFor('held', [acct('burning', { weekLeftPercent: 90, pctPerHour: 2, resetsAt: T0 + 50 * H })], lv, new Map(), T0)).toBeNull()
    expect(moveTargetFor('held', [acct('low', { weekLeftPercent: GAUGE_ROOM_FLOOR_PERCENT })], lv, new Map(), T0)?.id).toBe('low')
  })
  it('the fix names the owner pane when known, a placeholder otherwise', () => {
    const t = moveTargetFor('held', [acct('a', { label: 'Alpha', weekLeftPercent: 70, budgetIntervals: 2 })], levels({ held: 'tight', a: 'normal' }), new Map(), T0)!
    expect(moveFixWords(t, 'p-1')).toBe('To start it now, move the lane\'s owner to Alpha: it has 70 % of its week left on a fresh reading (its budget has 2 of the 6 intervals it needs, so its gauge counts), and its own lanes are not held. One step: workspace.agents.switchAccount({ paneId: "p-1", account: "a", when: "idle" }) puts one move card in front of the founder; create the lane again once the owner has moved.')
    expect(moveFixWords(t, null)).toContain('paneId: "<the owner\'s pane id>"')
  })
})
