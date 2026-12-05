import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * End to end through the REAL emission path (`pushAttributedAgentToast`), which
 * is where the founder's "these end up needing me" was decided.
 *
 * On 179 this same call produces a founder-bound toast for a delegated worker's
 * question: `attention-host` makes it quiet and types a line at the lead, but
 * nobody holds the question, nothing is answerable, and the card is still shaped
 * as something the human answers. Every assertion below about
 * `questionCoordinator`, the owner's pull record and `questionsForOwner` fails
 * against unpatched source.
 */

const f = {
  panes: [] as any[],
  receipts: [] as any[],
  toasts: [] as any[],
  queued: [] as Array<{ sessionId: string; text: string }>,
  published: [] as Array<{ recipientId: string; requestKey: string; content: string }>,
}

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./permission-coordinator', () => ({ coordinatorEligible: () => false, routePermissionToCoordinator: async () => false }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ agentRelationships: {} }), getAttentionMutesSync: () => [], setAttentionMutes: async () => {} }))
vi.mock('./toast-actions', () => ({ registerToastActionPrefix: () => () => {} }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => f.panes,
  findPaneBySessionId: (id: string) => { const p = f.panes.find((x) => x.sessionId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, paneKind: 'claude', sessionId: p.sessionId, userTitle: p.title } } : undefined },
  findPaneById: (id: string) => { const p = f.panes.find((x) => x.paneId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, sessionId: p.sessionId } } : undefined },
  getTabDisplayName: (id: string) => id,
} }))
const spoke = vi.hoisted(() => ({ at: undefined as number | undefined }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  listSessions: () => f.panes.map((p) => ({ id: p.sessionId, lastHumanInputAt: 0 })),
  getAgentStates: () => Object.fromEntries(f.panes.map((p) => [p.sessionId, 'awaiting'])),
  getSpawnedAt: () => 1,
  // 397: a question closes at its asker's boundary only when the human spoke there; the clean-up below says he did.
  humanKeyAt: () => spoke.at,
  queueInput: (sessionId: string, text: string) => { f.queued.push({ sessionId, text }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) } },
} }))
vi.mock('./toast', () => ({ pushToast: (p: any) => { f.toasts.push(p) } }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => f.receipts }) }))
vi.mock('./memory', () => ({
  memoryRequest: async (r: any) => { f.published.push({ recipientId: r.params.recipientId, requestKey: r.params.requestKey, content: r.params.content }); return {} },
  listContextUpdatesByAuthor: async () => [],
}))

import { pushAttributedAgentToast } from './agent-toast-routing'
import { answerQuestion, questionsForOwner, settleQuestionsFor } from './question-coordinator'

const pane = (paneId: string, over: Partial<{ title: string; group: string | null; domainId: string; lastActivityMs: number }> = {}) => ({
  tabId: `t-${paneId}`, paneId, sessionId: `s-${paneId}`, kind: 'claude', displayName: over.title ?? paneId, title: over.title ?? paneId,
  tabTitle: paneId, group: over.group ?? null, domainId: over.domainId ?? 'hw', lastActivityMs: over.lastActivityMs ?? 1,
  cwd: '/x', claudeSessionId: null, codexSessionId: null, tabColorId: null,
})

beforeEach(() => {
  f.panes = [pane('p-priya', { title: 'Priya I.' }), pane('p-lena', { title: 'Lena T.', group: 'Lead' })]
  f.receipts = [{ at: 10, status: 'delivered', kind: 'delegation', source: { paneId: 'p-lena', sessionId: 's-p-lena' }, target: { paneId: 'p-priya', sessionId: 's-p-priya' } }]
  f.toasts = []; f.queued = []; f.published = []
  vi.useFakeTimers()
})
afterEach(() => { spoke.at = Number.MAX_SAFE_INTEGER; settleQuestionsFor('s-p-priya'); spoke.at = undefined; vi.useRealTimers() })

