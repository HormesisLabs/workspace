import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 397 r2 · the three cases the final review found still losing a question (REVIEW-codex.md, probes P3, P4, P6, P12):
 *   1. a restart: a question this build recorded and nobody closed is restored for its asking PANE, whatever the pane is
 *      doing and whatever PTY it has now;
 *   2. a close whose record cannot be written does not happen: the question stays, and the write is retried;
 *   3. two asks from one pane whose publications overlap: only the later one is held, the earlier one's close is recorded.
 * r3 (second review, probes P13, P14, P15, P17), one principle each:
 *   identity: a question belongs to its asking PANE; the PTY is looked up when it is needed;
 *   order: every ask carries an order number that only grows, and a pane is parked on its highest one;
 *   write, then act: answered, closed, superseded and handed-over records are written or kept and retried.
 * Through the real coordinator over a mocked inbox, pane list and PTY manager.
 */

type Rec = { recipientId: string; requestKey: string; content: string; status: string }
const s = vi.hoisted(() => ({
  panes: [] as Array<{ paneId: string; sessionId: string; title: string; group?: string | null; archived?: boolean }>,
  states: {} as Record<string, string>,
  records: [] as Rec[],
  toasts: [] as any[],
  queued: [] as Array<{ sessionId: string; text: string }>,
  human: {} as Record<string, number>,
  refuse: null as RegExp | null,
  hold: null as RegExp | null,
  held: [] as Array<{ key: string; release: () => void }>,
  receipts: [] as any[],
}))

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ agentRelationships: {} }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => s.panes.filter((p) => !p.archived).map((p) => ({ tabId: `t-${p.paneId}`, paneId: p.paneId, sessionId: p.sessionId, kind: 'claude', displayName: p.title, title: p.title, tabTitle: p.title, group: p.group ?? null, domainId: 'proj', lastActivityMs: 1 })),
  findPaneBySessionId: (id: string) => { const p = s.panes.find((x) => x.sessionId === id); return p ? { tabId: `t-${p.paneId}`, leaf: { id: p.paneId, sessionId: p.sessionId, userTitle: p.title, archived: p.archived } } : undefined },
  findPaneById: (id: string) => { const p = s.panes.find((x) => x.paneId === id); return p ? { tabId: `t-${p.paneId}`, leaf: { id: p.paneId, sessionId: p.sessionId, userTitle: p.title, archived: p.archived } } : undefined },
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => s.states,
  getSpawnedAt: () => 1,
  humanKeyAt: (id: string) => s.human[id],
  queueInput: (sessionId: string, text: string) => { s.queued.push({ sessionId, text }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) } },
} }))
vi.mock('./toast', () => ({ pushToast: (p: any) => { s.toasts.push(p); return `card-${s.toasts.length}` }, resolveAttentionNotice: () => {} }))
vi.mock('./pane-waits', () => ({ notePaneWait: () => {}, movePaneWait: () => {} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => s.receipts }) }))
vi.mock('./memory', () => ({
  listContextUpdatesByAuthor: async () => s.records.slice(),
  memoryRequest: async (r: any) => {
    const key: string = r.params.requestKey
    if (s.refuse?.test(key)) throw new Error('the ledger refused the write')
    if (s.hold?.test(key)) await new Promise<void>((release) => { s.held.push({ key, release }) })
    s.records.push({ recipientId: r.params.recipientId, requestKey: key, content: r.params.content, status: 'available' })
    return {}
  },
}))

