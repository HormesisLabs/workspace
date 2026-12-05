import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodexLeadReview, LEAD_REVIEW_CAPACITY, LEAD_REVIEW_LINE_MAX, type LeadReviewDeps, type LeadReviewEpisode } from './codex-lead-review'
import { installApprovalApi } from './approval-routes'
import type { PermissionApprovals } from './permission-approvals'

// 384 Part A: an unconfirmed Codex request is the lead's to LOOK at (never to allow), and never dropped.
const lead = { paneId: 'lead-pane', sessionId: 'lead', name: 'Maya A.' }
function rig(over: Partial<LeadReviewDeps> = {}) {
  const s = { pending: new Set<string>(['call:1', 'call:2']), state: { worker: 'blocked', lead: 'working' } as Record<string, string>, lines: [] as string[], records: [] as Array<{ title: string; detail: string; waiting: boolean }>, cleared: [] as string[], human: [] as string[], window: 3 }
  const review = new CodexLeadReview({
    now: () => Date.now(), windowMin: () => s.window,
    pane: (id) => id === 'worker' ? { sessionId: id, leafId: 'worker-pane', name: 'Elina V.', paneTitle: 'Testing', projectName: 'Roboshop' } : null,
    relationship: () => null, owner: async () => lead,
    state: (id) => s.state[id], pending: (_id, key) => s.pending.has(key), founderOnly: () => null,
    wakeLead: (_ep, text) => { s.lines.push(text); return true },
    record: (_ep, title, detail, waiting) => { s.records.push({ title, detail, waiting }) },
    clearRecord: (ep: LeadReviewEpisode) => { s.cleared.push(ep.id) },
    log: () => {}, ...over,
  })
  const route = (key = 'call:1', command = 'python3 run.py') => review.route('worker', key, command, (note?: string) => { s.human.push(note ? `${key} · ${note}` : key) })
  return { s, review, route }
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 9, 8, 15, 54, 54)) })
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

