import { describe, expect, it, vi } from 'vitest'
import { HostGovernor, parseMemInfo, type HostGovernorDeps, type HostMemoryReading } from './host-governor'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-governor-test' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./database', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) }), domains: {} }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], listLiveShellPanes: () => [] } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getSessionRuntime: () => null } }))
vi.mock('./toast', () => ({ pushToast: () => {} }))

/**
 * Linux host governor: MemAvailable and swap from /proc/meminfo, through the injected `memInfo` reader.
 * No test here reads the real /proc; the text is synthetic.
 */
const GB = 1024 ** 3
const KB = 1024

/** A /proc/meminfo body, values in kB as the kernel prints them. Extra lines are noise the parser must skip. */
const meminfo = (f: { total: number; free: number; available?: number; swapTotal?: number; swapFree?: number }): string => [
  `MemTotal:       ${f.total / KB} kB`,
  `MemFree:        ${f.free / KB} kB`,
  ...(f.available === undefined ? [] : [`MemAvailable:   ${f.available / KB} kB`]),
  'Buffers:           1024 kB',
  'Cached:         4096000 kB',
  ...(f.swapTotal === undefined ? [] : [`SwapTotal:      ${f.swapTotal / KB} kB`, `SwapFree:       ${(f.swapFree ?? f.swapTotal) / KB} kB`]),
  'HugePages_Total:       0',
  '',
].join('\n')

describe('parseMemInfo', () => {
  it('reads MemAvailable and swap used and size, kB to bytes', () => {
    const r = parseMemInfo(meminfo({ total: 16 * GB, free: 1 * GB, available: 9 * GB, swapTotal: 4 * GB, swapFree: 3 * GB }))
    expect(r).toEqual({ availableMem: 9 * GB, swapUsed: 1 * GB, swapTotal: 4 * GB })
  })

  it('SwapTotal 0 is no swap (0 of 0), not an error and not unknown', () => {
    const r = parseMemInfo(meminfo({ total: 16 * GB, free: 1 * GB, available: 9 * GB, swapTotal: 0 }))
    expect(r).toEqual({ availableMem: 9 * GB, swapUsed: 0, swapTotal: 0 })
  })

  it('a missing MemAvailable is null (kernels before 3.14), and swap is still read', () => {
    const r = parseMemInfo(meminfo({ total: 16 * GB, free: 1 * GB, swapTotal: 2 * GB, swapFree: 2 * GB }))
    expect(r).toEqual({ availableMem: null, swapUsed: 0, swapTotal: 2 * GB })
  })

  it('missing swap lines are unknown, never zero', () => {
    const r = parseMemInfo(meminfo({ total: 16 * GB, free: 1 * GB, available: 9 * GB }))
    expect(r).toEqual({ availableMem: 9 * GB, swapUsed: null, swapTotal: null })
  })

  it('empty or unrelated text reads nothing', () => {
    expect(parseMemInfo('')).toEqual({ availableMem: null, swapUsed: null, swapTotal: null })
    expect(parseMemInfo('not a meminfo\nMemAvailable: lots')).toEqual({ availableMem: null, swapUsed: null, swapTotal: null })
  })

  it('SwapFree above SwapTotal (a torn read) never reports negative use', () => {
    const r = parseMemInfo('MemAvailable: 1024 kB\nSwapTotal: 1024 kB\nSwapFree: 2048 kB\n')
    expect(r.swapUsed).toBe(0)
  })
})

const deps = (over: Partial<HostGovernorDeps> = {}): HostGovernorDeps => ({
  now: () => 1_800_000_000_000, ps: async () => '', vmStat: async () => '', freeDisk: async () => 200 * GB,
  loadavg: () => 1, cores: () => 8, totalMem: () => 16 * GB, freeMem: () => 1 * GB, shells: () => new Map(),
  onRed: () => {}, onClear: () => {},
  // What the live wiring does off darwin: the macOS readers answer with an empty string.
  memStats: async () => '', kernelMemLevel: async () => '',
  ...over,
})