const T0 = Date.parse('2026-10-10T16:00:00Z')
const MIN = 60_000
const lead = { paneId: 'lead', sessionId: 'lead-pty', name: 'Lead', via: 'ledger-delegation' as const }
const stop = (over: Record<string, unknown> = {}) => ({ kind: 'question' as const, sourceEvent: 'claude-hook:stop', paneId: 'worker', sessionId: 'worker-pty', ...over })
const escalation = (incidentId: string) => stop({ sourceEvent: 'tasks-escalate', incidentId, humanRequest: { basis: 'explicit-escalation' as const, reason: `escalated ${incidentId}` } })
const card = (detail: string) => ({ severity: 'info' as const, title: 'Worker asked', detail })
const coordinator = () => import('./question-coordinator')
/** The app restarts: a new process (module state gone), the same inbox. */
// (vi.clearAllTimers also puts the fake clock back to where it was installed, so the time is carried over by hand.)
const restarted = async () => { const now = Date.now(); vi.clearAllTimers(); vi.setSystemTime(now); vi.resetModules(); const m = await coordinator(); await m.recoverQuestions(); return m }
const keys = (re: RegExp) => s.records.filter((r) => re.test(r.requestKey)).map((r) => r.requestKey)
const loud = () => s.toasts.filter((t) => !t.quiet)
const lists = async () => (await coordinator()).questionsForOwner('lead').map((q) => q.question)
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const legacy = (id: string, askedAt: number, over: Record<string, unknown> = {}): Rec => ({ recipientId: 'pane:lead', requestKey: `question:${id}`, status: 'available',
  content: JSON.stringify({ status: 'waiting-on-you', questionId: id, from: 'Worker', askerPaneId: 'worker', askerSessionId: 'worker-pty', question: `Legacy ${id}?`, askedAt, nudges: 0, ...over }) })

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(T0)
  s.panes = [{ paneId: 'worker', sessionId: 'worker-pty', title: 'Worker' }, { paneId: 'lead', sessionId: 'lead-pty', title: 'Lead', group: 'Lead' }]
  s.states = { 'worker-pty': 'awaiting' }; s.records = []; s.toasts = []; s.queued = []; s.human = {}; s.refuse = null; s.hold = null; s.held = []; s.receipts = []
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

