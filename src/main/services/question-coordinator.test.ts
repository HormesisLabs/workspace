import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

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
vi.mock('./heavy-question-host', () => ({ answerHeavyQuestion: async (_text: string, sessionId: string) => {
  f.queued.push({ sessionId, text: '[HEAVY service] queued ticket', source: 'Workspace HEAVY' })
  return true
} }))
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

import { answerQuestion, handToHuman, LEDGER_LOOKUP_TIMEOUT_MS, questionEligible, questionsForOwner, resolveQuestionOwner, routeQuestionToOwner, settleQuestionsFor } from './question-coordinator'
import { OWNER_ANSWER_WINDOW_MS, QUESTION_NUDGE_STEPS_MS } from '../../shared/question-routing'
import { paneWaitOf } from './pane-waits'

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

describe('a worker question reaches its owner, not the founder', () => {
  it('a complete HEAVY admission question goes to the service with no lead wake or inbox record', async () => {
    const owner = (await resolveQuestionOwner('p-priya'))!
    expect(await routeQuestionToOwner({ ...payload, detail: 'May I take the HEAVY slot for vitest?' }, owner, notice)).toBe(true)
    expect(f.queued).toEqual([{ sessionId: 's-p-priya', text: '[HEAVY service] queued ticket', source: 'Workspace HEAVY' }])
    expect(f.published).toEqual([])
    expect(questionsForOwner('p-lena')).toEqual([])
  })
  it('the owner gets a pull record and a relayed line; the founder gets a quiet board row that says who it waits on', async () => {
    const owner = (await resolveQuestionOwner('p-priya'))!
    expect(owner).toMatchObject({ paneId: 'p-lena', name: 'Lena T.', via: 'ledger-delegation' })
    expect(await routeQuestionToOwner(payload, owner, notice)).toBe(true)

    expect(f.published).toHaveLength(1)
    expect(f.published[0].recipientId).toBe('pane:p-lena')
    expect(f.published[0].requestKey).toMatch(/^question:[0-9a-f-]{36}$/)
    expect(JSON.parse(f.published[0].content)).toMatchObject({ status: 'waiting-on-you', from: 'Priya I.', askerPaneId: 'p-priya', question: payload.detail })

    expect(f.queued).toEqual([{ sessionId: 's-p-lena', text: expect.stringMatching(/^\[question\] Priya I\. asks: ship p1/), source: 'question' }])
    expect(f.queued[0].sessionId).not.toBe('s-p-orch') // not the busiest lead — the one that briefed it

    // THE founder half: one row, quiet, no native fallback, and it asks him for nothing.
    expect(founderBound()).toEqual([])
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0]).toMatchObject({ quiet: true, nativeFallback: false, ttlMs: 20_000 })
    expect(f.toasts[0].detail).toMatch(/waiting on Lena T\. · asked just now$/)
    expect(f.toasts[0].agentNotice.questionCoordinator).toMatchObject({ paneId: 'p-lena', name: 'Lena T.', stage: 'waiting' })

    // and the owner can see it as an item
    expect(questionsForOwner('p-lena')).toHaveLength(1)
    expect(questionsForOwner('p-orch')).toEqual([])
  })

  it('a parked relay still leaves the question open and recorded: the pull record is the durable half', async () => {
    f.parked = true
    expect(await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice)).toBe(true)
    expect(f.published).toHaveLength(1)
    expect(questionsForOwner('p-lena')).toHaveLength(1)
    expect(founderBound()).toEqual([])
  })

  it('the owner answers: it is typed into the ASKING pane, the question closes, and the founder never hears about it', async () => {
    await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice)
    const id = questionsForOwner('p-lena')[0].id
    f.queued = []
    expect(await answerQuestion(id, 'carve-out; do not ship red', 'Lena T.')).toMatchObject({ ok: true, parked: false })
    expect(f.queued).toEqual([{ sessionId: 's-p-priya', text: '[answer from Lena T.] carve-out; do not ship red', source: 'question' }])
    // 387 r2: the answer names its sender by the recorded owner's session, outside the text; the name given as `by` is
    // not what identifies it (a different name changes nothing below).
    expect(f.froms.at(-1)).toEqual({ sessionId: 's-p-lena', kind: 'reply', what: 'an answer to your question', relation: 'the agent Workspace routed your question to' })
    expect(questionsForOwner('p-lena')).toEqual([])
    expect(founderBound()).toEqual([])
    expect(await answerQuestion(id, 'again', 'Lena T.')).toMatchObject({ ok: false })
  })
})

