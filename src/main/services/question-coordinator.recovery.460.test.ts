import { it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * The live half: a worker's question becomes its OWNER's obligation, and the
 * founder is left out of it until the owner says otherwise.
 *
 * The three the brief asks for — the question reaches the owner and not the
 * founder, the owner can hand it to the human, an unanswered one does not hang
 * — plus the regression guard (a pane with no owner is untouched) and the two
 * ledger shapes that produced the incidents.
 *
 * The timeout behaviour: the 21 Sep ruling (never to the founder on a clock)
 * was REVERSED by 192 (24 Sep). The owner is nudged at 15 min, and at
 * `OWNER_ANSWER_WINDOW_MS` (30 min) an unanswered question is the founder's,
 * marked as unanswered by its owner. See `question-routing.ts`.
 */

const f = {
  panes: [] as any[],
  receipts: [] as any[],
  toasts: [] as any[],
  queued: [] as Array<{ sessionId: string; text: string; source?: string }>,
  /** 387 r2: the sending pane each queued message named (beside its label), in queue order. */
  froms: [] as Array<{ sessionId?: string | null; kind?: string; what?: string; relation?: string } | undefined>,
  published: [] as Array<{ recipientId: string; requestKey: string; content: string }>,
  states: {} as Record<string, string>,
  spawnedAt: {} as Record<string, number>,
  parked: false,
  publishFails: false,
  relations: {} as Record<string, string>,
  prefsThrow: false,
  hangLedger: false,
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
  getSpawnedAt: (id: string) => f.spawnedAt[id],
  // 397: when the human last spoke in a pane (undefined = never). A question closes at its asker's boundary only on this.
  humanKeyAt: () => f.spoke,
  queueInput: (sessionId: string, text: string, meta?: { source?: string; from?: (typeof f.froms)[number] }) => {
    f.queued.push({ sessionId, text, source: meta?.source })
    f.froms.push(meta?.from)
    return { decided: Promise.resolve({ parked: f.parked, reason: f.parked ? 'draft' : undefined }), delivery: Promise.resolve({ typed: !f.parked }) }
  },
} }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => { if (f.prefsThrow) throw new Error('prefs unreadable'); return { agentRelationships: f.relations } } }))
vi.mock('./toast', () => ({ pushToast: (p: any) => { f.toasts.push(p) } }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: () => f.hangLedger ? new Promise<any[]>(() => {}) : Promise.resolve(f.receipts) }) }))
vi.mock('./memory', () => ({
  memoryRequest: async (r: any) => {
    if (f.publishFails) throw new Error('inbox unavailable')
    f.published.push({ recipientId: r.params.recipientId, requestKey: r.params.requestKey, content: r.params.content })
    return {}
  },
  listContextUpdatesByAuthor: async () => f.published.map((p) => ({ ...p, status: 'available' })),
}))

import { questionsForOwner, settleQuestionsFor } from './question-coordinator'
import { OWNER_ANSWER_WINDOW_MS } from '../../shared/question-routing'

const pane = (paneId: string, over: Partial<{ title: string; group: string | null; domainId: string; lastActivityMs: number; spawnedByPaneId: string; fleetId: string; fleetRole: 'chief' | 'worker' }> = {}) => ({
  tabId: `t-${paneId}`, paneId, sessionId: `s-${paneId}`, kind: 'claude', displayName: over.title ?? paneId, title: over.title ?? paneId,
  tabTitle: paneId, group: over.group ?? null, domainId: over.domainId ?? 'hw', lastActivityMs: over.lastActivityMs ?? 1,
  cwd: '/x', claudeSessionId: null, codexSessionId: null, tabColorId: null,
  spawnedByPaneId: over.spawnedByPaneId, fleetId: over.fleetId, fleetRole: over.fleetRole,
})
const delegated = (fromPaneId: string, toPaneId: string) => ({ at: 10, status: 'delivered', kind: 'delegation', source: { paneId: fromPaneId, sessionId: `s-${fromPaneId}` }, target: { paneId: toPaneId, sessionId: `s-${toPaneId}` } })
const notice = { kind: 'question' as const, paneId: 'p-priya', sessionId: 's-p-priya', sourceEvent: 'claude-hook:stop' }
const payload = { severity: 'warn' as const, title: 'Priya I. needs your answer', detail: 'ship p1 with a known-red test, or the carve-out?', ttlMs: 0 }

