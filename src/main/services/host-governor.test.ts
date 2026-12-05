import { describe, it, expect, vi, beforeEach } from 'vitest'
import { HostGovernor, winHostProcesses, availableMemFromVmStat, compressedMemFromVmStat, type HostGovernorDeps } from './host-governor'
import type { HostSample } from '../../shared/host-governor'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-governor-test' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: () => {}, debug: () => {} }) }))
vi.mock('./database', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) }), domains: {} }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], listLiveShellPanes: () => [] } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getSessionRuntime: () => null } }))
vi.mock('./toast', () => ({ pushToast: () => {} }))

const logs: string[] = []
const GB = 1024 ** 3
const PS = [
  '  100     1  0.0  1000  01:00 /sbin/launchd',
  '  200   100  1.0 50000 03:00:00 /bin/zsh -l',
  '  300   200 170.0 800000 02:00:00 com.apple.Virtualization.VirtualMachine',
  '  400   200 90.0 400000 20:00 node /x/node_modules/.bin/vitest run src',
  '  500     1 60.0 900000 40:00 /x/chrome-mac-arm64/Chromium --remote-debugging-port=9222',
  '  600     1 30.0 100000 40:00 node /x/node_modules/typescript/lib/tsc.js -p tsconfig.json',
  '  700     1  2.0 20000 10:00 claude --resume x',
].join('\n')

function deps(over: Partial<HostGovernorDeps> & { load?: () => number; mem?: () => number }): { d: HostGovernorDeps; red: HostSample[]; clear: HostSample[] } {
  const red: HostSample[] = [], clear: HostSample[] = []
  let t = 1_800_000_000_000
  const d: HostGovernorDeps = {
    now: () => (t += 30_000),
    ps: async () => PS,
    vmStat: async () => 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 909.\nPages active: 457933.\nPages inactive: 449374.\nPages speculative: 7625.\n',
    freeDisk: async () => 100 * GB,
    loadavg: over.load ?? (() => 5),
    cores: () => 12,
    totalMem: () => 32 * GB,
    freeMem: over.mem ?? (() => 15 * 1024 ** 2),
    shells: () => new Map([[200, { paneId: 'p-harness', tabId: 't1', title: 'Alex B. — Agent' }]]),
    onRed: (s) => red.push(s),
    onClear: (s) => clear.push(s),
    ...over,
  }
  return { d, red, clear }
}

beforeEach(() => { logs.length = 0 })

describe('host governor sampler', () => {
  it('available RAM is free + inactive + speculative, not the free list alone', () => {
    const text = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 909.\nPages active: 457933.\nPages inactive: 449374.\nPages speculative: 7625.\n'
    expect(availableMemFromVmStat(text, 1)).toBe((909 + 449374 + 7625) * 16384)
    expect(availableMemFromVmStat('garbage', 42)).toBe(42)
  })

  it('load 92 on 12 cores: red once, the top 5 named with owner pane and age, harness spawns are tickets (451), agents cost nothing', async () => {
    let load = 92
    const { d, red, clear } = deps({ load: () => load })
    const g = new HostGovernor(d)
    const s = await g.sample()
    expect(s.level).toBe('red'); expect(g.level()).toBe('red')
    expect(s.counts).toMatchObject({ vm: 1, vitest: 1, chromium: 1, tsc: 1, agent: 1 })
    expect(s.top.map((p) => [p.pid, p.cls, p.owner?.title ?? null])).toEqual([[300, 'vm', 'Alex B. — Agent'], [400, 'vitest', 'Alex B. — Agent'], [500, 'chromium', null], [600, 'tsc', null], [700, 'agent', null]])
    expect(red).toHaveLength(1)
    // 451 (PM ruling A): never refused; a heavy spawn is a ticket the broker queues by memory headroom.
    expect(g.admit('npx vitest run src/x --maxWorkers=1')).toEqual({ ok: true, kind: 'vitest' })
    expect(g.admit('node_modules/.bin/electron scripts/perf/typing-harness/main.cjs --working 20')).toEqual({ ok: true, kind: 'browser' })
    expect(g.admit('claude --resume abc')).toEqual({ ok: true })
    expect(g.admit(undefined)).toEqual({ ok: true })
    expect(g.current().refused).toBe(0)
    // Still red: no second onRed.
    await g.sample()
    expect(red).toHaveLength(1)
    expect(logs.some((l) => /^RED: load 92 on 12 cores/.test(l))).toBe(true)
    // Load drops: one calm sample keeps red (sticky); the second clears it, refusals reset.
    load = 8
    await g.sample()
    expect(g.level()).toBe('red'); expect(clear).toHaveLength(0)
    await g.sample()
    expect(g.level()).toBe('green'); expect(clear).toHaveLength(1)
    expect(g.admit('npx vitest run')).toEqual({ ok: true, kind: 'vitest' })
    expect(g.current().refused).toBe(0)
  })

  it('13 GB free disk and 15 MB on the free list do not make a false red; a failed read is reported, not fatal', async () => {
    const { d } = deps({ freeDisk: async () => { throw new Error('statfs EIO') } })
    const g = new HostGovernor(d)
    const s = await g.sample()
    expect(s.level).toBe('green')
    expect(s.freeDisk).toBeNull()
    expect(s.errors).toEqual(['statfs: statfs EIO'])
    expect(s.availableMem).toBeGreaterThan(6 * GB)
  })

  it('a failed ps keeps the previous process picture and reports the read error', async () => {
    let fail = false
    const { d } = deps({ load: () => 92, ps: async () => { if (fail) throw new Error('ps timed out'); return PS } })
    const g = new HostGovernor(d)
    const first = await g.sample()
    expect(first.top).toHaveLength(5)
    fail = true
    const second = await g.sample()
    expect(second.errors).toEqual(['ps: ps timed out'])
    expect(second.top).toEqual(first.top)
    expect(second.counts).toEqual(first.counts)
    expect(second.level).toBe('red')
  })

  it('concurrent sample() calls share one read', async () => {
    let reads = 0
    const { d } = deps({ ps: async () => { reads++; return PS } })
    const g = new HostGovernor(d)
    await Promise.all([g.sample(), g.sample(), g.sample()])
    expect(reads).toBe(1)
  })
})

