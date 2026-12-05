import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 397b · the questions the 287 upgrade resurrected get their closing records, once.
 *
 * Measured (tmp/next191/397-lost-question-needs-you/measure): the first release287 boot, 10 Oct 10:49, handed 181 plain
 * questions asked between 22 Sep and 8 Oct to the founder; 114 of them sit in one lead's inbox as
 * `question:<id>:handed-to-human` by "workspace" with the reason "<name>'s pane did not come back after the restart",
 * and none has a closing record. Through the real coordinator's recovery, over a mocked inbox.
 */

type Rec = { recipientId: string; requestKey: string; content: string; status: string }
const f = {
  records: [] as Rec[],
  published: [] as Array<{ recipientId: string; requestKey: string; content: string }>,
  toasts: [] as any[],
  logged: [] as string[],
  failKey: null as RegExp | null,
  listFails: false,
}

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (s: string) => { f.logged.push(s) }, warn: (s: string) => { f.logged.push(s) } }) }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ agentRelationships: {} }) }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], findPaneBySessionId: () => undefined, findPaneById: () => undefined, getTabDisplayName: (id: string) => id } }))
vi.mock('./pty-manager', () => ({ ptyManager: { listSessions: () => [], getAgentStates: () => ({}), getSpawnedAt: () => 1, humanKeyAt: () => undefined, queueInput: () => ({ decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) }) } }))
vi.mock('./toast', () => ({ pushToast: (p: any) => { f.toasts.push(p) }, resolveAttentionNotice: () => {} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./memory', () => ({
  memoryRequest: async (r: any) => {
    if (f.failKey?.test(r.params.requestKey)) throw new Error('store busy')
    f.published.push({ recipientId: r.params.recipientId, requestKey: r.params.requestKey, content: r.params.content })
    return {}
  },
  listContextUpdatesByAuthor: async () => { if (f.listFails) throw new Error('down'); return f.records },
}))

const BOOT_287 = Date.parse('2026-10-10T10:49:00+03:00')
const day = 24 * 60 * 60_000
const base = (id: string, askedAt: number, over: Record<string, unknown> = {}, recipientId = 'pane:p-pm'): Rec => ({
  recipientId, requestKey: `question:${id}`, status: 'available',
  content: JSON.stringify({ status: 'waiting-on-you', questionId: id, from: 'Tom R. — Agent', askerPaneId: `pane-of-${id}`, askerSessionId: `s-${id}`, question: `What about ${id}?`, askedAt, nudges: 0, ...over }),
})
const handed = (id: string, over: Record<string, unknown> = {}, recipientId = 'pane:p-pm'): Rec => ({
  recipientId, requestKey: `question:${id}:handed-to-human`, status: 'available',
  content: JSON.stringify({ status: 'handed-to-human', questionId: id, by: 'workspace', reason: "Tom R. — Agent's pane did not come back after the restart", at: BOOT_287 + 5_000, ...over }),
})
const resurrected = (id: string, askedAt = BOOT_287 - 3 * day): Rec[] => [base(id, askedAt), handed(id)]
const closes = () => f.published.filter((p) => p.requestKey.endsWith(':closed'))
const marker = () => f.published.filter((p) => p.requestKey === 'cleanup:287-resurrected')

async function boot() {
  vi.resetModules()
  const c = await import('./question-coordinator')
  await c.recoverQuestions()
  return c
}
/** What the next boot reads: everything already there plus everything this boot wrote. */
const carryOver = () => { f.records = [...f.records, ...f.published.map((p) => ({ ...p, status: 'available' }))]; f.published = []; f.logged = [] }

beforeEach(() => {
  f.records = []; f.published = []; f.toasts = []; f.logged = []; f.failKey = null; f.listFails = false
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-10-11T08:00:00+03:00'))
  return () => { vi.useRealTimers() }
})

