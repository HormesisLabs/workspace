import { describe, expect, it } from 'vitest'
import { AccountHistory, TREND_RETAIN_MS } from './history'

describe('349: last actual gauge survives an idle account', () => {
  it('retains the latest actual observation after trend expiry without mixing sign-ins', () => {
    let now = 1_800_000_000_000
    const history = new AccountHistory({ now: () => now })
    const reading = { at: now, fp: 'one', sevenDayUsed: 98, fiveHourUsed: 70, sevenDayResetsAt: now + 7 * TREND_RETAIN_MS }
    history.observe('a', reading)
    now += 60_000
    history.observe('a', { ...reading, at: now, sevenDayUsed: 99 })
    expect(history.trend('a')).toHaveLength(1)
    now += 2 * TREND_RETAIN_MS
    expect(history.trend('a')).toEqual([])
    expect(history.latest('a', 'one')?.at).toBe(reading.at + 60_000)
    expect(history.latest('a', 'two', false)).toBeNull()
    history.observe('b', { ...reading, fp: 'two', at: now })
    expect(history.latest('a', 'one')?.sevenDayUsed).toBe(99)
  })
})
