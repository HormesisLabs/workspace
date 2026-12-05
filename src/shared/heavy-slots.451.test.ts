import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import * as slots from './heavy-slots'
import { acquire, createState, reconcile, release, type HeavySlotsState, type SampledProcess } from './heavy-slots'
import * as governor from './host-governor'
import { classifyCommand } from './host-governor'

interface Proc { pid: number; ppid: number; cpu: number; rss: number; ageSec: number; command: string; comm: string; synthesized?: boolean }
const fixture = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'host-2110.json'), 'utf8')) as {
  cores: number; totalMem: number; availableMem: number; swapUsed: number; swapTotal: number; procs: Proc[]; simulator: Proc[]
}

/**
 * 451 (PM ruling A, 21 Oct): the heavy budget is measured memory headroom (available RAM + free swap), beside the
 * CPU ceiling, and a refused run is a ticket in a queue — never a failure.
 *
 * The fixture is the 07:21 capture of that morning (real `ps`, sanitized) plus the 07:20 iOS Simulator the brief
 * measured, synthesized from its aggregates (ruling Q8; every such entry says `synthesized: true`).
 */
const GB = 1024 ** 3
const owner = (role: string) => ({ role, paneId: null, title: role })
const DISK = 200 * GB

const sampled = (procs: Proc[]): SampledProcess[] =>
  procs.map((p) => ({ pid: p.pid, ppid: p.ppid, cls: classifyCommand(p.command), command: p.command, owner: null, rss: p.rss }))

/** A host reading: RAM available and swap in use / its size, in GB. */
const host = (availableGb: number, swapUsedGb: number | null, swapTotalGb: number | null) => ({
  availableMem: availableGb * GB, freeDisk: DISK,
  swapUsed: swapUsedGb === null ? null : swapUsedGb * GB, swapTotal: swapTotalGb === null ? null : swapTotalGb * GB,
})

function sample(state: HeavySlotsState, reading: ReturnType<typeof host>, procs: SampledProcess[] = [], now = 0) {
  return reconcile(state, { procs, host: reading, now })
}

function take(state: HeavySlotsState, kind: slots.HeavyKind, role: string, now = 0, extra: Partial<slots.AcquireRequest> = {}) {
  return acquire(state, { kind, owner: owner(role), ...extra }, now)
}

describe('451 · the 21 Oct sample', () => {
  const procs = sampled([...fixture.procs, ...fixture.simulator])
  const at0721 = { availableMem: fixture.availableMem, freeDisk: DISK, swapUsed: fixture.swapUsed, swapTotal: fixture.swapTotal }

  it('the fixture is the morning the brief measured: 95 % swap, 37 claude CLIs, one 293-process simulator', () => {
    expect(fixture.swapUsed / fixture.swapTotal).toBeGreaterThan(0.85)
    expect(fixture.procs.filter((p) => /^claude\b/.test(p.command))).toHaveLength(37)
    expect(fixture.simulator).toHaveLength(293)
    expect(fixture.simulator.every((p) => p.synthesized)).toBe(true)
    expect(fixture.simulator.reduce((s, p) => s + p.rss, 0) / GB).toBeCloseTo(23, 0)
  })

  it('ruling (c): swap 95 % with 7.2 GB available is not heavy-gate pressure — a test run is granted out of headroom', () => {
    // r4 (ruling 1, 22 Oct): swap alone is amber for the agents too; nothing is held or slept by memory here.
    expect(governor.memoryLevelOf(at0721).level).toBe('amber')
    const { state } = reconcile(createState({ cores: fixture.cores }), { procs, host: at0721, now: 0 })
    expect(slots.heavyGateClosed(at0721)).toBe(false)
    expect(take(state, 'vitest', 'lane-451').result.granted).toBe(true)
  })

  it('the same swap with RAM under 2 GB closes the gate: the run queues for the heavy slot, never refused', () => {
    const pressed = { ...at0721, availableMem: 1.5 * GB }
    const { state } = reconcile(createState({ cores: fixture.cores }), { procs, host: pressed, now: 0 })
    const { result } = take(state, 'vitest', 'lane-451')
    expect(result.granted).toBe(false)
    if (result.granted) return
    expect(result.position).toBe(1)
    expect(result.reason).toMatch(/^memory is red: swap 95 % of 23 GB in use and 1\.5 GB of RAM available/)
    expect(slots.describeWait(result)).toMatch(/^queued for the heavy slot/)
    expect(slots.describeWait(result)).toContain('not a failure')
    expect(slots.describeWait(result)).not.toMatch(/fail(ed)?\b(?! *:)/)
  })

  it('the gate needs both: high swap alone, or low RAM with swap free, does not close it', () => {
    expect(slots.heavyGateClosed({ availableMem: 1.5 * GB, swapUsed: 21.9 * GB, swapTotal: 23 * GB })).toBe(true)
    expect(slots.heavyGateClosed({ availableMem: 7 * GB, swapUsed: 21.9 * GB, swapTotal: 23 * GB })).toBe(false)
    expect(slots.heavyGateClosed({ availableMem: 1.5 * GB, swapUsed: 2 * GB, swapTotal: 23 * GB })).toBe(false)
    expect(slots.heavyGateClosed({ availableMem: 0.5 * GB, swapUsed: null, swapTotal: null })).toBe(false)
  })

  it('the agents and the simulator are not heavy runs of their own: the broker names nothing it would queue on', () => {
    const { violations } = reconcile(createState({ cores: fixture.cores }), { procs, host: at0721, now: 0 })
    // s1 does not classify simulators (s2, item D): nothing here is a run the broker would hold a slot for.
    expect(violations.every((v) => !/^claude|^codex|launchd_sim|Simulator/.test(v.command))).toBe(true)
  })
})

