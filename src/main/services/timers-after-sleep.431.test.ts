import { beforeEach, describe, expect, it } from 'vitest'
import { asleepBetween, type Asleep, type SleepSpan } from '../../shared/awake-age'
import type { PaneLiveness, StallEpisode, ThreadRecord } from '../../shared/pulse'
import { _resetAwakeClockForTests, asleepMs, onSleepSpansChanged, setSleepSpanSource, sleepSpans, sleepSpansChanged } from './awake-clock'
import { newLane } from './lanes/machine'
import type { LaneRecord } from './lanes/schema'
import { LaneService, type LaneServicePorts } from './lanes/service'
import { detectStall } from './lanes/stall'
import { MemoryLaneStore } from './lanes/store'
import { PulseService, type PulsePaneInfo, type PulsePorts } from './pulse/service'
import { MemoryPulseStore } from './pulse/store'

/**
 * 431: time asleep does not count, in the main process's ticking rules. The picture: something entered its state 5
 * minutes before a 4-hour sleep; the first tick is 1 minute after the wake. The wall clock says 4 h 6 min; 6 minutes
 * were awake.
 */
const MIN = 60_000, H = 60 * MIN
const T0 = 1_800_000_000_000
const SLEPT = T0 + 5 * MIN
const WOKE = SLEPT + 4 * H
const spans: SleepSpan[] = [{ suspendAt: SLEPT, resumeAt: WOKE }]
const asleep: Asleep = (from, to) => asleepBetween(spans, from, to)

describe('431: where main reads the record of sleeps (the record is 428\'s)', () => {
  beforeEach(_resetAwakeClockForTests)

  it('no source yet: no spans, nothing subtracted (the behaviour before 431)', () => {
    expect(sleepSpans()).toEqual([])
    expect(asleepMs(T0, WOKE + MIN)).toBe(0)
  })

  it('reads the owner\'s list each time it is asked; a source that throws or answers nonsense counts as no record', () => {
    const list: SleepSpan[] = []
    setSleepSpanSource(() => list)
    expect(asleepMs(T0, WOKE + MIN)).toBe(0)
    list.push({ suspendAt: SLEPT, resumeAt: null })
    expect(asleepMs(T0, SLEPT + H)).toBe(H)
    list[0] = { suspendAt: SLEPT, resumeAt: WOKE }
    expect(asleepMs(T0, WOKE + MIN)).toBe(4 * H)
    setSleepSpanSource(() => { throw new Error('gone') })
    expect(asleepMs(T0, WOKE + MIN)).toBe(0)
    setSleepSpanSource(() => 'nonsense' as unknown as SleepSpan[])
    expect(asleepMs(T0, WOKE + MIN)).toBe(0)
  })

  it('tells its listeners when the owner says a sleep began or ended; one that throws does not silence the rest', () => {
    setSleepSpanSource(() => spans)
    const seen: number[] = []
    onSleepSpansChanged(() => { throw new Error('mine') })
    const off = onSleepSpansChanged((s) => { seen.push(s.length) })
    sleepSpansChanged()
    off()
    sleepSpansChanged()
    expect(seen).toEqual([1])
  })
})

function lane(state: LaneRecord['state'], stateSince = T0): LaneRecord {
  const r = newLane({
    id: '431/x', title: 'X', project: 'hw', release: 292,
    owner: { paneId: 'p-owner', sessionId: 's-owner', name: 'Owner' }, reviewer: { paneId: 'p-rev', sessionId: 's-rev', name: 'Reviewer' },
    integrator: { paneId: 'p-int', sessionId: 's-int', name: 'Integrator' },
    base: '/base', baseSha: 'b'.repeat(64), brief: '/BRIEF.md', gate: '', maxRounds: 3,
  }, T0)
  return { ...r, state, stateSince }
}

describe('431: lane stalls (delivered 10 min, reviewing 45 min, working 2 h) count time awake', () => {
  it('a lane delivered 5 min before a 4 h sleep is not stalled at the wake; it is after 10 minutes awake, and the reason keeps the real age', () => {
    expect(detectStall(lane('delivered'), WOKE + MIN, null)).toMatch(/delivered 246 min ago/) // before 431
    expect(detectStall(lane('delivered'), WOKE + MIN, null, undefined, asleep)).toBeNull()
    expect(detectStall(lane('delivered'), WOKE + 5 * MIN, null, undefined, asleep)).toBeNull()
    expect(detectStall(lane('delivered'), WOKE + 6 * MIN, null, undefined, asleep)).toMatch(/^delivered 251 min ago and the reviewer is not reviewing yet$/)
  })

  it('reviewing and working: the same', () => {
    expect(detectStall(lane('reviewing'), WOKE + 30 * MIN, null, undefined, asleep)).toBeNull()
    expect(detectStall(lane('reviewing'), WOKE + 41 * MIN, null, undefined, asleep)).toMatch(/reviewing for 286 min without a verdict/)
    expect(detectStall(lane('working'), WOKE + 100 * MIN, null, undefined, asleep)).toBeNull()
    expect(detectStall(lane('working'), WOKE + 116 * MIN, null, undefined, asleep)).toMatch(/no owner output/)
  })

  it('with no sleep in the state the answers are the ones before 431', () => {
    for (const [state, min] of [['delivered', 11], ['reviewing', 46], ['working', 121]] as const) {
      expect(detectStall(lane(state, WOKE), WOKE + min * MIN, null, undefined, asleep)).toBe(detectStall(lane(state, WOKE), WOKE + min * MIN, null))
      expect(detectStall(lane(state, WOKE), WOKE + min * MIN, null, undefined, asleep)).not.toBeNull()
    }
  })

  it('the service\'s tick: no "stalled" line for any lane at the wake', () => {
    const clock = { now: WOKE + MIN }
    const inbox: string[] = []
    const store = new MemoryLaneStore()
    store.put(lane('delivered'))
    const ports = (over: Partial<LaneServicePorts>): LaneServicePorts => ({
      store, pane: () => null, brief: async () => ({ status: 'delivered', detail: '' }), runGate: async () => ({ ok: true, summary: '', durationMs: 0 }),
      sha256: async () => null, fileExists: () => true, escalate: () => {}, inbox: (line) => { inbox.push(line) }, now: () => clock.now,
      log: { info: () => {}, warn: () => {} }, ...over,
    })
    expect(new LaneService(ports({ asleep })).tick()).toEqual([])
    expect(inbox).toEqual([])
    clock.now = WOKE + 6 * MIN
    expect(new LaneService(ports({ asleep })).tick()).toEqual([{ id: '431/x', stalled: expect.stringMatching(/^delivered 251 min ago/) }])
    // Without the record (428 absent, or the sleep not reported) it is the behaviour before 431.
    const bare = new MemoryLaneStore()
    bare.put(lane('delivered'))
    clock.now = WOKE + MIN
    expect(new LaneService(ports({ store: bare })).tick()).toHaveLength(1)
  })
})