describe('397 r2 (1): a restart restores every question this build recorded and nobody closed', () => {
  it('the asker is WORKING on a turn Workspace started when the app restarts: its lead still holds the question, and the window still runs to the founder', async () => {
    const m = await coordinator()
    expect(await m.routeQuestionToOwner(card('Which region?'), lead, stop())).toBe(true)
    s.states['worker-pty'] = 'working'
    vi.setSystemTime(T0 + MIN)
    const n = await restarted()
    expect(n.questionsForOwner('lead').map((q) => q.question)).toEqual(['Which region?'])
    expect(loud()).toEqual([])
    await vi.advanceTimersByTimeAsync(31 * MIN)
    expect(loud()).toHaveLength(1)
    expect(keys(/:handed-to-human$/)).toHaveLength(1)
  })

  it('the pane came back with a NEW PTY: the question is its pane\'s, bound to the PTY it has now', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    s.panes[0].sessionId = 'worker-pty-2'; s.states = { 'worker-pty-2': 'starting' }
    vi.setSystemTime(T0 + MIN)
    const n = await restarted()
    const [q] = n.questionsForOwner('lead')
    expect(q?.asker).toMatchObject({ paneId: 'worker', sessionId: 'worker-pty-2' })
    // The lead's answer is typed into the PTY the pane has now.
    expect((await n.answerQuestion(q.id, 'eu-west', 'Lead')).ok).toBe(true)
    expect(s.queued.at(-1)).toMatchObject({ sessionId: 'worker-pty-2' })
    expect(keys(/:answered$/)).toHaveLength(1)
  })

  it('restored on a new PTY, it closes when the human speaks in that pane, and not at a boundary before he does', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    s.panes[0].sessionId = 'worker-pty-2'; s.states = { 'worker-pty-2': 'working' }
    const n = await restarted()
    n.settleQuestionsFor('worker-pty-2'); await flush()
    expect(n.questionsForOwner('lead')).toHaveLength(1)
    vi.setSystemTime(T0 + 5 * MIN); s.human['worker-pty-2'] = T0 + 4 * MIN
    n.settleQuestionsFor('worker-pty-2'); await flush()
    expect(n.questionsForOwner('lead')).toEqual([])
    expect(keys(/:closed$/)).toHaveLength(1)
  })

  it('a second restart, still unanswered: still restored (a recorded question is never read as "asked before the last restart")', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    s.states['worker-pty'] = 'working'
    vi.setSystemTime(T0 + 5 * MIN); await restarted()
    vi.setSystemTime(T0 + 10 * MIN)
    const n = await restarted()
    expect(n.questionsForOwner('lead').map((q) => q.question)).toEqual(['Which region?'])
    expect(keys(/:closed$/)).toEqual([])
  })

  it('restored, then its asking pane is gone at the NEXT restart: unanswered, so the founder gets it (not closed as old)', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    vi.setSystemTime(T0 + 5 * MIN); await restarted()
    s.panes = s.panes.filter((p) => p.paneId !== 'worker')
    vi.setSystemTime(T0 + 10 * MIN); await restarted()
    expect(loud()).toHaveLength(1)
    expect(keys(/:closed$/)).toEqual([])
    expect(keys(/:handed-to-human$/)).toHaveLength(1)
  })

  it('its lead did not come back: another owner is found, or it is the founder\'s; never dropped', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    s.panes = s.panes.filter((p) => p.paneId !== 'lead')
    s.states['worker-pty'] = 'working'
    await restarted()
    expect(loud()).toHaveLength(1)
    expect(loud()[0].detail).toContain('no longer open')
  })

  it('its lead did not come back but the project has another lead: that lead holds it now', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    s.panes = [s.panes[0], { paneId: 'lead-2', sessionId: 'lead-2-pty', title: 'Second lead', group: 'Lead' }]
    s.states['worker-pty'] = 'working'
    const n = await restarted()
    expect(loud()).toEqual([])
    expect(n.questionsForOwner('lead-2').map((q) => q.question)).toEqual(['Which region?'])
  })

  it('an answered, handed-over, superseded or closed question is not restored', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('One?'), lead, stop())
    const [q] = m.questionsForOwner('lead')
    await m.answerQuestion(q.id, 'yes', 'Lead')
    const n = await restarted()
    expect(n.questionsForOwner('lead')).toEqual([])
    expect(loud()).toEqual([])
  })

  it('a record an EARLIER build wrote (no closes-recorded mark) keeps the old reading: a live asker that carried on is not raised, by anyone', async () => {
    s.records = [legacy('old-live', T0 - 3 * MIN), legacy('old-live-2', T0 - 20 * 24 * 60 * MIN)]
    s.states['worker-pty'] = 'working'
    const n = await restarted()
    expect(n.questionsForOwner('lead')).toEqual([])
    expect(loud()).toEqual([])
  })

  it('an earlier build\'s record whose asker is still parked on it is restored, as before', async () => {
    s.records = [legacy('old-parked', T0 - 3 * MIN)]
    const n = await restarted()
    expect(n.questionsForOwner('lead').map((q) => q.question)).toEqual(['Legacy old-parked?'])
  })
})

