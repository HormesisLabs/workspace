import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { AccountHistory, SAMPLE_GAP_MS } from './history'

const NOW = 1_800_000_000_000
const idle = (at: number, fableUsed: number, fp = 'fp1') => ({ at, fp, source: 'idle-poll' as const, fiveHourUsed: null, sevenDayUsed: 9, fableUsed, fableResetsAt: NOW + 3600_000 })
const statusline = (at: number, fp = 'fp1') => ({ at, fp, fiveHourUsed: 1, sevenDayUsed: 9 })

describe('576 the newest Fable row per account', () => {
  it('survives the statusline readings that replace `latest` on a busy account', () => {
    const h = new AccountHistory({ now: () => NOW })
    h.observe('a', statusline(NOW - 60_000))
    h.observe('a', idle(NOW - 59_000, 12)) // inside SAMPLE_GAP_MS: the trend drops it
    h.observe('a', statusline(NOW - 1_000))
    expect(SAMPLE_GAP_MS).toBeGreaterThan(58_000)
    expect(h.latest('a', 'fp1')).not.toHaveProperty('fableUsed')
    expect(h.fable('a', 'fp1')).toEqual({ at: NOW - 59_000, usedPercent: 12, resetsAt: NOW + 3600_000 })
  })

  it('takes the newer of two rows and ignores an older one arriving late', () => {
    const h = new AccountHistory({ now: () => NOW })
    h.observe('a', idle(NOW - 10_000, 20))
    h.observe('a', idle(NOW - 20_000, 5))
    expect(h.fable('a', 'fp1')?.usedPercent).toBe(20)
  })

  it('never answers for another sign-in on the same directory', () => {
    const h = new AccountHistory({ now: () => NOW })
    h.observe('a', idle(NOW, 20, 'fp1'))
    expect(h.fable('a', 'fp2')).toBeNull()
  })

  it('keeps the row out of the trend and `latest`, which feed the regression', () => {
    const h = new AccountHistory({ now: () => NOW })
    h.observe('a', idle(NOW, 20))
    expect(h.trend('a', 'fp1')[0]).not.toHaveProperty('fableUsed')
    expect(h.latest('a', 'fp1')).not.toHaveProperty('fableResetsAt')
  })

  it('outlives a restart', () => {
    const file = join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-fable-history-'))), 'history.json')
    const h = new AccountHistory({ file: () => file, now: () => NOW })
    h.observe('a', idle(NOW, 20))
    h.flush()
    expect(new AccountHistory({ file: () => file, now: () => NOW }).fable('a', 'fp1')?.usedPercent).toBe(20)
  })

  it('a history file from before this change loads with no row', () => {
    expect(new AccountHistory({ now: () => NOW }).fable('a', 'fp1')).toBeNull()
  })
})
