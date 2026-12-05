import { describe, expect, it, vi } from 'vitest'
import { HostGovernor, availableMemFromVmStat, type HostGovernorDeps, type HostMemoryReading } from './host-governor'
import { acquire, createState, reconcile, describeSlots } from '../../shared/heavy-slots'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Read, not imported: tsconfig.node.json lists no .json, so an import fails `tsc --build` (TS6307; heavy-slots.451.test.ts does the same).
const recorded = JSON.parse(readFileSync(join(__dirname, '../../shared/__fixtures__/host-0711-memory.json'), 'utf8')) as { vm_stat: string; sysctl: string }

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-governor-test' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./database', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) }), domains: {} }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], listLiveShellPanes: () => [] } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getSessionRuntime: () => null } }))
vi.mock('./toast', () => ({ pushToast: () => {} }))


const GB = 1024 ** 3
const value = (key: string) => recorded.sysctl.split('\n').find(l => l.startsWith(key + ':'))!.split(': ')[1]
const legacy = availableMemFromVmStat(recorded.vm_stat, 0)
async function read(over: Partial<HostGovernorDeps> = {}) {
  let host!: HostMemoryReading
  const g = new HostGovernor({
    now: () => 1, ps: async () => '', vmStat: async () => recorded.vm_stat,
    memStats: async () => value('vm.swapusage') + '\n' + value('kern.memorystatus_vm_pressure_level'),
    kernelMemLevel: async () => value('kern.memorystatus_level'),
    freeDisk: async () => 100 * GB, loadavg: () => 20, cores: () => 12,
    totalMem: () => Number(value('hw.memsize')), freeMem: () => GB,
    shells: () => new Map(), onRed: () => {}, onClear: () => {},
    onProcs: (_procs, h) => { host = h }, ...over,
  })
  const sample = await g.sample()
  return { sample, host, g, getHost: () => host }
}
const ready = (host: HostMemoryReading) => reconcile(createState({ cores: 12 }), { host, procs: [], now: 1 }).state
const take = (state: ReturnType<typeof ready>, memoryMb = 1024) => acquire(state, { kind: 'test', owner: { role: '597' }, memoryMb }, 2)

