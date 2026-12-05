import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 434f · Workspace's question router leaves no unacknowledged updates behind.
 *
 * Measured (tmp/next191/434-delivery-gaps/f, read-only): 958 router records on 15 Oct, all `available`, in 11 panes'
 * inboxes (518 in one lead's, 285 in another's), 481k characters; 957 belonged to 370 questions already closed (answered
 * 164, closed 182, handed to the human 18, superseded 6) or were the router's own boot bookkeeping; 1 was a question
 * still open. Through the real coordinator over a mocked inbox: a question's records are acknowledged when its closing
 * record is written, the boot clean-up acknowledges every closed question's records, an open question's never.
 */

type Rec = { id: string; recipientId: string; requestKey: string; content: string; status: string }
const f = {
  records: [] as Rec[],
  published: [] as Array<{ recipientId: string; requestKey: string; content: string }>,
  acked: [] as string[],
  ackFails: false,
  logged: [] as string[],
}
let seq = 0

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (s: string) => { f.logged.push(s) }, warn: (s: string) => { f.logged.push(s) } }) }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ agentRelationships: {} }) }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], findPaneBySessionId: () => undefined, findPaneById: () => undefined, getTabDisplayName: (id: string) => id } }))
vi.mock('./pty-manager', () => ({ ptyManager: { listSessions: () => [], getAgentStates: () => ({}), getSpawnedAt: () => 1, humanKeyAt: () => undefined, queueInput: () => ({ decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) }) } }))
vi.mock('./toast', () => ({ pushToast: () => {}, resolveAttentionNotice: () => {} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./memory', () => ({
  memoryRequest: async (r: any) => {
    const rec = { id: `w${++seq}`, recipientId: r.params.recipientId, requestKey: r.params.requestKey, content: r.params.content, status: 'available' }
    f.published.push(rec); f.records.push(rec)
    return rec
  },
  listContextUpdatesByAuthor: async () => f.records.map((r) => ({ ...r })),
  // The store's rule (ContextDeliveryStore.acknowledgeOwn, r2): the selector sees the author's whole ledger; only chosen
  // records not yet acknowledged are written.
  acknowledgeOwnContextUpdates: async (_author: string, select: (owned: Rec[]) => string[]) => {
    if (f.ackFails) throw new Error('store busy')
    const ids = new Set(select(f.records.map((r) => ({ ...r }))))
    let n = 0
    for (const r of f.records) if (ids.has(r.id) && r.status !== 'acknowledged') { r.status = 'acknowledged'; f.acked.push(r.requestKey); n++ }
    return n
  },
}))

const ask = (id: string, recipientId = 'pane:p-pm', over: Record<string, unknown> = {}): Rec => ({
  id: `r-${id}`, recipientId, requestKey: `question:${id}`, status: 'available',
  content: JSON.stringify({ status: 'waiting-on-you', questionId: id, from: 'Tom R. — Agent', askerPaneId: `pane-of-${id}`, askerSessionId: `s-${id}`, question: `What about ${id}?`, askedAt: Date.now() - 60_000, nudges: 0, closes: 'recorded', order: 1, ...over }),
})
const rec = (id: string, suffix: string, recipientId = 'pane:p-pm'): Rec => ({ id: `r-${id}-${suffix}`, recipientId, requestKey: `question:${id}:${suffix}`, content: '{}', status: 'available' })
const status = (key: string) => f.records.find((r) => r.requestKey === key)?.status

async function boot() {
  vi.resetModules()
  const c = await import('./question-coordinator')
  await c.recoverQuestions()
  return c
}

beforeEach(() => {
  f.records = []; f.published = []; f.acked = []; f.ackFails = false; f.logged = []; seq = 0
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-10-15T16:00:00+03:00'))
  return () => { vi.useRealTimers() }
})

