import { describe, expect, it } from 'vitest'
import { acquire, createState, reconcile, release, findViolations, type HeavyKind, type SampledProcess } from './heavy-slots'
const GB = 1024 ** 3
const host = { availableMem: 16 * GB, totalMem: 32 * GB, freeDisk: 100 * GB }
const ready = () => reconcile(createState({ cores: 12 }), { host, procs: [], now: 0 }).state
const take = (state: ReturnType<typeof ready>, kind: HeavyKind, role = kind) => acquire(state, { kind, owner: { role }, memoryMb: 512 }, 1)

describe('541 memory-gated heavy slots and one background job', () => {
  it('keeps three slots on12 cores even at high load', () => {
    let state = reconcile(createState({ cores: 12 }), { host: { ...host }, procs: [], now: 0 }).state
    for (const kind of ['test', 'tsc', 'build'] as const) state = take(state, kind).state
    expect(state.granted.map(t => t.kind)).toEqual(['test', 'tsc', 'build'])
    expect(take(state, 'simulator').result.granted).toBe(false)
  })
  it('release also waits for the heavy slot and the host floors', () => {
    const a = take(reconcile(createState({ budget: 1 }), { host, procs: [], now: 0 }).state, 'test')
    const b = take(a.state, 'release')
    expect(b.result.granted).toBe(false)
    expect(release(b.state, a.result.ticket.id, 2).started.map(t => t.kind)).toEqual(['release'])
    const closed = reconcile(createState(), { host: { ...host, availableMem: 0.3 * GB }, procs: [], now: 0 }).state
    expect(take(closed, 'release').result.granted).toBe(false)
  })
  it('one background runs beside heavy; each class keeps its FIFO', () => {
    let state = take(reconcile(createState({ budget: 1 }), { host, procs: [], now: 0 }).state, 'test').state
    state = take(state, 'tsc').state
    const bg = take(state, 'background' as HeavyKind)
    expect(bg.result.granted).toBe(true)
    const next = take(bg.state, 'background' as HeavyKind)
    expect(next.result.granted).toBe(false)
    const freed = release(next.state, bg.result.ticket.id, 2)
    expect(freed.started.map(t => t.id)).toEqual([next.result.ticket.id])
    expect(freed.state.queue.map(t => t.kind)).toEqual(['tsc'])
  })
  it.each([{ availableMem: 0.31 * GB }, { freeDisk: 14.99 * GB }])('holds both classes at unsafe host readings: %j', bad => {
    const state = reconcile(createState(), { host: { ...host, ...bad }, procs: [], now: 0 }).state
    expect(take(state, 'test').result.granted).toBe(false)
    expect(take(state, 'background' as HeavyKind).result.granted).toBe(false)
  })
  it('background never covers an unbudgeted vitest descendant, even when bound', () => {
    const s = acquire(ready(), { kind: 'background' as HeavyKind, owner: { role: 'bg' }, pid: 10 }, 1).state
    const procs: SampledProcess[] = [
      { pid: 10, ppid: 1, cls: 'node', command: 'node low-cpu.js', owner: null },
      { pid: 11, ppid: 10, cls: 'vitest', command: 'vitest run', owner: null },
    ]
    expect(findViolations(s, procs, 2).map(p => p.pid)).toEqual([11])
  })
})

it.each(['release', 'test'] as const)('541 %s parent covers vitest and tsc with one acquire across child phases', kind => {
  const owner = { paneId: 'gate-pane', tabId: 't', title: 'gate' }
  const parent: SampledProcess = {
    pid: 10, ppid: 1, cls: 'node', command: kind === 'release' ? 'node scripts/founder-build.mjs 328' : 'node gate.mjs',
    owner, startedAt: 2, rss: 128 * 1024 ** 2,
  }
  const vitest: SampledProcess = { pid: 11, ppid: 10, cls: 'vitest', command: 'vitest run', owner, startedAt: 3 }
  const tsc: SampledProcess = { pid: 12, ppid: 10, cls: 'tsc', command: 'tsc --build', owner, startedAt: 3 }
  // The build takes exactly one ticket; its child commands never acquire another.
  const asked = acquire(ready(), { kind, owner: { role: 'gate', paneId: owner.paneId } }, 1)
  expect(asked.result.granted).toBe(true)
  let state = asked.state
  for (const children of [[vitest], [vitest, tsc], [tsc], [], [vitest]]) {
    const sampled = reconcile(state, { host, procs: [parent, ...children], now: 1000 })
    state = sampled.state
    expect(sampled.violations).toEqual([])
    expect(state.granted).toHaveLength(1)
    expect(state.granted[0].pid).toBe(parent.pid)
    expect(state.seq).toBe(1)
    expect(state.queue).toEqual([])
  }
})

