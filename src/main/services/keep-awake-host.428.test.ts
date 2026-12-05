import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { visibleAgentStatus } from '../../shared/agent-visible-status'
import { monitoringFrom } from './agent-monitoring'

/**
 * 428 r3: the WIRED host. The final review of r2 (the agent) found three ways the host fed the decision the wrong facts,
 * each invisible to keep-awake.428.test.ts because that file hands the decision ready-made states. Here the real
 * keep-awake-host.ts runs over stand-ins for Electron and the live services, and the facts come from the app's own
 * classifiers (`monitoringFrom`, `visibleAgentStatus`). The first seven tests are his probes.
 */
const f = vi.hoisted(() => ({
  panes: [] as any[],
  activity: new Map<string, any>(),
  inbox: {} as Record<string, any>,
  questions: 0,
  lanes: [] as any[],
  runs: [] as any[],
  enabled: true,
  battery: false,
  live: new Set<number>(),
  next: 0,
  notices: [] as any[],
  sessions: new Map<string, any>(),
  waits: new Map<string, string>(),
  verdicts: new Map<string, any>(),
}))
const power = new EventEmitter()
vi.mock('electron', () => ({
  powerMonitor: { on: (e: string, fn: () => void) => power.on(e, fn), off: (e: string, fn: () => void) => power.off(e, fn), isOnBatteryPower: () => f.battery },
  powerSaveBlocker: { start: () => { const id = ++f.next; f.live.add(id); return id }, isStarted: (id: number) => f.live.has(id), stop: (id: number) => { f.live.delete(id) } },
}))
vi.mock('./agent-graph/runner', () => ({ listRunsForRestore: () => f.runs }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ list: () => f.lanes }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentActivity: () => f.activity,
  getInboxSnapshot: () => f.inbox,
  getSession: (id: string) => f.sessions.get(id),
  monitoringWaitOf: (id: string) => f.waits.get(id) ?? null,
  queueInput: () => ({ decided: Promise.resolve({}), delivery: Promise.resolve({}) }),
} }))
vi.mock('./question-coordinator', () => ({ questionsHeldByOwners: () => f.questions }))
vi.mock('./settings', () => ({ getRestorePrefsSync: () => ({ keepAwakeOnPower: f.enabled }) }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => f.panes } }))
vi.mock('./toast', () => ({ pushToast: (n: any) => f.notices.push(n) }))
vi.mock('./agent-liveness-wiring', () => ({ agentLivenessHost: () => ({ livenessOf: (id: string) => f.verdicts.get(id) }) }))
// 428c: no pmset in a test; the level is unknown here (the floor is played in keep-awake-host-battery.428c.test.ts).
vi.mock('./battery-level', () => ({ readBatteryLevel: async () => null }))

import { keepAwakeSettingChanged, startKeepAwake, stopKeepAwake } from './keep-awake-host'
import { KeepAwake } from './keep-awake'

const MIN = 60_000
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  f.panes = []; f.activity.clear(); f.sessions.clear(); f.waits.clear(); f.verdicts.clear()
  f.inbox = {}; f.questions = 0; f.lanes = []; f.runs = []; f.enabled = true; f.battery = false; f.live.clear(); f.notices = []
})
afterEach(() => { stopKeepAwake(); vi.useRealTimers(); power.removeAllListeners() })
const pane = (paneId = 'p', sessionId = 's') => { f.panes.push({ paneId, sessionId }) }
/** The liveness verdicts load a moment after start (keep-awake-host imports that module on demand). */
const settled = async () => { await vi.advanceTimersByTimeAsync(0) }