describe('the owner can hand it to the human', () => {
  it('the founder gets a loud card carrying the owner\'s reason, and the question closes', async () => {
    await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice)
    const id = questionsForOwner('p-lena')[0].id
    f.toasts = []
    expect(await handToHuman(id, 'this is a spend call, not mine', 'Lena T.')).toEqual({ ok: true })
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0]).toMatchObject({ quiet: false, ttlMs: 0 })
    expect(f.toasts[0].detail).toMatch(/Lena T\. handed this to you: this is a spend call, not mine$/)
    expect(f.toasts[0].agentNotice.questionCoordinator).toMatchObject({ stage: 'handed-to-human', name: 'Lena T.' })
    expect(questionsForOwner('p-lena')).toEqual([])
    // the owner's inbox records the outcome too, so a returning owner is not still holding it
    expect(f.published.map((p) => p.requestKey).some((k) => k.endsWith(':handed-to-human'))).toBe(true)
  })
})

describe('an unanswered question does not hang: the owner is nudged, then after its window it is the founder\'s (192)', () => {
  it('nudges the OWNER at the stated interval with nothing for the founder, then hands it to him at the end of the window, saying whose it was', async () => {
    await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice)
    f.queued = []; f.toasts = []

    await vi.advanceTimersByTimeAsync(QUESTION_NUDGE_STEPS_MS[0] - 1000)
    expect(f.queued).toEqual([]) // not before the interval
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.queued).toEqual([{ sessionId: 's-p-lena', text: expect.stringMatching(/^\[question\] \(still unanswered\) Priya I\. asks/), source: 'question' }])
    expect(f.toasts).toEqual([]) // inside the window the founder is not told, at all
    expect(f.published.some((p) => p.requestKey.endsWith(':nudge:1'))).toBe(true)
    expect(questionsForOwner('p-lena')).toHaveLength(1) // still open, still the owner's

    f.queued = []
    await vi.advanceTimersByTimeAsync(OWNER_ANSWER_WINDOW_MS - QUESTION_NUDGE_STEPS_MS[0] - 1000)
    expect(founderBound()).toEqual([]) // one second before the window ends: still the owner's
    await vi.advanceTimersByTimeAsync(1000)
    expect(founderBound()).toHaveLength(1)
    expect(founderBound()[0].detail).toMatch(/Lena T\. handed this to you: Lena T\. has not answered in 30 min/)
    expect(founderBound()[0].agentNotice.questionCoordinator).toMatchObject({ stage: 'handed-to-human', name: 'Lena T.' })
    expect(questionsForOwner('p-lena')).toEqual([]) // closed: the founder holds it now, and nobody is nudged again
    await vi.advanceTimersByTimeAsync(QUESTION_NUDGE_STEPS_MS[2])
    expect(f.queued).toEqual([])
    expect(founderBound()).toHaveLength(1) // exactly one card, never a repeat
  })

  it('an owner that answers inside the window means the founder never hears of it', async () => {
    await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice)
    const [q] = questionsForOwner('p-lena')
    await vi.advanceTimersByTimeAsync(QUESTION_NUDGE_STEPS_MS[0] + 1000)
    expect((await answerQuestion(q.id, 'the carve-out', 'Lena T.')).ok).toBe(true)
    await vi.advanceTimersByTimeAsync(OWNER_ANSWER_WINDOW_MS)
    expect(founderBound()).toEqual([])
  })

  it('the asking pane\'s badge names the owner while it holds it, and the founder after the window — with the ask\'s age, not the hand-over\'s', async () => {
    const askedAt = Date.now()
    await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, { ...notice, turnWait: { kind: 'go-ahead', summary: 'Reply go', rule: 'directive' } })
    expect(paneWaitOf('s-p-priya')).toMatchObject({ kind: 'go-ahead', on: 'Lena T.', who: 'owner', since: askedAt })
    await vi.advanceTimersByTimeAsync(OWNER_ANSWER_WINDOW_MS)
    expect(paneWaitOf('s-p-priya')).toMatchObject({ kind: 'go-ahead', on: 'you', who: 'founder', since: askedAt, why: 'Lena T. has not answered in 30 min' })
  })

  it('196: the badge carries the owner\'s pane (its provider mark resolves from it), and drops it when the founder takes over', async () => {
    await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice)
    expect(paneWaitOf('s-p-priya')).toMatchObject({ on: 'Lena T.', onPaneId: 'p-lena', who: 'owner' })
    await vi.advanceTimersByTimeAsync(OWNER_ANSWER_WINDOW_MS)
    expect(paneWaitOf('s-p-priya')).toMatchObject({ on: 'you', who: 'founder' })
    expect(paneWaitOf('s-p-priya')!.onPaneId).toBeUndefined()
  })

  it('a second ask from the same pane supersedes the first: one open question, one nudge, one card', async () => {
    const owner = (await resolveQuestionOwner('p-priya'))!
    await routeQuestionToOwner(payload, owner, notice)
    await routeQuestionToOwner({ ...payload, detail: 'actually: which branch?' }, owner, notice)
    expect(questionsForOwner('p-lena').map((q) => q.question)).toEqual(['actually: which branch?'])
    expect(f.published.some((p) => p.requestKey.endsWith(':superseded'))).toBe(true)
    f.queued = []
    await vi.advanceTimersByTimeAsync(QUESTION_NUDGE_STEPS_MS[0] + 1000)
    expect(f.queued).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(OWNER_ANSWER_WINDOW_MS)
    expect(founderBound()).toHaveLength(1)
  })

  it('the human speaking in the asking pane closes it silently — no nudge, no card (397: a boundary alone no longer does)', async () => {
    await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice)
    f.queued = []; f.toasts = []
    f.spoke = Date.now() + 1
    settleQuestionsFor('s-p-priya')
    await vi.advanceTimersByTimeAsync(QUESTION_NUDGE_STEPS_MS[0] + 1000)
    expect(f.queued).toEqual([]); expect(f.toasts).toEqual([])
    expect(questionsForOwner('p-lena')).toEqual([])
  })

  it('an owner that is GONE is the one case that reaches the founder — and only because the pane then has no owner at all', async () => {
    await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice)
    f.toasts = []; f.queued = []
    // the agent's pane closes, and nothing else can own this pane (no spawn parent, no fleet, no other lead in the project)
    f.panes = [pane('p-priya', { title: 'Priya I.' })]
    f.receipts = []
    await vi.advanceTimersByTimeAsync(QUESTION_NUDGE_STEPS_MS[0] + 1000)
    expect(founderBound()).toHaveLength(1)
    expect(founderBound()[0].detail).toMatch(/Lena T\. handed this to you: Lena T\. is no longer open and this pane has no other owner/)
    expect(questionsForOwner('p-lena')).toEqual([])
  })

  it('an owner that is gone but replaceable is re-resolved rather than handed over', async () => {
    await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice)
    f.toasts = []; f.queued = []
    f.panes = [pane('p-priya', { title: 'Priya I.' }), pane('p-orch', { title: 'Orchestrator', group: 'Lead' })]
    f.receipts = []
    await vi.advanceTimersByTimeAsync(QUESTION_NUDGE_STEPS_MS[0] + 1000)
    expect(founderBound()).toEqual([])
    expect(f.queued.map((q) => q.sessionId)).toEqual(['s-p-orch'])
    expect(questionsForOwner('p-orch')).toHaveLength(1)
  })

  it('197: a re-resolved owner re-points the asking pane\'s badge — name and pane — keeping the ask\'s age', async () => {
    const askedAt = Date.now()
    await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice)
    expect(paneWaitOf('s-p-priya')).toMatchObject({ on: 'Lena T.', onPaneId: 'p-lena' })
    f.panes = [pane('p-priya', { title: 'Priya I.' }), pane('p-orch', { title: 'Orchestrator', group: 'Lead' })]
    f.receipts = []
    await vi.advanceTimersByTimeAsync(QUESTION_NUDGE_STEPS_MS[0] + 1000)
    expect(questionsForOwner('p-orch')).toHaveLength(1)
    // The badge (and its provider mark) must name who holds the question now, not the pane that closed.
    expect(paneWaitOf('s-p-priya')).toMatchObject({ on: 'Orchestrator', onPaneId: 'p-orch', who: 'owner', since: askedAt })
  })
})