it('541 an admitted release remains held and covered when host pressure rises', () => {
  const owner = { paneId: 'release-pane', tabId: 't', title: 'release' }
  const parent: SampledProcess = { pid: 20, ppid: 1, cls: 'node', command: 'node scripts/founder-build.mjs 328', owner, startedAt: 2 }
  const child: SampledProcess = { pid: 21, ppid: 20, cls: 'tsc', command: 'tsc --build', owner, startedAt: 3 }
  const asked = acquire(ready(), { kind: 'release', owner: { role: 'release', paneId: owner.paneId } }, 1)
  expect(asked.result.granted).toBe(true)
  let state = reconcile(asked.state, { host, procs: [parent, child], now: 1000 }).state
  const queued = take(state, 'test')
  state = queued.state
  for (let i = 1; i <= 4; i++) {
    const sampled = reconcile(state, {
      host: { ...host, availableMem: GB, freeDisk: GB },
      procs: [parent, child], now: 1000 + i * 30_000,
    })
    state = sampled.state
    expect(sampled.reclaimed).toEqual([])
    expect(sampled.violations).toEqual([])
    expect(sampled.started).toEqual([])
    expect(state.granted.map(t => t.id)).toEqual([asked.result.ticket.id])
    expect(state.queue.map(t => t.id)).toEqual([queued.result.ticket.id])
  }
})

it('541 a bound run stays held when its parent exits but a sampled descendant remains', () => {
  const parent: SampledProcess = { pid: 30, ppid: 1, cls: 'node', command: 'node gate.mjs', owner: null }
  const child: SampledProcess = { pid: 31, ppid: 30, cls: 'tsc', command: 'tsc --build --force', owner: null }
  const asked = acquire(ready(), { kind: 'test', owner: { role: 'gate' }, pid: parent.pid }, 1)
  let state = reconcile(asked.state, { host, procs: [parent, child], now: 1000 }).state
  for (let i = 1; i <= 4; i++) {
    const sampled = reconcile(state, { host, procs: [child], now: 1000 + i * 30_000 })
    state = sampled.state
    expect(sampled.reclaimed).toEqual([])
    expect(sampled.violations).toEqual([])
    expect(state.granted.map(t => t.id)).toEqual([asked.result.ticket.id])
  }
})

it('541 render startup grace survives delayed launch, then owns node above Chromium', () => {
  const owner = { paneId: 'render-pane', tabId: 't', title: 'render' }
  const acquired = acquire(ready(), { kind: 'render', owner: { role: 'render', paneId: owner.paneId } }, 0)
  let state = acquired.state
  for (const now of [15_000, 45_000, 71_000]) {
    const sampled = reconcile(state, { host, procs: [], now })
    expect(sampled.reclaimed).toEqual([])
    state = sampled.state
  }
  const root: SampledProcess = { pid: 50, ppid: 1, cls: 'node', command: 'node render.mjs', owner, startedAt: 72_000 }
  const browser: SampledProcess = { pid: 51, ppid: 50, cls: 'chromium', command: 'chrome --headless', owner, startedAt: 73_000 }
  for (const children of [[browser], [], [{ ...browser, pid: 52 }]]) {
    const sampled = reconcile(state, { host, procs: [root, ...children], now: 150_000 })
    expect(sampled.reclaimed).toEqual([])
    expect(sampled.state.granted[0].pid).toBe(root.pid)
    state = sampled.state
  }
  // Startup grace never prolongs a run that was seen and has now ended.
  state = reconcile(state, { host, procs: [], now: 151_000 }).state
  expect(reconcile(state, { host, procs: [], now: 181_000 }).state.granted).toEqual([])
})

it('541 an unused grant expires after startup grace, without renewing it each sample', () => {
  let state = acquire(ready(), { kind: 'render', owner: { role: 'unused' } }, 0).state
  for (const now of [30_000, 60_000, 119_999]) {
    state = reconcile(state, { host, procs: [], now }).state
    expect(state.granted).toHaveLength(1)
  }
  expect(reconcile(state, { host, procs: [], now: 120_000 }).reclaimed).toHaveLength(1)
})

