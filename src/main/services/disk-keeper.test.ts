import { describe, expect, it, vi } from 'vitest'
import { DiskKeeper, GIB, eligibleKeeperCopy } from './disk-keeper'

function fixture(readings: number[], opts: { thinAllowed?: boolean } = {}) {
  let now = 0
  const events: string[] = []
  const logs: any[] = []
  const deps = {
    now: () => now,
    free: vi.fn(async () => { events.push('statfs'); return readings.shift()! * GIB }),
    thin: vi.fn(async (bytes: number) => { events.push(`thin:${bytes / GIB}`) }),
    cleanup: vi.fn(async () => { events.push('cleanup') }),
    thinAllowed: () => opts.thinAllowed ?? true,
    log: (entry: unknown) => logs.push(entry),
  }
  const keeper = new DiskKeeper(deps)
  return { keeper, deps, events, logs, advance: (ms: number) => { now += ms } }
}
describe('623 disk keeper', () => {
  it('G1 A1: with thinning not allowed (automatic cleanup off) a low disk never thins; cleanup still decides for itself', async () => {
    const f = fixture([24, 24], { thinAllowed: false }); await f.keeper.tick()
    expect(f.deps.thin).not.toHaveBeenCalled()
    expect(f.events).toEqual(['statfs', 'cleanup', 'statfs'])
  })
  it('does nothing at the 25 GiB floor', async () => {
    const f = fixture([25]); await f.keeper.tick()
    expect(f.events).toEqual(['statfs'])
  })
  it('thins only the deficit then measures before deciding to clean', async () => {
    const f = fixture([20, 26]); await f.keeper.tick()
    expect(f.events).toEqual(['statfs', 'thin:5', 'statfs'])
    expect(f.keeper.snapshot()).toMatchObject({ freeBytes: 26 * GIB, thinnedBytes: 6 * GIB })
  })
  it('cleans only after thinning and counts real df gain, not logical deleted sizes', async () => {
    const f = fixture([12, 13, 13]); await f.keeper.tick()
    expect(f.events).toEqual(['statfs', 'thin:13', 'statfs', 'cleanup', 'statfs'])
    expect(f.logs).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'thin', before: 12 * GIB, after: 13 * GIB, freed: GIB }),
      expect.objectContaining({ action: 'cleanup', before: 13 * GIB, after: 13 * GIB, freed: 0 }),
    ]))
  })
  it('never repeats thinning inside ten minutes, including failed attempts', async () => {
    const f = fixture([20, 20, 20, 20, 20, 20, 26])
    f.deps.thin.mockRejectedValueOnce(new Error('denied'))
    await f.keeper.tick(); f.advance(5 * 60_000); await f.keeper.tick()
    expect(f.deps.thin).toHaveBeenCalledTimes(1)
    f.advance(5 * 60_000); await f.keeper.tick()
    expect(f.deps.thin).toHaveBeenCalledTimes(2)
  })
  it('serializes overlapping ticks', async () => {
    const f = fixture([20, 26]); await Promise.all([f.keeper.tick(), f.keeper.tick()])
    expect(f.deps.thin).toHaveBeenCalledTimes(1)
  })
  it('does not clean when the post-thinning measurement fails', async () => {
    const f = fixture([20])
    await expect(f.keeper.tick()).rejects.toThrow('Invalid free disk reading')
    expect(f.deps.cleanup).not.toHaveBeenCalled()
    expect(f.logs).toEqual([expect.objectContaining({ action: 'thin', before: 20 * GIB, after: null, freed: null })])
    expect(f.keeper.snapshot()).toBeNull()
  })
  it('fails closed on unreadable free space and never claims negative gain', async () => {
    const f = fixture([20, 19, 18]); await f.keeper.tick()
    expect(f.logs.every(l => l.freed === 0)).toBe(true)
    f.deps.free.mockRejectedValueOnce(new Error('unreadable'))
    await expect(f.keeper.tick()).rejects.toThrow('unreadable')
    expect(f.keeper.snapshot()).toBeNull()
  })
  it('only selects registered, deletable, old local hw copies; never foreign data', () => {
    const now = 10_000_000
    const copy = { path: '/private/tmp/hw-review', kind: 'hw-dir', registered: true, decision: 'delete', mtime: 0 }
    expect(eligibleKeeperCopy(copy, now)).toBe(true)
    for (const path of ['/private/tmp/claude-501', '/Users/me/report', '/private/tmp/hw-1-release', '/private/tmp/hw-1-stage', '/private/tmp/hw-a-public-build', '/private/tmp/hw-a/child', '/private/tmp/hw-../a', '/var/lib/docker', '/Library/Developer/CoreSimulator']) {
      expect(eligibleKeeperCopy({ ...copy, path }, now)).toBe(false)
    }
    for (const override of [{ registered: false }, { decision: 'keep' }, { link: true }, { mtime: now }, { kind: 'scratchpad' }]) {
      expect(eligibleKeeperCopy({ ...copy, ...override }, now)).toBe(false)
    }
  })
})
