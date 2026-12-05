import { describe, expect, it } from 'vitest'
import type { AgentPaneState } from '../../shared/agent-busy'
import {
  KEEP_AWAKE_RELEASE_MS,
  KeepAwake,
  SLEEP_GAP_MS,
  SLEEP_NOTICE_MIN_MS,
  SLEEP_SPAN_KEEP_MS,
  SLEEP_SPAN_MAX,
  WAKE_SETTLE_MS,
  anyReason,
  describeReasons,
  formatPaused,
  leadNote,
  pausedNotice,
  readReasons,
  boundSpans,
  laneHolds,
  type FleetAgent,
  type FleetLane,
  type FleetReaders,
  type SleepReport,
} from './keep-awake'

/**
 * Lane 428: the Mac slept with agents running and nobody was told (13 Oct: idle sleep at 11:28 on AC power, then
 * lid-closed until 15:12). Workspace held no lock of its own; Claude Code's covers only a turn in progress.
 */
const MIN = 60_000
const agent = (state: AgentPaneState, more: Partial<FleetAgent> = {}): FleetAgent => ({ paneId: `p${Math.random()}`, state, ...more })

function rig(over: Partial<FleetReaders> = {}) {
  const fleet = { agents: [] as FleetAgent[], leadQuestions: 0, lanes: [] as FleetLane[], runs: 0 }
  const env = { now: 1_000_000, ac: true, enabled: true }
  const log: string[] = []
  const notices: SleepReport[] = []
  const blocker = { next: 1, live: new Set<number>(), starts: 0 }
  const timers: Array<{ at: number; fn: () => void; off: boolean }> = []
  const ka = new KeepAwake({
    readers: { agents: () => fleet.agents, leadQuestions: () => fleet.leadQuestions, lanes: () => fleet.lanes, runs: () => fleet.runs, ...over },
    blocker: { start: () => { blocker.starts++; blocker.live.add(blocker.next); return blocker.next++ }, stop: (id) => { blocker.live.delete(id) } },
    onAC: () => env.ac,
    enabled: () => env.enabled,
    now: () => env.now,
    log: (l) => log.push(l),
    notify: (r) => notices.push(r),
    setTimer: (fn, ms) => { const t = { at: env.now + ms, fn, off: false }; timers.push(t); return () => { t.off = true } },
  })
  /** Move the clock, firing due timers on the way (as an awake process would). */
  const advance = (ms: number) => {
    env.now += ms
    for (const t of timers) if (!t.off && t.at <= env.now) { t.off = true; t.fn() }
  }
  /** The Mac is asleep: the clock moves, the process's timers do not. */
  const asleep = (ms: number) => { env.now += ms }
  return { ka, fleet, env, log, notices, blocker, advance, asleep }
}

