import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SleepSpan } from '../../shared/awake-age'

/**
 * 431: a lead holds a worker's question for 30 WORKING minutes. 13 Oct: the Mac slept 3 h 45 min, and at the wake every
 * question a lead was holding went to the founder as "not answered in 30 min", though the lead had not had a minute
 * awake to answer in. The harness is question-coordinator.test.ts's.
 *
 * A sleep is played both ways a one-shot timer may behave, since which one Electron's main process does on a Mac is
 * not measured: the timers stand still (the wall clock jumps, nothing fires) and the timers count the sleep (they
 * fire at the wake).
 */
const f = {
  panes: [] as any[],
  receipts: [] as any[],
  toasts: [] as any[],
  queued: [] as Array<{ sessionId: string; text: string }>,
  published: [] as Array<{ recipientId: string; requestKey: string; content: string }>,
  states: {} as Record<string, string>,
  spoke: undefined as number | undefined,
}

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => f.panes,
  findPaneBySessionId: (id: string) => { const p = f.panes.find((x) => x.sessionId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, paneKind: 'claude', sessionId: p.sessionId, userTitle: p.title } } : undefined },
  findPaneById: (id: string) => { const p = f.panes.find((x) => x.paneId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, sessionId: p.sessionId } } : undefined },
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => f.states,
  getSpawnedAt: () => 111,
  humanKeyAt: () => f.spoke,
  queueInput: (sessionId: string, text: string) => {
    f.queued.push({ sessionId, text })
    return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) }
  },
} }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ agentRelationships: {} }) }))
vi.mock('./toast', () => ({ pushToast: (p: any) => { f.toasts.push(p) } }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: () => Promise.resolve(f.receipts) }) }))
vi.mock('./memory', () => ({
  memoryRequest: async (r: any) => { f.published.push({ recipientId: r.params.recipientId, requestKey: r.params.requestKey, content: r.params.content }); return {} },
  listContextUpdatesByAuthor: async () => f.published.map((p) => ({ ...p, status: 'available' })),
}))

import { questionsForOwner, resolveQuestionOwner, routeQuestionToOwner, settleQuestionsFor } from './question-coordinator'
import { OWNER_ANSWER_WINDOW_MS } from '../../shared/question-routing'
import { _resetAwakeClockForTests, setSleepSpanSource, sleepSpansChanged } from './awake-clock'

const MIN = 60_000, H = 60 * MIN
const pane = (paneId: string, title: string, group: string | null = null) => ({
  tabId: `t-${paneId}`, paneId, sessionId: `s-${paneId}`, kind: 'claude', displayName: title, title, tabTitle: paneId, group, domainId: 'hw', lastActivityMs: 1,
  cwd: '/x', claudeSessionId: null, codexSessionId: null, tabColorId: null,
})
const notice = { kind: 'question' as const, paneId: 'p-priya', sessionId: 's-p-priya', sourceEvent: 'claude-hook:stop' }
const payload = { severity: 'warn' as const, title: 'Priya I. needs your answer', detail: 'ship p1 with a known-red test, or the carve-out?', ttlMs: 0 }
const founderBound = () => f.toasts.filter((t) => !t.quiet)
const nudges = () => f.queued.filter((q) => /still unanswered/.test(q.text))

