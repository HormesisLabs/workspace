import { describe, expect, it, vi } from 'vitest'
import { HostGovernor, type HostMemoryReading } from './host-governor'
import { acquire, createState, reconcile } from '../../shared/heavy-slots'
import { memoryBudgetTarget } from './memory-budget'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-governor-test' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
vi.mock('./database', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) }), domains: {} }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], listLiveShellPanes: () => [] } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getSessionRuntime: () => null } }))
vi.mock('./toast', () => ({ pushToast() {} }))

// Regression from the agent's round-1 review probe. The founder's own main.log on 10-11 Nov shows kernel pressure
// flicking warn -> normal -> warn within a minute (e.g. 08:24:53 warn, 08:25:36 normal, 08:25:53 warn on 11 Nov)
// while swap stays full. One normal blip must not release the brake: the brief asks for no flapping.
const GB = 1024 ** 3
const NOW = 1_000_000_000
describe('rev608: a one-sample pressure blip with swap still full', () => {
  it('does not start the held heavy jobs or clear the sleep target', async () => {
    const used = 10.6
    let pressure = 2
    let host!: HostMemoryReading
    let target: number | null = null
    const g = new HostGovernor({
      now: () => NOW, ps: async () => '', vmStat: async () => '',
      memStats: async () => `total = ${11.3 * 1024}M used = ${used * 1024}M\n${pressure}`,
      freeDisk: async () => 100 * GB, loadavg: () => 5, cores: () => 12,
      totalMem: () => 64 * GB, freeMem: () => 5.1 * GB, shells: () => new Map(),
      onRed() {}, onClear() {}, onProcs: (_, h) => { host = h },
      onMemory: level => { target = memoryBudgetTarget(level, 60) },
    })
    await g.sample()
    let slots = reconcile(createState({ cores: 12 }), { host, procs: [], now: NOW }).state
    for (let i = 0; i < 3; i++) slots = acquire(slots, { kind: 'test', owner: { role: `p${i}` }, memoryMb: 256 }, NOW).state
    expect(target).not.toBeNull()
    pressure = 1 // one normal reading, swap still 94 %
    await g.sample()
    const blip = reconcile(slots, { host, procs: [], now: NOW + 30_000 })
    expect(blip.started.map(t => t.owner.role), 'heavy jobs started on a single normal blip with swap 94 %').toEqual([])
    expect(target, 'sleep target cleared (waiters nudged) on a single normal blip').not.toBeNull()
    // Warn and unknown readings each break the consecutive-normal streak.
    for (const reading of [2, 1, 0, 1]) {
      pressure = reading
      await g.sample()
      expect(reconcile(slots, { host, procs: [], now: NOW + 30_000 }).started).toEqual([])
      expect(target).not.toBeNull()
    }
    await g.sample() // second consecutive normal sample
    expect(target).toBeNull()
    expect(reconcile(slots, { host, procs: [], now: NOW + 60_000 }).started).toHaveLength(3)
  })
  it('a broker-only read at the blip (no governor metadata) does not release either', () => {
    const host = { availableMem: 5.1 * GB, totalMem: 64 * GB, freeDisk: 100 * GB, swapUsed: 10.6 * GB, swapTotal: 11.3 * GB, memPressure: 'warn' as const }
    let state = reconcile(createState({ cores: 12 }), { host, procs: [], now: 1 }).state
    state = acquire(state, { kind: 'test', owner: { role: 'b' }, memoryMb: 256 }, 2).state
    const blip = reconcile(state, { host: { ...host, memPressure: 'normal' }, procs: [], now: 3 })
    expect(blip.started).toEqual([])
    const again = reconcile(blip.state, { host: { ...host, memPressure: 'normal' }, procs: [], now: 4 })
    expect(again.started).toHaveLength(1)
    expect(reconcile(blip.state, { host: { ...host, swapUsed: 7 * GB }, procs: [], now: 5 }).started).toEqual([])
  })
})