describe('434f: the router acknowledges what nobody owes anything', () => {
  it('the selector: every record of a closed question (ask, nudges, closes) and its own bookkeeping; never an open question', async () => {
    const { settledRouterRecordIds } = await import('./question-coordinator')
    const records = [
      ask('answered'), rec('answered', 'nudge:1'), rec('answered', 'answered'),
      ask('closed', 'pane:p-other'), rec('closed', 'closed', 'pane:p-other'),
      ask('handed'), rec('handed', 'handed-to-human'),
      ask('superseded'), rec('superseded', 'superseded'),
      ask('open'), rec('open', 'nudge:1'), rec('open', 'nudge:2'),
      { id: 'boot1', recipientId: 'workspace:question-router', requestKey: 'boot:1792000000000', content: 'question recovery ran', status: 'available' },
      { id: 'mark', recipientId: 'workspace:question-router', requestKey: 'cleanup:287-resurrected', content: '{}', status: 'available' },
      // Not a question key and not the router's own recipient: left alone.
      { id: 'odd', recipientId: 'pane:p-pm', requestKey: 'something-else', content: '{}', status: 'available' },
    ]
    expect(settledRouterRecordIds(records).sort()).toEqual(['boot1', 'mark', 'r-answered', 'r-answered-answered', 'r-answered-nudge:1', 'r-closed', 'r-closed-closed',
      'r-handed', 'r-handed-handed-to-human', 'r-superseded', 'r-superseded-superseded'].sort())
  })

  it('the one-time clean-up at start: every closed question\'s records and the boot stamps, the open question untouched, nothing deleted', async () => {
    f.records = [ask('a'), rec('a', 'answered'), ask('b', 'pane:p-other'), rec('b', 'nudge:1', 'pane:p-other'), rec('b', 'closed', 'pane:p-other'),
      { id: 'boot0', recipientId: 'workspace:question-router', requestKey: 'boot:1791990000000', content: 'question recovery ran', status: 'available' }]
    const before = f.records.length
    await boot()
    for (const k of ['question:a', 'question:a:answered', 'question:b', 'question:b:nudge:1', 'question:b:closed', 'boot:1791990000000']) expect([k, status(k)]).toEqual([k, 'acknowledged'])
    // This start's own stamp is written before the clean-up runs, so it is settled too.
    expect(f.records.filter((r) => r.requestKey.startsWith('boot:')).every((r) => r.status === 'acknowledged')).toBe(true)
    expect(f.records.length).toBe(before + f.published.length)
    // Again at the next start: nothing left to do.
    f.acked = []
    await boot()
    expect(f.acked.filter((k) => !k.startsWith('boot:'))).toEqual([])
  })

  it('a close written now settles that question\'s records at once (a displaced ask gets "superseded" at start)', async () => {
    // Two recorded asks of one pane: the older one is displaced and gets its closing record during recovery.
    f.records = [ask('old', 'pane:p-pm', { order: 1, askerPaneId: 'pane-of-ben' }), ask('new', 'pane:p-pm', { order: 2, askerPaneId: 'pane-of-ben' })]
    await boot()
    expect(f.published.map((p) => p.requestKey)).toContain('question:old:superseded')
    expect(status('question:old')).toBe('acknowledged')
    expect(status('question:old:superseded')).toBe('acknowledged')
    // The invariant: a question record is acknowledged only when its question has a closing record.
    const closedQ = new Set(f.records.filter((r) => /^question:[^:]+:(answered|handed-to-human|superseded|closed)$/.test(r.requestKey)).map((r) => r.requestKey.split(':')[1]))
    for (const r of f.records.filter((x) => x.requestKey.startsWith('question:'))) expect([r.requestKey, r.status]).toEqual([r.requestKey, closedQ.has(r.requestKey.split(':')[1]) ? 'acknowledged' : 'available'])
  })

  it('a store that refuses the acknowledge loses nothing: the close is written, a warning is logged, the next start settles it', async () => {
    f.records = [ask('a'), rec('a', 'answered')]
    f.ackFails = true
    await boot()
    expect(status('question:a')).toBe('available')
    expect(f.logged.some((l) => l.includes('question-router records not acknowledged'))).toBe(true)
    f.ackFails = false
    await boot()
    expect(status('question:a')).toBe('acknowledged')
  })
})