// 669c C4 (PM brief, 20 Nov: "match a ticket's run … by the kind's known binaries, not only by parent-of-pane") supersedes
// 541 r2 where it cannot be a guess: the ONE render ticket waiting adopts the one detached render (heavy-slots.669.test.ts).
// With two render tickets waiting it is a guess, so 541's rule stands: warn, extend grace once, never adopt or hide it.
it('541 an unowned matching render extends grace once, without adopting or hiding it (669c: when two render tickets wait)', () => {
  const root: SampledProcess = { pid: 80, ppid: 1, cls: 'node', command: 'node render.mjs', owner: null, startedAt: 10 }
  const child: SampledProcess = { pid: 81, ppid: 80, cls: 'chromium', command: '/Users/test/Library/Caches/ms-playwright/chromium_headless_shell-1200/chrome-headless-shell-mac-arm64/chrome-headless-shell', owner: null, startedAt: 20 }
  const one = acquire(ready(), { kind: 'render', owner: { role: 'renderer', paneId: 'caller' } }, 0).state
  let state = acquire(one, { kind: 'render', owner: { role: 'other', paneId: 'other-pane' } }, 0).state
  for (const now of [30_000, 120_000, 299_999]) {
    const sampled = reconcile(state, { host, procs: [root, child], now })
    expect(sampled.state.granted).toHaveLength(2)
    expect(sampled.state.granted.map((g) => g.pid)).toEqual([null, null])
    expect(sampled.state.granted[0].ownershipWarning).toBe('matching process seen but not in your pane\'s tree')
    expect(sampled.violations.map(p => p.pid)).toContain(81)
    state = sampled.state
  }
  // 669c C4 r3 (the agent's rule: reclaiming a live run is not fine): past the grace the run still lives, so both tickets are
  // held (the warning stands, bind still settles whose it is); once no process of the kind remains, both go.
  const held = reconcile(state, { host, procs: [root, child], now: 300_000 })
  expect(held.reclaimed).toHaveLength(0)
  const gone1 = reconcile(held.state, { host, procs: [], now: 330_000 })
  expect(reconcile(gone1.state, { host, procs: [], now: 360_000 }).reclaimed).toHaveLength(2)
})

it('541 backfills a young memory-blocked head, then reserves memory at twenty minutes', () => {
  const smallHost = { ...host, availableMem: 4.2 * GB, totalMem: 8 * GB }
  let state = reconcile(createState({ cores: 12 }), { host: smallHost, procs: [], now: 0 }).state
  const head = acquire(state, { kind: 'simulator', owner: { role: 'large' }, memoryMb: 6144 }, 0)
  expect(head.result.granted).toBe(false)
  const small = acquire(head.state, { kind: 'test', owner: { role: 'small' }, memoryMb: 512 }, 1)
  expect(small.result.granted).toBe(true)
  // 678: the reservation holds while a RUNNING run holds what the head needs (here a 3 GB build whose end lets the 6 GB
  // head fit); a head too big for the idle machine reserves nothing (heavy-slots.678.test.ts). The sample is fresh: this
  // pin used to pass on a stale one, which holds every grant whatever the reservation says (642).
  const build = acquire(release(small.state, small.result.ticket.id, 2).state, { kind: 'build', owner: { role: 'build', paneId: 'b' }, memoryMb: 512 }, 3)
  expect(build.result.granted).toBe(true)
  const tree: SampledProcess = { pid: 70, ppid: 1, cls: 'node', command: 'node build.mjs', owner: { paneId: 'b', tabId: 't', title: 'b' }, startedAt: 4, rss: 4 * GB }
  state = reconcile(build.state, { host: smallHost, procs: [tree], now: 20 * 60_000 - 1000 }).state
  expect(state.queue.map(t => t.id)).toEqual([head.result.ticket.id])
  const later = acquire(state, { kind: 'test', owner: { role: 'later' }, memoryMb: 512 }, 20 * 60_000)
  expect(later.result.granted).toBe(false)
  // A background job also consumes shared memory: it must respect the reservation.
  const background = acquire(later.state, { kind: 'background', owner: { role: 'bg' }, memoryMb: 512 }, 20 * 60_000)
  expect(background.result.granted).toBe(false)
  const opened = reconcile(background.state, { host, procs: [], now: 20 * 60_000 + 1 })
  expect(opened.started[0].id).toBe(head.result.ticket.id)
})

it('541 drain backfills the first fitting queued job without moving the blocked head', () => {
  const closed = reconcile(createState(), { host: { ...host, freeDisk: GB }, procs: [], now: 0 }).state
  const head = acquire(closed, { kind: 'simulator', owner: { role: 'large' }, memoryMb: 6144 }, 0)
  const middle = acquire(head.state, { kind: 'build', owner: { role: 'middle' }, memoryMb: 3072 }, 1)
  const small = acquire(middle.state, { kind: 'test', owner: { role: 'small' }, memoryMb: 512 }, 2)
  const opened = reconcile(small.state, { host: { ...host, availableMem: 4.2 * GB, totalMem: 8 * GB }, procs: [], now: 10 })
  expect(opened.started.map(t => t.id)).toEqual([small.result.ticket.id])
  expect(opened.state.queue.map(t => t.id)).toEqual([head.result.ticket.id, middle.result.ticket.id])
})