describe('428 r3: the probes of the final review of r2', () => {
  it('a future schedule alone does not hold the wired service', () => {
    const m = monitoringFrom([], { shellPid: 1, kind: 'claude' }, { active: true, unreadable: false, evidence: ['wakeup at a later time'], waits: ['scheduled-check'] } as any, Date.now())
    expect(m.active).toBe(true)
    pane()
    f.activity.set('s', { state: m.active ? 'monitoring' : 'idle' })
    f.waits.set('s', 'scheduled-check')
    startKeepAwake()
    expect(f.live.size).toBe(0)
  })

  it('the visible queued state is not lost by the host projection', () => {
    pane()
    const session = { launchDeferred: true, pendingAutoCommand: 'claude', budgetHeld: { live: 60, budget: 60 } }
    f.sessions.set('s', session)
    f.activity.set('s', { state: 'idle' })
    expect(visibleAgentStatus('idle', false, session).state).toBe('queued')
    startKeepAwake()
    expect(f.live.size).toBe(1)
  })

  it('archiving all panes releases despite an unfinished lane record', () => {
    pane()
    f.activity.set('s', { state: 'working' })
    f.lanes = [{ state: 'working', owner: { paneId: 'p' }, reviewer: { paneId: 'r' } }]
    startKeepAwake()
    expect(f.live.size).toBe(1)
    f.panes = []
    f.activity.clear()
    vi.advanceTimersByTime(6 * MIN)
    expect(f.live.size).toBe(0)
  })

  it('battery, settings and host stop each release the actual host-held token', () => {
    pane()
    f.activity.set('s', { state: 'working' })
    startKeepAwake()
    expect(f.live.size).toBe(1)
    // 428c: on battery it is held too; the floor's release is played in keep-awake-host-battery.428c.test.ts.
    f.battery = true; power.emit('on-battery')
    expect(f.live.size).toBe(1)
    f.battery = false; power.emit('on-ac')
    expect(f.live.size).toBe(1)
    f.enabled = false; keepAwakeSettingChanged()
    expect(f.live.size).toBe(0)
    f.enabled = true; keepAwakeSettingChanged()
    expect(f.live.size).toBe(1)
    stopKeepAwake()
    expect(f.live.size).toBe(0)
    vi.advanceTimersByTime(MIN)
    expect(f.live.size).toBe(0)
  })

  it('wired sleep events give one notice with live agents and none when idle', () => {
    pane()
    f.activity.set('s', { state: 'working' })
    startKeepAwake()
    power.emit('suspend')
    vi.setSystemTime(Date.now() + 3 * MIN)
    power.emit('resume'); power.emit('resume')
    vi.advanceTimersByTime(MIN)
    expect(f.notices).toHaveLength(1)
    f.activity.set('s', { state: 'idle' })
    power.emit('suspend')
    vi.setSystemTime(Date.now() + 3 * MIN)
    power.emit('resume')
    vi.advanceTimersByTime(MIN)
    expect(f.notices).toHaveLength(1)
  })

  const pure = () => {
    let now = 1_000_000
    const k = new KeepAwake({ readers: { agents: () => [], leadQuestions: () => 0, lanes: () => [], runs: () => 0 }, blocker: { start: () => 1, stop: () => {} }, onAC: () => true, enabled: () => true, now: () => now, log: () => {}, notify: () => {}, setTimer: () => () => {} })
    return { k, add: (ms: number) => { now += ms } }
  }
  it('sleep spans remain bounded even at suspend, before resume', () => {
    const { k, add } = pure()
    for (let i = 0; i < 64; i++) { k.suspend(); add(1000); k.resume(); add(1000) }
    k.suspend()
    expect(k.sleepSpans().length).toBeLessThanOrEqual(64)
  })

  it('old sleep spans expire even without another sleep (beyond either 24 hours or seven days)', () => {
    const { k, add } = pure()
    k.tick(); k.suspend(); add(1000); k.resume()
    for (let i = 0; i < 8 * 24 * 120; i++) { add(30_000); k.tick() }
    expect(k.sleepSpans()).toEqual([])
  })
})