describe('451 · headroom, not a count (Q1, Q2)', () => {
  it('memory decides inside the CPU ceiling: four 2 GB runs fit in 10 GB of headroom less the 2 GB reserve, a fifth waits', () => {
    // 32 cores → a CPU ceiling of 8; 6 GB available + 4 GB of swap free = 10 GB headroom; 8 GB after the reserve.
    let { state } = sample(createState({ cores: 32 }), host(6, 6, 10))
    for (let i = 0; i < 4; i++) {
      const r = take(state, 'vitest', `r${i}`)
      expect(r.result.granted).toBe(true)
      state = r.state
    }
    const fifth = take(state, 'vitest', 'r4')
    expect(fifth.result.granted).toBe(false)
    if (fifth.result.granted) return
    expect(fifth.result.reason).toMatch(/memory headroom/)
  })

  it('the CPU ceiling (cores / 4) still holds when memory is plentiful', () => {
    let { state } = sample(createState({ cores: 12 }), host(24, 0, 2))
    for (let i = 0; i < 3; i++) state = take(state, 'tsc', `r${i}`).state
    const fourth = take(state, 'tsc', 'r3')
    expect(fourth.result.granted).toBe(false)
    if (!fourth.result.granted) expect(fourth.result.reason).toBe('3 of 3 heavy slots in use')
  })

  it('a grant reserves only what its process has not taken yet: once its tree holds the memory, the next sample does not count it twice', () => {
    // 4 GB available, no swap file: 2 GB after the reserve. One 2 GB run is granted and nothing else fits.
    let { state } = sample(createState({ cores: 32 }), host(4, null, null))
    const a = take(state, 'vitest', 'a', 0, { pid: 500 })
    expect(a.result.granted).toBe(true)
    state = a.state
    expect(take(state, 'tsc', 'b').result.granted).toBe(false)
    // The run is now resident (1.5 GB, a 0.5 GB worker included) and available RAM fell by the same: 2.5 GB left
    // measured, 0.5 GB still promised to the run, 2 GB reserve → 0 GB, so the waiting tsc stays queued.
    const tree: SampledProcess[] = [
      { pid: 500, ppid: 1, cls: 'vitest', command: 'node vitest run', owner: null, rss: 1 * GB },
      { pid: 501, ppid: 500, cls: 'vitest', command: 'node vitest worker', owner: null, rss: 0.5 * GB },
    ]
    const b = take(state, 'tsc', 'b')
    state = sample(b.state, host(2.5, null, null), tree, 30_000).state
    expect(state.granted.map((t) => t.owner.role)).toEqual(['a'])
    // 6 GB more becomes available: 8.5 − 0.5 − 2 = 6 GB ≥ 1.5 GB for tsc → it starts.
    const r = sample(state, host(8.5, null, null), tree, 60_000)
    expect(r.started.map((t) => t.owner.role)).toEqual(['b'])
  })

  it('a caller may say what its run costs; the hint is clamped to 256 MB–16 GB', () => {
    let { state } = sample(createState({ cores: 32 }), host(4, null, null))
    const small = take(state, 'other', 'small', 0, { memoryMb: 64 })
    expect(small.result.ticket.memory).toBe(256 * 1024 ** 2)
    state = small.state
    const big = take(state, 'render', 'big', 0, { memoryMb: 64 * 1024 })
    expect(big.result.ticket.memory).toBe(16 * GB)
    expect(big.result.granted).toBe(false)
  })

  it('a release build waits for memory before admission', () => {
    const { state } = sample(createState({ cores: 12 }), host(0.3, 22, 23))
    expect(take(state, 'release', 'pm').result.granted).toBe(false)
  })
})

