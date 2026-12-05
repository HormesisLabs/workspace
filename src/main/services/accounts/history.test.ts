import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { AccountHistory, SAMPLE_GAP_MS, TREND_RETAIN_MS } from './history'

const dir = mkdtempSync(join(tmpdir(), 'hw-acct-history-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('AccountHistory', () => {
  it('keeps provider readings spaced, deduped and only for 24 h, per account', () => {
    let now = 10 * TREND_RETAIN_MS
    const h = new AccountHistory({ now: () => now })
    h.observe('a', { at: now, fiveHourUsed: 10, sevenDayUsed: 50 })
    h.observe('a', { at: now, fiveHourUsed: 11, sevenDayUsed: 50 }) // same reading again
    h.observe('a', { at: now + 60_000, fiveHourUsed: 12, sevenDayUsed: 50 }) // too soon
    h.observe('a', { at: now + SAMPLE_GAP_MS, fiveHourUsed: 20, sevenDayUsed: 51 })
    h.observe('b', { at: now, fiveHourUsed: 1, sevenDayUsed: null })
    expect(h.trend('a').map((s) => s.fiveHourUsed)).toEqual([10, 20])
    expect(h.trend('b')).toHaveLength(1)
    now += TREND_RETAIN_MS + 1
    expect(h.trend('a').map((s) => s.fiveHourUsed)).toEqual([20]) // the older one aged out
    expect(h.trend('nobody')).toEqual([])
  })

  it('lists moves in and out of an account, newest first, and survives a restart', () => {
    const file = join(dir, 'history.json')
    const h = new AccountHistory({ file: () => file, now: () => 1000 })
    h.recordMove({ at: 1, paneId: 'p1', title: 'Orchestrator', fromId: 'a', toId: 'b' })
    h.recordMove({ at: 2, paneId: 'p2', title: 'Worker', fromId: 'b', toId: 'c' })
    h.recordMove({ at: 3, paneId: 'p3', title: 'Other', fromId: 'c', toId: 'a' })
    expect(h.moves('b').map((m) => m.paneId)).toEqual(['p2', 'p1'])
    expect(h.moves('a', 1).map((m) => m.paneId)).toEqual(['p3'])
    h.flush()
    const again = new AccountHistory({ file: () => file, now: () => 1000 })
    expect(again.moves('c').map((m) => m.title)).toEqual(['Other', 'Worker'])
    expect(JSON.stringify(again.moves('a'))).not.toMatch(/@|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/)
  })
})
