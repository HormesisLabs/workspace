import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 341 r2 (b) · the agent, 6 Oct, from the founder's morning screenshot: the agent's escalation ("PM pane stuck…") went to
 * the PM first (18:28), was handed to the founder by the owner window (18:58), and the PM's later answer could not
 * reach it (`questions.answer`: "unknown or already-closed question"), so his card read "Open to answer" 12 h on.
 * Through the real coordinator: a handed-over question stays answerable by its owner, the answer reaches the asker,
 * and the founder's card (the key pushToast returned for it) closes.
 */

const f = {
  panes: [] as any[],
  toasts: [] as any[],
  resolved: [] as string[],
  queued: [] as Array<{ sessionId: string; text: string }>,
  discarded: undefined as ((key: string) => void) | undefined,
}

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ agentRelationships: {} }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => f.panes,
  findPaneBySessionId: (id: string) => { const p = f.panes.find((x) => x.sessionId === id); return p ? { tabId: `t-${p.paneId}`, leaf: { id: p.paneId, sessionId: p.sessionId, userTitle: p.title } } : undefined },
  findPaneById: (id: string) => { const p = f.panes.find((x) => x.paneId === id); return p ? { tabId: `t-${p.paneId}`, leaf: { id: p.paneId, sessionId: p.sessionId } } : undefined },
  getTabDisplayName: (id: string) => id,
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => Object.fromEntries(f.panes.map((p) => [p.sessionId, 'working'])),
  getSpawnedAt: () => 1,
  queueInput: (sessionId: string, text: string) => { f.queued.push({ sessionId, text }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) } },
} }))
vi.mock('./toast', () => ({
  pushToast: (p: any) => { f.toasts.push(p); return p.quiet ? undefined : JSON.stringify(['pane:priya-pane', p.agentNotice?.incidentId]) },
  resolveAttentionNotice: (key: string) => { f.resolved.push(key) },
  // N1 r2: the coordinator subscribes on import; the test fires the founder's Discard through it.
  onFounderDiscarded: (fn: (key: string) => void) => { f.discarded = fn; return () => {} },
}))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./memory', () => ({ memoryRequest: async () => ({}), listContextUpdatesByAuthor: async () => [] }))

const { routeQuestionToOwner, handToHuman, answerQuestion, questionsForOwner, openQuestion } = await import('./question-coordinator')

const PM = { paneId: 'pm-pane', sessionId: 's-pm', title: 'Hormesis Workspace PM' }
const PRIYA = { paneId: 'priya-pane', sessionId: 's-priya', title: 'Priya E.' }
const owner = { paneId: PM.paneId, sessionId: PM.sessionId, name: PM.title, via: 'delegation' } as any
const escalation = (incidentId: string) => ({
  payload: { severity: 'warn' as const, title: 'Priya E. needs you', detail: 'PM pane stuck ~4 h and both test slots abandoned: lane 335 can\'t finish', ttlMs: 0 },
  notice: { kind: 'question', sessionId: PRIYA.sessionId, paneId: PRIYA.paneId, incidentId, humanRequest: { basis: 'explicit-escalation', reason: 'escalated' } } as any,
})

async function handedOver(incidentId: string): Promise<string> {
  const e = escalation(incidentId)
  expect(await routeQuestionToOwner(e.payload, owner, e.notice, undefined, { escalation: true })).toBe(true)
  const id = questionsForOwner(PM.paneId).find((q) => q.escalation?.incidentId === incidentId)!.id
  expect((await handToHuman(id, 'Hormesis Workspace PM did not answer within 30 min', 'workspace:owner-window')).ok).toBe(true)
  return id
}

beforeEach(() => { f.panes = [PM, PRIYA]; f.toasts.length = 0; f.resolved.length = 0; f.queued.length = 0 })

describe('341 r2 (b): an answer after the hand-over closes the founder card', () => {
  it('the owner answers a question the founder holds: the asker gets it and his card closes', async () => {
    const id = await handedOver('335-r2-blocked-slots-pm')
    const card = f.toasts.at(-1)
    expect(card.quiet).toBe(false) // the founder's card, sticky
    expect(openQuestion(id)).toBeDefined() // still answerable (the API's owner check passes)
    const r = await answerQuestion(id, 'Slots released; carry on with 335.', PM.title)
    expect(r.ok).toBe(true)
    expect(f.queued.at(-1)).toEqual({ sessionId: PRIYA.sessionId, text: '[answer from Hormesis Workspace PM] Slots released; carry on with 335.' })
    expect(f.resolved).toEqual([JSON.stringify(['pane:priya-pane', '335-r2-blocked-slots-pm'])])
  })

  it('N1 r2: the founder DISCARDS that card: the question is over; its owner\'s late answer is refused and nothing is typed into the asking pane', async () => {
    const other = await handedOver('inc-kept')
    const id = await handedOver('inc-discarded')
    expect(openQuestion(id)).toBeDefined()
    f.discarded!(JSON.stringify(['pane:priya-pane', 'inc-discarded']))
    expect(openQuestion(id)).toBeUndefined()
    const typed = f.queued.length
    expect(await answerQuestion(id, 'Late: slots released.', PM.title)).toEqual({ ok: false, error: 'unknown or already-closed question' })
    expect(f.queued.length).toBe(typed)
    expect(f.resolved).toEqual([])
    // Only that card's question: the other handed-over one is still answerable.
    expect(openQuestion(other)).toBeDefined()
    expect((await answerQuestion(other, 'Carry on.', PM.title)).ok).toBe(true)
  })

  it('off the owner\'s list (192), but still answerable by its id', async () => {
    const id = await handedOver('inc-list')
    expect(questionsForOwner(PM.paneId).some((x) => x.id === id)).toBe(false)
    expect(openQuestion(id)?.id).toBe(id)
  })

  it('answered once: a second answer is refused and nothing more is resolved', async () => {
    const id = await handedOver('inc-once')
    expect((await answerQuestion(id, 'yes', PM.title)).ok).toBe(true)
    const r = await answerQuestion(id, 'yes again', PM.title)
    expect(r).toEqual({ ok: false, error: 'unknown or already-closed question' })
    expect(f.resolved).toHaveLength(1)
    expect(questionsForOwner(PM.paneId).some((x) => x.id === id)).toBe(false)
  })

  it('a handed question stays answerable for a day, not forever', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const id = await handedOver('inc-day')
      vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000 + 1000)
      expect(openQuestion(id)).toBeUndefined()
      expect((await answerQuestion(id, 'late', PM.title)).ok).toBe(false)
      expect(f.resolved).toHaveLength(0)
    } finally { vi.useRealTimers() }
  })

  it('an empty answer is refused and the card stays', async () => {
    const id = await handedOver('inc-empty')
    expect((await answerQuestion(id, '   ', PM.title)).ok).toBe(false)
    expect(f.resolved).toHaveLength(0)
  })
})