describe('a pane with no owner is untouched — the regression guard', () => {
  it('resolveQuestionOwner returns null, so the caller\'s existing founder path runs and this lane emits nothing', async () => {
    f.panes = [pane('p-solo', { title: 'Solo', domainId: 'birdbite' }), pane('p-lena', { title: 'Lena T.', group: 'Lead', domainId: 'hw' })]
    f.receipts = []
    expect(await resolveQuestionOwner('p-solo')).toBeNull()
    expect(f.toasts).toEqual([]); expect(f.published).toEqual([]); expect(f.queued).toEqual([])
  })

  it('a lead\'s own question has no owner here, even with a delegation on record: those stay the founder\'s', async () => {
    f.receipts = [delegated('p-orch', 'p-lena')]
    expect(await resolveQuestionOwner('p-lena')).toBeNull()
  })

  it("a DIRECT-USER pane is the human's by their own declaration: this lane never takes its questions", async () => {
    f.relations = { 'pane:p-priya': 'user' }
    expect(questionEligible({ kind: 'question', paneId: 'p-priya', sessionId: 's-p-priya' })).toBe(false)
    f.relations = {}
    expect(questionEligible({ kind: 'question', paneId: 'p-priya', sessionId: 's-p-priya' })).toBe(true)
    expect(questionEligible({ kind: 'question', paneId: 'p-priya', sessionId: 's-p-priya', humanRequest: { basis: 'explicit-escalation', reason: 'x' } })).toBe(false)
    expect(questionEligible({ kind: 'permission', paneId: 'p-priya', sessionId: 's-p-priya' })).toBe(false)
  })

  it("prefs that will not read leave the question with the human: it cannot be shown to be one he claimed", () => {
    f.prefsThrow = true
    // The direct-user rule is the human's own declaration, and the card states it
    // absolutely. Unable to check it, the lane declines the question and 179's
    // behaviour stands, rather than quietly routing a pane he talks to himself.
    expect(questionEligible({ kind: 'question', paneId: 'p-priya', sessionId: 's-p-priya' })).toBe(false)
  })

  it('a ledger read that never returns does not hold the question: ownership falls to the chain at the bound', async () => {
    f.hangLedger = true
    const owner = resolveQuestionOwner('p-priya')
    await vi.advanceTimersByTimeAsync(LEDGER_LOOKUP_TIMEOUT_MS)
    expect(await owner).toMatchObject({ paneId: 'p-orch', via: 'project-lead' }) // the chain, not a hang
  })

  it('an inbox that will not accept the record hands the question back rather than swallowing it', async () => {
    f.publishFails = true
    expect(await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice)).toBe(false)
    expect(f.toasts).toEqual([]) // nothing emitted here: the caller's own founder-bound path runs
    expect(questionsForOwner('p-lena')).toEqual([])
  })
})

