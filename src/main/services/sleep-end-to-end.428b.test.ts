import { EventEmitter } from 'node:events'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 428b: lanes 428 and 431 together, end to end in the main process. The power events are injected into Electron's
 * `powerMonitor` (a stand-in emitter); everything from there is the real code of both lanes: keep-awake-host.ts hears
 * `suspend` and `resume`, keep-awake.ts writes the record of sleeps, awake-clock.ts reads it, and the question
 * coordinator, the lane stall rule and the bell's expiry each ask it. The window gets the record over a bridge that
 * copies it, as the IPC hop does.
 *
 * The picture is 13 Oct: something begins, the Mac sleeps four hours, it wakes. The sleep is played with the
 * process's timers standing still (the wall clock jumps); a real sleep is not something a test can make.
 */
const h = vi.hoisted(() => ({
  power: null as unknown as import('node:events').EventEmitter,
  panes: [] as any[],
  receipts: [] as any[],
  toasts: [] as any[],
  queued: [] as Array<{ sessionId: string; text: string }>,
  published: [] as Array<{ recipientId: string; requestKey: string; content: string }>,
  states: {} as Record<string, string>,
  activity: new Map<string, { state: string }>(),
  blockers: new Set<number>(),
}))
h.power = new EventEmitter()

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  powerMonitor: { on: (e: string, fn: () => void) => h.power.on(e, fn), off: (e: string, fn: () => void) => h.power.off(e, fn), isOnBatteryPower: () => false },
  powerSaveBlocker: { start: () => { const id = h.blockers.size + 1; h.blockers.add(id); return id }, stop: (id: number) => { h.blockers.delete(id) }, isStarted: (id: number) => h.blockers.has(id) },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./agent-graph/runner', () => ({ listRunsForRestore: () => [] }))
vi.mock('./agent-liveness-wiring', () => ({ agentLivenessHost: () => ({ livenessOf: () => undefined }) }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ list: () => [] }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => h.panes,
  findPaneBySessionId: (id: string) => { const p = h.panes.find((x) => x.sessionId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, paneKind: 'claude', sessionId: p.sessionId, userTitle: p.title } } : undefined },
  findPaneById: (id: string) => { const p = h.panes.find((x) => x.paneId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, sessionId: p.sessionId } } : undefined },
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => h.states,
  getAgentActivity: () => h.activity,
  getInboxSnapshot: () => ({}),
  monitoringWaitOf: () => 'background-task', // 428 r3: only a task running now holds the lock
  getSession: () => ({}),
  getSpawnedAt: () => 111,
  humanKeyAt: () => undefined,
  queueInput: (sessionId: string, text: string) => {
    h.queued.push({ sessionId, text })
    return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) }
  },
} }))
vi.mock('./settings', () => ({
  getNotificationPrefsSync: () => ({ agentRelationships: {} }),
  getRestorePrefsSync: () => ({ autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true, keepAwakeOnPower: true }),
}))
vi.mock('./toast', () => ({ pushToast: (p: any) => { h.toasts.push(p) } }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: () => Promise.resolve(h.receipts) }) }))
vi.mock('./memory', () => ({
  memoryRequest: async (r: any) => { h.published.push({ recipientId: r.params.recipientId, requestKey: r.params.requestKey, content: r.params.content }); return {} },
  listContextUpdatesByAuthor: async () => h.published.map((p) => ({ ...p, status: 'available' })),
}))

import { _resetAwakeClockForTests, asleepMs, onSleepSpansChanged, sleepSpans } from './awake-clock'
import { startKeepAwake, stopKeepAwake } from './keep-awake-host'
import { newLane } from './lanes/machine'
import type { LaneRecord } from './lanes/schema'
import { LaneService, type LaneServicePorts } from './lanes/service'
import { MemoryLaneStore } from './lanes/store'
import { questionsForOwner, resolveQuestionOwner, routeQuestionToOwner, settleQuestionsFor } from './question-coordinator'

// The window's two stores, loaded by path at run time: the main process's type-check project does not include
// src/renderer, and this is the one test that needs both sides.
interface BellItem { id: string; severity: 'warn'; title: string; createdAt: number; pending: boolean }
interface Bell { reset(): void; record(n: BellItem): void; expireStale(now: number): void; getState(): { pending: BellItem[] } }
interface WindowSpans {
  setSleepSpans(next: unknown): void
  startSleepSpans(bridge: { sleepSpans(): Promise<unknown>; onSleepSpans(cb: (spans: unknown) => void): () => void }): () => void
}
const rendererStore = (name: string) => new URL(`../../renderer/stores/${name}.ts`, import.meta.url).pathname
let notificationCenter: Bell
let setSleepSpans: WindowSpans['setSleepSpans']
let startSleepSpans: WindowSpans['startSleepSpans']
beforeAll(async () => {
  notificationCenter = ((await import(/* @vite-ignore */ rendererStore('notificationCenter'))) as { notificationCenter: Bell }).notificationCenter
  ;({ setSleepSpans, startSleepSpans } = (await import(/* @vite-ignore */ rendererStore('sleepSpans'))) as WindowSpans)
})