describe('when the lock is held', () => {
  it.each(['working', 'starting', 'queued'] as const)('an agent that is %s holds it', (state) => {
    const r = rig()
    r.fleet.agents = [agent('idle'), agent(state)]
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    expect(r.blocker.live.size).toBe(1)
  })

  it('an agent monitoring a task that is running now holds it', () => {
    const r = rig()
    r.fleet.agents = [agent('monitoring', { backgroundTask: true })]
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
  })

  // Review r2, 1 (PM ruling 2): "monitoring" is also said of an agent with only a ScheduleWakeup or a cron due later.
  it('an agent monitoring with only a wakeup or a cron due later does NOT: a future schedule never keeps the Mac awake', () => {
    const r = rig()
    r.fleet.agents = [agent('monitoring'), agent('monitoring', { backgroundTask: false })]
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    expect(r.blocker.starts).toBe(0)
  })

  it('…but a sleep still pauses it: it is counted in the notice', () => {
    const r = rig()
    r.fleet.agents = [agent('monitoring')]
    r.ka.suspend()
    r.asleep(10 * MIN)
    r.ka.resume()
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices.map((n) => n.count)).toEqual([1])
  })

  it.each(['idle', 'gone', 'unknown', 'blocked', 'awaiting'] as const)('a fleet of %s agents does not: only the human moves it, or nothing does', (state) => {
    const r = rig()
    r.fleet.agents = [agent(state), agent(state)]
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
  })

  it('a message parked for an agent holds it, whatever the agent is doing', () => {
    const r = rig()
    r.fleet.agents = [agent('idle', { parked: true })]
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
  })

  it('a question waiting on a lead agent holds it', () => {
    const r = rig()
    r.fleet.leadQuestions = 1
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
  })

  // The two parties sit idle at their prompts: only the lane itself can be the reason.
  const parties = () => [agent('idle', { paneId: 'owner' }), agent('idle', { paneId: 'reviewer' })]
  const lane = (state: string): FleetLane => ({ state, ownerPaneId: 'owner', reviewerPaneId: 'reviewer' })

  it.each(['assigned', 'working', 'delivered', 'reviewing', 'failed'])('a lane that is %s holds it while the agent whose move it is is there', (state) => {
    const r = rig()
    r.fleet.agents = parties()
    r.fleet.lanes = [lane(state)]
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
  })

  it.each(['passed', 'staged', 'shipped', 'escalated', 'dropped'])('a lane that is %s does not', (state) => {
    const r = rig()
    r.fleet.agents = parties()
    r.fleet.lanes = [lane(state)]
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
  })

  // Review r2, 3: a lane record outlives its agents; the record alone is never a reason.
  it.each(['assigned', 'working', 'delivered', 'reviewing', 'failed'])('a lane that is %s does not hold it once the fleet is archived', (state) => {
    const r = rig()
    r.fleet.lanes = [lane(state)]
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
  })

  it('whose move it is decides: the owner for assigned, working and failed; the reviewer for delivered and reviewing', () => {
    const ownerOnly = [agent('idle', { paneId: 'owner' })]
    const reviewerOnly = [agent('idle', { paneId: 'reviewer' })]
    for (const state of ['assigned', 'working', 'failed']) {
      expect(laneHolds(lane(state), ownerOnly), state).toBe(true)
      expect(laneHolds(lane(state), reviewerOnly), state).toBe(false)
    }
    for (const state of ['delivered', 'reviewing']) {
      expect(laneHolds(lane(state), reviewerOnly), state).toBe(true)
      expect(laneHolds(lane(state), ownerOnly), state).toBe(false)
    }
  })

  it.each(['gone', 'unknown'] as const)('a mover whose pane is %s (exited, asleep, stuck) cannot move it: no hold', (state) => {
    expect(laneHolds(lane('working'), [agent(state, { paneId: 'owner' })])).toBe(false)
    expect(laneHolds({ state: 'working', ownerPaneId: null, reviewerPaneId: 'reviewer' }, parties())).toBe(false)
  })

  it('a working lane releases five minutes after its last agent is archived', () => {
    const r = rig()
    r.fleet.agents = [agent('working', { paneId: 'owner' })]
    r.fleet.lanes = [lane('working')]
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    r.fleet.agents = []
    for (let i = 0; i < 12; i++) { r.advance(30_000); r.ka.tick() }
    expect(r.ka.holding).toBe(false)
    expect(r.blocker.live.size).toBe(0)
  })

  it('a graph run with nodes in flight holds it', () => {
    const r = rig()
    r.fleet.runs = 2
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
  })

  it('an empty workspace takes nothing', () => {
    const r = rig()
    r.ka.tick()
    expect(r.blocker.starts).toBe(0)
  })

  it('one lock, however many reasons and ticks', () => {
    const r = rig()
    r.fleet.agents = [agent('working'), agent('monitoring')]
    r.fleet.runs = 1
    r.ka.tick()
    r.advance(30_000)
    r.ka.tick()
    expect(r.blocker.starts).toBe(1)
    expect(r.blocker.live.size).toBe(1)
  })
})

describe('when it is released', () => {
  it('five minutes after the last reason, not before: a gap between two turns must not let the Mac sleep', () => {
    const r = rig()
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    r.fleet.agents = [agent('idle')]
    r.advance(KEEP_AWAKE_RELEASE_MS - 1000)
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    r.advance(1000)
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    expect(r.blocker.live.size).toBe(0)
  })

  it('a reason that comes back inside the five minutes keeps the same lock', () => {
    const r = rig()
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    r.fleet.agents = [agent('idle')]
    r.advance(4 * MIN)
    r.ka.tick()
    r.fleet.agents = [agent('working')]
    r.advance(30_000)
    r.ka.tick()
    r.fleet.agents = [agent('idle')]
    r.advance(4 * MIN)
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    expect(r.blocker.starts).toBe(1)
  })

  // 428c: on battery it is held too, down to a floor (keep-awake-battery.428c.test.ts plays the floor).
  it('on battery it is held as on AC, and unplugging does not drop it', () => {
    const r = rig()
    r.fleet.agents = [agent('working')]
    r.env.ac = false
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    r.env.ac = true
    r.ka.tick()
    r.env.ac = false
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    expect(r.blocker.starts).toBe(1)
  })

  it('switched off in Settings: not held, and dropped at once', () => {
    const r = rig()
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    r.env.enabled = false
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
  })

  it('stop() gives the lock back', () => {
    const r = rig()
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    r.ka.stop()
    expect(r.blocker.live.size).toBe(0)
  })
})

