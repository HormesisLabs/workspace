/**
 * 669 (PM priority, 20 Nov): kernel "warn" caused only by stale swap held every heavy grant for hours while RAM was
 * healthy. Founder's log 09:18–11:17Z: admission closed 95 min in 12 spells by warn alone, 42 tickets queued through it
 * (up to 1,189 ticket-min), heavy.status at 09:42Z "available RAM 14 GB, headroom 16 GB, pressure warn".
 * Rule: at warn, admit while available-RAM headroom (available RAM, less what running runs were promised, less the
 * reserve; swap not counted) is at least 8 GB. Critical, the recovery window and a stale governor still hold.
 */
import { describe, expect, it } from 'vitest'
import { acquire, createState, heavyHolds, reconcile, type HeavySlotsState, type HostReading } from './heavy-slots'
import { INITIAL_ADMISSION, MEMORY_ADMISSION, heavyAdmissionHolds, nextAdmission } from './memory-admission'

const GB = 1024 ** 3
const A = 10_000_000
const host: HostReading = { availableMem: 14 * GB, totalMem: 36 * GB, freeDisk: 100 * GB, memPressure: 'warn', swapUsed: 9 * GB, swapTotal: 10 * GB }
const ask = (s: HeavySlotsState, now: number, memoryMb = 256) => acquire(s, { kind: 'test', owner: { role: 'r', paneId: 'p' }, memoryMb }, now)
const signals = (h: Array<{ signal: string }>) => h.map((x) => x.signal)

describe('669: heavy admission at kernel warn reads RAM headroom', () => {
  it('the threshold is 8 GB', () => {
    expect(MEMORY_ADMISSION.warnRamHeadroom).toBe(8 * GB)
  })

  it('pure gate: warn admits at ≥ 8 GB of RAM headroom, holds below it and when RAM is unknown', () => {
    const warn = nextAdmission(INITIAL_ADMISSION, { now: A, pressure: 'warn', lastJetsamAt: null })
    expect(signals(heavyAdmissionHolds(warn, A, { ramHeadroom: 8 * GB }))).toEqual([])
    expect(signals(heavyAdmissionHolds(warn, A, { ramHeadroom: 8 * GB - 1 }))).toEqual(['pressure-warn'])
    expect(signals(heavyAdmissionHolds(warn, A, { ramHeadroom: null }))).toEqual(['pressure-warn'])
    expect(signals(heavyAdmissionHolds(warn, A))).toEqual(['pressure-warn'])
    expect(heavyAdmissionHolds(warn, A, { ramHeadroom: 7 * GB })[0].detail).toMatch(/7 GB of RAM headroom, under 8 GB/)
  })

  it('critical, the recovery window and a stale governor still hold whatever the RAM', () => {
    const crit = nextAdmission(INITIAL_ADMISSION, { now: A, pressure: 'critical', lastJetsamAt: null })
    expect(signals(heavyAdmissionHolds(crit, A, { ramHeadroom: 30 * GB }))).toEqual(['pressure-critical', 'recovery-window'])
    const after = nextAdmission(crit, { now: A + 30_000, pressure: 'warn', lastJetsamAt: null })
    expect(signals(heavyAdmissionHolds(after, A + 30_000, { ramHeadroom: 30 * GB }))).toEqual(['recovery-window'])
    const warn = nextAdmission(INITIAL_ADMISSION, { now: A, pressure: 'warn', lastJetsamAt: null })
    expect(signals(heavyAdmissionHolds(warn, A + 61_000, { ramHeadroom: 30 * GB }))).toEqual(['stale-governor'])
  })

  it('broker: the founder shape (warn, 14 GB available, swap 90 % full) grants a fitting ticket', () => {
    const s = reconcile(createState({ budget: 3 }), { procs: [], host, now: A }).state
    expect(signals(heavyHolds(s, A + 1000))).toEqual([])
    expect(ask(s, A + 1000).result.granted).toBe(true)
  })

  it('broker: promised memory counts; once headroom drops under 8 GB the next ticket waits, naming warn and RAM', () => {
    let s = reconcile(createState({ budget: 3 }), { procs: [], host, now: A }).state
    const first = ask(s, A + 1000, 4096)
    expect(first.result.granted).toBe(true)
    s = first.state
    // 14 GB available − 4 GB promised − 2 GB reserve = 8 GB: still admits.
    const second = ask(s, A + 2000)
    expect(second.result.granted).toBe(true)
    s = second.state
    // − another 0.25 GB promised → under 8 GB: held at warn.
    const third = ask(s, A + 3000)
    expect(third.result.granted).toBe(false)
    if (!third.result.granted) expect(third.result.reason).toMatch(/kernel memory pressure is warn.*under 8 GB/)
  })

  it('broker: warn with little RAM still holds (the 642 case is unchanged below the threshold)', () => {
    const s = reconcile(createState({ budget: 3 }), { procs: [], host: { ...host, availableMem: 9 * GB }, now: A }).state
    const r = ask(s, A + 1000)
    expect(r.result.granted).toBe(false)
    if (!r.result.granted) expect(r.result.reason).toMatch(/kernel memory pressure is warn/)
  })
})
