import { describe, expect, it } from 'vitest'
import { INITIAL_ADMISSION, agentAdmissionHolds, heavyAdmissionHolds, nextAdmission, type AdmissionState } from './memory-admission'
import type { MemPressure } from './host-governor'

// 681 (22 Nov): a Jetsam event at 10:57Z opened the recovery window; pressure then sat at warn from stale swap with
// 12 GB of RAM available, so the window never closed and every heavy grant and agent start stayed queued.
const MIN = 60_000
const GB = 1024 ** 3
const JETSAM = Date.parse('2026-11-22T10:57:00Z')

function run(state: AdmissionState, from: number, count: number, pressure: MemPressure | null, availableMem: number | null, lastJetsamAt: number | null = JETSAM): AdmissionState {
  for (let i = 0; i < count; i++) state = nextAdmission(state, { now: from + i * 30_000, pressure, lastJetsamAt, availableMem, jetsamReadOk: true })
  return state
}
const signals = (holds: Array<{ signal: string }>) => holds.map((h) => h.signal)

describe('681 recovery window closes on warn with healthy RAM', () => {
  it('Jetsam then 30 min of warn with 12 GB available: reopens 10 min after the Jetsam report', () => {
    let s = run(INITIAL_ADMISSION, JETSAM + 30_000, 1, 'warn', 12 * GB)
    expect(s.recovering).toBe(true)
    s = run(s, JETSAM + MIN, 16, 'warn', 12 * GB) // to 10:57 + 8.5 min: inside the Jetsam quiet window
    expect(s.recovering).toBe(true)
    s = run(s, JETSAM + 9 * MIN, 6, 'warn', 12 * GB) // past 10 min after the report
    expect(s.recovering).toBe(false)
    expect(agentAdmissionHolds(s)).toEqual([])
    expect(heavyAdmissionHolds(s, s.sampleAt!, { ramHeadroom: 12 * GB })).toEqual([])
  })

  it('warn with only 4 GB available never closes the window', () => {
    const s = run(INITIAL_ADMISSION, JETSAM + 30_000, 60, 'warn', 4 * GB)
    expect(s.recovering).toBe(true)
    expect(signals(agentAdmissionHolds(s))).toEqual(['recovery-window'])
  })

  it('warn with unknown RAM never closes the window (the 14 Nov rule holds when RAM is unread)', () => {
    const s = run(INITIAL_ADMISSION, JETSAM + 30_000, 60, 'warn', null)
    expect(s.recovering).toBe(true)
  })

  it('a critical sample re-trips, and a critical window still needs normal pressure (642 rule kept)', () => {
    let s = run(INITIAL_ADMISSION, JETSAM + 30_000, 30, 'warn', 12 * GB)
    expect(s.recovering).toBe(false)
    const at = s.sampleAt! + 30_000
    s = run(s, at, 1, 'critical', 12 * GB)
    expect(s.recovering).toBe(true)
    s = run(s, at + 30_000, 40, 'warn', 12 * GB) // 20 min of warn with healthy RAM after critical: stays shut
    expect(s.recovering).toBe(true)
    s = run(s, at + 21 * MIN, 11, 'normal', 12 * GB) // 5 min normal reopens
    expect(s.recovering).toBe(false)
  })

  it('a new Jetsam report during the run keeps the window shut for another 10 min (kill storm)', () => {
    let s = run(INITIAL_ADMISSION, JETSAM + 30_000, 16, 'warn', 12 * GB)
    const second = JETSAM + 8 * MIN
    s = run(s, JETSAM + 8.5 * MIN, 8, 'warn', 12 * GB, second) // to ~12.5 min after the first: second is only 4.5 min old
    expect(s.recovering).toBe(true)
    s = run(s, JETSAM + 12.5 * MIN, 12, 'warn', 12 * GB, second) // sampling continues to 8 + 10.5 min
    expect(s.recovering).toBe(false)
  })
})