describe('a reader that fails', () => {
  it('counts as no reason, is logged, and the others still decide', () => {
    const r = rig({ lanes: () => { throw new Error('lanes db closed') } })
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    expect(r.log.join('\n')).toMatch(/lanes.*lanes db closed/)
    r.fleet.agents = [agent('monitoring', { backgroundTask: true })]
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
  })

  it('every reader failing never holds the Mac awake and never throws', () => {
    const boom = () => { throw new Error('x') }
    const r = rig({ agents: boom, leadQuestions: boom, lanes: boom, runs: boom })
    expect(() => r.ka.tick()).not.toThrow()
    expect(r.ka.holding).toBe(false)
  })
})

describe('the reasons, as the log says them', () => {
  const readers = (f: Partial<{ agents: FleetAgent[]; leadQuestions: number; lanes: FleetLane[]; runs: number }>): FleetReaders => ({
    agents: () => f.agents ?? [], leadQuestions: () => f.leadQuestions ?? 0, lanes: () => f.lanes ?? [], runs: () => f.runs ?? 0,
  })
  it('counts each kind', () => {
    const reasons = readReasons(readers({
      agents: [agent('working', { paneId: 'rev' }), agent('working'), agent('monitoring', { backgroundTask: true }), agent('monitoring'), agent('idle', { parked: true })],
      lanes: [{ state: 'delivered', reviewerPaneId: 'rev' }, { state: 'delivered', reviewerPaneId: 'archived' }, { state: 'shipped', reviewerPaneId: 'rev' }],
      runs: 1,
    }))
    expect(reasons).toEqual({ working: 2, starting: 0, queued: 0, monitoring: 1, parked: 1, leadQuestions: 0, lanes: 1, runs: 1 })
    expect(anyReason(reasons)).toBe(true)
    expect(describeReasons(reasons)).toBe('2 working, 1 monitoring a running task, 1 with a message waiting, 1 lane waiting on an agent, 1 run in flight')
  })
  it('579: a hung agent holds nothing awake, by any of the three ways in: its state, a lane it owns, a message parked for it', () => {
    const reasons = readReasons(readers({ agents: [agent('hung', { paneId: 'owner', parked: true })], lanes: [{ state: 'working', ownerPaneId: 'owner' }] }))
    expect(reasons).toEqual({ working: 0, starting: 0, queued: 0, monitoring: 0, parked: 0, leadQuestions: 0, lanes: 0, runs: 0 })
    expect(anyReason(reasons)).toBe(false)
  })
  it('nothing is nothing', () => {
    const reasons = readReasons(readers({ agents: [agent('idle'), agent('awaiting')] }))
    expect(anyReason(reasons)).toBe(false)
    expect(describeReasons(reasons)).toBe('nothing')
  })
})

