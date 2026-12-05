import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  INITIAL_ADMISSION, MEMORY_ADMISSION, agentAdmissionHolds, heavyAdmissionHolds, nextAdmission, type AdmissionState,
} from './memory-admission'
import { HOST_CLEAR_SAMPLES, memoryBrakeActive, memoryBrakeRecovering, type MemPressure } from './host-governor'

// Read, not imported: tsconfig.node.json lists no .json (TS6307), as heavy-slots.451.test.ts does.
const timeline = JSON.parse(readFileSync(join(__dirname, '__fixtures__/memory-1411-timeline.json'), 'utf8')) as {
  samples: Array<{ at: string; pressure: MemPressure }>; jetsam: string[]; lastSampleAt: string; panicAt: string; brakeReleases629: string[]
}

const MIN = 60_000
const T0 = Date.parse('2026-11-14T10:00:00Z')
/** Samples every 30 s from `from` for `count` samples, each with `pressure` (and the Jetsam watch's answer). */
function run(state: AdmissionState, from: number, count: number, pressure: MemPressure | null, lastJetsamAt: number | null = null): AdmissionState {
  for (let i = 0; i < count; i++) state = nextAdmission(state, { now: from + i * 30_000, pressure, lastJetsamAt })
  return state
}
const signals = (holds: Array<{ signal: string }>) => holds.map((h) => h.signal)

