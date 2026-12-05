import { describe, it, expect } from 'vitest'
import { mkdtempSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { trackTempDir } from '../test-support/temp-dirs'
import { planArchiveRepair, runArchiveRepairOnce, REPAIR_MAX_AGE_MS, type RepairCandidate } from './restore-archive-repair'

/** 437 r2: once, panes an earlier restart archived (`startup`, last 7 days) go back to asleep; nothing else.
 *  r3: the marker waits for a confirmed flush, and a marker whose repair did not land is not trusted. */
const NOW = 1_800_000_000_000
const H = 3_600_000
const c = (paneId: string, reason: string, ageMs: number, rotated = false): RepairCandidate => ({ paneId, reason, at: NOW - ageMs, rotated })
const marker = () => join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-437-repair-'))), 'nested', 'restore-archive-repair-437.json')

/** A fake archive: `clear` drops the stamps from memory; only a flush that succeeds makes it durable. */
function store(initial: RepairCandidate[], flushOk = () => true) {
  let disk = [...initial]
  let live = [...initial]
  const cleared: string[][] = []
  return {
    cleared,
    list: () => live,
    clear: (ids: readonly string[]) => { cleared.push([...ids]); live = live.filter(a => !ids.includes(a.paneId)); return ids.length },
    flush: () => { if (!flushOk()) return false; disk = [...live]; return true },
    reboot: () => { live = [...disk] },
  }
}

describe('437 r2: restore archive repair', () => {
  it('only what a restore archived (`startup`), under 7 days, not rotated; `suspend` is the budget sweep\'s too and stays', () => {
    expect(planArchiveRepair([
      c('boot-a', 'startup', 2 * H), c('boot-b', 'startup', 30 * H), c('old', 'startup', REPAIR_MAX_AGE_MS + H),
      c('swept', 'suspend', H), c('human', 'manual', H), c('gc', 'idle', H), c('budget', 'budget', H), c('retired', 'retire', H),
      c('rotated', 'startup', H, true), c('future', 'startup', -H),
    ], NOW)).toEqual(['boot-a', 'boot-b'])
  })

  it('runs once: the marker records what it did, and a second boot changes nothing', () => {
    const markerPath = marker()
    const s = store([c('a', 'startup', H), c('m', 'manual', H), c('s', 'suspend', H)])
    const deps = { markerPath, list: s.list, clear: s.clear, flush: s.flush, now: () => NOW }
    expect(runArchiveRepairOnce(deps)).toEqual({ ran: true, cleared: 1 })
    expect(s.cleared).toEqual([['a']])
    expect(existsSync(markerPath)).toBe(true)
    expect(JSON.parse(readFileSync(markerPath, 'utf8'))).toMatchObject({ at: NOW, cleared: 1, repaired: ['a'] })
    s.reboot()
    expect(runArchiveRepairOnce(deps)).toEqual({ ran: false, cleared: 0 })
    expect(s.cleared).toHaveLength(1)
  })

  it('r3: no marker until the flush confirms the repaired rows; a failed flush repairs again on the next boot', () => {
    const markerPath = marker()
    let ok = false
    const s = store([c('a', 'startup', H), c('m', 'manual', H)], () => ok)
    const deps = { markerPath, list: s.list, clear: s.clear, flush: s.flush, now: () => NOW }
    expect(runArchiveRepairOnce(deps)).toEqual({ ran: true, cleared: 1 })
    expect(existsSync(markerPath)).toBe(false)
    s.reboot()
    expect(s.list().map(a => a.paneId)).toEqual(['a', 'm'])
    ok = true
    expect(runArchiveRepairOnce(deps)).toEqual({ ran: true, cleared: 1 })
    expect(existsSync(markerPath)).toBe(true)
    s.reboot()
    expect(s.list().map(a => a.paneId)).toEqual(['m'])
  })

  it('r3: a marker whose repair was lost redoes only its own panes, still stamped `startup` from before it', () => {
    const markerPath = marker()
    const s = store([c('a', 'startup', H), c('b', 'startup', 2 * H)])
    // No confirmed flush (a crash right after the marker): the stamps are still on disk at the next boot.
    expect(runArchiveRepairOnce({ markerPath, list: s.list, clear: s.clear, now: () => NOW })).toEqual({ ran: true, cleared: 2 })
    s.reboot()
    // A `startup` stamp the marker never named (or newer than it) is not this repair's to redo.
    const later = { ...c('later', 'startup', 0), at: NOW + H }
    const listed = () => [...s.list(), c('unnamed', 'startup', H), later]
    expect(runArchiveRepairOnce({ markerPath, list: listed, clear: s.clear, flush: s.flush, now: () => NOW + 2 * H })).toEqual({ ran: true, cleared: 2 })
    expect(s.cleared.at(-1)).toEqual(['a', 'b'])
    s.reboot()
    expect(runArchiveRepairOnce({ markerPath, list: s.list, clear: s.clear, flush: s.flush, now: () => NOW + 3 * H })).toEqual({ ran: false, cleared: 0 })
  })
})