/** Every toast this lane leaves for the founder must be a quiet board row, never a native interrupt. */
const founderBound = () => f.toasts.filter((t) => !t.quiet)

beforeEach(() => {
  f.panes = [pane('p-priya', { title: 'Priya I.' }), pane('p-lena', { title: 'Lena T.', group: 'Lead' }), pane('p-orch', { title: 'Orchestrator', group: 'Lead', lastActivityMs: 999 })]
  f.receipts = [delegated('p-lena', 'p-priya')]
  f.toasts = []; f.queued = []; f.published = []; f.parked = false; f.publishFails = false; f.relations = {}; f.hangLedger = false; f.prefsThrow = false; f.spoke = undefined
  f.states = { 's-p-priya': 'awaiting' }
  f.spawnedAt = { 's-p-priya': 111 }
  vi.useFakeTimers()
})
afterEach(async () => {
  // Close anything still open so a test's timer cannot leak into the next one.
  f.spoke = Number.MAX_SAFE_INTEGER // 397: the human speaking there is what closes a question at its asker's boundary
  for (const q of questionsForOwner('p-lena').concat(questionsForOwner('p-orch'))) settleQuestionsFor(q.asker.sessionId)
  vi.useRealTimers()
})


it.each(['owner-handoff', 'exact-retirement'])('460 R3: refusal ownership survives coordinator recovery until %s', async (ending) => {
  const initial = await import('./question-coordinator')
  const { noteRefused, refusalAtStop } = await import('./permission-refusals')
  const { refusalWait } = await import('../../shared/permission-refusal')
  noteRefused('s-p-priya', { key: 'review-restart-refusal', tool: 'Write' })
  await initial.routeQuestionToOwner(payload, (await initial.resolveQuestionOwner('p-priya'))!, { ...notice, turnWait: refusalWait(refusalAtStop('s-p-priya')!) })
  vi.clearAllTimers()
  vi.resetModules()
  const recovered = await import('./question-coordinator')
  await recovered.recoverQuestions()
  expect(recovered.questionsForOwner('p-lena')).toHaveLength(1)
  f.toasts = []
  try {
    await vi.advanceTimersByTimeAsync(3 * OWNER_ANSWER_WINDOW_MS + 1)
    expect(recovered.questionsForOwner('p-lena')).toHaveLength(1)
    expect(founderBound()).toEqual([])
    const waits = await import('./pane-waits')
    expect(waits.paneWaitOf('s-p-priya')).toMatchObject({ who: 'owner', onPaneId: 'p-lena' })
    if (ending === 'owner-handoff') {
      const q = recovered.questionsForOwner('p-lena')[0]
      expect(await recovered.handToHuman(q.id, 'Only you can authorize this action', 'owner')).toMatchObject({ ok: true })
      expect(recovered.questionsForOwner('p-lena')).toHaveLength(0)
      expect(founderBound()).toHaveLength(1)
    } else {
      const runtime = await import('./permission-refusals')
      // Runtime sees the exact incident again, then records its retirement before the next nudge.
      runtime.noteRefused('s-p-priya', { key: 'review-restart-refusal', tool: 'Write' })
      runtime.refusalAtStop('s-p-priya')
      runtime.noteToolRan('s-p-priya', 'review-restart-refusal')
      await vi.advanceTimersByTimeAsync(15 * 60_000)
      expect(recovered.questionsForOwner('p-lena')).toHaveLength(0)
      expect(founderBound()).toEqual([])
    }
  } finally {
    f.spoke = Number.MAX_SAFE_INTEGER
    recovered.settleQuestionsFor('s-p-priya')
    vi.clearAllTimers()
  }
})