describe('397b: the questions resurrected by the 287 upgrade are closed once, with a journal', () => {
  it('the replay: 181 of them across two leads each get "closed: resurrected by the 287 upgrade", a journal line, and nobody is alerted', async () => {
    f.records = Array.from({ length: 181 }, (_, i) => [base(`q-${i}`, BOOT_287 - 2 * day - i * 2 * 60 * 60_000, {}, i % 3 ? 'pane:p-pm' : 'pane:p-other'), handed(`q-${i}`, {}, i % 3 ? 'pane:p-pm' : 'pane:p-other')]).flat()
    await boot()
    expect(closes()).toHaveLength(181)
    const one = closes().find((p) => p.requestKey === 'question:q-4:closed')!
    expect(one.recipientId).toBe('pane:p-pm')
    expect(JSON.parse(one.content)).toMatchObject({ status: 'closed', questionId: 'q-4', why: 'closed: resurrected by the 287 upgrade', from: 'Tom R. — Agent', askerPaneId: 'pane-of-q-4', question: 'What about q-4?', askedAt: BOOT_287 - 2 * day - 4 * 2 * 60 * 60_000 })
    expect(closes().find((p) => p.requestKey === 'question:q-3:closed')!.recipientId).toBe('pane:p-other')
    // The journal: one line per question with what a reopen needs (id, asker, question, when it was asked).
    const lines = f.logged.filter((l) => l.includes('resurrected by the 287 upgrade') && l.includes('question q-'))
    expect(lines).toHaveLength(181)
    const line = lines.find((l) => l.includes('question q-4 '))!
    expect(line).toContain('Tom R. — Agent')
    expect(line).toContain('What about q-4?')
    expect(line).toContain(new Date(BOOT_287 - 2 * day - 4 * 2 * 60 * 60_000).toISOString())
    expect(marker()).toHaveLength(1)
    expect(JSON.parse(marker()[0].content)).toMatchObject({ closed: 181 })
    expect(f.toasts).toEqual([])
  })

  it('one time: the next boot writes nothing more, even for a record that would match', async () => {
    f.records = resurrected('q-a')
    await boot()
    expect(closes()).toHaveLength(1)
    carryOver()
    f.records.push(...resurrected('q-late'))
    await boot()
    expect(closes()).toEqual([])
    expect(marker()).toEqual([])
  })

  it('only those: every other hand-over, an answered one, an escalation and a later question are left alone', async () => {
    f.records = [
      ...resurrected('q-yes'),
      base('q-window', BOOT_287 - day), handed('q-window', { by: 'workspace:owner-window', reason: 'PM has not answered in 30 min' }),
      base('q-owner', BOOT_287 - day), handed('q-owner', { by: 'Lena T.', reason: "Tom R. — Agent's pane did not come back after the restart" }),
      base('q-closed-pane', BOOT_287 - day), handed('q-closed-pane', { reason: "Tom R. — Agent's pane closed before PM answered" }),
      base('q-no-owner', BOOT_287 - day), handed('q-no-owner', { reason: 'PM is no longer open and this pane has no other owner' }),
      base('q-esc', BOOT_287 - day, { kind: 'escalation' }), handed('q-esc'),
      base('q-after', BOOT_287 + 60_000), handed('q-after', { at: BOOT_287 + 6 * 60 * 60_000 }),
      ...resurrected('q-answered'), { recipientId: 'pane:p-pm', requestKey: 'question:q-answered:answered', status: 'available', content: '{}' },
      ...resurrected('q-already'), { recipientId: 'pane:p-pm', requestKey: 'question:q-already:closed', status: 'available', content: '{}' },
      handed('q-no-base'),
      base('q-bad', BOOT_287 - day), { ...handed('q-bad'), content: 'not json' },
    ]
    await boot()
    expect(closes().map((p) => p.requestKey)).toEqual(['question:q-yes:closed'])
    expect(JSON.parse(marker()[0].content)).toMatchObject({ closed: 1 })
  })

  it('a closing record that cannot be written: no "done" mark, and the next boot closes the rest and only the rest', async () => {
    f.records = [...resurrected('q-1'), ...resurrected('q-2'), ...resurrected('q-3')]
    f.failKey = /^question:q-2:closed$/
    await boot()
    expect(closes().map((p) => p.requestKey).sort()).toEqual(['question:q-1:closed', 'question:q-3:closed'])
    expect(marker()).toEqual([])
    carryOver()
    f.failKey = null
    await boot()
    expect(closes().map((p) => p.requestKey)).toEqual(['question:q-2:closed'])
    expect(marker()).toHaveLength(1)
  })

  it('nothing to close (a new user, or a ledger with none of them): the step is marked done and says so once', async () => {
    f.records = [base('q-open', Date.now() - 60_000)]
    await boot()
    expect(closes()).toEqual([])
    expect(JSON.parse(marker()[0].content)).toMatchObject({ closed: 0 })
  })

  it('an unreadable inbox: nothing is written, so the step runs at the next boot', async () => {
    f.listFails = true
    f.records = resurrected('q-a')
    await boot()
    expect(f.published).toEqual([])
  })

  // r2 (review, the agent, B7): an ask time that is not a real time is UNKNOWN, never "before the cut-off".
  it.each([
    ['null', null], ['an empty string', ''], ['spaces', '   '], ['false', false], ['true', true], ['zero', 0], ['a negative number', -5],
    ['not a date', 'last week'], ['an array', [1]], ['an object', { at: 1 }], ['NaN written as a string', 'NaN'], ['Infinity written as a string', 'Infinity'],
  ])('an unknown ask time (%s) is skipped: no closing record', async (_name, askedAt) => {
    f.records = [base('q-odd', 0, { askedAt }), handed('q-odd'), ...resurrected('q-ok')]
    await boot()
    expect(closes().map((p) => p.requestKey)).toEqual(['question:q-ok:closed'])
    expect(marker()).toHaveLength(1)
  })

  it('an ask time with no field at all is skipped too', async () => {
    const noField = base('q-none', 1); noField.content = JSON.stringify({ ...JSON.parse(noField.content), askedAt: undefined })
    f.records = [noField, handed('q-none')]
    await boot()
    expect(closes()).toEqual([])
  })

  it('a real ask time in another spelling still counts: digits as a string, an ISO date; and the cut-off applies to them', async () => {
    const before = BOOT_287 - 3 * day
    f.records = [
      base('q-digits', 0, { askedAt: String(before) }), handed('q-digits'),
      base('q-iso', 0, { askedAt: new Date(before).toISOString() }), handed('q-iso'),
      base('q-iso-late', 0, { askedAt: new Date(BOOT_287 + 60_000).toISOString() }), handed('q-iso-late'),
      base('q-digits-late', 0, { askedAt: String(BOOT_287) }), handed('q-digits-late'),
      base('q-edge', BOOT_287 - 1), handed('q-edge'),
    ]
    await boot()
    expect(closes().map((p) => p.requestKey).sort()).toEqual(['question:q-digits:closed', 'question:q-edge:closed', 'question:q-iso:closed'])
    expect(JSON.parse(closes().find((p) => p.requestKey === 'question:q-iso:closed')!.content).askedAt).toBe(before)
  })

  // r2 (review, B8): what taking the clean-up back does and does not do.
  it('rollback is bookkeeping only: with a closing record removed and the mark kept, the next boot holds nothing, shows nothing and writes no close again', async () => {
    f.records = [...resurrected('q-1'), ...resurrected('q-2')]
    await boot()
    expect(closes()).toHaveLength(2)
    carryOver()
    f.records = f.records.filter((r) => r.requestKey !== 'question:q-1:closed') // the manual rollback of one
    const c = await boot()
    expect(closes()).toEqual([])                       // the mark stops a second pass
    expect(c.questionsForOwner('p-pm')).toEqual([])    // and the question is NOT open again: its hand-over record still closes it
    expect(f.toasts).toEqual([])
    expect(f.records.some((r) => r.requestKey === 'question:q-1:handed-to-human')).toBe(true)
  })
})
