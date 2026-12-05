/**
 * 397 r4 (review, probe P18): the founder's HAND-OVER card, through the real coordinator AND the real toast code (the
 * durable tests mock `pushToast`, which is why they could not see this).
 *
 * A question belongs to its asking PANE (r3). The card the founder gets when its owner's window lapses was still
 * registered against the PTY the pane had when it asked, so after a sleep and wake, a respawn or an account switch his
 * answer typed in the pane's CURRENT terminal did not close it. The card now follows the pane: the hand-over names the
 * PTY the pane has at that moment, and the card's registration moves when the pane gets another one afterwards.
 * What closes it is unchanged: the human typing in that pane after the card, then the pane's next boundary.
 *
 * Mocked: the host (electron), persistence (the ledger, the database, settings) and the PTY/pane boundary. Not mocked:
 * question-coordinator, toast, question-settle, the notice policy.
 */
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'

const s = vi.hoisted(() => ({
  events: [] as any[],
  records: [] as any[],
  /** The PTY the worker's pane has now. */
  worker: 'worker-pty-1',
  /** When the human last typed, per PTY. */
  typed: {} as Record<string, number>,
  workerState: 'working',
}))

vi.mock('electron', () => ({
  app: { getName: () => 'Rig', getPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => true, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_: string, p: any) => s.events.push(p) } }] },
  Notification: class { static isSupported() { return false } },
  nativeImage: { createFromDataURL: () => ({ isEmpty: () => true }) },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {}, debug() {}, error() {} }) }))
vi.mock('./database', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => undefined }), all: () => [] }) }) }), domains: {} }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: false, muteAll: false, agentModes: {} }), getAttentionMutesSync: () => [], setAttentionMutes: async () => {} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  humanKeyAt: (id: string) => s.typed[id],
  getAgentStates: () => ({ [s.worker]: s.workerState, 'lead-pty': 'idle', 'other-pty': 'working' }),
  listSessions: () => [],
  getSpawnedAt: () => 1,
  queueInput: () => ({ decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ submitted: true }) }),
} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./pane-waits', () => ({ notePaneWait() {}, movePaneWait() {} }))
vi.mock('./memory', () => ({
  listContextUpdatesByAuthor: async () => s.records.slice(),
  memoryRequest: async (r: any) => { s.records.push({ ...r.params, status: 'available' }); return {} },
}))
vi.mock('./tab-store', () => {
  const panes = () => [
    { id: 'worker', sessionId: s.worker, userTitle: 'Worker' },
    { id: 'lead', sessionId: 'lead-pty', userTitle: 'Lead' },
    { id: 'other', sessionId: 'other-pty', userTitle: 'Other' },
  ]
  return { tabStore: {
    findPaneBySessionId: (id: string) => { const leaf = panes().find((p) => p.sessionId === id); return leaf ? { tabId: 'tab', leaf } : undefined },
    findPaneById: (id: string) => { const leaf = panes().find((p) => p.id === id); return leaf ? { tabId: 'tab', leaf } : undefined },
    get: () => undefined, getTabDomainId: () => null, getTabDisplayName: () => 'Worker',
    listActiveAgentPanes: () => panes().map((p) => ({ paneId: p.id, sessionId: p.sessionId, title: p.userTitle })),
  } }
})

const T0 = Date.parse('2026-10-10T09:00:00Z')
const MIN = 60_000
const LEAD = { paneId: 'lead', sessionId: 'lead-pty', name: 'Lead', via: 'ledger-delegation' as const }

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(T0)
  s.events = []; s.records = []; s.worker = 'worker-pty-1'; s.typed = {}; s.workerState = 'working'
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

const load = async () => ({ c: await import('./question-coordinator'), t: await import('./toast') })
/** The worker's turn ended on a question; its lead owns it. */
const ask = (c: typeof import('./question-coordinator')) => c.routeQuestionToOwner(
  { title: 'Which region?', detail: 'Which region?', severity: 'warn', ttlMs: 0, source: { tabId: 'tab', paneId: 'worker', tabName: 'Worker' } } as any,
  LEAD,
  { kind: 'question', sourceEvent: 'claude-hook:stop', paneId: 'worker', sessionId: s.worker, turnWait: { kind: 'question', summary: 'Which region?', rule: 'question', ask: 'Which region?' } } as any,
)
/** Human admission requires the owner's explicit handoff; elapsed time grants no authority. */
const handedOver = async () => {
  const c = await import('./question-coordinator')
  const [question] = c.questionsForOwner('lead')
  expect(question).toBeDefined()
  expect(await c.handToHuman(question.id, 'The region choice needs the founder', 'owner:lead')).toMatchObject({ ok: true })
  const card = s.events.find((e) => e.attentionKey && !e.quiet && e.agentNotice?.questionCoordinator?.stage === 'handed-to-human')
  expect(card, 'explicit owner handoff reaches the human').toBeDefined()
  return card
}
const resolved = (card: any) => s.events.some((e) => e.resolvedAttentionKey === card.attentionKey)
/** The human types in a terminal, a moment later. */
const humanTypes = (pty: string) => { vi.setSystemTime(Date.now() + 1000); s.typed[pty] = Date.now(); vi.setSystemTime(Date.now() + 1000) }