let spans: SleepSpan[] = []
/** The Mac sleeps for `ms`. 428's record gets the span at suspend and closes it at resume, telling its readers each time. */
async function sleep(ms: number, timers: 'stand still' | 'count the sleep', recorded = true): Promise<void> {
  const from = Date.now()
  if (recorded) { spans.push({ suspendAt: from, resumeAt: null }); sleepSpansChanged() }
  if (timers === 'stand still') vi.setSystemTime(from + ms)
  else await vi.advanceTimersByTimeAsync(ms)
  if (recorded) { spans[spans.length - 1] = { suspendAt: from, resumeAt: Date.now() }; sleepSpansChanged() }
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  f.panes = [pane('p-priya', 'Priya I.'), pane('p-lena', 'Lena T.', 'Lead')]
  f.receipts = [{ at: 10, status: 'delivered', kind: 'delegation', source: { paneId: 'p-lena', sessionId: 's-p-lena' }, target: { paneId: 'p-priya', sessionId: 's-p-priya' } }]
  f.toasts = []; f.queued = []; f.published = []; f.spoke = undefined
  f.states = { 's-p-priya': 'awaiting' }
  spans = []
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-13T09:00:00.000Z'))
  _resetAwakeClockForTests()
  setSleepSpanSource(() => spans)
})
afterEach(() => {
  f.spoke = Number.MAX_SAFE_INTEGER
  for (const q of questionsForOwner('p-lena')) settleQuestionsFor(q.asker.sessionId)
  vi.useRealTimers()
})

async function ask(): Promise<void> {
  await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice)
  f.queued = []; f.toasts = []
}

for (const timers of ['stand still', 'count the sleep'] as const) {
  describe(`431: a question held by a lead, a 4-hour sleep, timers ${timers}`, () => {
    it('asked 10 min before the sleep: at the wake it is still the lead\'s, and the founder gets it after 30 minutes awake, not before', async () => {
      await ask()
      await vi.advanceTimersByTimeAsync(10 * MIN)
      await sleep(4 * H, timers)
      await vi.advanceTimersByTimeAsync(MIN)
      expect(founderBound()).toEqual([])
      expect(questionsForOwner('p-lena')).toHaveLength(1)

      await vi.advanceTimersByTimeAsync(18 * MIN) // 29 minutes awake
      expect(founderBound()).toEqual([])
      expect(nudges().length).toBeGreaterThanOrEqual(1) // the 15-minute nudge came, on working time
      await vi.advanceTimersByTimeAsync(MIN + 1000)
      expect(founderBound()).toHaveLength(1)
      expect(founderBound()[0].detail).toMatch(/Lena T\. has not answered in 30 min/)
      expect(questionsForOwner('p-lena')).toEqual([])
    })

    it('the lead is not nudged for the sleep: no nudge in the first minutes after the wake for a question 2 minutes old', async () => {
      await ask()
      await vi.advanceTimersByTimeAsync(2 * MIN)
      await sleep(4 * H, timers)
      await vi.advanceTimersByTimeAsync(5 * MIN)
      expect(nudges()).toEqual([])
      expect(founderBound()).toEqual([])
      await vi.advanceTimersByTimeAsync(9 * MIN) // 16 minutes awake
      expect(nudges()).toHaveLength(1)
      expect(founderBound()).toEqual([])
    })

    it('a question already 29 minutes old keeps its one minute: handed over a minute after the wake', async () => {
      await ask()
      await vi.advanceTimersByTimeAsync(29 * MIN)
      await sleep(4 * H, timers)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(founderBound()).toEqual([])
      await vi.advanceTimersByTimeAsync(31_000)
      expect(founderBound()).toHaveLength(1)
    })

    it('the question keeps its real age: its record still says when it was asked', async () => {
      const askedAt = Date.now()
      await ask()
      await vi.advanceTimersByTimeAsync(10 * MIN)
      await sleep(4 * H, timers)
      expect(questionsForOwner('p-lena')[0].askedAt).toBe(askedAt)
    })
  })
}

describe('431: without the record', () => {
  it('a sleep nobody reported is the behaviour before 431: the question is the founder\'s once the clock looks', async () => {
    await ask()
    await vi.advanceTimersByTimeAsync(10 * MIN)
    await sleep(4 * H, 'count the sleep', false)
    expect(founderBound()).toHaveLength(1)
  })

  it('no sleep at all: nudged at 15 min, handed over at 30, exactly as before', async () => {
    await ask()
    await vi.advanceTimersByTimeAsync(15 * MIN)
    expect(nudges()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(OWNER_ANSWER_WINDOW_MS - 15 * MIN - 1000)
    expect(founderBound()).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(founderBound()).toHaveLength(1)
  })
})