/**
 * 397 (PM ruling, 10 Oct): a worker's question its lead holds is not closed by the worker's own next tool or turn end
 * when Workspace started that turn (a hook-delivered message, a wake, a relay). It closes when the lead answers or hands
 * it on, when the human speaks in the worker's pane, or when a newer ask from the worker replaces it. And every close
 * leaves a record: a close without one was read as "unanswered" by the restart recovery (181 questions, 10 Oct 10:49).
 */
describe('397: a lead-held question survives a turn Workspace started', () => {
  const ask = async () => { await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, notice); return questionsForOwner('p-lena')[0].id }
  const closing = (id: string) => f.published.filter((p) => p.requestKey.startsWith(`question:${id}:`) && !/:nudge:/.test(p.requestKey)).map((p) => p.requestKey.split(':')[2])

  it('the worker\'s tool boundary and turn end, nobody having typed there: still the lead\'s, and the lead is still nudged', async () => {
    const id = await ask()
    f.states['s-p-priya'] = 'working' // woken with another agent's message
    settleQuestionsFor('s-p-priya') // PostToolUse
    settleQuestionsFor('s-p-priya') // Stop, without asking
    f.states['s-p-priya'] = 'idle'
    expect(questionsForOwner('p-lena').map((q) => q.id)).toEqual([id])
    f.queued = []
    await vi.advanceTimersByTimeAsync(QUESTION_NUDGE_STEPS_MS[0] + 1000)
    expect(f.queued).toHaveLength(1)
    expect(closing(id)).toEqual([])
  })

  it('the worker still WORKING on that turn when the clock ticks: not "moved on"', async () => {
    const id = await ask()
    f.states['s-p-priya'] = 'working'
    f.queued = []
    await vi.advanceTimersByTimeAsync(QUESTION_NUDGE_STEPS_MS[0] + 1000)
    expect(questionsForOwner('p-lena').map((q) => q.id)).toEqual([id])
    expect(f.queued).toHaveLength(1)
  })

  it('unanswered through the owner\'s window, it reaches the founder like any held question (never silently dropped)', async () => {
    await ask()
    f.states['s-p-priya'] = 'working'
    settleQuestionsFor('s-p-priya')
    await vi.advanceTimersByTimeAsync(OWNER_ANSWER_WINDOW_MS + 60_000)
    expect(founderBound()).toHaveLength(1)
    expect(questionsForOwner('p-lena')).toEqual([])
  })

  it('the human spoke in the worker\'s pane after it asked: closed at its next boundary, with a closing record that says so', async () => {
    const id = await ask()
    f.spoke = Date.now() + 5
    settleQuestionsFor('s-p-priya')
    expect(questionsForOwner('p-lena')).toEqual([])
    await vi.advanceTimersByTimeAsync(0)
    expect(closing(id)).toEqual(['closed'])
    const record = JSON.parse(f.published.find((p) => p.requestKey === `question:${id}:closed`)!.content)
    expect(record).toMatchObject({ status: 'closed', questionId: id, why: 'the human spoke in the asking pane', from: 'Priya I.', askerPaneId: 'p-priya', question: payload.detail })
  })

  it('keys he pressed there BEFORE the question are no answer to it', async () => {
    f.spoke = Date.now() - 60_000
    const id = await ask()
    settleQuestionsFor('s-p-priya')
    expect(questionsForOwner('p-lena').map((q) => q.id)).toEqual([id])
  })

  it('the lead answering and a newer ask close it as before, each with its record; a respawned asking pane does NOT (r3: the question is the pane\'s)', async () => {
    const first = await ask()
    await routeQuestionToOwner({ ...payload, detail: 'actually: which branch?' }, (await resolveQuestionOwner('p-priya'))!, notice)
    const second = questionsForOwner('p-lena')[0].id
    await vi.advanceTimersByTimeAsync(0)
    expect(closing(first)).toEqual(['superseded'])
    await answerQuestion(second, 'the release branch', 'Lena T.')
    expect(closing(second)).toEqual(['answered'])
    const third = await ask()
    f.spawnedAt['s-p-priya'] = 222 // the pane's agent was restarted: no human answered, so its lead still owes the answer
    await vi.advanceTimersByTimeAsync(QUESTION_NUDGE_STEPS_MS[0] + 1000)
    expect(questionsForOwner('p-lena').map((q) => q.id)).toEqual([third])
    expect(closing(third)).toEqual([])
  })
})