describe('397 r2 (2): a close happens only once its record is written', () => {
  it('the human spoke, the ledger refuses the closing record: the question is still open and still the lead\'s to answer; the write is retried and then it closes', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    const [q] = m.questionsForOwner('lead')
    s.refuse = /:closed$/; vi.setSystemTime(T0 + MIN); s.human['worker-pty'] = T0 + 30_000
    m.settleQuestionsFor('worker-pty'); await flush()
    expect(m.openQuestion(q.id)).toBeDefined()
    expect(keys(/:closed$/)).toEqual([])
    await vi.advanceTimersByTimeAsync(m.CLOSE_RETRY_MS)
    expect(m.openQuestion(q.id)).toBeDefined()
    s.refuse = null
    await vi.advanceTimersByTimeAsync(m.CLOSE_RETRY_MS)
    expect(m.openQuestion(q.id)).toBeUndefined()
    expect(keys(/:closed$/)).toEqual([`question:${q.id}:closed`])
    expect(JSON.parse(s.records.find((r) => r.requestKey.endsWith(':closed'))!.content)).toMatchObject({ status: 'closed', questionId: q.id, why: 'the human spoke in the asking pane', question: 'Which region?' })
    expect(loud()).toEqual([])
  })

  it('refused, and the app restarts before a retry succeeds: the question is restored, not lost', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    s.refuse = /:closed$/; vi.setSystemTime(T0 + MIN); s.human['worker-pty'] = T0 + 30_000
    m.settleQuestionsFor('worker-pty'); await flush()
    s.refuse = null; s.human = {}
    const n = await restarted()
    expect(n.questionsForOwner('lead').map((q) => q.question)).toEqual(['Which region?'])
  })

  it('refused, then its lead answers before the retry: answered once, and the retry writes nothing more', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    const [q] = m.questionsForOwner('lead')
    s.refuse = /:closed$/; vi.setSystemTime(T0 + MIN); s.human['worker-pty'] = T0 + 30_000
    m.settleQuestionsFor('worker-pty'); await flush()
    expect((await m.answerQuestion(q.id, 'eu-west', 'Lead')).ok).toBe(true)
    s.refuse = null
    await vi.advanceTimersByTimeAsync(3 * m.CLOSE_RETRY_MS)
    expect(keys(/:closed$/)).toEqual([])
    expect(keys(/:answered$/)).toHaveLength(1)
    expect(m.openQuestion(q.id)).toBeUndefined()
  })

  it('a repeated boundary while the write is refused does not pile up writes: one closing record in the end', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    s.refuse = /:closed$/; vi.setSystemTime(T0 + MIN); s.human['worker-pty'] = T0 + 30_000
    for (let i = 0; i < 5; i++) { m.settleQuestionsFor('worker-pty'); await flush() }
    s.refuse = null
    m.settleQuestionsFor('worker-pty'); await flush()
    await vi.advanceTimersByTimeAsync(2 * m.CLOSE_RETRY_MS)
    expect(keys(/:closed$/)).toHaveLength(1)
    expect(m.questionsForOwner('lead')).toEqual([])
  })

  it('a newer ask replaces the old one, the "superseded" record is refused: the lead holds only the new one, the old one is kept until its record is written', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('First?'), lead, stop())
    const [first] = m.questionsForOwner('lead')
    s.refuse = /:superseded$/; vi.setSystemTime(T0 + MIN)
    expect(await m.routeQuestionToOwner(card('Second?'), lead, stop())).toBe(true)
    expect(await lists()).toEqual(['Second?'])
    expect(m.openQuestion(first.id)).toBeDefined()
    // Kept for its record only: it no longer nudges its lead and never reaches the founder by its window.
    const relays = s.queued.length
    await vi.advanceTimersByTimeAsync(10 * MIN)
    expect(s.queued.length).toBe(relays)
    s.refuse = null
    await vi.advanceTimersByTimeAsync(m.CLOSE_RETRY_MS)
    expect(keys(/:superseded$/)).toEqual([`question:${first.id}:superseded`])
    expect(m.openQuestion(first.id)).toBeUndefined()
    expect(await lists()).toEqual(['Second?'])
  })

  it('the "superseded" record refused and the app restarts before a retry: only the newer question comes back, and the older one gets its record then', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('First?'), lead, stop())
    const [first] = m.questionsForOwner('lead')
    s.refuse = /:superseded$/; vi.setSystemTime(T0 + MIN)
    await m.routeQuestionToOwner(card('Second?'), lead, stop())
    s.refuse = null
    const n = await restarted()
    expect(n.questionsForOwner('lead').map((q) => q.question)).toEqual(['Second?'])
    expect(keys(/:superseded$/)).toEqual([`question:${first.id}:superseded`])
    expect(loud()).toEqual([])
  })

  it('recovery\'s own close of an old unrecorded question is refused: nobody is alerted, and it is written at the retry', async () => {
    s.panes = s.panes.filter((p) => p.paneId !== 'worker')
    s.records = [legacy('sep', T0 - 18 * 24 * 60 * MIN, { askerPaneId: 'gone', askerSessionId: 'gone-pty' })]
    s.refuse = /:closed$/
    const n = await restarted()
    expect(loud()).toEqual([])
    expect(keys(/:closed$/)).toEqual([])
    s.refuse = null
    await vi.advanceTimersByTimeAsync(n.CLOSE_RETRY_MS)
    expect(keys(/:closed$/)).toEqual(['question:sep:closed'])
    expect(loud()).toEqual([])
  })
})

