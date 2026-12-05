import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 428c, the WIRED host on battery: Electron's power events and lock, the battery read through a stand-in for
 * `pmset -g batt`, and the human's line as a toast. The decision itself is played in keep-awake-battery.428c.test.ts.
 */
const f = vi.hoisted(() => ({
  panes: [] as any[],
  activity: new Map<string, any>(),
  onBattery: false,
  level: null as { percent: number; charging: boolean } | null,
  reads: 0,
  live: new Set<number>(),
  next: 0,
  toasts: [] as any[],
}))
const power = new EventEmitter()
vi.mock('electron', () => ({
  powerMonitor: { on: (e: string, fn: () => void) => power.on(e, fn), off: (e: string, fn: () => void) => power.off(e, fn), isOnBatteryPower: () => f.onBattery },
  powerSaveBlocker: { start: () => { const id = ++f.next; f.live.add(id); return id }, isStarted: (id: number) => f.live.has(id), stop: (id: number) => { f.live.delete(id) } },
}))
vi.mock('./battery-level', () => ({ readBatteryLevel: async () => { f.reads++; return f.level } }))
vi.mock('./agent-graph/runner', () => ({ listRunsForRestore: () => [] }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ list: () => [] }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentActivity: () => f.activity,
  getInboxSnapshot: () => ({}),
  getSession: () => undefined,
  monitoringWaitOf: () => null,
  queueInput: () => ({ decided: Promise.resolve({}), delivery: Promise.resolve({}) }),
} }))
vi.mock('./question-coordinator', () => ({ questionsHeldByOwners: () => 0 }))
vi.mock('./settings', () => ({ getRestorePrefsSync: () => ({ keepAwakeOnPower: true }) }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => f.panes } }))
vi.mock('./toast', () => ({ pushToast: (n: any) => f.toasts.push(n) }))
vi.mock('./agent-liveness-wiring', () => ({ agentLivenessHost: () => ({ livenessOf: () => undefined }) }))

import { startKeepAwake, stopKeepAwake } from './keep-awake-host'

const TICK = 30_000
/** Let the battery read land (it is a promise) and the second look run. */
const landed = async () => { await vi.advanceTimersByTimeAsync(0) }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  f.panes = [{ paneId: 'p', sessionId: 's' }]
  f.activity.clear(); f.activity.set('s', { state: 'working' })
  f.onBattery = false; f.level = null; f.reads = 0; f.live.clear(); f.toasts = []
})
afterEach(() => { stopKeepAwake(); vi.useRealTimers(); power.removeAllListeners() })

describe('428c: the wired host on battery', () => {
  it('on AC the battery is never read and the lock is held', async () => {
    f.level = { percent: 3, charging: false }
    startKeepAwake()
    await landed()
    expect(f.live.size).toBe(1)
    expect(f.reads).toBe(0)
  })

  it('on battery above the floor the lock is held', async () => {
    f.onBattery = true; f.level = { percent: 64, charging: false }
    startKeepAwake()
    await landed()
    expect(f.live.size).toBe(1)
    expect(f.reads).toBe(1)
    expect(f.toasts).toEqual([])
  })

  it('on battery at the floor the lock is given back as soon as the reading lands, with one plain line', async () => {
    f.onBattery = true; f.level = { percent: 10, charging: false }
    startKeepAwake()
    await landed()
    expect(f.live.size).toBe(0)
    expect(f.toasts).toEqual([{ severity: 'warn', title: 'Battery at 10 %: Workspace stopped keeping the Mac awake, so agents pause if it sleeps.', ttlMs: 0 }])
    await vi.advanceTimersByTimeAsync(3 * TICK)
    expect(f.toasts).toHaveLength(1)
  })

  it('crossing down: held on battery at 11 %, given back at the look after it reads 10 %', async () => {
    f.onBattery = true; f.level = { percent: 11, charging: false }
    startKeepAwake()
    await landed()
    expect(f.live.size).toBe(1)
    f.level = { percent: 10, charging: false }
    await vi.advanceTimersByTimeAsync(TICK)
    expect(f.live.size).toBe(0)
    expect(f.toasts).toHaveLength(1)
  })

  it('crossing up: taken again when it reads above 10 %, and at once when plugged in', async () => {
    f.onBattery = true; f.level = { percent: 9, charging: false }
    startKeepAwake()
    await landed()
    expect(f.live.size).toBe(0)
    f.level = { percent: 11, charging: true }
    await vi.advanceTimersByTimeAsync(TICK)
    expect(f.live.size).toBe(1)
    f.level = { percent: 10, charging: false }
    await vi.advanceTimersByTimeAsync(TICK)
    expect(f.live.size).toBe(0)
    f.onBattery = false; power.emit('on-ac')
    expect(f.live.size).toBe(1)
  })

  // Review r1 (the agent's sequence, reviewer-evidence/ben428c-host.test.ts): a failed pmset read between two low readings.
  it('9 % → unreadable → 8 %, one look apart, never charging: one line for the one low battery', async () => {
    f.onBattery = true; f.level = { percent: 9, charging: false }
    startKeepAwake()
    await landed()
    expect(f.toasts).toHaveLength(1)
    f.level = null
    await vi.advanceTimersByTimeAsync(TICK)
    expect(f.live.size).toBe(1) // unknown holds, as declared
    f.level = { percent: 8, charging: false }
    await vi.advanceTimersByTimeAsync(TICK)
    expect(f.live.size).toBe(0)
    expect(f.toasts).toHaveLength(1)
  })

  it('control: 9 % → charging → 8 % is a real recovery and a new drop: two lines', async () => {
    f.onBattery = true; f.level = { percent: 9, charging: false }
    startKeepAwake()
    await landed()
    f.level = { percent: 9, charging: true }
    await vi.advanceTimersByTimeAsync(TICK)
    expect(f.live.size).toBe(1)
    f.level = { percent: 8, charging: false }
    await vi.advanceTimersByTimeAsync(TICK)
    expect(f.live.size).toBe(0)
    expect(f.toasts).toHaveLength(2)
  })

  it('unplugged at the floor: given back once the reading after on-battery lands', async () => {
    f.level = { percent: 8, charging: false }
    startKeepAwake()
    await landed()
    expect(f.live.size).toBe(1)
    f.onBattery = true; power.emit('on-battery')
    await landed()
    expect(f.live.size).toBe(0)
    expect(f.toasts[0].title).toBe('Battery at 8 %: Workspace stopped keeping the Mac awake, so agents pause if it sleeps.')
  })

  it('the after-sleep notice says the floor had let it sleep', async () => {
    f.onBattery = true; f.level = { percent: 7, charging: false }
    startKeepAwake()
    await landed()
    power.emit('suspend')
    vi.setSystemTime(Date.now() + 40 * 60_000)
    power.emit('resume')
    await vi.advanceTimersByTimeAsync(60_000)
    const notice = f.toasts.find((t) => t.severity === 'info')
    expect(notice.title).toBe('1 agent was paused for 40 min while the Mac slept.')
    expect(notice.detail).toMatch(/\. Workspace had stopped keeping it awake at 7 % battery\.$/)
  })
})