describe('the notice after a sleep', () => {
  it('13 Oct: asleep 11:28 to 15:12 with a wake of 11 seconds and two dark wakes is ONE notice', () => {
    const r = rig()
    r.fleet.agents = [...Array.from({ length: 14 }, () => agent('monitoring')), agent('idle'), agent('awaiting')]
    r.ka.tick()
    const from = r.env.now
    r.ka.suspend()
    r.asleep(24 * MIN + 40_000)
    r.ka.resume()
    r.advance(11_000)
    r.ka.suspend()
    r.asleep(9_000)
    r.ka.resume() // dark wake
    r.advance(45_000)
    r.ka.suspend()
    r.asleep(136_000)
    r.ka.resume() // dark wake
    r.advance(45_000)
    r.ka.suspend()
    r.asleep(3 * 60 * MIN + 15 * MIN)
    r.ka.resume()
    expect(r.notices).toEqual([])
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices).toHaveLength(1)
    expect(r.notices[0].count).toBe(14)
    expect(r.notices[0].from).toBe(from)
    expect(r.notices[0].ms).toBe(r.notices[0].to - from)
    expect(pausedNotice(r.notices[0].count, r.notices[0].ms)).toMatch(/^14 agents were paused for 3 h 4\d min while the Mac slept\.$/)
  })

  it('a sleep with a truly idle fleet says nothing', () => {
    const r = rig()
    r.fleet.agents = [agent('idle'), agent('awaiting'), agent('blocked')]
    r.ka.suspend()
    r.asleep(60 * MIN)
    r.ka.resume()
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices).toEqual([])
  })

  it('a sleep shorter than two minutes says nothing', () => {
    const r = rig()
    r.fleet.agents = [agent('working')]
    r.ka.suspend()
    r.asleep(SLEEP_NOTICE_MIN_MS - 1000)
    r.ka.resume()
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices).toEqual([])
  })

  it('the agents counted are those live at the FIRST suspend, with a parked message counting too', () => {
    const r = rig()
    r.fleet.agents = [agent('working'), agent('idle', { parked: true }), agent('idle')]
    r.ka.suspend()
    r.asleep(10 * MIN)
    r.fleet.agents = []
    r.ka.resume()
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices[0].count).toBe(2)
  })

  it('it is told on battery and with the switch off: the notice does not depend on the lock', () => {
    const r = rig()
    r.env.ac = false
    r.env.enabled = false
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    r.ka.suspend()
    r.asleep(30 * MIN)
    r.ka.resume()
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices).toHaveLength(1)
  })

  it('two separate sleeps are two notices', () => {
    const r = rig()
    r.fleet.agents = [agent('working')]
    r.ka.suspend()
    r.asleep(5 * MIN)
    r.ka.resume()
    r.advance(10 * MIN)
    r.ka.suspend()
    r.asleep(7 * MIN)
    r.ka.resume()
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices.map((n) => Math.round(n.ms / MIN))).toEqual([5, 7])
  })

  it('a resume with no suspend before it (the app started mid-wake) says nothing', () => {
    const r = rig()
    r.fleet.agents = [agent('working')]
    r.ka.resume()
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices).toEqual([])
  })

  it('each lead is told how many of its own agents were paused', () => {
    const r = rig()
    r.fleet.agents = [agent('working', { leadPaneId: 'L1' }), agent('monitoring', { leadPaneId: 'L1' }), agent('working', { leadPaneId: 'L2' }), agent('working'), agent('idle', { leadPaneId: 'L3' })]
    r.ka.suspend()
    r.asleep(10 * MIN)
    r.ka.resume()
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices[0].leads).toEqual({ L1: 2, L2: 1 })
  })

  it('an agents reader that fails at suspend says nothing rather than a wrong count', () => {
    const r = rig({ agents: () => { throw new Error('x') } })
    r.ka.suspend()
    r.asleep(10 * MIN)
    r.ka.resume()
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices).toEqual([])
  })
})