describe('451 · memory levels (Q3)', () => {
  it('r4 (ruling 1): red only at swap > 85 % AND RAM < 2 GB; amber at swap > 70 % or RAM < 2 GB; swap unread counts RAM alone', () => {
    const level = (a: number, u: number | null, t: number | null) => governor.memoryLevelOf({ availableMem: a * GB, swapUsed: u === null ? null : u * GB, swapTotal: t === null ? null : t * GB }).level
    expect(level(1.5, 21.9, 23)).toBe('red')
    expect(level(7.2, 21.9, 23)).toBe('amber') // 21 Oct 07:21: swap alone
    expect(level(4, 18.8, 20)).toBe('amber') // 22 Oct soak rig: 94 % of 20 GB, RAM 4 GB
    expect(level(0.9, 0, 4)).toBe('amber') // RAM alone, swap free
    expect(level(8, 7.5, 10)).toBe('amber')
    expect(level(1.5, 1, 10)).toBe('amber')
    expect(level(8, 6, 10)).toBe('green')
    expect(level(8, null, null)).toBe('green')
    expect(level(1.5, null, null)).toBe('amber')
    expect(level(8, 0, 0)).toBe('green')
    expect(governor.memoryLevelOf({ availableMem: 1.5 * GB, swapUsed: 21.9 * GB, swapTotal: 23 * GB }).reasons[0])
      .toBe('swap 95 % of 23 GB in use and 1.5 GB of RAM available (red: swap above 85 % with RAM under 2 GB)')
  })

  it('the closed gate queues everything; the next reading under it drains the queue in order', () => {
    let { state } = sample(createState({ cores: 12 }), host(1.5, 21, 23))
    state = take(state, 'vitest', 'first').state
    state = take(state, 'tsc', 'second').state
    expect(state.granted).toHaveLength(0)
    const r = sample(state, host(9, 16.5, 23), [], 30_000) // 72 % swap, 9 GB RAM: open
    expect(r.started.map((t) => t.owner.role)).toEqual(['first', 'second'])
  })
})

describe('451 · order: founder first, then FIFO, the head blocks (Q4)', () => {
  it('founder-asked work goes to the front of the queue, behind earlier founder work only', () => {
    let { state } = sample(createState({ cores: 12 }), host(1.5, 21, 23)) // gate closed: everything queues
    state = take(state, 'vitest', 'a').state
    state = take(state, 'vitest', 'b').state
    const f1 = take(state, 'vitest', 'f1', 0, { founder: true })
    expect(f1.result.granted).toBe(false)
    if (!f1.result.granted) expect(f1.result.position).toBe(1)
    const f2 = take(f1.state, 'tsc', 'f2', 0, { founder: true })
    if (!f2.result.granted) expect(f2.result.position).toBe(2)
    expect(f2.state.queue.map((t) => t.owner.role)).toEqual(['f1', 'f2', 'a', 'b'])
  })

  it('founder-asked work never bypasses headroom', () => {
    const { state } = sample(createState({ cores: 12 }), host(1.5, 21, 23))
    expect(take(state, 'vitest', 'f', 0, { founder: true }).result.granted).toBe(false)
  })

  it('541 backfills a young memory-blocked head without moving its place', () => {
    // 6 GB headroom after the reserve: the 6 GB simulator fits only alone; a 2 GB run is already going.
    let { state } = sample(createState({ cores: 12 }), host(8, null, null))
    state = take(state, 'vitest', 'running', 0, { pid: 700 }).state
    const sim = take(state, 'simulator', 'audiopolis')
    expect(sim.result.granted).toBe(false)
    const small = take(sim.state, 'tsc', 'small')
    expect(small.result.granted).toBe(true)
    expect(small.state.queue.map(t => t.id)).toEqual([sim.result.ticket.id])
  })
})