it('460: the lead window retires a refusal alert after a newer delivered brief, without declaring the task complete', async () => {
  const { noteRefused, refusalAtStop, forgetRefusals, openRefusals } = await import('./permission-refusals')
  const { refusalWait } = await import('../../shared/permission-refusal')
  noteRefused('s-p-priya', { key: '460-test', tool: 'Write' })
  const refused = refusalAtStop('s-p-priya')!
  const owner = (await resolveQuestionOwner('p-priya'))!
  await routeQuestionToOwner(payload, owner, { ...notice, turnWait: refusalWait(refused) })
  f.states['s-p-priya'] = 'working'
  f.receipts.push({ ...delegated('p-lena', 'p-priya'), at: Date.now() + 1 })
  await vi.advanceTimersByTimeAsync(15 * 60_000 + 1)
  expect(questionsForOwner('p-lena')).toHaveLength(0)
  expect(founderBound()).toEqual([])
  expect(openRefusals('s-p-priya')).toHaveLength(1) // only the alert retired; no invented tool success
  forgetRefusals('s-p-priya')
})

it('460: idle or working alone never proves a refused action is obsolete', async () => {
  const { noteRefused, refusalAtStop, forgetRefusals } = await import('./permission-refusals')
  const { refusalWait } = await import('../../shared/permission-refusal')
  noteRefused('s-p-priya', { key: '460-still-live', tool: 'Write' })
  const refused = refusalAtStop('s-p-priya')!
  await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, { ...notice, turnWait: refusalWait(refused) })
  f.states['s-p-priya'] = 'working'
  await vi.advanceTimersByTimeAsync(15 * 60_000 + 1)
  expect(questionsForOwner('p-lena')).toHaveLength(1)
  f.states['s-p-priya'] = 'idle'
  await vi.advanceTimersByTimeAsync(15 * 60_000 + 1)
  expect(questionsForOwner('p-lena')).toHaveLength(1)
  expect(founderBound()).toEqual([])
  forgetRefusals('s-p-priya')
})


