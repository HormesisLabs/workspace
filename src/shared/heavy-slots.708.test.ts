/**
 * 708 (founder, 25 Nov): warn from old swap, 13.8 GB available, yet "warn with 7 GB of RAM headroom, under 8 GB". The gap is a
 * container ticket's 4 GB promise (its memory lives in the Docker VM, outside its pane tree). r3 (PM): no accounting changes
 * (two reviews showed attribution can overbook); the hold only says WHAT is booked and for whom. Attribution is follow-up 708b.
 */
import { describe, expect, it } from 'vitest'
import { acquire, createState, heavyHolds, ramHeadroomOf, reconcile, type HeavySlotsState, type HostReading, type SampledProcess } from './heavy-slots'

const GB = 1024 ** 3
const MB = 1024 ** 2
const T = 10_000_000
const warnHost: HostReading = { availableMem: 13.8 * GB, totalMem: 36 * GB, freeDisk: 100 * GB, memPressure: 'warn', swapUsed: 8.4 * GB, swapTotal: 9 * GB }
const signals = (h: Array<{ signal: string }>) => h.map((x) => x.signal)
const ready = (host = warnHost) => reconcile(createState({ budget: 3 }), { procs: [], host, now: T }).state
const proc = (pid: number, cls: SampledProcess['cls'], command: string, paneId: string | null, rss: number): SampledProcess =>
  ({ pid, ppid: 1, cls, command, owner: paneId ? { paneId, tabId: 't', title: paneId } : null, rss, pgid: pid, tpgid: pid, startedAt: T - 5000 })
const run = (s: HeavySlotsState, procs: SampledProcess[], host: HostReading, sec: number) => {
  for (let at = 30; at <= sec; at += 30) s = reconcile(s, { procs, host, now: T + at * 1000 }).state
  return s
}
/** Production shape (the caller resolver): role = `pane:<id>`, the readable name in `title`. */
const container = (s: HeavySlotsState, name: string, mb: number, extra: object = {}) =>
  acquire(s, { kind: 'container', owner: { role: `pane:${name}`, paneId: name, title: name }, memoryMb: mb, ...extra }, T + 1000)

describe('708 r3: the warn hold says what is booked and for whom', () => {
  it('founder shape: 4 GB container ticket, 13.8 GB available → held at 7.8 GB headroom, naming the container', () => {
    const a = container(ready(), 'Alex Z. (3) — Agent', 4096)
    expect(a.result.granted).toBe(true)
    const h = heavyHolds(run(a.state, [], warnHost, 60), T + 60_000)
    expect(signals(h)).toEqual(['pressure-warn'])
    expect(h[0].detail).toBe('kernel memory pressure is warn with 7.8 GB of RAM headroom, under 8 GB: heavy runs wait for normal pressure or more free RAM (4 GB is booked for a run that has not used it yet: container for Alex Z. (3) — Agent)')
  })

  it('several bookings are named, biggest first, and a run that took its memory is not named', () => {
    let s = acquire(ready(), { kind: 'test', owner: { role: 'C', paneId: 'C' }, memoryMb: 512, pid: 7 }, T + 1000).state
    s = container(s, 'A', 2048).state
    s = acquire(s, { kind: 'test', owner: { role: 'pane:B', paneId: 'B', title: 'Bea Z. (3) — Agent' }, memoryMb: 2048 }, T + 1002).state
    expect(s.granted).toHaveLength(3)
    s = run(s, [proc(7, 'vitest', 'vitest run', 'C', 600 * MB)], warnHost, 60)
    const h = heavyHolds(s, T + 60_000)
    expect(h[0].detail).toContain('runs that have not used it yet: container for A, test for Bea Z. (3) — Agent)')
    expect(h[0].detail).not.toContain('test for C')
  })

  it('an owner without a title falls back to the role', () => {
    const a = acquire(ready(), { kind: 'container', owner: { role: 'birdbite', paneId: 'A' }, memoryMb: 4096 }, T + 1000)
    expect(heavyHolds(a.state, T + 1000)[0].detail).toContain('container for birdbite)')
    expect(heavyHolds(a.state, T + 1000)[0].detail).not.toContain('pane:')
  })

  it('nothing booked: the hold text is exactly the base text', () => {
    const h = heavyHolds({ ...ready(), memory: { ...ready().memory!, availableMem: 9 * GB, at: T + 1000 } }, T + 1000)
    expect(h[0].detail).toBe('kernel memory pressure is warn with 7 GB of RAM headroom, under 8 GB: heavy runs wait for normal pressure or more free RAM')
  })
})

/** Admission decisions are the base's (735d6791), pinned on the reviewer's scenarios; values measured on the base. */
describe('708 r3: admission decisions are identical to the base', () => {
  it('founder shape: a 4 GB container with a VM running, a client in the pane, and a foreign VM changes no number', () => {
    const procs = [proc(100, 'other', 'docker compose up', 'A', 50 * MB), proc(66520, 'vm', '/Applications/Docker.app/Contents/MacOS/com.docker.virtualization', null, 1 * GB)]
    const s = run(container(ready(), 'A', 4096, { pid: 100 }).state, procs, warnHost, 150)
    expect(s.granted[0].rss).toBe(50 * MB)
    expect(ramHeadroomOf(s.memory!, s.granted)).toBe(13.8 * GB - (4096 * MB - 50 * MB) - 2 * GB)
    expect(signals(heavyHolds(s, T + 150_000))).toEqual(['pressure-warn'])
  })

  it('reviewer probe 1: a foreign launchd_sim keeps the simulator ticket booked: a 10 GB request waits', () => {
    const a = acquire(ready(), { kind: 'simulator', owner: { role: 'A', paneId: 'A' }, memoryMb: 4096 }, T + 1000)
    const s = run(a.state, [proc(200, 'other', '/usr/libexec/launchd_sim', 'B', 50 * MB)], warnHost, 150)
    expect(s.granted[0].rss).toBe(0)
    expect(acquire(s, { kind: 'test', owner: { role: 'C', paneId: 'C' }, memoryMb: 10240 }, T + 151_000).result.granted).toBe(false)
  })

  it('reviewer probe 2: a slow ramp (64 MB after 10 min) never lets 3 GB + 8 GB both be granted', () => {
    const a = acquire(ready(), { kind: 'test', owner: { role: 'A', paneId: 'A' }, memoryMb: 4096, pid: 100 }, T + 1000)
    const s = run(a.state, [proc(100, 'vitest', 'vitest run', 'A', 64 * MB)], warnHost, 600)
    const b = acquire(s, { kind: 'test', owner: { role: 'B', paneId: 'B' }, memoryMb: 3072 }, T + 601_000)
    expect(b.result.granted).toBe(false)
  })

  it('critical and the stale-sample hold are untouched', () => {
    const a = container(ready(), 'A', 4096)
    const crit: HostReading = { ...warnHost, memPressure: 'critical', availableMem: 30 * GB }
    const s = reconcile(a.state, { procs: [], host: crit, now: T + 30_000 }).state
    expect(signals(heavyHolds(s, T + 30_000))).toContain('pressure-critical')
    expect(signals(heavyHolds(s, T + 30_000 + 60_001))).toContain('stale-governor')
  })
})