describe('397 r2 (3): overlapping asks from one pane', () => {
  const release = async (i: number) => { s.held[i].release(); await flush() }
  const bothInFlight = async () => {
    const m = await coordinator()
    s.hold = /^question:[^:]+$/
    const first = m.routeQuestionToOwner(card('First?'), lead, stop())
    await vi.waitFor(() => expect(s.held).toHaveLength(1))
    vi.setSystemTime(T0 + 1_000)
    const second = m.routeQuestionToOwner(card('Second?'), lead, stop())
    await vi.waitFor(() => expect(s.held).toHaveLength(2))
    return { m, first, second }
  }

  it('both publications in flight, finishing in the order they started: only the later ask is held; the earlier one has its record', async () => {
    const { m, first, second } = await bothInFlight()
    await release(0); expect(await first).toBe(true)
    await release(1); expect(await second).toBe(true)
    expect(await lists()).toEqual(['Second?'])
    const firstId = JSON.parse(s.records.find((r) => /^question:[^:]+$/.test(r.requestKey) && r.content.includes('First?'))!.content).questionId
    expect(keys(/:superseded$/)).toEqual([`question:${firstId}:superseded`])
    // One clock: the lead is told about one question.
    expect(s.queued.filter((x) => x.sessionId === 'lead-pty')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(31 * MIN)
    expect(loud()).toHaveLength(1)
    expect(m.questionsForOwner('lead')).toEqual([])
  })

  it('finishing in the opposite order: still only the later ask', async () => {
    const { first, second } = await bothInFlight()
    await release(1); expect(await second).toBe(true)
    await release(0); expect(await first).toBe(true)
    expect(await lists()).toEqual(['Second?'])
    expect(keys(/:superseded$/)).toHaveLength(1)
    expect(s.queued.filter((x) => x.sessionId === 'lead-pty')).toHaveLength(1)
  })

  it('three in flight: the last one', async () => {
    const { m, first, second } = await bothInFlight()
    vi.setSystemTime(T0 + 2_000)
    const third = m.routeQuestionToOwner(card('Third?'), lead, stop())
    await vi.waitFor(() => expect(s.held).toHaveLength(3))
    await release(1); await release(2); await release(0)
    await Promise.all([first, second, third])
    expect(await lists()).toEqual(['Third?'])
    expect(keys(/:superseded$/)).toHaveLength(2)
  })

  it('after a restart only the later one comes back', async () => {
    const { first, second } = await bothInFlight()
    await release(0); await release(1); await Promise.all([first, second])
    s.hold = null
    const n = await restarted()
    expect(n.questionsForOwner('lead').map((q) => q.question)).toEqual(['Second?'])
  })

  it('two different escalations in flight stay two; the same incident retried is one; a plain question beside an escalation keeps both', async () => {
    const m = await coordinator()
    s.hold = /^question:[^:]+$/
    const a = m.routeQuestionToOwner(card('Escalation A'), lead, escalation('inc-a'), undefined, { escalation: true })
    await vi.waitFor(() => expect(s.held).toHaveLength(1))
    const b = m.routeQuestionToOwner(card('Escalation B'), lead, escalation('inc-b'), undefined, { escalation: true })
    await vi.waitFor(() => expect(s.held).toHaveLength(2))
    const a2 = m.routeQuestionToOwner(card('Escalation A again'), lead, escalation('inc-a'), undefined, { escalation: true })
    await vi.waitFor(() => expect(s.held).toHaveLength(3))
    const q = m.routeQuestionToOwner(card('A plain question?'), lead, stop())
    await vi.waitFor(() => expect(s.held).toHaveLength(4))
    for (let i = 0; i < 4; i++) await release(i)
    await Promise.all([a, b, a2, q])
    expect((await lists()).sort()).toEqual(['A plain question?', 'Escalation A again', 'Escalation B'])
  })

  it('a different pane\'s ask in flight is untouched', async () => {
    const m = await coordinator()
    s.panes.push({ paneId: 'worker-2', sessionId: 'worker-2-pty', title: 'Worker 2' })
    s.hold = /^question:[^:]+$/
    const a = m.routeQuestionToOwner(card('From one?'), lead, stop())
    await vi.waitFor(() => expect(s.held).toHaveLength(1))
    const b = m.routeQuestionToOwner(card('From two?'), lead, stop({ paneId: 'worker-2', sessionId: 'worker-2-pty' }))
    await vi.waitFor(() => expect(s.held).toHaveLength(2))
    await release(0); await release(1); await Promise.all([a, b])
    expect((await lists()).sort()).toEqual(['From one?', 'From two?'])
    expect(keys(/:superseded$/)).toEqual([])
  })
})

describe('397 r3 (identity): a question belongs to its asking pane, not to the PTY that asked', () => {
  const remint = (to = 'worker-pty-2', state = 'working') => { s.panes[0].sessionId = to; s.states = { [to]: state } }

  it('the pane gets a NEW PTY while the app runs (sleep and wake, a respawn): nothing is closed, its lead still holds it, and the window still runs to the founder', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    const [q] = m.questionsForOwner('lead')
    vi.setSystemTime(T0 + MIN); remint()
    await vi.advanceTimersByTimeAsync(16 * MIN)
    expect(keys(/:(closed|superseded|answered)$/)).toEqual([])
    expect(m.questionsForOwner('lead').map((x) => x.id)).toEqual([q.id])
    // The 15-minute nudge went to the lead.
    expect(s.queued.filter((x) => x.sessionId === 'lead-pty')).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(16 * MIN)
    expect(loud()).toHaveLength(1)
    expect(keys(/:handed-to-human$/)).toEqual([`question:${q.id}:handed-to-human`])
    expect(keys(/:closed$/)).toEqual([])
  })

  it('after the new PTY, the lead\'s answer is typed into the PTY the pane has now', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    const [q] = m.questionsForOwner('lead')
    remint()
    expect((await m.answerQuestion(q.id, 'eu-west', 'Lead')).ok).toBe(true)
    expect(s.queued.at(-1)).toMatchObject({ sessionId: 'worker-pty-2' })
    expect(m.openQuestion(q.id)).toBeUndefined()
  })

  it('after the new PTY, a boundary of that PTY closes it only once the human has spoken there', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    remint()
    m.settleQuestionsFor('worker-pty-2'); await flush()
    expect(m.questionsForOwner('lead')).toHaveLength(1)
    vi.setSystemTime(T0 + 5 * MIN); s.human['worker-pty-2'] = T0 + 4 * MIN
    m.settleQuestionsFor('worker-pty-2'); await flush()
    expect(m.questionsForOwner('lead')).toEqual([])
    expect(JSON.parse(s.records.find((r) => r.requestKey.endsWith(':closed'))!.content).why).toBe('the human spoke in the asking pane')
  })

  it('after the new PTY, a newer ask from the pane (its notice names the new PTY) replaces the old one', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('First?'), lead, stop())
    remint('worker-pty-2', 'awaiting')
    vi.setSystemTime(T0 + MIN)
    await m.routeQuestionToOwner(card('Second?'), lead, stop({ sessionId: 'worker-pty-2' }))
    expect(await lists()).toEqual(['Second?'])
    expect(keys(/:superseded$/)).toHaveLength(1)
  })

  it('the pane is CLOSED while the app runs: unanswered, so the founder gets it at the next clock tick (as before)', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    s.panes = s.panes.filter((p) => p.paneId !== 'worker'); s.states = {}
    await vi.advanceTimersByTimeAsync(16 * MIN)
    expect(loud()).toHaveLength(1)
    expect(loud()[0].detail).toContain('closed before')
    expect(keys(/:closed$/)).toEqual([])
    expect(m.questionsForOwner('lead')).toEqual([])
  })

  it('the pane is archived (asleep) while the app runs: the same', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    s.panes[0].archived = true
    await vi.advanceTimersByTimeAsync(16 * MIN)
    expect(loud()).toHaveLength(1)
    expect(m.questionsForOwner('lead')).toEqual([])
  })
})