const MIN = 60_000, H = 60 * MIN
const pane =(paneId: string, title: string, group: string | null = null, spawnedByPaneId?: string) => ({
  tabId: `t-${paneId}`, paneId, sessionId: `s-${paneId}`, kind: 'claude', displayName: title, title, tabTitle: paneId, group, domainId: 'hw', lastActivityMs: 1,
  cwd: '/x', claudeSessionId: null, codexSessionId: null, tabColorId: null, ...(spawnedByPaneId ? { spawnedByPaneId } : {}),
})
const sleepNotices = () => h.toasts.filter((t) => /while the Mac slept/.test(t.title))
/** What reached the founder as a question handed over (not the sleep notice, not a quiet lead-bound line). */
const handedToFounder = () => h.toasts.filter((t) => !t.quiet && !/while the Mac slept/.test(t.title))

/** The Mac sleeps: `suspend` is announced, the wall clock jumps with the timers standing still, `resume` is announced. */
async function macSleeps(ms: number): Promise<void> {
  h.power.emit('suspend')
  vi.setSystemTime(Date.now() + ms)
  h.power.emit('resume')
  await vi.advanceTimersByTimeAsync(0)
}

let stopWindow = () => {}
beforeEach(() => {
  h.panes = [pane('p-priya', 'Priya I.', null, 'p-lena'), pane('p-lena', 'Lena T.', 'Lead')]
  h.receipts = [{ at: 10, status: 'delivered', kind: 'delegation', source: { paneId: 'p-lena', sessionId: 's-p-lena' }, target: { paneId: 'p-priya', sessionId: 's-p-priya' } }]
  h.toasts = []; h.queued = []; h.published = []
  h.states = { 's-p-priya': 'awaiting' }
  h.activity = new Map([['s-p-priya', { state: 'monitoring' }], ['s-p-lena', { state: 'idle' }]])
  h.blockers.clear()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-13T09:00:00.000Z'))
  _resetAwakeClockForTests()
  notificationCenter.reset()
  setSleepSpans([])
  startKeepAwake()
  // The window's side, over a bridge that copies the list as the IPC hop does (handlers.ts + preload).
  stopWindow = startSleepSpans({
    sleepSpans: async () => structuredClone(sleepSpans()),
    onSleepSpans: (cb) => onSleepSpansChanged((spans) => cb(structuredClone(spans))),
  })
})
afterEach(() => {
  for (const q of questionsForOwner('p-lena')) settleQuestionsFor(q.asker.sessionId)
  stopWindow()
  stopKeepAwake()
  vi.useRealTimers()
})

describe('428b: the hookup', () => {
  it('428 holds the idle-sleep lock for the live fleet, and its record reaches 431 at suspend and at resume', async () => {
    expect(h.blockers.size).toBe(1) // one monitoring agent
    expect(sleepSpans()).toEqual([])
    const seen: number[] = []
    onSleepSpansChanged((spans) => { seen.push(spans.length) })
    const from = Date.now()
    h.power.emit('suspend')
    expect(sleepSpans()).toEqual([{ suspendAt: from, resumeAt: null }])
    vi.setSystemTime(from + 4 * H)
    expect(asleepMs(from - MIN, Date.now())).toBe(4 * H) // the open sleep already counts, before `resume` arrives
    h.power.emit('resume')
    expect(sleepSpans()).toEqual([{ suspendAt: from, resumeAt: from + 4 * H }])
    expect(seen).toEqual([1, 1])
  })

  it('after stop the record is gone and 431 subtracts nothing', () => {
    h.power.emit('suspend')
    stopKeepAwake()
    expect(sleepSpans()).toEqual([])
  })
})