describe('642 memory admission gate', () => {
  it('warn holds heavy grants only; agent-requested starts pass at warn', () => {
    const s = run(INITIAL_ADMISSION, T0, 1, 'warn')
    expect(signals(heavyAdmissionHolds(s, T0))).toEqual(['pressure-warn'])
    expect(agentAdmissionHolds(s)).toEqual([])
    expect(s.recovering).toBe(false)
  })

  it('critical opens the recovery window: closed for both until 5 continuous minutes of NORMAL pressure', () => {
    let s = run(INITIAL_ADMISSION, T0, 1, 'critical')
    expect(signals(agentAdmissionHolds(s))).toEqual(['pressure-critical', 'recovery-window'])
    // Warn with healthy RAM (the 629 release) is not recovery: an hour of it keeps the window shut.
    s = run(s, T0 + 30_000, 120, 'warn')
    expect(s.recovering).toBe(true)
    expect(signals(agentAdmissionHolds(s))).toEqual(['recovery-window'])
    expect(signals(heavyAdmissionHolds(s, s.sampleAt!))).toEqual(['pressure-warn', 'recovery-window'])
    const normalFrom = s.sampleAt! + 30_000
    s = run(s, normalFrom, 10, 'normal') // 4.5 min of normal
    expect(s.recovering).toBe(true)
    expect(agentAdmissionHolds(s)[0].detail).toMatch(/recovering from critical memory pressure at .*: new work waits for 5 min of normal pressure/)
    s = run(s, normalFrom + 10 * 30_000, 1, 'normal') // the 5-minute mark
    expect(s.recovering).toBe(false)
    expect(agentAdmissionHolds(s)).toEqual([])
    expect(heavyAdmissionHolds(s, s.sampleAt!)).toEqual([])
  })

  it('a warn or unreadable sample inside the normal run starts the five minutes again', () => {
    for (const blip of ['warn', null] as const) {
      let s = run(INITIAL_ADMISSION, T0, 1, 'critical')
      s = run(s, T0 + 30_000, 8, 'normal')
      s = run(s, T0 + 9 * 30_000, 1, blip)
      s = run(s, T0 + 10 * 30_000, 9, 'normal') // 4 min of normal since the blip
      expect(s.recovering).toBe(true)
      s = run(s, T0 + 19 * 30_000, 2, 'normal')
      expect(s.recovering).toBe(false)
    }
  })

  it('a gap of more than a minute between samples (a stalled app) breaks the normal run', () => {
    let s = run(INITIAL_ADMISSION, T0, 1, 'critical')
    s = run(s, T0 + 30_000, 4, 'normal')
    s = run(s, T0 + 30_000 + 3 * 30_000 + 5 * MIN, 1, 'normal') // nobody watched for five minutes
    expect(s.recovering).toBe(true)
    expect(s.normalSince).toBe(s.sampleAt)
  })

  it('a fresh Jetsam report closes both at NORMAL pressure for at least 10 minutes after the report', () => {
    const jetsamAt = T0 + 2 * MIN
    let s = run(INITIAL_ADMISSION, T0, 4, 'normal')
    expect(agentAdmissionHolds(s)).toEqual([])
    s = run(s, T0 + 4 * 30_000, 1, 'normal', jetsamAt)
    expect(s).toMatchObject({ recovering: true, trippedBy: 'jetsam', trippedAt: jetsamAt })
    expect(agentAdmissionHolds(s)[0].detail).toMatch(/Jetsam event at 10:02Z/)
    // Normal the whole time (well past 5 min): still closed until ten minutes after the report.
    s = run(s, T0 + 5 * 30_000, 19, 'normal', jetsamAt) // to T0 + 11.5 min = 9.5 min after the report
    expect(s.recovering).toBe(true)
    s = run(s, T0 + 24 * 30_000, 1, 'normal', jetsamAt) // T0 + 12 min = 10 min after the report
    expect(s.recovering).toBe(false)
  })

  it('a Jetsam report older than its quiet window (read at start-up) is history, not a trip; the newest never moves back', () => {
    let s = run(INITIAL_ADMISSION, T0, 1, 'normal', T0 - 11 * MIN)
    expect(s.recovering).toBe(false)
    expect(s.lastJetsamAt).toBe(T0 - 11 * MIN)
    s = run(s, T0 + 30_000, 1, 'normal', null) // the watch failed this time
    expect(s.lastJetsamAt).toBe(T0 - 11 * MIN)
  })

  it('a stale governor sample (> 60 s) closes heavy grants, not agent starts', () => {
    const s = run(INITIAL_ADMISSION, T0, 1, 'normal')
    expect(heavyAdmissionHolds(s, T0 + MEMORY_ADMISSION.staleSampleMs)).toEqual([])
    const stale = heavyAdmissionHolds(s, T0 + MEMORY_ADMISSION.staleSampleMs + 1)
    expect(signals(stale)).toEqual(['stale-governor'])
    expect(stale[0].detail).toMatch(/no memory sample for 60 s/)
    expect(agentAdmissionHolds(s)).toEqual([])
  })

  it('founder shape, 14 Nov 10:40–12:46Z: 629 reopened nine times while Jetsam fired; 642 stays closed from the first critical sample to the panic', () => {
    const jetsam = timeline.jetsam.map(Date.parse)
    const firstCritical = Date.parse(timeline.samples.find((x) => x.pressure === 'critical')!.at)
    // The OLD rule, replayed: 629's brake with the kernel's healthy RAM reading (memorystatus_level stayed ≥ 20 %).
    let brake = false, streak = 0
    const reopened629: string[] = []
    // The NEW rule over the same samples; heavy and agent verdicts at every sample.
    let gate = INITIAL_ADMISSION
    const heavyOpen: string[] = [], agentOpen: string[] = []
    for (const x of timeline.samples) {
      const now = Date.parse(x.at)
      const reading = { memPressure: x.pressure, availableMem: 13 * 1024 ** 3, totalMem: 64 * 1024 ** 3 }
      streak = memoryBrakeRecovering(reading) ? streak + 1 : 0
      const next = memoryBrakeActive(reading, brake, streak)
      if (brake && !next) reopened629.push(x.at)
      brake = next
      const written = jetsam.filter((j) => j <= now)
      gate = nextAdmission(gate, { now, pressure: x.pressure, lastJetsamAt: written.length ? Math.max(...written) : null })
      if (now >= firstCritical && !heavyAdmissionHolds(gate, now).length) heavyOpen.push(x.at)
      if (now >= firstCritical && !agentAdmissionHolds(gate).length) agentOpen.push(x.at)
    }
    expect(HOST_CLEAR_SAMPLES).toBe(2)
    expect(reopened629).toEqual(timeline.brakeReleases629)
    expect(reopened629).toHaveLength(9)
    expect(heavyOpen).toEqual([])
    expect(agentOpen).toEqual([])
    // Then nothing was sampled for 72 minutes: at the panic the last sample is stale, so heavy grants stay closed,
    // and the recovery window is still open (no normal sample was ever seen).
    const panic = Date.parse(timeline.panicAt)
    expect(signals(heavyAdmissionHolds(gate, panic))).toEqual(['stale-governor', 'pressure-critical', 'recovery-window'])
    expect(gate.recovering).toBe(true)
    expect(gate.lastJetsamAt).toBe(Date.parse('2026-11-14T11:24:01Z'))
  })
})
