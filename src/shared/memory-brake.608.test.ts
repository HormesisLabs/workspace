import { describe, expect, it } from 'vitest'
import { memoryBrakeActive } from './host-governor'
import { acquire, createState, reconcile } from './heavy-slots'

describe('608 brake boundaries updated by 629', () => {
  const m = { availableMem: 2 * 1024 ** 3, totalMem: 64 * 1024 ** 3, swapUsed: 94, swapTotal: 100, memPressure: 'warn' as const }
  it('enters on warn with low RAM or critical, independent of swap', () => {
    expect(memoryBrakeActive(m)).toBe(true)
    expect(memoryBrakeActive({ ...m, memPressure: 'critical' })).toBe(true)
    expect(memoryBrakeActive({ ...m, swapUsed: 85 })).toBe(true)
    expect(memoryBrakeActive({ ...m, memPressure: 'normal' })).toBe(false)
    expect(memoryBrakeActive({ ...m, memPressure: null })).toBe(false)
    expect(memoryBrakeActive({ ...m, swapTotal: 0 })).toBe(true)
  })
  it('holds through swap changes and missing reads, releases on confirmed recovery', () => {
    for (const swapUsed of [75, 80, 85, 94]) expect(memoryBrakeActive({ ...m, swapUsed }, true)).toBe(true)
    expect(memoryBrakeActive({}, true)).toBe(true)
    expect(memoryBrakeActive({ ...m, swapUsed: 74.9 }, true)).toBe(true)
    expect(memoryBrakeActive({ ...m, memPressure: 'normal' }, true)).toBe(true)
    expect(memoryBrakeActive({ ...m, memPressure: 'normal' }, true, 1)).toBe(true)
    expect(memoryBrakeActive({ ...m, memPressure: 'normal' }, true, 2)).toBe(false)
  })
  it('the broker also latches readings without governor metadata, including background and release jobs', () => {
    const GB = 1024 ** 3
    const host = { availableMem: 5.1 * GB, totalMem: 64 * GB, freeDisk: 100 * GB, swapUsed: 10.6 * GB, swapTotal: 11.3 * GB, memPressure: 'warn' as const }
    for (const kind of ['test', 'background', 'release'] as const) {
      let state = reconcile(createState({ cores: 12 }), { host, procs: [], now: 1 }).state
      const a = acquire(state, { kind, owner: { role: '608' }, memoryMb: 256 }, 2)
      expect(a.result.granted).toBe(false)
      state = reconcile(a.state, { host: { ...host, swapUsed: 9 * GB }, procs: [], now: 3 }).state
      expect(state.granted).toHaveLength(0)
      const clear = reconcile(state, { host: { ...host, memPressure: 'normal', memoryBrake: false }, procs: [], now: 4 })
      expect(clear.started).toHaveLength(1)
    }
  })
})