it.each(['blocked', 'awaiting'])('460 R2: a live %s refusal stays with its lead beyond the handoff window', async (state) => {
  const { noteRefused, refusalAtStop, forgetRefusals } = await import('./permission-refusals')
  const { refusalWait } = await import('../../shared/permission-refusal')
  noteRefused('s-p-priya', { key: '460-r2-live', tool: 'Write' })
  try {
    await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, { ...notice, turnWait: refusalWait(refusalAtStop('s-p-priya')!) })
    f.states['s-p-priya'] = state
    await vi.advanceTimersByTimeAsync(3 * OWNER_ANSWER_WINDOW_MS + 1)
    expect(questionsForOwner('p-lena')).toHaveLength(1)
    expect(paneWaitOf('s-p-priya')).toMatchObject({ who: 'owner', onPaneId: 'p-lena' })
    expect(founderBound()).toEqual([])
    const held = questionsForOwner('p-lena')[0]
    expect(held.nudges).toBeGreaterThan(1)
    // A checked, explicit owner handoff remains available.
    expect(await handToHuman(held.id, 'This action requires your authority', 'owner')).toMatchObject({ ok: true })
    expect(questionsForOwner('p-lena')).toHaveLength(0)
    expect(founderBound()).toHaveLength(1)
  } finally { forgetRefusals('s-p-priya') }
})


it('460 R2: a live refusal keeps its recorded owner until a replacement lead becomes available', async () => {
  const { noteRefused, refusalAtStop, forgetRefusals } = await import('./permission-refusals')
  const { refusalWait } = await import('../../shared/permission-refusal')
  noteRefused('s-p-priya', { key: '460-r2-reassign', tool: 'Write' })
  try {
    await routeQuestionToOwner(payload, (await resolveQuestionOwner('p-priya'))!, { ...notice, turnWait: refusalWait(refusalAtStop('s-p-priya')!) })
    f.panes = f.panes.filter(p => p.paneId === 'p-priya')
    await vi.advanceTimersByTimeAsync(OWNER_ANSWER_WINDOW_MS + 1)
    expect(questionsForOwner('p-lena')).toHaveLength(1)
    expect(paneWaitOf('s-p-priya')?.who).toBe('owner')
    expect(founderBound()).toEqual([])
    f.panes.push(pane('p-orch', { title: 'Orchestrator', group: 'Lead' }))
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(questionsForOwner('p-orch')).toHaveLength(1)
    expect(questionsForOwner('p-lena')).toHaveLength(0)
    expect(paneWaitOf('s-p-priya')).toMatchObject({ who: 'owner', onPaneId: 'p-orch' })
  } finally { forgetRefusals('s-p-priya') }
})
