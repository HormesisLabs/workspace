import { describe, it, expect, vi, beforeEach } from 'vitest'
import { HostGovernor, type HostGovernorDeps } from './host-governor'
import type { HostLevel } from '../../shared/host-governor'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-governor-test' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: () => {}, debug: () => {} }) }))
vi.mock('./database', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) }), domains: {} }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], listLiveShellPanes: () => [] } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getSessionRuntime: () => null } }))
vi.mock('./toast', () => ({ pushToast: () => {} }))

/**
 * 451 (PM ruling A, 21 Oct): the governor no longer refuses a heavy spawn — it says what the spawn costs, and the
 * heavy-slot broker queues it on a ticket (202). And memory gets its own sticky level, read every sample, because
 * the host alarm never looked at swap: at 95 % swap and load 158 it saw 7 GB "available".
 */
const logs: string[] = []
const GB = 1024 ** 3
const PS = '  100     1  0.0  1000  01:00 /sbin/launchd\n  400   1 90.0 400000 20:00 node /x/node_modules/.bin/vitest run src'
// 7.2 GB available (free + inactive + speculative at 16 KiB pages).
const VMSTAT = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 9000.\nPages inactive: 460000.\nPages speculative: 2000.\n'
// r4: 1.5 GB available (98304 pages of 16 KiB): under the 2 GB that memory red now needs beside high swap.
const VMSTAT_LOW = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 8304.\nPages inactive: 90000.\nPages speculative: 0.\n'
const swap = (usedGb: number, totalGb: number) => `total = ${(totalGb * 1024).toFixed(2)}M  used = ${(usedGb * 1024).toFixed(2)}M  free = ${((totalGb - usedGb) * 1024).toFixed(2)}M  (encrypted)\n2\n`

function make(over: Partial<HostGovernorDeps> & { memStat?: () => string } = {}) {
  let t = 1_800_000_000_000
  const memory: Array<{ level: HostLevel }> = []
  const procsSeen: Array<Record<string, unknown>> = []
  const d: HostGovernorDeps = {
    now: () => (t += 30_000),
    ps: async () => PS,
    vmStat: async () => VMSTAT,
    memStats: async () => (over.memStat ?? (() => swap(4, 10)))(),
    freeDisk: async () => 100 * GB,
    loadavg: () => 5,
    cores: () => 12,
    totalMem: () => 32 * GB,
    freeMem: () => 15 * 1024 ** 2,
    shells: () => new Map(),
    onRed: () => {},
    onClear: () => {},
    onMemory: (level) => memory.push({ level }),
    onProcs: (_p, host) => procsSeen.push(host as unknown as Record<string, unknown>),
    ...over,
  }
  return { g: new HostGovernor(d), memory, procsSeen }
}

beforeEach(() => { logs.length = 0 })

describe('451 · admit never refuses: it says what the spawn costs', () => {
  it('at amber and at red a test command is a ticket of its kind, never ok:false', async () => {
    for (const disk of [30 * GB, 5 * GB]) { // amber, red
      const { g } = make({ freeDisk: async () => disk })
      await g.sample()
      expect(g.level()).not.toBe('green')
      expect(g.admit('npx vitest run src/main')).toEqual({ ok: true, kind: 'vitest' })
      expect(g.admit('npx tsc --noEmit')).toEqual({ ok: true, kind: 'tsc' })
      expect(g.admit('npm run dist:founder')).toEqual({ ok: true, kind: 'build' })
      expect(g.current().refused).toBe(0)
    }
  })

  it('green too: the budget queues by memory, not by the alarm, so a heavy spawn always takes a ticket', async () => {
    const { g } = make()
    await g.sample()
    expect(g.level()).toBe('green')
    expect(g.admit('npx vitest run')).toEqual({ ok: true, kind: 'vitest' })
  })

  it('a release-candidate tree is a release (never queued); an agent or a plain shell costs nothing', async () => {
    const { g } = make({ freeDisk: async () => 5 * GB })
    await g.sample()
    expect(g.admit('npm run dist:founder', { cwd: '/tmp/hormesis-founder-309-x2n7nyb7' })).toEqual({ ok: true, kind: 'release' })
    expect(g.admit('claude')).toEqual({ ok: true })
    expect(g.admit(undefined)).toEqual({ ok: true })
  })
})

describe('451 · memory has its own sticky level, and it is read every sample', () => {
  it('629: swap 95% with warn and healthy RAM is amber', async () => {
    const { g, memory } = make({ memStat: () => swap(21.9, 23) })
    const s = await g.sample()
    expect(s.memLevel).toBe('amber')
    expect(g.current().memLevel).toBe('amber')
    expect(memory.map((m) => m.level)).toEqual(['amber'])
  })

  it('swap 95 % with 1.5 GB available is memory red; every red sample says so; two calm samples clear it', async () => {
    let reading = swap(21.9, 23)
    const { g, memory } = make({ memStat: () => reading.split('\n')[0], vmStat: async () => VMSTAT_LOW })
    const s = await g.sample()
    expect(s.memLevel).toBe('red')
    expect(s.memReasons?.[0]).toMatch(/^swap 95 % of 23 GB in use and 1\.5 GB of RAM available/)
    expect(g.current().memLevel).toBe('red')
    await g.sample()
    expect(memory.map((m) => m.level)).toEqual(['red', 'red'])
    reading = swap(15, 23) // 65 %: not red any more (RAM still 1.5 GB: amber)
    await g.sample()
    expect(g.current().memLevel).toBe('red') // sticky: one calm sample is not enough
    await g.sample()
    expect(g.current().memLevel).toBe('amber')
    expect(memory.map((m) => m.level)).toEqual(['red', 'red', 'red', 'amber'])
  })

  it('the broker is handed swap and the sticky memory level with the full listing', async () => {
    const { g, procsSeen } = make({ memStat: () => swap(21.9, 23), vmStat: async () => VMSTAT_LOW })
    await g.sample()
    expect(procsSeen[0]).toMatchObject({ swapUsed: Math.round(21.9 * GB), swapTotal: 23 * GB, memLevel: 'red' })
    expect(procsSeen[0].availableMem as number).toBe(1.5 * GB)
  })

  it('memory red does not raise the host alarm: that stays load, RAM and disk', async () => {
    const { g } = make({ memStat: () => swap(21.9, 23), vmStat: async () => VMSTAT_LOW })
    await g.sample()
    expect(g.level()).toBe('green')
  })

  it('451 r3: process group and terminal foreground group reach the broker with every process', async () => {
    const seen: Array<Array<Record<string, unknown>>> = []
    const { g } = make({
      ps: async () => [{ pid: 10, ppid: 1, pgid: 10, tpgid: 20, cpu: 0, rss: 1, ageSec: 1, command: '-zsh' }, { pid: 20, ppid: 10, pgid: 20, tpgid: 20, cpu: 50, rss: 1, ageSec: 1, command: 'npm run dist:founder' }],
      onProcs: (procs) => seen.push(procs as unknown as Array<Record<string, unknown>>),
    })
    await g.sample()
    expect(seen[0].map((p) => [p.pid, p.pgid, p.tpgid])).toEqual([[10, 10, 20], [20, 20, 20]])
  })
})

