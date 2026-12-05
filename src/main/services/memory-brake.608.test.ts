import { describe, expect, it, vi } from 'vitest'
import { HostGovernor, type HostMemoryReading } from './host-governor'
import { acquire, createState, reconcile, describeSlots } from '../../shared/heavy-slots'
import { effectiveLiveAgentBudget, memoryBudgetTarget } from './memory-budget'
import { pickSuspensionCandidates, SUSPEND_MAX_PER_SWEEP, type SuspensionRow } from './agent-suspension'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-governor-test' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
vi.mock('./database', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) }), domains: {} }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], listLiveShellPanes: () => [] } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getSessionRuntime: () => null } }))
vi.mock('./toast', () => ({ pushToast() {} }))

const GB = 1024 ** 3
const NOW = 1_000_000_000
describe('608 release331 memory brake', () => {
  it.each(['RAM', 'pressure'])('holds three requests and sleeps eligible idle agents until %s releases it', async release => {
    let used = 10.6, pressure = 2, available = 5.1
    let host!: HostMemoryReading
    let target: number | null = null
    let live = 60
    const g = new HostGovernor({
      now: () => NOW, ps: async () => '', vmStat: async () => '',
      memStats: async () => `total = ${11.3 * 1024}M used = ${used * 1024}M\n${pressure}`,
      freeDisk: async () => 100 * GB, loadavg: () => 5, cores: () => 12,
      totalMem: () => 64 * GB, freeMem: () => available * GB, shells: () => new Map(),
      onRed() {}, onClear() {}, onProcs: (_, h) => { host = h },
      onMemory: level => { target = memoryBudgetTarget(level, live) },
    })
    await g.sample()
    expect(host.memLevel).toBe('red')
    let slots = reconcile(createState({ cores: 12 }), { host, procs: [], now: NOW }).state
    for (let i = 0; i < 3; i++) {
      const ask = acquire(slots, { kind: 'test', owner: { role: `608-${i}` }, memoryMb: 256 }, NOW)
      expect(ask.result.granted).toBe(false)
      slots = ask.state
    }
    expect(describeSlots(slots)).toMatch(/Memory pressure brake/)
    const rows: SuspensionRow[] = Array.from({ length: 60 }, (_, i) => ({
      sessionId: String(i), kind: 'claude', visible: i === 0, busy: i === 1,
      lastVisibleAt: 0, lastOutputAt: 0, suspended: false, resumable: true,
      obligations: i === 2 ? ['lead'] : i === 3 ? ['monitor-or-loop'] : i === 4 ? ['map-pane'] : [],
    }))
    const picked = pickSuspensionCandidates(rows, { liveAgentBudget: effectiveLiveAgentBudget(60, target), idleSuspendMinutes: 0 }, NOW)
    expect(picked).toHaveLength(SUSPEND_MAX_PER_SWEEP)
    expect(picked.every(id => Number(id) >= 5)).toBe(true)
    live -= picked.length
    await g.sample()
    expect(target).toBe(live - SUSPEND_MAX_PER_SWEEP)
    // The sysctl parser rounds bytes; exact 75% is covered with integers in the shared boundary test.
    for (const share of [0.85, 0.80, 0.751, 0.84]) {
      used = 11.3 * share
      await g.sample()
      expect(host.memLevel).toBe('red')
      expect(reconcile(slots, { host, procs: [], now: NOW }).started).toEqual([])
    }
    if (release === 'RAM') available = 13
    else pressure = 1
    await g.sample()
    {
      expect(host.memLevel).toBe('red')
      expect(reconcile(slots, { host, procs: [], now: NOW }).started).toEqual([])
      await g.sample()
    }
    expect(host.memLevel).not.toBe('red')
    expect(target).toBeNull()
    // 642 (PM ruling 14 Nov) held heavy grants at warn even after healthy RAM ended the brake; 669 (PM, 20 Nov): at warn
    // they start once RAM headroom is ≥ 8 GB (13 GB available here), on normal pressure as before (no critical sample, so
    // no recovery window).
    expect(reconcile(slots, { host, procs: [], now: NOW }).started).toHaveLength(3)
  })
})
