import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DraftInbox, INBOX } from './draft-inbox'

// 384 r5 (final review of r4, P2): the live wiring over the REAL DraftInbox. The lead's line is `hookOnly`, so its
// delivery settles later; a delivery that is rejected (the lead's inbox is full, the lead closed first) must reach the
// founder at once instead of sitting out the lead's window.
const f = vi.hoisted(() => ({ inbox: null as any, human: [] as Array<string | undefined>, leadAlive: true, pending: ['call:one'] as string[], sent: [] as string[], state: 'blocked', moveDuringLookup: false }))
vi.mock('./database', () => ({ getDb: () => { throw new Error('unused') }, domains: { name: 'name', id: 'id' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {} }) }))
vi.mock('./settings', () => ({ getApprovalPrefsSync: () => ({ enabled: true, leadWindowMin: 3 }), getApprovalProxyPrefsSync: () => ({ digestMs: 60_000 }), getNotificationPrefsSync: () => ({}) }))
vi.mock('./question-coordinator', () => ({ resolveQuestionOwner: async () => {
  if (f.moveDuringLookup) f.state = 'working'
  return { paneId: 'lead-pane', sessionId: 'lead', name: 'Maya A.' }
} }))
vi.mock('./permission-approvals-host', () => ({ APPROVAL_INBOX_SOURCE: 'Workspace approvals' }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [{ sessionId: 'worker', paneId: 'worker-pane', displayName: 'Elina V.', title: 'Testing', tabTitle: 'Testing', domainId: null }], findPaneBySessionId: () => ({ tabId: 'tab' }) } }))
vi.mock('./toast', () => ({ pushToast() {}, resolveApprovalNotice() {} }))
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({ worker: f.state, lead: 'working' }), getCodexPendingRequests: () => f.pending,
  queueInput: (id: string, text: string, meta: unknown) => { f.sent.push(text); return f.inbox.submit(id, text, meta) } } }))
beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); f.human = []; f.leadAlive = true; f.pending = ['call:one']; f.sent = []; f.state = 'blocked'; f.moveDuringLookup = false
  f.inbox = new DraftInbox({ exists: () => f.leadAlive, quickHold: () => ({ hold: false }), hookRoute: () => null,
    deliver: async () => ({ typed: true, submitted: true, method: 'bracketed-paste' }) } as never)
})
afterEach(() => { f.inbox.dispose(); vi.clearAllTimers(); vi.useRealTimers() })
async function route() {
  const { codexLeadReview } = await import('./codex-lead-review-host')
  const review = codexLeadReview()
  const withLead = await review.route('worker', 'call:one', 'python3 verify.py', (note) => { f.human.push(note) })
  if (!withLead) f.human.push(undefined)
  return review
}

it('batches two unresolved Codex requests into one lead wake', async () => {
  const review = await route()
  f.pending.push('call:two')
  await review.route('worker', 'call:two', 'node verify.js', () => {})
  expect(f.sent).toEqual([])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(f.sent).toHaveLength(1)
  expect(f.sent[0]).toContain('python3 verify.py')
  expect(f.sent[0]).toContain('node verify.js')
})

it('synthetic approval hour replay reduces 30 original host wakes to one digest', async () => {
  const { codexLeadReview } = await import('./codex-lead-review-host')
  const review = codexLeadReview()
  for (let i = 0; i < 30; i++) {
    f.state = 'blocked'; f.moveDuringLookup = i < 20
    const key = `call:replay-${i}`
    f.pending.push(key)
    await review.route('worker', key, i % 2 ? 'npm test' : 'npx vitest run one.test.ts', () => { f.human.push('unexpected') })
  }
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(f.sent.length).toBe(1)
  expect(f.human).toEqual([])
  expect(f.pending.filter(p => p.startsWith('call:replay-'))).toHaveLength(30)
})

it('does not wake a lead when the worker starts working during the digest window', async () => {
  await route()
  f.state = 'working'
  await vi.advanceTimersByTimeAsync(60_000)
  expect(f.sent).toEqual([])
  expect(f.pending).toEqual(['call:one'])
  expect(f.human).toEqual([])
})

it('the lead\'s inbox is full: review remains lead-owned without interruption', async () => {
  for (let i = 0; i < INBOX.maxPerPane; i++) void f.inbox.submit('lead', 'occupied', { hookOnly: true }).delivery.catch(() => {})
  const review = await route()
  await vi.advanceTimersByTimeAsync(1)
  expect(f.human).toHaveLength(0)
  expect(review.list()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(f.human).toHaveLength(0)
})
it('the lead closes before its hooks took the line: review remains lead-owned', async () => {
  const review = await route()
  expect(f.human).toHaveLength(0)
  expect(review.list()).toHaveLength(1)
  f.leadAlive = false
  await f.inbox.dropPane('lead', 'lead closed')
  await vi.advanceTimersByTimeAsync(1)
  expect(f.human).toHaveLength(0)
  expect(review.list()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(f.human).toHaveLength(0)
})
it('the request was settled by exact evidence before the lead closed: nobody gets a card', async () => {
  const review = await route()
  f.pending = []
  f.leadAlive = false
  await f.inbox.dropPane('lead', 'lead closed')
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(f.human).toHaveLength(0)
  expect(review.list()).toEqual([])
})
it('a line that stays parked for the lead is not a failure: the window never escalates', async () => {
  const review = await route()
  await vi.advanceTimersByTimeAsync(179_000)
  expect(f.human).toHaveLength(0)
  expect(review.list()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1_001)
  expect(f.human).toHaveLength(0)
})