describe('428b: a 4-hour sleep, end to end', () => {
  it("a lead's question is not handed to the founder at the wake; it is after the lead's 30 minutes awake; its age stays real", async () => {
    const askedAt = Date.now()
    await routeQuestionToOwner(
      { severity: 'warn', title: 'Priya I. needs your answer', detail: 'ship p1 with a known-red test, or the carve-out?', ttlMs: 0 },
      (await resolveQuestionOwner('p-priya'))!,
      { kind: 'question', paneId: 'p-priya', sessionId: 's-p-priya', sourceEvent: 'claude-hook:stop' },
    )
    h.toasts = []; h.queued = []
    await vi.advanceTimersByTimeAsync(10 * MIN)
    await macSleeps(4 * H)
    await vi.advanceTimersByTimeAsync(2 * MIN)
    expect(handedToFounder()).toEqual([])
    expect(questionsForOwner('p-lena')).toHaveLength(1)
    expect(questionsForOwner('p-lena')[0].askedAt).toBe(askedAt)

    // The founder is told of the sleep itself, once, and the lead gets its line.
    expect(sleepNotices().map((t) => t.title)).toEqual(['1 agent was paused for 4 h while the Mac slept.'])
    expect(h.queued.filter((q) => q.sessionId === 's-p-lena' && /The Mac slept from/.test(q.text))).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(17 * MIN) // 29 minutes awake
    expect(handedToFounder()).toEqual([])
    await vi.advanceTimersByTimeAsync(MIN + 1000)
    expect(handedToFounder()).toHaveLength(1)
    expect(handedToFounder()[0].detail).toMatch(/Lena T\. has not answered in 30 min/)
  })

  it('a bell item is not expired at the wake; it keeps its real time and goes after 2 hours awake', async () => {
    const createdAt = Date.now()
    notificationCenter.record({ id: 'n', severity: 'warn', title: 'Lena T. needs you', createdAt, pending: true })
    await vi.advanceTimersByTimeAsync(30 * MIN)
    await macSleeps(4 * H)
    const woke = Date.now()
    notificationCenter.expireStale(woke + 10_000)
    expect(notificationCenter.getState().pending.map((n) => [n.id, n.createdAt])).toEqual([['n', createdAt]])
    notificationCenter.expireStale(woke + 89 * MIN)
    expect(notificationCenter.getState().pending).toHaveLength(1)
    notificationCenter.expireStale(woke + 90 * MIN)
    expect(notificationCenter.getState().pending).toEqual([])
  })

  it('a lane delivered before the sleep does not trip its stall at the wake; it does after 10 minutes awake, saying the real age', async () => {
    const t0 = Date.now()
    const store = new MemoryLaneStore()
    const lane: LaneRecord = {
      ...newLane({
        id: '428b/x', title: 'X', project: 'hw', release: 292,
        owner: { paneId: 'p-owner', sessionId: 's-owner', name: 'Owner' }, reviewer: { paneId: 'p-rev', sessionId: 's-rev', name: 'Reviewer' },
        integrator: { paneId: 'p-int', sessionId: 's-int', name: 'Integrator' },
        base: '/base', baseSha: 'b'.repeat(64), brief: '/BRIEF.md', gate: '', maxRounds: 3,
      }, t0),
      state: 'delivered', stateSince: t0,
    }
    store.put(lane)
    const inbox: string[] = []
    // The ports as lanes/host.ts gives them: the stall rule asks main's awake clock.
    const ports: LaneServicePorts = {
      store, pane: () => null, brief: async () => ({ status: 'delivered', detail: '' }), runGate: async () => ({ ok: true, summary: '', durationMs: 0 }),
      sha256: async () => null, fileExists: () => true, escalate: () => {}, inbox: (line) => { inbox.push(line) }, now: () => Date.now(),
      log: { info: () => {}, warn: () => {} }, asleep: asleepMs,
    }
    const service = new LaneService(ports)
    await vi.advanceTimersByTimeAsync(5 * MIN)
    await macSleeps(4 * H)
    await vi.advanceTimersByTimeAsync(MIN)
    expect(service.tick()).toEqual([])
    expect(inbox).toEqual([])
    await vi.advanceTimersByTimeAsync(5 * MIN)
    expect(service.tick()).toEqual([{ id: '428b/x', stalled: expect.stringMatching(/^delivered 251 min ago/) }])
  })

  it('without the hookup (no record) the same sleep does all three: the control', async () => {
    stopKeepAwake() // 428 not running: 431 has no record
    const createdAt = Date.now()
    notificationCenter.record({ id: 'n', severity: 'warn', title: 'Lena T. needs you', createdAt, pending: true })
    await routeQuestionToOwner(
      { severity: 'warn', title: 'Priya I. needs your answer', detail: 'q?', ttlMs: 0 },
      (await resolveQuestionOwner('p-priya'))!,
      { kind: 'question', paneId: 'p-priya', sessionId: 's-p-priya', sourceEvent: 'claude-hook:stop' },
    )
    h.toasts = []
    await vi.advanceTimersByTimeAsync(10 * MIN)
    await macSleeps(4 * H)
    await vi.advanceTimersByTimeAsync(21 * MIN) // the coordinator's 30-minute timer comes due on the wall clock
    expect(handedToFounder()).toHaveLength(1)
    notificationCenter.expireStale(Date.now())
    expect(notificationCenter.getState().pending).toEqual([])
  })
})