describe('397 r3 (order): a pane is parked on its latest ask, whatever the clock says', () => {
  const orders = () => s.records.filter((r) => /^question:[^:]+$/.test(r.requestKey)).map((r) => JSON.parse(r.content).order as number)

  it('every ask carries an order number that grows, also within one millisecond and across a restart with the clock set back', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('One?'), lead, stop())
    await m.routeQuestionToOwner(card('Two?'), lead, stop())
    await m.routeQuestionToOwner(card('Three?'), lead, stop())
    vi.setSystemTime(T0 - 60 * MIN)
    const n = await restarted()
    await n.routeQuestionToOwner(card('Four?'), lead, stop())
    const o = orders()
    expect(o).toHaveLength(4)
    expect(o.every((x) => Number.isSafeInteger(x))).toBe(true)
    expect([...o].sort((a, b) => a - b)).toEqual(o)
    expect(new Set(o).size).toBe(4)
    expect(await lists()).toEqual(['Four?'])
  })

  it('two asks in the SAME millisecond, the "superseded" record refused, a restart while the ledger still refuses it: only the second comes back', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('First?'), lead, stop())
    s.refuse = /:superseded$/
    await m.routeQuestionToOwner(card('Second?'), lead, stop())
    const n = await restarted()
    expect(n.questionsForOwner('lead').map((q) => q.question)).toEqual(['Second?'])
    s.refuse = null
    await vi.advanceTimersByTimeAsync(n.CLOSE_RETRY_MS)
    expect(keys(/:superseded$/)).toHaveLength(1)
    expect(loud()).toEqual([])
  })

  it('the replacement was ANSWERED before the restart, its predecessor\'s record still refused: nothing comes back', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('First?'), lead, stop())
    s.refuse = /:superseded$/; vi.setSystemTime(T0 + 100)
    await m.routeQuestionToOwner(card('Second?'), lead, stop())
    const [second] = m.questionsForOwner('lead')
    expect((await m.answerQuestion(second.id, 'Use EU', 'Lead')).ok).toBe(true)
    s.refuse = null
    const n = await restarted()
    expect(n.questionsForOwner('lead')).toEqual([])
    expect(loud()).toEqual([])
    expect(keys(/:superseded$/)).toHaveLength(1)
  })

  it('the replacement was closed by the human, or handed to the founder: its predecessor still does not come back', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('First?'), lead, stop())
    s.refuse = /:superseded$/; vi.setSystemTime(T0 + 100)
    await m.routeQuestionToOwner(card('Second?'), lead, stop())
    const [second] = m.questionsForOwner('lead')
    await m.handToHuman(second.id, 'his call', 'Lead')
    s.toasts = []
    const n = await restarted()
    expect(n.questionsForOwner('lead')).toEqual([])
    expect(loud()).toEqual([])
  })

  it('two in flight in one millisecond, the displaced one\'s record refused, a restart: only the later one', async () => {
    const m = await coordinator()
    s.hold = /^question:[^:]+$/; s.refuse = /:superseded$/
    const first = m.routeQuestionToOwner(card('First?'), lead, stop())
    await vi.waitFor(() => expect(s.held).toHaveLength(1))
    const second = m.routeQuestionToOwner(card('Second?'), lead, stop())
    await vi.waitFor(() => expect(s.held).toHaveLength(2))
    s.held[1].release(); await flush(); s.held[0].release(); await flush()
    await Promise.all([first, second])
    s.hold = null
    const n = await restarted()
    expect(n.questionsForOwner('lead').map((q) => q.question)).toEqual(['Second?'])
  })

  it('an escalation and a plain question of one pane do not displace each other at a restart', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Escalated'), lead, escalation('inc-1'), undefined, { escalation: true })
    await m.routeQuestionToOwner(card('Plain?'), lead, stop())
    const n = await restarted()
    expect(n.questionsForOwner('lead').map((q) => q.question).sort()).toEqual(['Escalated', 'Plain?'])
  })
})