describe('host governor on Linux: the sample from /proc/meminfo', () => {
  it('available memory is MemAvailable, not os.freemem(); swap is used and size; macOS-only signals stay null', async () => {
    const readings: HostMemoryReading[] = []
    const g = new HostGovernor(deps({
      memInfo: async () => meminfo({ total: 16 * GB, free: 1 * GB, available: 9 * GB, swapTotal: 4 * GB, swapFree: 3 * GB }),
      onProcs: (_p, host) => { readings.push(host) },
    }))
    const s = await g.sample()
    expect(s.availableMem).toBe(9 * GB)
    expect(s.swapUsed).toBe(1 * GB)
    expect(s.swapTotal).toBe(4 * GB)
    expect(s.memPressure).toBeNull()
    expect(readings[0].compressedMem).toBeNull()
    expect(s.errors).toEqual([])
    expect(s.memLevel).toBe('green')
  })

  it('no swap (SwapTotal 0) is reported as 0 of 0 with no error', async () => {
    const g = new HostGovernor(deps({ memInfo: async () => meminfo({ total: 16 * GB, free: 1 * GB, available: 9 * GB, swapTotal: 0 }) }))
    const s = await g.sample()
    expect(s.swapUsed).toBe(0)
    expect(s.swapTotal).toBe(0)
    expect(s.errors).toEqual([])
    expect(s.memLevel).toBe('green')
  })

  it('a full swap partition (or zram) is reported truthfully but never gates: healthy RAM stays green', async () => {
    const readings: HostMemoryReading[] = []
    const g = new HostGovernor(deps({
      memInfo: async () => meminfo({ total: 16 * GB, free: 1 * GB, available: 9 * GB, swapTotal: 1 * GB, swapFree: 0 }),
      onProcs: (_p, host) => { readings.push(host) },
    }))
    const s = await g.sample()
    expect(s.swapUsed).toBe(1 * GB)
    expect(s.swapTotal).toBe(1 * GB)
    expect(s.memLevel).toBe('green')
    expect(s.memReasons).toEqual([])
    expect(readings[0].memLevel).toBe('green')
    // The broker's gate reads swap as headroom and as a share; on Linux it gets neither.
    expect(readings[0].swapUsed).toBeNull()
    expect(readings[0].swapTotal).toBeNull()
  })

  it('a full swap with RAM under 2 GB is amber on RAM alone, not the macOS swap-and-RAM red', async () => {
    const g = new HostGovernor(deps({ memInfo: async () => meminfo({ total: 16 * GB, free: 1 * GB, available: 1.5 * GB, swapTotal: 1 * GB, swapFree: 0 }) }))
    const s = await g.sample()
    expect(s.availableMem).toBe(1.5 * GB)
    expect(s.swapUsed).toBe(1 * GB)
    expect(s.memLevel).toBe('amber')
    expect(g.current().memoryBrake).toBe(false)
  })

  it('a missing MemAvailable falls back to os.freemem() and says so; swap is still read', async () => {
    const g = new HostGovernor(deps({ memInfo: async () => meminfo({ total: 16 * GB, free: 1 * GB, swapTotal: 2 * GB, swapFree: 2 * GB }) }))
    const s = await g.sample()
    expect(s.availableMem).toBe(1 * GB)
    expect(s.swapTotal).toBe(2 * GB)
    expect(s.errors.join()).toMatch(/meminfo: MemAvailable missing/)
  })

  it('an unreadable /proc/meminfo falls back to os.freemem(), records the error, and leaves swap unknown', async () => {
    const g = new HostGovernor(deps({ memInfo: async () => { throw new Error('EACCES: permission denied') } }))
    const s = await g.sample()
    expect(s.availableMem).toBe(1 * GB)
    expect(s.swapUsed).toBeNull()
    expect(s.swapTotal).toBeNull()
    expect(s.errors.join()).toMatch(/meminfo: EACCES/)
  })

  it('without the reader (macOS, Windows) the sample is what it was: os.freemem() and the sysctl swap', async () => {
    const g = new HostGovernor(deps({ memStats: async () => 'total = 1024.00M  used = 512.00M  free = 512.00M\n1\n' }))
    const s = await g.sample()
    expect(s.availableMem).toBe(1 * GB)
    expect(s.swapTotal).toBe(1024 * 1024 ** 2)
    expect(s.memPressure).toBe('normal')
  })
})