/** Lane 431 (timers after a sleep) reads this list: awake age = wall-clock age minus the sleep inside it. */
describe('the record of sleeps', () => {
  const spansRig = () => rig()

  it('a span opens at suspend and closes at resume itself, not when the notice settles', () => {
    const r = spansRig()
    r.fleet.agents = [agent('working')]
    const from = r.env.now
    r.ka.suspend()
    expect(r.ka.sleepSpans()).toEqual([{ suspendAt: from, resumeAt: null }])
    r.asleep(40 * MIN)
    r.ka.resume()
    expect(r.ka.sleepSpans()).toEqual([{ suspendAt: from, resumeAt: from + 40 * MIN }])
    expect(r.notices).toEqual([])
  })

  it('a dark wake closes one span and opens the next; the notice is still one', () => {
    const r = spansRig()
    r.fleet.agents = [agent('working')]
    const t0 = r.env.now
    r.ka.suspend()
    r.asleep(10 * MIN)
    r.ka.resume()
    r.advance(45_000)
    r.ka.suspend()
    r.asleep(20 * MIN)
    r.ka.resume()
    r.advance(WAKE_SETTLE_MS)
    expect(r.ka.sleepSpans()).toEqual([
      { suspendAt: t0, resumeAt: t0 + 10 * MIN },
      { suspendAt: t0 + 10 * MIN + 45_000, resumeAt: t0 + 30 * MIN + 45_000 },
    ])
    expect(r.notices).toHaveLength(1)
  })

  it('recorded with the switch off, on battery, and with an idle fleet', () => {
    const r = spansRig()
    r.env.enabled = false
    r.env.ac = false
    r.ka.suspend()
    r.asleep(5 * MIN)
    r.ka.resume()
    expect(r.ka.sleepSpans()).toHaveLength(1)
  })

  it('a second suspend with no resume between does not open a second span', () => {
    const r = spansRig()
    r.ka.suspend()
    r.asleep(MIN)
    r.ka.suspend()
    expect(r.ka.sleepSpans()).toHaveLength(1)
  })

  it('the list handed out is a copy', () => {
    const r = spansRig()
    r.ka.suspend()
    r.ka.sleepSpans()[0].suspendAt = 0
    r.ka.sleepSpans().pop()
    expect(r.ka.sleepSpans()[0].suspendAt).toBe(r.env.now)
  })

  it('closed spans older than seven days go, and at most 64 are kept', () => {
    const r = spansRig()
    for (let i = 0; i < 70; i++) {
      r.ka.suspend()
      r.asleep(MIN)
      r.ka.resume()
      r.advance(2 * MIN)
    }
    expect(r.ka.sleepSpans()).toHaveLength(SLEEP_SPAN_MAX)
    r.advance(SLEEP_SPAN_KEEP_MS)
    r.ka.suspend()
    r.asleep(MIN)
    r.ka.resume()
    expect(r.ka.sleepSpans()).toHaveLength(1)
  })

  // Review r2, 4: the bounds hold on what a reader receives, at every write and with the passing of time.
  it('64 sleeps then a suspend: the reader gets 64 spans, the open one among them, not 65', () => {
    const r = spansRig()
    for (let i = 0; i < SLEEP_SPAN_MAX; i++) {
      r.ka.suspend()
      r.asleep(1000)
      r.ka.resume()
      r.advance(1000)
    }
    r.ka.suspend()
    const spans = r.ka.sleepSpans()
    expect(spans).toHaveLength(SLEEP_SPAN_MAX)
    expect(spans.at(-1)).toEqual({ suspendAt: r.env.now, resumeAt: null })
  })

  it('an old sleep leaves the record with the passing of time, with no other sleep: gone after seven days of ordinary looks', () => {
    const changes: number[] = []
    const env = { now: 5_000_000 }
    const ka = new KeepAwake({
      readers: { agents: () => [], leadQuestions: () => 0, lanes: () => [], runs: () => 0 },
      blocker: { start: () => 1, stop: () => {} },
      onAC: () => true, enabled: () => true, now: () => env.now, log: () => {}, notify: () => {},
      setTimer: () => () => {},
      spansChanged: () => { changes.push(ka.sleepSpans().length) },
    })
    ka.tick()
    ka.suspend()
    env.now += 1000
    ka.resume()
    expect(changes).toEqual([1, 1])
    const closedAt = env.now
    while (env.now - closedAt < SLEEP_SPAN_KEEP_MS - 30_000) { env.now += 30_000; ka.tick() }
    expect(ka.sleepSpans()).toHaveLength(1)
    env.now += 30_000
    ka.tick()
    expect(ka.sleepSpans()).toEqual([])
    expect(changes).toEqual([1, 1, 0]) // its readers are told when it goes
  })

  it('a read between two looks is bounded too: the span is not handed out past its age', () => {
    const r = spansRig()
    r.ka.suspend()
    r.asleep(MIN)
    r.ka.resume()
    r.asleep(SLEEP_SPAN_KEEP_MS) // no look at the fleet in between
    expect(r.ka.sleepSpans()).toEqual([])
  })

  it('boundSpans: closed spans younger than seven days, the newest 64, an open span always kept', () => {
    const now = 100 * SLEEP_SPAN_KEEP_MS
    const old = { suspendAt: now - SLEEP_SPAN_KEEP_MS - 2000, resumeAt: now - SLEEP_SPAN_KEEP_MS }
    const young = { suspendAt: now - SLEEP_SPAN_KEEP_MS, resumeAt: now - SLEEP_SPAN_KEEP_MS + 1 }
    const open = { suspendAt: now - 2 * SLEEP_SPAN_KEEP_MS, resumeAt: null }
    expect(boundSpans([old, young, open], now)).toEqual([young, open])
    const many = Array.from({ length: 70 }, (_, i) => ({ suspendAt: now - 1000 + i, resumeAt: now - 999 + i }))
    expect(boundSpans(many, now)).toEqual(many.slice(-SLEEP_SPAN_MAX))
  })

  it('the listener is called at suspend and at resume, once each, and a listener that throws breaks nothing', () => {
    let calls = 0
    const env = { now: 5_000_000 }
    const ka = new KeepAwake({
      readers: { agents: () => [], leadQuestions: () => 0, lanes: () => [], runs: () => 0 },
      blocker: { start: () => 1, stop: () => {} },
      onAC: () => true, enabled: () => true, now: () => env.now, log: () => {}, notify: () => {},
      setTimer: () => () => {},
      spansChanged: () => { calls++; throw new Error('listener') },
    })
    expect(() => ka.suspend()).not.toThrow()
    expect(calls).toBe(1)
    ka.suspend()
    expect(calls).toBe(1)
    env.now += 10 * MIN
    expect(() => ka.resume()).not.toThrow()
    expect(calls).toBe(2)
    ka.resume()
    expect(calls).toBe(2)
  })

  it('a look at the fleet just before resume arrives leaves the span open (its reader counts it up to now)', () => {
    const r = spansRig()
    r.ka.tick()
    r.advance(10_000)
    r.ka.suspend()
    r.asleep(60_000)
    r.ka.tick()
    expect(r.ka.sleepSpans().at(-1)?.resumeAt).toBeNull()
    r.ka.resume()
    expect(r.ka.sleepSpans().at(-1)?.resumeAt).toBe(r.env.now)
  })

  it('a resume that never arrives: the next look after a long hole closes the span, and the notice still comes', () => {
    const r = spansRig()
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    const from = r.env.now
    r.ka.suspend()
    r.asleep(30 * MIN)
    r.ka.tick()
    expect(r.ka.sleepSpans()).toEqual([{ suspendAt: from, resumeAt: from + 30 * MIN }])
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices).toHaveLength(1)
    // …and a late resume changes nothing.
    r.ka.resume()
    expect(r.ka.sleepSpans()).toEqual([{ suspendAt: from, resumeAt: from + 30 * MIN }])
  })

  it('a sleep nobody announced: a hole of three minutes between two looks is recorded as one', () => {
    const r = spansRig()
    r.ka.tick()
    const last = r.env.now
    r.asleep(SLEEP_GAP_MS - 1000)
    r.ka.tick()
    expect(r.ka.sleepSpans()).toEqual([])
    const again = r.env.now
    r.asleep(25 * MIN)
    r.ka.tick()
    expect(r.ka.sleepSpans()).toEqual([{ suspendAt: again, resumeAt: again + 25 * MIN }])
    expect(last).toBeLessThan(again)
  })

  it('an announced sleep is not recorded a second time by the hole it leaves', () => {
    const r = spansRig()
    r.ka.tick()
    r.advance(5_000)
    r.ka.suspend()
    r.asleep(25 * MIN)
    r.ka.resume()
    r.advance(1_000)
    r.ka.tick()
    expect(r.ka.sleepSpans()).toHaveLength(1)
  })
})

