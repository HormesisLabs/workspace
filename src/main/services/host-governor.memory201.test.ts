import { describe, expect, it, vi } from 'vitest'
import { HostGovernor, type HostGovernorDeps } from './host-governor'
import { hostBar } from './workspace-health/invariants'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-governor-test' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./database', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) }), domains: {} }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], listLiveShellPanes: () => [] } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getSessionRuntime: () => null } }))
vi.mock('./toast', () => ({ pushToast: () => {} }))

/** 201: the Host chip needs memory pressure and swap, read in the same 30 s sample as load and disk. */
const GB = 1024 ** 3
const PS = '  300     1 180.0 2097152 02:00:00 node /x/node_modules/.bin/vitest run src\n  400     1 60.0 1258291 40:00 /Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace'
const deps = (over: Partial<HostGovernorDeps> = {}): HostGovernorDeps => ({
  now: () => 1_800_000_000_000, ps: async () => PS, vmStat: async () => '', freeDisk: async () => 29.4 * GB,
  loadavg: () => 7.3, cores: () => 12, totalMem: () => 64 * GB, freeMem: () => 6 * GB, shells: () => new Map(),
  onRed: () => {}, onClear: () => {},
  memStats: async () => 'total = 10240.00M  used = 9521.44M  free = 718.56M  (encrypted)\n2\n',
  ...over,
})

describe('host governor: memory pressure and swap (201)', () => {
  it('the sample carries swap and the kernel pressure level, and the host bar passes them through with the top consumers', async () => {
    const g = new HostGovernor(deps())
    const s = await g.sample()
    expect(s.swapTotal).toBe(10240 * 1024 ** 2)
    expect(s.memPressure).toBe('warn')
    const h = hostBar({ host: g.current(), scratch: null })!
    expect(h).toMatchObject({ swapTotal: 10240 * 1024 ** 2, memPressure: 'warn', totalMem: 64 * GB, freeDisk: 29.4 * GB })
    expect(h.top?.map(t => t.name)).toEqual(['node vitest run src', 'Hormesis Workspace'])
    expect(h.top?.[0]).toMatchObject({ cpu: 180, where: 'outside Workspace' })
  })

  it('a failed read is unknown and named in the sample errors, never a zero', async () => {
    const g = new HostGovernor(deps({ memStats: async () => { throw new Error('sysctl: timeout') } }))
    const s = await g.sample()
    expect(s.swapUsed).toBeNull(); expect(s.memPressure).toBeNull()
    expect(s.errors.join()).toMatch(/sysctl: timeout/)
  })
})
