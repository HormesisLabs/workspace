import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 375 r5 (PM ruling): an ask transferred to a lead closes by an explicit act. One of the two is the lead's:
 * `workspace.questions.answer({ id: <incident>, answer: <what it did> })`, the API a lead already uses to close what
 * it owns. Only the lead that holds the ask may close it; nothing is typed into any pane; an ordinary owned question
 * still takes its own path.
 */
const w = vi.hoisted(() => ({ recovered: new Map<string, { key: string; ref: string; holder?: { paneId: string; name: string } }>(), closed: [] as unknown[][], answered: [] as unknown[][], open: new Map<string, { owner: { paneId: string; name: string } }>() }))
vi.mock('./toast', () => ({
  recoveredEscalation: (id: string) => w.recovered.get(id),
  closeTransferredEscalation: (...a: unknown[]) => { w.closed.push(a); return true },
}))
vi.mock('./question-coordinator', () => ({
  openQuestion: (id: string) => w.open.get(id),
  answerQuestion: async (...a: unknown[]) => { w.answered.push(a); return { ok: true } },
  handToHuman: async () => ({ ok: true }),
  questionsForOwner: () => [],
}))
const { installQuestionApi } = await import('./question-routes')

type Handler = (req: unknown, res: { status: (n: number) => unknown; json: (b: unknown) => unknown }) => unknown
function api(callerPaneId: string | null) {
  const routes = new Map<string, Handler>()
  const app = { get: (p: string, _a: unknown, h: Handler) => routes.set(`GET ${p}`, h), post: (p: string, _a: unknown, h: Handler) => routes.set(`POST ${p}`, h) }
  installQuestionApi(app as never, (() => {}) as never, { callerPaneId: () => callerPaneId })
  return async (id: string, body: unknown) => {
    const out = { status: 200, body: undefined as unknown }
    const res = { status: (n: number) => { out.status = n; return res }, json: (b: unknown) => { out.body = b; return res } }
    await routes.get('POST /api/questions/:id/answer')!({ params: { id }, body }, res)
    return out
  }
}
const INCIDENT = 'prod-daily-report-2026-10-08-0700'

beforeEach(() => {
  w.recovered.clear(); w.closed = []; w.answered = []; w.open.clear()
  w.recovered.set(INCIDENT, { key: 'key-vanja', ref: INCIDENT, holder: { paneId: 'lead-pane', name: 'Big Lead' } })
})

describe('375 r5 · the lead closes a transferred ask through workspace.questions.answer', () => {
  it('the lead that holds it: closed, journalled with what it did; nothing is typed into a pane', async () => {
    const r = await api('lead-pane')(INCIDENT, { answer: 'Wrote to Vanja with the two files for the accountant.' })
    expect(r).toEqual({ status: 200, body: { ok: true, closed: 'transferred-ask', id: INCIDENT } })
    expect(w.closed).toEqual([['key-vanja', { who: 'lead', name: 'Big Lead', note: 'Wrote to Vanja with the two files for the accountant.' }]])
    expect(w.answered).toEqual([])
  })

  it('another agent cannot close it', async () => {
    const r = await api('some-other-pane')(INCIDENT, { answer: 'done' })
    expect(r.status).toBe(403)
    expect(w.closed).toEqual([])
  })

  it('a caller with no pane cannot close it either (the founder closes with Mark answered)', async () => {
    expect((await api(null)(INCIDENT, { answer: 'done' })).status).toBe(403)
    expect(w.closed).toEqual([])
  })

  it('it must say what was done', async () => {
    expect((await api('lead-pane')(INCIDENT, { answer: '  ' })).status).toBe(400)
    expect(w.closed).toEqual([])
  })

  it('an ask with nobody to take it (no holder) is not closable here; an ordinary owned question keeps its own path', async () => {
    w.recovered.set('orphan', { key: 'k', ref: 'orphan' })
    expect((await api('lead-pane')('orphan', { answer: 'x' })).status).toBe(404)
    w.open.set('q-1', { owner: { paneId: 'lead-pane', name: 'Big Lead' } })
    const r = await api('lead-pane')('q-1', { answer: 'Use eu-west.' })
    expect(r.status).toBe(200)
    expect(w.answered).toEqual([['q-1', 'Use eu-west.', 'Big Lead']])
    expect(w.closed).toEqual([])
  })
})