describe('428 r3: what the host tells the decision', () => {
  it('monitoring with a process of its own running now holds the lock; when the task ends and only a schedule is left, it is released after five minutes', () => {
    pane()
    f.activity.set('s', { state: 'monitoring' })
    f.waits.set('s', 'background-task')
    startKeepAwake()
    expect(f.live.size).toBe(1)
    f.waits.set('s', 'scheduled-check')
    vi.advanceTimersByTime(5 * MIN - 30_000)
    expect(f.live.size).toBe(1)
    vi.advanceTimersByTime(MIN)
    expect(f.live.size).toBe(0)
  })

  it('monitoring with no answer from the tracker (stale, or not monitoring any more) does not hold it', () => {
    pane()
    f.activity.set('s', { state: 'monitoring' })
    startKeepAwake()
    expect(f.live.size).toBe(0)
  })

  it('a pane asleep until shown, or restored with its resume not fired, is not queued work: no lock', () => {
    pane('a', 'sa'); pane('b', 'sb')
    f.activity.set('sa', { state: 'idle' }); f.sessions.set('sa', { suspendedUntilReveal: true })
    f.activity.set('sb', { state: 'idle' }); f.sessions.set('sb', { pendingAutoCommand: 'claude --resume x' })
    startKeepAwake()
    expect(f.live.size).toBe(0)
  })

  it('a pane the restore plan keeps asleep is not "starting"; one that is being restored is', () => {
    f.panes.push({ paneId: 'a', sessionId: 'sa', restoring: true, restoringAsleep: true })
    startKeepAwake()
    expect(f.live.size).toBe(0)
    f.panes.push({ paneId: 'b', sessionId: 'sb', restoring: true })
    keepAwakeSettingChanged()
    expect(f.live.size).toBe(1)
  })

  it('a pane the liveness sweep found stuck or exited does not hold the lock, whatever its terminal last printed', async () => {
    pane()
    f.activity.set('s', { state: 'working' })
    f.sessions.set('s', { agentStartedAt: 1 })
    startKeepAwake()
    expect(f.live.size).toBe(1) // no verdict yet: nothing is known against it
    await settled()
    f.verdicts.set('s', { observedAt: Date.now(), liveness: 'stuck' })
    vi.advanceTimersByTime(6 * MIN)
    expect(f.live.size).toBe(0)
  })

  it('a pane waiting on the human (blocked, awaiting) keeps that state through the projection: no lock', () => {
    pane('a', 'sa'); pane('b', 'sb')
    f.activity.set('sa', { state: 'blocked' })
    f.activity.set('sb', { state: 'awaiting' })
    startKeepAwake()
    expect(f.live.size).toBe(0)
  })

  it('a delivered lane holds the lock while its reviewer is there, idle at its prompt; not when only its owner is', () => {
    pane('r', 'sr')
    f.activity.set('sr', { state: 'idle' })
    f.lanes = [{ state: 'delivered', owner: { paneId: 'o' }, reviewer: { paneId: 'r' } }]
    startKeepAwake()
    expect(f.live.size).toBe(1)
    stopKeepAwake()
    f.panes = []; f.live.clear()
    pane('o', 'so')
    f.activity.set('so', { state: 'idle' })
    startKeepAwake()
    expect(f.live.size).toBe(0)
  })

  it('a lane whose mover is asleep (visibly unknown) does not hold the lock', () => {
    pane('o', 'so')
    f.activity.set('so', { state: 'idle' })
    f.sessions.set('so', { suspendedUntilReveal: true })
    f.lanes = [{ state: 'working', owner: { paneId: 'o' }, reviewer: { paneId: 'r' } }]
    startKeepAwake()
    expect(f.live.size).toBe(0)
  })

  it('a message parked for an agent holds it; one behind the human\'s draft, his "Keep parked" or a setup screen does not', () => {
    pane()
    f.activity.set('s', { state: 'idle' })
    f.inbox = { s: { count: 1 } }
    startKeepAwake()
    expect(f.live.size).toBe(1)
    for (const held of [{ draft: true }, { kept: true }, { dialog: 'trust' }]) {
      stopKeepAwake(); f.live.clear()
      f.inbox = { s: { count: 1, ...held } }
      startKeepAwake()
      expect(f.live.size, JSON.stringify(held)).toBe(0)
    }
  })
})
