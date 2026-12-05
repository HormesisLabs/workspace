import { expect, it } from 'vitest'
import { acquire, createState, reconcile } from './heavy-slots'
const GB = 1024 ** 3
const host = { availableMem: 2 * GB, totalMem: 64 * GB, freeDisk: 100 * GB, swapUsed: 0, swapTotal: 8 * GB, memPressure: 'warn' as const }
// 642 (PM ruling 14 Nov) made warn hold heavy grants whatever RAM says; 669 (PM, 20 Nov) admits at warn again once RAM
// headroom is ≥ 8 GB (heavy-slots.669.test.ts). Below that they start once pressure reads normal (with swap still at
// 90 %: swap is not a signal).
it.each(['test', 'background', 'release'] as const)('holds %s at warn with under 8 GB of RAM headroom; releases on normal pressure despite 90% swap', kind => {
  let state = reconcile(createState({ cores: 12 }), { host, procs: [], now: 1 }).state
  const ask = acquire(state, { kind, owner: { role: '629' }, memoryMb: 256 }, 2)
  expect(ask.result.granted).toBe(false)
  state = ask.state
  const healthy = { ...host, availableMem: 9 * GB, swapUsed: 7.2 * GB }
  for (const now of [3, 4, 5]) {
    state = reconcile(state, { host: healthy, procs: [], now }).state
    expect(state.granted).toHaveLength(0)
  }
  const normal = { ...healthy, memPressure: 'normal' as const }
  state = reconcile(state, { host: normal, procs: [], now: 6 }).state
  state = reconcile(state, { host: normal, procs: [], now: 7 }).state
  expect(state.granted).toHaveLength(1)
})
it.each(['test', 'background', 'release'] as const)('669: admits %s at warn once healthy RAM samples end the brake (13 GB available, 90% swap)', kind => {
  let state = reconcile(createState({ cores: 12 }), { host, procs: [], now: 1 }).state
  state = acquire(state, { kind, owner: { role: '629' }, memoryMb: 256 }, 2).state
  const healthy = { ...host, availableMem: 13 * GB, swapUsed: 7.2 * GB }
  for (const now of [3, 4, 5]) state = reconcile(state, { host: healthy, procs: [], now }).state
  expect(state.granted).toHaveLength(1)
})
it('admits 90% swap, 11 GB available and normal pressure', () => {
  const state = reconcile(createState({ cores: 12 }), { host: { ...host, availableMem: 11 * GB, swapUsed: 7.2 * GB, memPressure: 'normal' }, procs: [], now: 1 }).state
  expect(acquire(state, { kind: 'test', owner: { role: '629' }, memoryMb: 256 }, 2).result.granted).toBe(true)
})
it('critical holds even with healthy RAM and no swap, reporting the real reason', () => {
  const state = reconcile(createState({ cores: 12 }), { host: { ...host, availableMem: 11 * GB, memPressure: 'critical' }, procs: [], now: 1 }).state
  expect(state.memory?.level).toBe('red')
  expect(state.memory?.reasons.join(' ')).toMatch(/critical/)
  expect(acquire(state, { kind: 'test', owner: { role: '629' } }, 2).result.granted).toBe(false)
})
it('releases an existing brake after two normal samples with 90% swap and 11 GB available', () => {
  let state = reconcile(createState({ cores: 12 }), { host: { ...host, availableMem: 5.1 * GB, swapUsed: 7.2 * GB }, procs: [], now: 1 }).state
  state = acquire(state, { kind: 'test', owner: { role: '629' }, memoryMb: 256 }, 2).state
  expect(state.queue).toHaveLength(1)
  const recovered = { ...host, availableMem: 11 * GB, swapUsed: 7.2 * GB, memPressure: 'normal' as const }
  state = reconcile(state, { host: recovered, procs: [], now: 3 }).state
  expect(state.granted).toHaveLength(0)
  state = reconcile(state, { host: recovered, procs: [], now: 4 }).state
  expect(state.granted).toHaveLength(1)
})
it('resets recovery on another warn/low-RAM sample and never clears critical on healthy RAM', () => {
  let state = reconcile(createState({ cores: 12 }), { host, procs: [], now: 1 }).state
  const healthy = { ...host, availableMem: 13 * GB }
  for (const [i, reading] of [healthy, host, healthy, { ...healthy, memPressure: 'critical' as const }, healthy].entries()) {
    state = reconcile(state, { host: reading, procs: [], now: i + 2 }).state
    expect(state.memory?.memoryBrake).toBe(true)
  }
  state = reconcile(state, { host: healthy, procs: [], now: 7 }).state
  expect(state.memory?.memoryBrake).toBe(false)
})
it('holds below 15% and recovers at the separate 20% boundary regardless of swap', () => {
  let state = reconcile(createState({ cores: 12 }), { host: { ...host, availableMem: host.totalMem * 0.15 - 1 }, procs: [], now: 1 }).state
  expect(state.memory?.memoryBrake).toBe(true)
  const boundary = { ...host, availableMem: host.totalMem * 0.20, swapUsed: host.swapTotal }
  state = reconcile(state, { host: boundary, procs: [], now: 2 }).state
  expect(state.memory?.memoryBrake).toBe(true)
  state = reconcile(state, { host: boundary, procs: [], now: 3 }).state
  expect(state.memory?.memoryBrake).toBe(false)
})
it('keeps jobs held while warn-pressure RAM oscillates around the entry threshold', () => {
  let state = reconcile(createState({ cores: 12 }), { host, procs: [], now: 1 }).state
  state = acquire(state, { kind: 'test', owner: { role: '629-r2' }, memoryMb: 256 }, 2).state
  for (const [i, available] of [9.2, 10, 10, 9.2, 9.2, 10, 10, 9.2, 9.2, 10, 10, 9.2].entries()) {
    const next = reconcile(state, { host: { ...host, availableMem: available * GB }, procs: [], now: i + 3 })
    expect(next.state.memory?.memoryBrake).toBe(true)
    expect(next.started).toHaveLength(0)
    state = next.state
  }
})
