import { describe, expect, it, vi } from 'vitest'
import { PRESSURE_PASS_MIN_GAP_MS, ScratchGcService } from './service'

/** 435 S1 r3: pressure measured on another volume (a new worker tree's) starts scratch-gc's own pass, under its own gap. */
describe('435 S1 r3: ScratchGcService.pressureFrom', () => {
  const make = (now: { t: number }) => {
    const svc = new ScratchGcService({ disk: async () => ({ freeBytes: 50 * 1024 ** 3, totalBytes: 100 * 1024 ** 3 }), now: () => now.t, log: { warn() {}, info() {} } } as never)
    const pass = vi.spyOn(svc, 'pass').mockImplementation(async () => { (svc as unknown as { lastPassAt: number }).lastPassAt = now.t; return {} as never })
    return { svc, pass }
  }
  it('ok starts nothing; gc and pause start one pass, named for the volume', () => {
    const now = { t: 10 * PRESSURE_PASS_MIN_GAP_MS }
    const { svc, pass } = make(now)
    expect(svc.pressureFrom('ok', '/ud/worker-trees/p')).toBeNull()
    expect(pass).not.toHaveBeenCalled()
    expect(svc.pressureFrom('gc', '/ud/worker-trees/p')).not.toBeNull()
    expect(pass).toHaveBeenCalledWith('pressure:gc:/ud/worker-trees/p')
  })
  it('the same 15-minute gap as pressureTick: a burst of spawns starts one pass', () => {
    const now = { t: 10 * PRESSURE_PASS_MIN_GAP_MS }
    const { svc, pass } = make(now)
    svc.pressureFrom('pause', '/a')
    now.t += 60_000
    expect(svc.pressureFrom('pause', '/a')).toBeNull()
    now.t += PRESSURE_PASS_MIN_GAP_MS
    expect(svc.pressureFrom('gc', '/a')).not.toBeNull()
    expect(pass).toHaveBeenCalledTimes(2)
  })
})