describe('who gets it', () => {
  it('a pane with a lead: the lead, with the whole command, the agent\'s state and the explicit handoff rule', async () => {
    const { s, review, route } = rig()
    expect(await route()).toBe(true)
    expect(s.human).toEqual([])
    expect(s.lines[0]).toContain('[approval] Elina V. (Codex, pane "Testing", Roboshop) asked to run: python3 run.py')
    expect(s.lines[0]).toContain('nothing to allow or deny')
    expect(s.lines[0]).toContain('still marked blocked on this request')
    // 727: worded so a lead cannot take a reviewer's pending decision for a human's click, or the reverse.
    expect(s.lines[0]).toContain('still deciding this request (its pane does not show "Action Required")')
    expect(s.lines[0]).toContain('Only to-human (or the pane turning "Action Required") sends this request to the human.')
    expect(s.records).toEqual([{ title: 'Elina V. is waiting on Maya A. to look at a Codex request', detail: 'python3 run.py', waiting: true }])
    expect(review.forLead('lead')[0]).toMatchObject({ command: 'python3 run.py', blocked: true, agentState: 'blocked' })
  })
  it('the row says not blocked once the pane reads working, while the request is still pending', async () => {
    const { s, review, route } = rig()
    await route()
    s.state.worker = 'working'
    expect(review.forLead('lead')[0]).toMatchObject({ blocked: false, agentState: 'working' })
  })
  it('a command longer than the line\'s cap is cut on the line and says so; the row has it whole', async () => {
    const { s, review, route } = rig()
    const long = 'echo ' + 'x'.repeat(LEAD_REVIEW_LINE_MAX + 500)
    await route('call:1', long)
    expect(s.lines[0]).toContain(`(the first 2,000 of ${long.length.toLocaleString('en-US')} characters)`)
    expect(review.forLead('lead')[0].command).toBe(long)
  })
  it.each([
    ['no lead', { owner: async () => null }, 0],
    ['lookup error', { owner: async () => { throw new Error('unreadable') } }, 0],
    ['self lead', { owner: async () => ({ paneId: 'worker-pane', sessionId: 'worker', name: 'Worker' }) }, 0],
    ['blocked lead', { state: () => 'blocked' }, 1],
    ['failed delivery', { wakeLead: () => false }, 1],
    ['human pane', { relationship: () => 'user' }, 1],
    ['followed pane', { relationship: () => 'follow' }, 1],
    ['command subject', { founderOnly: () => 'destructive' }, 1],
    ['unknown pane', { pane: () => null }, 0],
    ['disabled review', { windowMin: () => 0 }, 0],
  ] as Array<[string, Partial<LeadReviewDeps>, number]>)('%s cannot manufacture human authority', async (_name, over, rows) => {
    const { s, review, route } = rig(over)
    expect(await route()).toBe(true)
    expect(review.list()).toHaveLength(rows)
    expect(s.human).toEqual([])
  })
  it('a request with no command is not the human\'s (nothing to show a lead)', async () => {
    const { route } = rig()
    expect(await route('call:1', '  ')).toBe(true)
  })
  it('settled while the lead was looked up: nobody is told', async () => {
    const r = rig({ owner: async () => { r.s.pending.delete('call:1'); return lead } })
    expect(await r.route()).toBe(true)
    expect(r.s.lines).toEqual([])
    expect(r.review.list()).toEqual([])
  })
  it('working after async owner lookup: no stale lead wake or permission settlement', async () => {
    let found!: (value: typeof lead) => void
    const r = rig({ owner: () => new Promise(resolve => { found = resolve }) })
    const routing = r.route()
    r.s.state.worker = 'working'
    found(lead)
    expect(await routing).toBe(true)
    expect(r.s.lines).toEqual([])
    expect(r.s.records).toEqual([])
    expect(r.review.list()).toEqual([])
    expect(r.s.human).toEqual([])
    // A moving worker is not proof that this specific native call was approved.
    expect(r.s.pending.has('call:1')).toBe(true)
  })
  it('the same request routed twice is one review; capacity cannot grant human authority', async () => {
    const { s, review, route } = rig()
    expect(await route()).toBe(true)
    expect(await route()).toBe(true)
    expect(review.list()).toHaveLength(1)
    for (let i = 0; i < LEAD_REVIEW_CAPACITY - 1; i++) { s.pending.add(`call:x${i}`); expect(await route(`call:x${i}`)).toBe(true) }
    s.pending.add('call:over')
    expect(await route('call:over')).toBe(true)
  })
})

describe('never dropped', () => {
  it('the review window ends with no authority promotion; the lead retains the row', async () => {
    const { s, review, route } = rig()
    await route()
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(s.human).toEqual([])
    expect(review.list()).toHaveLength(1)
  })
  it('the window ends after exact evidence cleared the request: nobody', async () => {
    const { s, route } = rig()
    await route()
    s.pending.delete('call:1')
    await vi.advanceTimersByTimeAsync(180_001)
    expect(s.human).toEqual([])
  })
  it('sweep closes a review whose request is no longer pending, and only that pane\'s', async () => {
    const { s, review, route } = rig()
    await route('call:1'); await route('call:2')
    s.pending.delete('call:1')
    review.sweep('another-pane')
    expect(review.list()).toHaveLength(2)
    review.sweep('worker')
    expect(review.list().map((e) => e.callKey)).toEqual(['call:2'])
    expect(s.cleared).toHaveLength(1)
  })
})