describe('597 kernel memory admission', () => {
  it('uses the recorded kernel headroom, while the old measure falls below 25%', async () => {
    const { host, sample } = await read()
    expect(legacy / host.totalMem).toBeLessThan(0.25)
    expect(sample.availableMem).toBe(host.totalMem * 0.41)
    expect(host.availableMem).toBe(sample.availableMem)
    expect(host.memPressure).toBe('warn')
  })
  // 669 (PM, 20 Nov) supersedes 642's "warn holds whatever RAM says": warn admits at ≥ 8 GB of RAM headroom.
  it('669: the recorded warn sample with 41% available RAM admits; with under 8 GB of RAM headroom it holds and says why', async () => {
    const { host } = await read()
    const state = ready(host)
    expect(state.blocked).toBeNull()
    expect(describeSlots(state)).toContain('memory pressure warn')
    expect(host.availableMem - 2 * GB).toBeGreaterThanOrEqual(8 * GB)
    expect(take(state).result.granted).toBe(true)
    const asked = take(ready({ ...host, availableMem: 9 * GB }))
    expect(asked.result.granted).toBe(false)
    if (!asked.result.granted) expect(asked.result.reason).toMatch(/kernel memory pressure is warn/)
  })
  it('admits once pressure is normal (counterfactual pressure only), despite high swap share', async () => {
    const { host } = await read({ memStats: async () => value('vm.swapusage') + '\n1' })
    expect(take(ready(host)).result.granted).toBe(true)
    expect(take(ready({ ...host, availableMem: legacy })).result.granted).toBe(true)
  })
  it.each(['4'])('hard-stops pressure %s even with healthy legacy RAM and low swap', async pressure => {
    const { host } = await read({ vmStat: async () => '', freeMem: () => 20 * GB,
      memStats: async () => 'total = 1024.00M used = 0.00M\n' + pressure })
    expect(take(ready(host)).result.granted).toBe(false)
  })
  it.each(['', 'garbage', '-1', '101', 'NaN', 'Infinity', '41\n2'])('invalid kernel level %j keeps the fallback', async text => {
    const { host } = await read({ kernelMemLevel: async () => text })
    expect(host.availableMem).toBe(legacy)
  })
  it('missing or failing kernel reads retain vm_stat', async () => {
    expect((await read({ kernelMemLevel: undefined })).host.availableMem).toBe(legacy)
    const { host, sample } = await read({ kernelMemLevel: async () => { throw Error('unavailable') } })
    expect(host.availableMem).toBe(legacy)
    expect(sample.errors.join()).toContain('unavailable')
  })
  it('does not reuse a previous kernel success when the next read fails', async () => {
    let failed = false
    const { g } = await read({ kernelMemLevel: async () => {
      if (failed) throw Error('later failure')
      return '41'
    } })
    failed = true
    const next = await g.sample()
    expect(next.availableMem).toBe(legacy)
    expect(next.errors.join()).toContain('later failure')
  })
  it('642: after critical, the queued ticket starts by itself once pressure has been normal for 5 min, not before', async () => {
    let clock = 1, pressure = '4'
    const { g, getHost } = await read({ now: () => clock, memStats: async () => value('vm.swapusage') + '\n' + pressure })
    const queued = take(ready(getHost()))
    expect(queued.result.granted).toBe(false)
    let state = queued.state
    pressure = '1'
    const started: number[] = []
    for (clock = 30_001; clock <= 30_001 + 6 * 60_000; clock += 30_000) {
      await g.sample()
      const r = reconcile(state, { host: getHost(), procs: [], now: clock })
      state = r.state
      if (r.started.length) started.push(clock)
    }
    // Normal from 30 001: five minutes later, at the first sample on or after 330 001.
    expect(started).toEqual([330_001])
  })
  it('uses the configured floor on each sample (1% default; 1–40% setting)', async () => {
    // 642: normal pressure here (warn alone now holds heavy grants); this case is about the floors.
    const { host } = await read({ memStats: async () => 'total = 16384M used = 4096M\n1', kernelMemLevel: async () => '20' })
    expect(take(ready(host)).result.granted).toBe(true)
    const configured = await read({ memStats: async () => 'total = 16384M used = 4096M\n1', kernelMemLevel: async () => '20', memoryFloorPercent: () => 25 })
    expect(take(ready(configured.host)).result.granted).toBe(false)
    expect(ready(configured.host).blocked).toContain('below 25 %')
    const low = await read({ kernelMemLevel: async () => '0' })
    expect(take(ready(low.host)).result.granted).toBe(false)
    const boundary = await read({ kernelMemLevel: async () => '1' })
    // At 1 % the percentage floor passes; the 2 GB reserve may still hold small hosts.
    expect(String(ready(boundary.host).blocked ?? '')).not.toContain('no slots below 1 %')
  })
  it('a live setting change drains a held ticket on the next governor sample', async () => {
    let floor = 25
    const { host, g, getHost } = await read({ memStats: async () => 'total = 16384M used = 4096M\n1', kernelMemLevel: async () => '20', memoryFloorPercent: () => floor })
    const queued = take(ready(host))
    expect(queued.result.granted).toBe(false)
    floor = 1
    await g.sample()
    const updated = reconcile(queued.state, { host: getHost(), procs: [], now: 30_001 })
    expect(updated.started.map(t => t.id)).toEqual([queued.result.ticket.id])
  })
  it('642: healthy RAM with warn holds (629 admitted it); normal admits; unknown pressure retains the low-RAM fallback', async () => {
    const over = { totalMem: () => 8 * GB, kernelMemLevel: async () => '20' }
    const swap = 'total = 16384.00M used = 15360.00M'
    const warned = await read({ ...over, memStats: async () => swap + '\n2' })
    expect(take(ready(warned.host), 256).result.granted).toBe(false)
    const normal = await read({ ...over, memStats: async () => swap + '\n1' })
    // 1.6 GB RAM + 1 GB free swap - 2 GB reserve fits a 256 MB run.
    expect(take(ready(normal.host), 256).result.granted).toBe(true)
    const unknown = await read({ ...over, memStats: async () => swap })
    expect(take(ready(unknown.host), 256).result.granted).toBe(false)
  })
  it('zero is a valid kernel level and cannot fall back to healthier RAM', async () => {
    const { host } = await read({ kernelMemLevel: async () => '0' })
    expect(host.availableMem).toBe(0)
    expect(take(ready(host)).result.granted).toBe(false)
  })
  it('keeps the 2 GB reserve and subtracts promises between samples', async () => {
    const { host } = await read({ memStats: async () => 'total = 1024.00M used = 1024.00M\n1' })
    const a = take(ready(host), 8 * 1024)
    expect(a.result.granted).toBe(true)
    expect(take(a.state, 4 * 1024).result.granted).toBe(false)
    expect(take(ready(host), 12 * 1024).result.granted).toBe(false)
  })
})