describe('431: the pulse tick after a sleep', () => {
  function rig() {
    let now = T0
    const panes = new Map<string, PulsePaneInfo>()
    for (const [paneId, name, isLead] of [['lead', 'Lead', true], ['worker', 'Worker', false]] as const) panes.set(paneId, { paneId, name, projectId: 'p', sessionId: `s-${paneId}`, isLead, archived: false })
    const liveness = new Map<string, PaneLiveness>()
    const sent: string[] = []
    const escalations: Array<{ kind: string; at: number }> = []
    const ports = (over: Partial<PulsePorts>): PulsePorts => ({
      store: new MemoryPulseStore(), pane: (id) => panes.get(id) ?? null, lead: () => panes.get('lead') ?? null,
      liveness: (id) => liveness.get(id) ?? null, laneStall: () => null,
      send: async (_p, text) => { sent.push(text); return 'delivered' },
      escalate: (_t: ThreadRecord, e: StallEpisode) => { escalations.push({ kind: e.kind, at: now }); return 'key' },
      resolveEscalation: () => {}, interrupt: () => false, openAsks: () => [], publishDigest: async () => {}, projectName: () => 'P',
      changed: () => {}, now: () => now, log: { info: () => {}, warn: () => {} }, ...over,
    })
    return { ports, liveness, sent, escalations, set: (t: number) => { now = t } }
  }
  const midTurn: PaneLiveness = { exists: true, archived: false, exited: false, state: 'working', turnStartedAt: T0, progressAt: T0 + 2 * MIN, lastOutputAt: T0 + 2 * MIN, transcriptAt: T0 + 2 * MIN, parked: null }

  it('before 431: an agent mid-turn when the Mac slept is a hung turn at the first tick, and the founder is told in the same tick', async () => {
    const r = rig()
    const svc = new PulseService(r.ports({}))
    svc.update({ thread: 't', title: 'T', state: 'working' }, { paneId: 'worker' })
    r.liveness.set('worker', midTurn)
    r.set(WOKE + MIN)
    expect(await svc.tick()).toEqual({ leadLines: 1, escalated: 1 })
  })

  it('with the record: nothing at the wake; a turn still silent 20 working minutes later goes to the lead, and to the founder only 30 minutes after that', async () => {
    const r = rig()
    const svc = new PulseService(r.ports({ asleep }))
    svc.update({ thread: 't', title: 'T', state: 'working' }, { paneId: 'worker' })
    r.liveness.set('worker', midTurn)
    r.set(WOKE + MIN)
    expect(await svc.tick()).toEqual({ leadLines: 0, escalated: 0 })
    r.set(WOKE + 18 * MIN) // 3 + 18 = 21 minutes awake since the last progress
    expect(await svc.tick()).toEqual({ leadLines: 1, escalated: 0 })
    expect(r.sent[0]).toContain('Hung turn 4 h 23 min')
    r.set(WOKE + 47 * MIN)
    expect(await svc.tick()).toEqual({ leadLines: 0, escalated: 0 })
    r.set(WOKE + 49 * MIN)
    expect(await svc.tick()).toEqual({ leadLines: 0, escalated: 1 })
    expect(r.escalations).toEqual([{ kind: 'hung-turn', at: WOKE + 49 * MIN }])
  })

  it('a red stall opened before the sleep waits for the lead through the sleep, not instead of it', async () => {
    const r = rig()
    const svc = new PulseService(r.ports({ asleep }))
    svc.update({ thread: 't', title: 'T', state: 'working' }, { paneId: 'worker' })
    r.liveness.set('worker', { ...midTurn, exited: true })
    r.set(T0 + 3 * MIN)
    expect(await svc.tick()).toEqual({ leadLines: 1, escalated: 0 }) // owner gone, told the lead, 2 min before the sleep
    r.set(WOKE + MIN)
    expect(await svc.tick()).toEqual({ leadLines: 0, escalated: 0 })
    r.set(WOKE + 27 * MIN)
    expect(await svc.tick()).toEqual({ leadLines: 0, escalated: 0 })
    r.set(WOKE + 29 * MIN)
    expect(await svc.tick()).toEqual({ leadLines: 0, escalated: 1 })
  })
})