describe('the lead\'s one call', () => {
  it('not-blocked: closed, a founder-visible line with the command, the human never asked', async () => {
    const { s, review, route } = rig()
    await route()
    const id = review.list()[0].id
    expect(review.decide(id, 'lead', 'not-blocked', 'tests are running')).toEqual({ ok: true, outcome: 'not-blocked' })
    expect(s.records.at(-1)).toEqual({ title: 'Maya A. checked Elina V.: not blocked', detail: 'python3 run.py — tests are running', waiting: false })
    s.state.worker = 'working' // the lead was right: the agent is moving
    await vi.advanceTimersByTimeAsync(600_000)
    expect(s.human).toEqual([])
    expect(review.decide(id, 'lead', 'not-blocked', '')).toMatchObject({ ok: false, status: 404 })
  })
  it('not-blocked does not acquire human authority when five minutes pass', async () => {
    const { s, review, route } = rig()
    await route()
    review.decide(review.list()[0].id, 'lead', 'not-blocked', '')
    await vi.advanceTimersByTimeAsync(299_999)
    expect(s.human).toEqual([])
    await vi.advanceTimersByTimeAsync(2)
    expect(s.human).toEqual([])
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(s.human).toHaveLength(0)
  })
  it.each([
    ['the request was cleared by evidence', (s: { pending: Set<string>; state: Record<string, string> }) => { s.pending.delete('call:1') }, 0],
    ['the pane is working again', (s: { pending: Set<string>; state: Record<string, string> }) => { s.state.worker = 'working' }, 0],
    ['the pane is idle', (s: { pending: Set<string>; state: Record<string, string> }) => { s.state.worker = 'idle' }, 0],
    ['the pane is waiting on an answer', (s: { pending: Set<string>; state: Record<string, string> }) => { s.state.worker = 'awaiting' }, 0],
  ] as Array<[string, (s: { pending: Set<string>; state: Record<string, string> }) => void, number]>)('the recheck after not-blocked: %s → %i card(s)', async (_name, change, cards) => {
    const { s, review, route } = rig()
    await route()
    review.decide(review.list()[0].id, 'lead', 'not-blocked', '')
    await vi.advanceTimersByTimeAsync(60_000)
    change(s)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(s.human).toHaveLength(cards)
  })
  it('to-human needs a reason and raises the human\'s card now', async () => {
    const { s, review, route } = rig()
    await route()
    const id = review.list()[0].id
    expect(review.decide(id, 'lead', 'to-human', '')).toMatchObject({ ok: false, status: 400 })
    expect(review.decide(id, 'lead', 'to-human', 'stuck for a minute')).toEqual({ ok: true, outcome: 'to-human' })
    expect(s.human).toEqual(['call:1 · handed up by Maya A.: stuck for a minute'])
    expect(s.records.at(-1)?.title).toBe("Maya A. handed Elina V.'s Codex request to you")
  })
  it('allow and deny are refused with the reason; anyone but the recorded lead is refused', async () => {
    const { s, review, route } = rig()
    await route()
    const id = review.list()[0].id
    expect(review.decide(id, 'lead', 'allow', '')).toMatchObject({ ok: false, status: 400, error: expect.stringContaining("Codex's own reviewer is still deciding") })
    expect(review.decide(id, 'lead', 'deny', 'no')).toMatchObject({ ok: false, status: 400 })
    expect(review.decide(id, 'lead', 'maybe', '')).toMatchObject({ ok: false, status: 400 })
    expect(review.decide(id, 'worker', 'not-blocked', '')).toMatchObject({ ok: false, status: 403 })
    expect(review.decide(id, null, 'to-human', 'x')).toMatchObject({ ok: false, status: 403 })
    expect(review.list()).toHaveLength(1)
    expect(s.human).toEqual([])
  })
  it('a request that settled meanwhile answers "settled" whatever the decision', async () => {
    const { s, review, route } = rig()
    await route()
    s.pending.delete('call:1')
    expect(review.decide(review.list()[0].id, 'lead', 'to-human', 'x')).toEqual({ ok: true, outcome: 'settled' })
    expect(s.human).toEqual([])
  })
})

