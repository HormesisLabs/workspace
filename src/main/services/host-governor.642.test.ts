/**
 * 642: the governor drives the memory admission gate from its own samples: kernel pressure every 30 s and the Jetsam
 * watch. Heavy grants read the gate from the reading it pushes (`HostMemoryReading.admission`); agent-requested
 * starts read it through `onAdmission`. The recovery window is memory red too (idle agents keep sleeping).
 */
import { describe, expect, it, vi } from 'vitest'
import { HostGovernor, type HostGovernorDeps, type HostMemoryReading } from './host-governor'
import { acquire, createState, reconcile } from '../../shared/heavy-slots'
import { agentAdmissionHolds, type AdmissionState } from '../../shared/memory-admission'
import { HeavySlotsBroker } from './heavy-slots'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-governor-test' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./database', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) }), domains: {} }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], listLiveShellPanes: () => [] } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getSessionRuntime: () => null } }))
vi.mock('./toast', () => ({ pushToast: () => {} }))

const GB = 1024 ** 3
const T0 = Date.parse('2026-11-14T10:50:00Z')

function rig(over: Partial<HostGovernorDeps> & { pressure: () => number; jetsam?: () => Promise<number | null> }) {
  let clock = T0
  let host!: HostMemoryReading
  const admissions: AdmissionState[] = []
  const levels: string[] = []
  const g = new HostGovernor({
    now: () => clock, ps: async () => '', vmStat: async () => '',
    memStats: async () => `total = 4096.00M used = 1024.00M\n${over.pressure()}`,
    kernelMemLevel: async () => '40',
    freeDisk: async () => 100 * GB, loadavg: () => 5, cores: () => 12,
    totalMem: () => 64 * GB, freeMem: () => 20 * GB, shells: () => new Map(),
    onRed: () => {}, onClear: () => {}, onProcs: (_p, h) => { host = h },
    onMemory: (level) => { levels.push(level) },
    onAdmission: (next) => { admissions.push(next) },
    ...(over.jetsam ? { lastJetsamAt: over.jetsam } : {}),
  })
  return {
    g, admissions, levels,
    host: () => host,
    async at(ms: number) { clock = ms; return g.sample() },
  }
}

describe('642 governor · memory admission', () => {
  it('a fresh Jetsam report at normal pressure closes heavy grants and agent starts, says why, and makes memory red', async () => {
    const jetsamAt = T0 - 60_000
    const r = rig({ pressure: () => 1, jetsam: async () => jetsamAt })
    const sample = await r.at(T0)
    expect(r.g.admission()).toMatchObject({ recovering: true, trippedBy: 'jetsam', lastJetsamAt: jetsamAt })
    expect(r.host().admission?.recovering).toBe(true)
    expect(sample.memLevel).toBe('red')
    expect(sample.memReasons?.join(' ')).toMatch(/recovering from a Jetsam event at 10:49Z/)
    expect(r.levels.at(-1)).toBe('red')
    expect(agentAdmissionHolds(r.admissions.at(-1)!).map((h) => h.signal)).toEqual(['recovery-window'])
    const slots = reconcile(createState({ cores: 12 }), { host: r.host(), procs: [], now: T0 })
    const ask = acquire(slots.state, { kind: 'test', owner: { role: '642' }, memoryMb: 256 }, T0 + 1000)
    expect(ask.result.granted).toBe(false)
  })

  it('reopens ten minutes after the report (pressure normal throughout); a failed watch read keeps the newest report', async () => {
    let fail = false
    const jetsamAt = T0
    const r = rig({ pressure: () => 1, jetsam: async () => { if (fail) throw new Error('EACCES'); return jetsamAt } })
    for (let t = T0; t < T0 + 10 * 60_000; t += 30_000) {
      fail = (t - T0) % 90_000 === 30_000
      const s = await r.at(t)
      if (fail) expect(s.errors.join()).toContain('jetsam watch: EACCES')
      expect(r.g.admission().recovering).toBe(true)
    }
    await r.at(T0 + 10 * 60_000)
    expect(r.g.admission().recovering).toBe(false)
    expect(r.g.admission().lastJetsamAt).toBe(jetsamAt)
  })

  it('critical → warn: the recovery window holds agent starts at warn; heavy grants stay closed until 5 min of normal', async () => {
    let pressure = 4
    const r = rig({ pressure: () => pressure })
    await r.at(T0)
    pressure = 2
    for (let t = T0 + 30_000; t <= T0 + 20 * 60_000; t += 30_000) await r.at(t)
    // 629 released here after two warn samples with healthy RAM; 642 does not.
    expect(agentAdmissionHolds(r.g.admission()).map((h) => h.signal)).toEqual(['recovery-window'])
    pressure = 1
    for (let t = T0 + 20 * 60_000 + 30_000; t < T0 + 25 * 60_000 + 30_000; t += 30_000) await r.at(t)
    expect(r.g.admission().recovering).toBe(true)
    await r.at(T0 + 25 * 60_000 + 30_000)
    expect(r.g.admission().recovering).toBe(false)
    const slots = reconcile(createState({ cores: 12 }), { host: r.host(), procs: [], now: T0 + 25 * 60_000 + 30_000 })
    expect(acquire(slots.state, { kind: 'test', owner: { role: '642' }, memoryMb: 256 }, T0 + 25 * 60_000 + 31_000).result.granted).toBe(true)
  })

  it('r2 (review r1): the live broker queues heavy runs until the governor\'s first sample with a process list; a failed first sample keeps them queued', async () => {
    let clock = T0
    let psFails = true
    const broker = new HeavySlotsBroker({ now: () => clock, cores: () => 12, log: () => {} })
    const g = new HostGovernor({
      now: () => clock, ps: async () => { if (psFails) throw new Error('ps timed out'); return '' }, vmStat: async () => '',
      memStats: async () => 'total = 4096.00M used = 1024.00M\n1', kernelMemLevel: async () => '40',
      freeDisk: async () => 100 * GB, loadavg: () => 5, cores: () => 12, totalMem: () => 64 * GB, freeMem: () => 20 * GB,
      shells: () => new Map(), onRed: () => {}, onClear: () => {}, onProcs: (procs, h) => broker.feedSample(procs, h),
    })
    // The API is up before the governor's first sample.
    const asked = broker.take({ kind: 'test', owner: { role: '642-r2', paneId: 'p' }, memoryMb: 256 })
    expect(asked.granted).toBe(false)
    if (!asked.granted) expect(asked.reason).toMatch(/no memory sample yet/)
    // The first sample is late and its `ps` fails: nothing is fed, nothing granted.
    clock = T0 + 5 * 60_000
    expect((await g.sample()).errors.join()).toContain('ps timed out')
    expect(broker.status(asked.ticket.id)?.state).toBe('queued')
    expect(broker.take({ kind: 'vitest', owner: { role: '642-r2b', paneId: 'p' } }).granted).toBe(false)
    // The first good sample drains the queue.
    psFails = false
    clock += 30_000
    await g.sample()
    expect(broker.status(asked.ticket.id)?.state).toBe('granted')
  })
})