describe('397 r3 (write, then act): an answer or a hand-over is not forgotten when its record is refused', () => {
  it('the lead\'s answer is typed, its "answered" record refused: acknowledged, typed ONCE, off the lead\'s list, the record retried until it lands, and a restart then does not bring the question back', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    const [q] = m.questionsForOwner('lead')
    s.refuse = /:answered$/
    expect(await m.answerQuestion(q.id, 'Use EU', 'Lead')).toMatchObject({ ok: true })
    const typed = () => s.queued.filter((x) => x.sessionId === 'worker-pty' && x.text.includes('Use EU')).length
    expect(typed()).toBe(1)
    expect(m.questionsForOwner('lead')).toEqual([])
    expect(keys(/:answered$/)).toEqual([])
    await vi.advanceTimersByTimeAsync(m.CLOSE_RETRY_MS)
    expect(keys(/:answered$/)).toEqual([])
    s.refuse = null; s.states['worker-pty'] = 'working'
    await vi.advanceTimersByTimeAsync(m.CLOSE_RETRY_MS)
    expect(keys(/:answered$/)).toEqual([`question:${q.id}:answered`])
    expect(JSON.parse(s.records.find((r) => r.requestKey.endsWith(':answered'))!.content)).toMatchObject({ status: 'answered', questionId: q.id, by: 'Lead' })
    expect(typed()).toBe(1)
    expect(m.openQuestion(q.id)).toBeUndefined()
    const n = await restarted()
    expect(n.questionsForOwner('lead')).toEqual([])
    expect(loud()).toEqual([])
    expect(typed()).toBe(1)
  })

  it('while that record is pending, answering again is refused and nothing is typed twice; the window does not hand an answered question to the founder', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    const [q] = m.questionsForOwner('lead')
    s.refuse = /:answered$/
    await m.answerQuestion(q.id, 'Use EU', 'Lead')
    const again = await m.answerQuestion(q.id, 'Use EU', 'Lead')
    expect(again.ok).toBe(false)
    expect(s.queued.filter((x) => x.sessionId === 'worker-pty')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(40 * MIN)
    expect(loud()).toEqual([])
    expect((await m.handToHuman(q.id, 'late', 'Lead')).ok).toBe(false)
  })

  it('two answers at once: typed once', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    const [q] = m.questionsForOwner('lead')
    const [a, b] = await Promise.all([m.answerQuestion(q.id, 'Use EU', 'Lead'), m.answerQuestion(q.id, 'Use US', 'Lead')])
    expect([a.ok, b.ok].sort()).toEqual([false, true])
    expect(s.queued.filter((x) => x.sessionId === 'worker-pty')).toHaveLength(1)
    expect(keys(/:answered$/)).toHaveLength(1)
  })

  it('the lead hands it to the founder, the "handed-to-human" record refused: he gets the card now, and the record lands at the retry', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    const [q] = m.questionsForOwner('lead')
    s.refuse = /:handed-to-human$/
    expect((await m.handToHuman(q.id, 'his call', 'Lead')).ok).toBe(true)
    expect(loud()).toHaveLength(1)
    expect(keys(/:handed-to-human$/)).toEqual([])
    s.refuse = null
    await vi.advanceTimersByTimeAsync(m.CLOSE_RETRY_MS)
    expect(keys(/:handed-to-human$/)).toEqual([`question:${q.id}:handed-to-human`])
  })

  it('handed to the founder, then answered by its lead with the "answered" record refused: typed once, the record lands at the retry', async () => {
    const m = await coordinator()
    await m.routeQuestionToOwner(card('Which region?'), lead, stop())
    const [q] = m.questionsForOwner('lead')
    await m.handToHuman(q.id, 'his call', 'Lead')
    s.refuse = /:answered$/
    expect((await m.answerQuestion(q.id, 'Use EU', 'Lead')).ok).toBe(true)
    expect((await m.answerQuestion(q.id, 'Use EU', 'Lead')).ok).toBe(false)
    expect(s.queued.filter((x) => x.sessionId === 'worker-pty')).toHaveLength(1)
    s.refuse = null
    await vi.advanceTimersByTimeAsync(m.CLOSE_RETRY_MS)
    expect(keys(/:answered$/)).toEqual([`question:${q.id}:answered`])
  })
})