// r5 (final review of r4, P2): the lead's line is delivered later, through its hooks; a delivery that fails then is an
// unreachable lead, not a 3 min window.
describe('the lead\'s line could not be delivered', () => {
  function failing() {
    const fail: Array<(err: unknown) => void> = []
    const r = rig({ wakeLead: (_ep, _text, failed) => { fail.push(failed); return true } })
    return { ...r, fail }
  }
  it('it fails after the hand-off: the review stays with the lead', async () => {
    const { s, review, route, fail } = failing()
    expect(await route()).toBe(true)
    expect(s.human).toEqual([])
    fail[0](new Error('inbox full'))
    expect(s.human).toEqual([])
    expect(review.list()).toHaveLength(1)
    expect(s.cleared).toHaveLength(0)
    fail[0](new Error('again'))
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(s.human).toEqual([])
  })
  it('it fails after exact evidence cleared the request: nobody', async () => {
    const { s, review, route, fail } = failing()
    await route()
    s.pending.delete('call:1')
    fail[0](new Error('the lead closed'))
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(s.human).toEqual([])
    expect(review.list()).toEqual([])
  })
  it('it fails after the lead already settled the review: nothing more than the lead\'s outcome', async () => {
    const { s, review, route, fail } = failing()
    await route()
    review.decide(review.list()[0].id, 'lead', 'not-blocked', '')
    s.state.worker = 'working'
    fail[0](new Error('the lead closed'))
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(s.human).toEqual([])
  })
  it('synchronous delivery failure retains a lead row without human interruption', async () => {
    const r = rig({ wakeLead: (_ep, _text, failed) => { failed(new Error('refused')); return true } })
    await r.route()
    expect(r.s.human).toEqual([])
    expect(r.review.list()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(r.s.human).toEqual([])
  })
})

describe('withdraw (the reviewer denied it: the human has the card)', () => {
  it('closes that request\'s open review without asking the human again, and leaves the pane\'s other review', async () => {
    const { s, review, route } = rig()
    await route('call:1'); await route('call:2')
    review.withdraw('worker', 'call:1')
    expect(review.list().map((e) => e.callKey)).toEqual(['call:2'])
    expect(s.cleared).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(180_001)
    expect(s.human).toEqual([])
  })
  it('cancels the recheck of a request the lead dismissed', async () => {
    const { s, review, route } = rig()
    await route()
    review.decide(review.list()[0].id, 'lead', 'not-blocked', '')
    review.withdraw('worker', 'call:1')
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(s.human).toEqual([])
  })
})

describe('workspace.approvals over HTTP', () => {
  function api(review: CodexLeadReview | null, caller: string | null) {
    const handlers: Record<string, (req: unknown, res: unknown) => Promise<void> | void> = {}
    const app = { post: (p: string, _a: unknown, h: never) => { handlers[`POST ${p}`] = h }, get: (p: string, _a: unknown, h: never) => { handlers[`GET ${p}`] = h } }
    const claude = { forLead: () => [{ id: 'claude-1', pane: { name: 'Ben L.', paneTitle: 'Frontend', projectName: 'P' }, tool: 'Bash', action: 'ls', stageDeadlineAt: Date.now() + 60_000 }], leadDecide: vi.fn(async () => ({ ok: true, stage: 'decided' })) }
    installApprovalApi(app as never, (() => {}) as never, { approvals: () => claude as unknown as PermissionApprovals, callerSessionId: () => caller,
      ...(review ? { codexReviews: () => review } : { codexReviews: () => { throw new Error('not booted') } }) })
    const call = async (key: string, req: Record<string, unknown>) => { const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }; await handlers[key](req, res); return res }
    return { call, claude }
  }
  it('list: the lead sees Claude prompts and Codex rows together; a Codex row carries the command, the state and its outcomes', async () => {
    const { review, route } = rig()
    await route()
    const res = await api(review, 'lead').call('GET /api/approvals', {})
    const rows = res.json.mock.calls[0][0].approvals
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ id: 'claude-1', tool: 'Bash' })
    expect(rows[1]).toMatchObject({ agent: 'Elina V.', pane: 'Testing', project: 'Roboshop', tool: 'Codex command', action: 'python3 run.py', kind: 'codex-unconfirmed', agentState: 'blocked', blocked: true, outcomes: ['not-blocked', 'to-human'] })
    expect(rows[1].decideBy).toBe(new Date(Date.now() + 180_000).toISOString())
  })
  it('list: another pane sees none of the lead\'s Codex rows; a failing Codex side leaves the Claude rows', async () => {
    const { review, route } = rig()
    await route()
    expect((await api(review, 'someone').call('GET /api/approvals', {})).json.mock.calls[0][0].approvals.map((r: { id: string }) => r.id)).toEqual(['claude-1'])
    expect((await api(null, 'lead').call('GET /api/approvals', {})).json.mock.calls[0][0].approvals).toHaveLength(1)
  })
  it('decide: a Codex id goes to the review, any other id to the Claude path', async () => {
    const { s, review, route } = rig()
    await route()
    const id = review.list()[0].id
    const { call, claude } = api(review, 'lead')
    const refused = await call('POST /api/approvals/:id/decide', { params: { id }, body: { decision: 'allow' } })
    expect(refused.status).toHaveBeenCalledWith(400)
    const ok = await call('POST /api/approvals/:id/decide', { params: { id }, body: { decision: 'not-blocked' } })
    expect(ok.json).toHaveBeenCalledWith({ ok: true, outcome: 'not-blocked' })
    expect(claude.leadDecide).not.toHaveBeenCalled()
    await call('POST /api/approvals/:id/decide', { params: { id: 'claude-1' }, body: { decision: 'allow' } })
    expect(claude.leadDecide).toHaveBeenCalledWith('claude-1', 'lead', 'allow', undefined)
    expect(s.human).toEqual([])
  })
})