describe('460 human:owner-handover · 397 r4: the hand-over card follows the asking pane, whatever PTY it has', () => {
  it("460 admission:no-human-action: control, the PTY never changes: his answer typed in the pane closes the card at its next boundary", async () => {
    const { c, t } = await load()
    expect(await ask(c)).toBe(true)
    const card = await handedOver()
    humanTypes('worker-pty-1')
    t.resolvePaneQuestion('worker-pty-1', 'tool')
    expect(resolved(card)).toBe(true)
  })

  it("460 admission:no-human-action: P18, the pane got a new PTY BEFORE the hand-over: the card names the current PTY and his answer there closes it", async () => {
    const { c, t } = await load()
    await ask(c)
    s.worker = 'worker-pty-2'
    const card = await handedOver()
    expect(card.agentNotice.sessionId, 'the card is about the PTY the pane has now').toBe('worker-pty-2')
    expect(card.agentNotice.paneId).toBe('worker')
    humanTypes('worker-pty-2')
    t.resolvePaneQuestion('worker-pty-2', 'tool')
    expect(resolved(card)).toBe(true)
  })

  it("460 admission:no-human-action: the pane gets a new PTY AFTER the hand-over: the card moves with the pane, his answer in the new terminal closes it", async () => {
    const { c, t } = await load()
    await ask(c)
    const card = await handedOver()
    expect(card.agentNotice.sessionId).toBe('worker-pty-1')
    s.worker = 'worker-pty-2'
    humanTypes('worker-pty-2')
    t.resolvePaneQuestion('worker-pty-2', 'turn-end')
    expect(resolved(card)).toBe(true)
  })

  it("460 admission:no-human-action: two PTY changes, one before and one after the hand-over", async () => {
    const { c, t } = await load()
    await ask(c)
    s.worker = 'worker-pty-2'
    const card = await handedOver()
    s.worker = 'worker-pty-3'
    t.resolvePaneQuestion('worker-pty-3', 'tool') // nobody typed: nothing
    expect(resolved(card)).toBe(false)
    humanTypes('worker-pty-3')
    t.resolvePaneQuestion('worker-pty-3', 'tool')
    expect(resolved(card)).toBe(true)
  })

  it("460 admission:no-human-action: a new PTY is no answer: with nothing typed by the human, tool boundaries and turn ends on it close nothing", async () => {
    const { c, t } = await load()
    await ask(c)
    s.worker = 'worker-pty-2'
    const card = await handedOver()
    t.resolvePaneQuestion('worker-pty-2', 'tool')
    t.resolvePaneQuestion('worker-pty-2', 'turn-end')
    expect(resolved(card)).toBe(false)
    s.worker = 'worker-pty-3'
    t.resolvePaneQuestion('worker-pty-3', 'tool')
    t.resolvePaneQuestion('worker-pty-3', 'turn-end')
    expect(resolved(card)).toBe(false)
  })

  it("460 admission:no-human-action: what he typed BEFORE the card is no answer to it, also across a PTY change", async () => {
    const { c, t } = await load()
    await ask(c)
    s.worker = 'worker-pty-2'
    // typed in the new terminal before the question was asked (a stamp the new PTY carries from an earlier moment)
    s.typed['worker-pty-2'] = T0 - 5 * MIN
    const card = await handedOver()
    t.resolvePaneQuestion('worker-pty-2', 'tool')
    expect(resolved(card)).toBe(false)
  })

  it("460 admission:no-human-action: typing in ANOTHER pane, and that pane's boundaries, close nothing", async () => {
    const { c, t } = await load()
    await ask(c)
    const card = await handedOver()
    s.worker = 'worker-pty-2'
    humanTypes('other-pty'); humanTypes('lead-pty')
    t.resolvePaneQuestion('other-pty', 'tool')
    t.resolvePaneQuestion('lead-pty', 'turn-end')
    expect(resolved(card)).toBe(false)
    // the PTY the pane no longer has says nothing either
    s.typed['worker-pty-1'] = Date.now()
    vi.setSystemTime(Date.now() + 1000)
    t.resolvePaneQuestion('worker-pty-1', 'tool')
    expect(resolved(card)).toBe(false)
  })

  it("460 admission:no-human-action: after a restart: the restored question is handed over on the PTY the pane has now; only his typing there closes its card", async () => {
    const first = await load()
    await ask(first.c)
    // the app restarts 5 minutes in: every pane gets a new PTY, this process forgets everything but the ledger
    vi.setSystemTime(T0 + 5 * MIN)
    const now = Date.now(); vi.clearAllTimers(); vi.setSystemTime(now); vi.resetModules()
    s.events = []; s.worker = 'worker-pty-2'
    const { c, t } = await load()
    await c.recoverQuestions()
    const card = await handedOver()
    expect(card.agentNotice.sessionId).toBe('worker-pty-2')
    // the worker carries on working: its boundaries are no answer
    t.resolvePaneQuestion('worker-pty-2', 'tool')
    t.resolvePaneQuestion('worker-pty-2', 'turn-end')
    expect(resolved(card), 'a boundary with nothing typed by the human closed his card').toBe(false)
    humanTypes('worker-pty-2')
    t.resolvePaneQuestion('worker-pty-2', 'tool')
    expect(resolved(card)).toBe(true)
  })
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