describe('the words', () => {
  it.each([
    [2 * MIN, '2 min'],
    [25 * MIN + 20_000, '25 min'],
    [59 * MIN + 59_000, '59 min'],
    [60 * MIN, '1 h'],
    [3 * 60 * MIN + 43 * MIN + 41_000, '3 h 43 min'],
    [26 * 60 * MIN + 5 * MIN, '26 h 5 min'],
  ])('%s ms reads "%s"', (ms, text) => {
    expect(formatPaused(ms)).toBe(text)
  })

  it('the notice, plural and singular', () => {
    expect(pausedNotice(14, 3 * 60 * MIN + 43 * MIN)).toBe('14 agents were paused for 3 h 43 min while the Mac slept.')
    expect(pausedNotice(1, 25 * MIN)).toBe('1 agent was paused for 25 min while the Mac slept.')
  })

  it("the lead's note names the times and its own count", () => {
    const at = (h: number, m: number) => new Date(2026, 9, 13, h, m, 8).getTime()
    expect(leadNote({ ms: at(15, 12) - at(11, 28), from: at(11, 28), to: at(15, 12) }, 3))
      .toBe('The Mac slept from 11:28 to 15:12 (3 h 44 min). 3 of your agents were paused for that time.')
    expect(leadNote({ ms: 25 * MIN, from: at(11, 28), to: at(11, 53) }, 1))
      .toBe('The Mac slept from 11:28 to 11:53 (25 min). 1 of your agents was paused for that time.')
  })
})