describe('451 · ETA', () => {
  it('a queued ticket is told when it should start, from the runs ahead of it', () => {
    let { state } = sample(createState({ cores: 12 }), host(24, 0, 2))
    for (let i = 0; i < 3; i++) state = take(state, 'tsc', `r${i}`, 0, { estimateMs: (i + 1) * 60_000 }).state
    const q = take(state, 'vitest', 'next', 0)
    const status = slots.ticketStatus(q.state, q.result.ticket.id, 0)
    expect(status).toMatchObject({ state: 'queued', position: 1, etaMs: 60_000 })
    // Second in line: after the second run ends.
    const q2 = take(q.state, 'vitest', 'after', 0)
    expect(slots.ticketStatus(q2.state, q2.result.ticket.id, 0)).toMatchObject({ position: 2, etaMs: 120_000 })
  })

  it('the typical run time is learned from the runs that ended, once there are three', () => {
    let state = sample(createState({ cores: 12 }), host(24, 0, 2)).state
    for (const ms of [100_000, 200_000, 300_000]) {
      const g = take(state, 'vitest', 'x', 0)
      state = release(g.state, g.result.ticket.id, ms).state
    }
    // 642: a fresh governor sample first: a broker whose last sample is over 60 s old grants nothing.
    state = sample(state, host(24, 0, 2), [], 400_000).state
    for (let i = 0; i < 3; i++) state = take(state, 'vitest', `r${i}`, 400_000).state
    const q = take(state, 'tsc', 'next', 400_000)
    expect(slots.ticketStatus(q.state, q.result.ticket.id, 400_000)).toMatchObject({ etaMs: 200_000 })
  })

  it('unknown — with the reason — when memory held outside the slots is what blocks it', () => {
    const { state } = sample(createState({ cores: 12 }), host(3, null, null))
    const q = take(state, 'simulator', 'audiopolis')
    const status = slots.ticketStatus(q.state, q.result.ticket.id, 0)
    expect(status).toMatchObject({ state: 'queued', position: 1, etaMs: null })
    if (status?.state === 'queued') expect(status.reason).toMatch(/needs ~6 GB/)
  })

  it('a granted ticket says so; a released one is gone', () => {
    const { state } = sample(createState({ cores: 12 }), host(24, 0, 2))
    const g = take(state, 'tsc', 'a')
    expect(slots.ticketStatus(g.state, g.result.ticket.id, 0)).toMatchObject({ state: 'granted' })
    expect(slots.ticketStatus(release(g.state, g.result.ticket.id, 1).state, g.result.ticket.id, 1)).toBeNull()
  })
})

describe('451 · what a spawn costs (admit)', () => {
  it('a harness command is a ticket of its kind; a candidate tree is a release; anything else costs nothing', () => {
    expect(slots.spawnKind('npx vitest run src/x', false)).toBe('vitest')
    expect(slots.spawnKind('npx tsc --noEmit -p tsconfig.json', false)).toBe('tsc')
    expect(slots.spawnKind('npm run dist:founder 309', false)).toBe('build')
    expect(slots.spawnKind('npm run dist:founder 309', true)).toBe('release')
    expect(slots.spawnKind('pytest -q', false)).toBe('test')
    expect(slots.spawnKind('claude', false)).toBeNull()
    expect(slots.spawnKind(undefined, false)).toBeNull()
  })
})