describe('pushAttributedAgentToast: a question from a briefed worker', () => {
  it('leaves the founder a quiet row that names the owner, and leaves the owner an answerable item', async () => {
    await pushAttributedAgentToast(
      { severity: 'warn', title: 'Priya I. needs your answer', detail: 'ship p1 with a known-red test, or the carve-out?', ttlMs: 0 },
      's-p-priya', 'question',
    )
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].quiet).toBe(true)
    expect(f.toasts[0].agentNotice.questionCoordinator).toMatchObject({ paneId: 'p-lena', name: 'Lena T.', stage: 'waiting' })
    expect(f.toasts[0].detail).toMatch(/waiting on Lena T\./)
    expect(f.published.map((p) => p.recipientId)).toEqual(['pane:p-lena'])
    expect(f.queued.map((q) => q.sessionId)).toEqual(['s-p-lena'])
    expect(questionsForOwner('p-lena')).toHaveLength(1)
  })

  it('a pane with no owner keeps 179\'s behaviour exactly: no record, no item, the existing path emits', async () => {
    f.panes = [pane('p-solo', { title: 'Solo' })]
    f.receipts = []
    await pushAttributedAgentToast({ severity: 'warn', title: 'Solo needs your answer', detail: 'A or B?', ttlMs: 0 }, 's-p-solo', 'question')
    expect(f.published).toEqual([])
    expect(f.queued).toEqual([])
    expect(questionsForOwner('p-solo')).toEqual([])
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].agentNotice?.questionCoordinator).toBeUndefined()
  })

  // The 21 Sep ruling (escalations stay human-bound) was REVERSED by 279 for a worker's escalation: its owner holds it first.
  // Full coverage, including what still goes straight to the founder: question-escalation.279.test.ts.
  it("a briefed worker's explicit escalation goes to its owner first (279)", async () => {
    await pushAttributedAgentToast(
      { severity: 'warn', title: 'Priya I. escalated', detail: 'sign this off?', ttlMs: 0, agentNotice: { kind: 'question', humanRequest: { basis: 'explicit-escalation', reason: 'only you' } } as any },
      's-p-priya', 'question',
    )
    expect(f.published.map((p) => p.recipientId)).toEqual(['pane:p-lena'])
    expect(questionsForOwner('p-lena')).toHaveLength(1)
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].quiet).toBe(true)
    expect(f.toasts[0].agentNotice.questionCoordinator).toMatchObject({ paneId: 'p-lena', stage: 'waiting' })
    // The asker's boundary (afterEach) does not close an escalation; its owner does.
    await answerQuestion(questionsForOwner('p-lena')[0].id, 'signed off', 'Lena T.')
  })
})

/**
 * 192 · a stalled agent is detected from outside and is never a silent wait:
 * it reaches its owner first, the founder directly only when the ask is his by
 * subject (money, customers, taste), and the pane always records whom it waits on.
 */
describe('192: where a parked turn goes, and what its pane says', () => {
  const goAhead = (ask: string) => ({ kind: 'question' as const, sourceEvent: 'claude-hook:stop', turnWait: { kind: 'go-ahead' as const, summary: ask, rule: 'directive', ask } })

  it('a go-ahead from a briefed worker goes to its OWNER, and the pane records that', async () => {
    const { paneWaitOf } = await import('./pane-waits')
    await pushAttributedAgentToast({ severity: 'warn', title: 'Claude is waiting for a go-ahead', detail: 'Reply "go" and I\'ll start.', ttlMs: 0, agentNotice: goAhead('Reply "go" and I\'ll start.') }, 's-p-priya', 'question')
    expect(f.toasts[0].quiet).toBe(true)
    expect(questionsForOwner('p-lena')).toHaveLength(1)
    expect(paneWaitOf('s-p-priya')).toMatchObject({ kind: 'go-ahead', on: 'Lena T.', who: 'owner' })
  })

  it('an ask that spends money skips the lead: one loud founder card that says why, no owner item', async () => {
    const { paneWaitOf } = await import('./pane-waits')
    await pushAttributedAgentToast({ severity: 'warn', title: 'Claude is waiting for a go-ahead', detail: 'Your go on the $5?', ttlMs: 0, agentNotice: goAhead('The run is cheap; my call is to run it now. Your go on the $5?') }, 's-p-priya', 'question')
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].quiet).toBeFalsy()
    expect(f.toasts[0].attention).toMatchObject({ to: 'founder', rule: 'founder-topic:money' })
    // 341 (4): it says why on attention.why; the detail stays the ask.
    expect(f.toasts[0].attention.why).toMatch(/it spends money/)
    expect(f.toasts[0].detail).toBe('Your go on the $5?')
    expect(f.published).toEqual([]); expect(f.queued).toEqual([]); expect(questionsForOwner('p-lena')).toEqual([])
    expect(paneWaitOf('s-p-priya')).toMatchObject({ on: 'you', who: 'founder' })
  })

  it('a pane with no owner still records a wait: nothing is ever silent', async () => {
    const { paneWaitOf } = await import('./pane-waits')
    f.panes = [pane('p-solo', { title: 'Solo' })]; f.receipts = []
    await pushAttributedAgentToast({ severity: 'warn', title: 'Claude is waiting for a go-ahead', detail: 'Say go.', ttlMs: 0, agentNotice: goAhead('Say go.') }, 's-p-solo', 'question')
    expect(paneWaitOf('s-p-solo')).toMatchObject({ kind: 'go-ahead', on: 'you' })
  })
})