// 727 (BirdBite's lead, 30 Nov): a pane whose own word is "Action Required" waits for a HUMAN click. Its row is never the
// lead's to call not-blocked; a row whose pane's own report says the turn is over is stale and leaves the list.
describe('727: the pane\'s own word decides', () => {
  const word = { now: null as null | 'human' | 'resting' }
  beforeEach(() => { word.now = null })
  it('an "Action Required" pane is never offered not-blocked: its row leaves the lead and goes to the human, and a late decide hears why', async () => {
    const { s, review, route } = rig({ paneWord: () => word.now })
    await route()
    const id = review.list()[0].id
    word.now = 'human'
    expect(review.forLead('lead')).toEqual([])
    expect(s.human).toEqual(['call:1'])
    const late = review.decide(id, 'lead', 'not-blocked', 'it is moving')
    expect(late).toMatchObject({ ok: false, status: 409 })
    expect((late as { error: string }).error).toMatch(/Action Required.*human click.*nothing for you to decide/)
    expect(s.human).toEqual(['call:1'])
  })
  it('not-blocked on a row whose pane has just turned "Action Required" is refused and hands it to the human at once', async () => {
    const { s, review, route } = rig({ paneWord: () => word.now })
    await route()
    const id = review.list()[0].id
    word.now = 'human'
    expect(review.decide(id, 'lead', 'not-blocked', '')).toMatchObject({ ok: false, status: 409 })
    expect(s.human).toEqual(['call:1'])
    expect(review.list()).toEqual([])
  })
  it('to-human on such a row still works (the human has it either way), once', async () => {
    const { s, review, route } = rig({ paneWord: () => word.now })
    await route()
    const id = review.list()[0].id
    word.now = 'human'
    expect(review.decide(id, 'lead', 'to-human', 'it waits for a click')).toEqual({ ok: true, outcome: 'to-human' })
    expect(s.human).toHaveLength(1)
  })
  it('the pane turns "Action Required" while its owner is looked up: no row is opened, the human has it', async () => {
    let release: (v: typeof lead) => void = () => {}
    const { s, review, route } = rig({ paneWord: () => word.now, owner: () => new Promise((r) => { release = r }) })
    const routed = route()
    word.now = 'human'
    release(lead)
    expect(await routed).toBe(true)
    expect(review.list()).toEqual([])
    expect(s.lines).toEqual([])
    expect(s.human).toEqual(['call:1'])
  })
  it('a stale row clears when the pane moves: its own report says the turn is over; the request itself is untouched', async () => {
    const { s, review, route } = rig({ paneWord: () => word.now })
    await route()
    expect(review.forLead('lead')).toHaveLength(1)
    word.now = 'resting'
    expect(review.forLead('lead')).toEqual([])
    expect(s.human).toEqual([])
    expect(s.pending.has('call:1')).toBe(true)
  })
  it('a reviewer still deciding (no word) keeps the row, as before', async () => {
    const { review, route } = rig({ paneWord: () => word.now })
    await route()
    expect(review.forLead('lead')).toHaveLength(1)
  })
})
