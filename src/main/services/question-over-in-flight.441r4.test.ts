import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 441 r4 · the agent's REJECT (1) on r3 (r3/REVIEW-codex-final.md): a refusal retired while its hand-off to the lead was still
 * being published came back as an open lead question. Ruling: the caller's current-incident predicate is checked AFTER
 * the awaited publication, right before installing; over meanwhile, nothing is installed and the durable waiting record
 * just published is withdrawn. Through the real coordinator over a mocked inbox (the 397 durable harness).
 */
type Rec = { recipientId: string; requestKey: string; content: string; status: string }
const s = vi.hoisted(() => ({
  panes: [] as Array<{ paneId: string; sessionId: string; title: string; group?: string | null }>,
  states: {} as Record<string, string>,
  records: [] as Rec[],
  toasts: [] as any[],
  queued: [] as Array<{ sessionId: string; text: string }>,
  hold: null as RegExp | null,
  held: [] as Array<{ key: string; release: () => void }>,
}))

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ agentRelationships: {} }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => s.panes.map((p) => ({ tabId: `t-${p.paneId}`, paneId: p.paneId, sessionId: p.sessionId, kind: 'claude', displayName: p.title, title: p.title, tabTitle: p.title, group: p.group ?? null, domainId: 'proj', lastActivityMs: 1 })),
  findPaneBySessionId: (id: string) => { const p = s.panes.find((x) => x.sessionId === id); return p ? { tabId: `t-${p.paneId}`, leaf: { id: p.paneId, sessionId: p.sessionId, userTitle: p.title } } : undefined },
  findPaneById: (id: string) => { const p = s.panes.find((x) => x.paneId === id); return p ? { tabId: `t-${p.paneId}`, leaf: { id: p.paneId, sessionId: p.sessionId, userTitle: p.title } } : undefined },
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => s.states,
  getSpawnedAt: () => 1,
  humanKeyAt: () => undefined,
  queueInput: (sessionId: string, text: string) => { s.queued.push({ sessionId, text }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) } },
} }))
vi.mock('./toast', () => ({ pushToast: (p: any) => { s.toasts.push(p); return `card-${s.toasts.length}` }, resolveAttentionNotice: () => {} }))
vi.mock('./pane-waits', () => ({ notePaneWait: () => {}, movePaneWait: () => {} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./memory', () => ({
  listContextUpdatesByAuthor: async () => s.records.slice(),
  memoryRequest: async (r: any) => {
    const key: string = r.params.requestKey
    if (s.hold?.test(key)) await new Promise<void>((release) => { s.held.push({ key, release }) })
    s.records.push({ recipientId: r.params.recipientId, requestKey: key, content: r.params.content, status: 'available' })
    return {}
  },
}))

const T0 = Date.parse('2026-10-18T11:00:00Z')
const lead = { paneId: 'lead', sessionId: 'lead-pty', name: 'Lead', via: 'ledger-delegation' as const }
const refusal = { kind: 'question' as const, sourceEvent: 'claude-hook:permission-denied', paneId: 'worker', sessionId: 'worker-pty', incidentId: 'refusal:dd-1' }
const card = { severity: 'info' as const, title: "Worker's command was blocked: delete", detail: 'The permission check refused a delete.' }
const coordinator = () => import('./question-coordinator')
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const waiting = () => s.records.filter((r) => /^question:[^:]+$/.test(r.requestKey))
const closes = (id: string) => s.records.filter((r) => r.requestKey.startsWith(`question:${id}:`)).map((r) => [r.requestKey.slice(`question:${id}`.length), JSON.parse(r.content).status])

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(T0)
  s.panes = [{ paneId: 'worker', sessionId: 'worker-pty', title: 'Worker' }, { paneId: 'lead', sessionId: 'lead-pty', title: 'Lead', group: 'Lead' }]
  s.states = { 'worker-pty': 'idle' }; s.records = []; s.toasts = []; s.queued = []; s.hold = null; s.held = []
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

describe('441 r4: an ask that is over while its record is published is never held, and its record is withdrawn', () => {
  it('over during publication: not installed, not relayed, no founder copy, and a closed record follows the waiting one', async () => {
    const m = await coordinator()
    let open = true
    s.hold = /^question:[^:]+$/
    const routed = m.routeQuestionToOwner(card, lead, refusal, () => open)
    await vi.waitFor(() => expect(s.held).toHaveLength(1))
    open = false // the agent moved on: the refusal retired while the lead's record was in flight
    s.held[0].release(); await flush()
    expect(await routed).toBe(true)
    expect(m.questionsForOwner('lead')).toEqual([])
    expect(s.queued.filter((q) => q.sessionId === 'lead-pty')).toEqual([])
    expect(s.toasts).toEqual([])
    const [rec] = waiting()
    const id = JSON.parse(rec.content).questionId
    expect(closes(id)).toEqual([[':closed', 'closed']])
    // Durable too: a restart restores nothing from that record.
    vi.clearAllTimers(); vi.resetModules()
    const again = await coordinator(); await again.recoverQuestions()
    expect(again.questionsForOwner('lead')).toEqual([])
  })

  it('control: still open after publication, it is held and relayed, with no close record', async () => {
    const m = await coordinator()
    expect(await m.routeQuestionToOwner(card, lead, refusal, () => true)).toBe(true)
    expect(m.questionsForOwner('lead')).toHaveLength(1)
    expect(s.queued.filter((q) => q.sessionId === 'lead-pty')).toHaveLength(1)
    const id = JSON.parse(waiting()[0].content).questionId
    expect(closes(id)).toEqual([])
  })
})