describe('the heavy-slot hook', () => {
  it('hands the broker the WHOLE listing, not the top five, with the host reading', async () => {
    const seen: Array<{ pids: number[]; availableMem: number; freeDisk: number | null }> = []
    const { d } = deps({ onProcs: (procs, host) => seen.push({ pids: procs.map((p) => p.pid), ...host }) })
    const g = new HostGovernor(d)
    const s = await g.sample()
    expect(seen).toHaveLength(1)
    // Seven processes in the fixture; `sample.top` keeps five, and a broker that
    // only saw those would reclaim the slots of the other two.
    expect(seen[0].pids).toEqual([100, 200, 300, 400, 500, 600, 700])
    expect(s.top).toHaveLength(5)
    expect(seen[0].availableMem).toBe(s.availableMem)
    expect(seen[0].freeDisk).toBe(s.freeDisk)
  })

  it('carries the owner pane through, so a violation can be named', async () => {
    const seen: Array<Array<string | null>> = []
    const { d } = deps({ onProcs: (procs) => seen.push(procs.map((p) => p.owner?.title ?? null)) })
    await new HostGovernor(d).sample()
    expect(seen[0]).toContain('Alex B. — Agent')
  })

  it('a broker that throws costs the sample nothing but a noted error', async () => {
    const { d } = deps({ onProcs: () => { throw new Error('broker exploded') } })
    const s = await new HostGovernor(d).sample()
    expect(s.level).toBe('green')
    expect(s.counts.vitest).toBe(1)
    expect(s.errors.join()).toContain('broker exploded')
  })

  it('is not called when ps itself failed — no listing, no reconciliation', async () => {
    let calls = 0
    const { d } = deps({ ps: async () => { throw new Error('ps stalled') }, onProcs: () => { calls++ } })
    const s = await new HostGovernor(d).sample()
    expect(calls).toBe(0)
    expect(s.errors.join()).toContain('ps stalled')
  })
})

describe('678: the compressor reading for the heavy hold\'s cause', () => {
  it('reads "Pages occupied by compressor" × page size; null when either is missing', () => {
    const text = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:    8491.\nPages stored in compressor:   3737929.\nPages occupied by compressor:   782170.\n'
    expect(compressedMemFromVmStat(text)).toBe(782170 * 16384)
    expect(compressedMemFromVmStat('Pages occupied by compressor: 5.')).toBeNull()
    expect(compressedMemFromVmStat('Mach Virtual Memory Statistics: (page size of 16384 bytes)')).toBeNull()
  })
})

describe('Windows process table (procs, no ps)', () => {
  const w = (pid: number, ppid: number, name: string, commandLine: string, createdAt: number, cpuMs: number, workingSet = 100 * 1024 ** 2) => ({ pid, ppid, name, commandLine, executablePath: null, createdAt, workingSet, cpuMs })
  const T0 = 1_800_000_000_000

  it('maps the table: rss from the working set, age from creation, CPU from the delta between samples', () => {
    const first = winHostProcesses([w(10, 1, 'node.exe', 'node vitest run', T0 - 60_000, 30_000), w(11, 1, 'cmd.exe', 'cmd', T0 - 1000, 0)], T0, new Map())
    expect(first.procs[0]).toEqual({ pid: 10, ppid: 1, cpu: 50, rss: 100 * 1024 ** 2, ageSec: 60, command: 'node vitest run', comm: 'node.exe' }) // first sight: lifetime average
    const second = winHostProcesses([w(10, 1, 'node.exe', 'node vitest run', T0 - 60_000, 30_000 + 27_000)], T0 + 30_000, first.seen)
    expect(second.procs[0].cpu).toBe(90) // 27 s of CPU in 30 s
    // A reused pid (another creation time) is a new process: lifetime again, not a delta against a stranger.
    const reused = winHostProcesses([w(10, 1, 'node.exe', 'x', T0 + 20_000, 1_000)], T0 + 30_000, first.seen)
    expect(reused.procs[0].cpu).toBe(10)
    expect([...second.seen.keys()]).toEqual([10]) // the dead pid 11 is forgotten
  })
})
