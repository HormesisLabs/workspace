import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 279 · a WORKER's `workspace.tasks.escalate` reaches its owner first.
 *
 * Measured on 1 Oct (tmp/next191/279-codex-quiet/routes-0110.txt): every worker
 * ask that reached the founder directly was an explicit escalation (the agent,
 * the agent, the agent, the agent) — `attention-routing` sends every escalation to
 * the founder and `questionEligible` refuses any `humanRequest`, so the owner
 * machinery never saw them. Through the REAL emission path
 * (`pushAttributedAgentToast`) and the real coordinator.
 *
 * The escalate call is itself a tool call: the asker's PostToolUse (and often
 * its Stop right after) runs `settleQuestionsFor`. An escalation that closed
 * there would vanish — off the founder's desk and closed for the owner — so
 * the lifetime cases below are the ones that matter most.
 */

const f = {
  panes: [] as any[],
  receipts: [] as any[],
  toasts: [] as any[],
  queued: [] as Array<{ sessionId: string; text: string }>,
  published: [] as Array<{ recipientId: string; requestKey: string; content: string }>,
  relations: {} as Record<string, string>,
  records: [] as Array<{ recipientId: string; requestKey: string; content: string; status: string }>,
}

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./permission-coordinator', () => ({ coordinatorEligible: () => false, routePermissionToCoordinator: async () => false }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ agentRelationships: f.relations }), getAttentionMutesSync: () => [], setAttentionMutes: async () => {} }))
vi.mock('./toast-actions', () => ({ registerToastActionPrefix: () => () => {} }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => f.panes,
  findPaneBySessionId: (id: string) => { const p = f.panes.find((x) => x.sessionId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, paneKind: 'claude', sessionId: p.sessionId, userTitle: p.title } } : undefined },
  findPaneById: (id: string) => { const p = f.panes.find((x) => x.paneId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, sessionId: p.sessionId } } : undefined },
  getTabDisplayName: (id: string) => id,
} }))
const spoke = vi.hoisted(() => ({ at: undefined as number | undefined }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  listSessions: () => f.panes.map((p) => ({ id: p.sessionId, lastHumanInputAt: 0 })),
  // The asker carries on working after escalating: a question would be "moved on"; an escalation is not.
  getAgentStates: () => Object.fromEntries(f.panes.map((p) => [p.sessionId, 'working'])),
  getSpawnedAt: () => 1,
  humanKeyAt: () => spoke.at,
  queueInput: (sessionId: string, text: string) => { f.queued.push({ sessionId, text }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) } },
} }))
vi.mock('./toast', () => ({ pushToast: (p: any) => { f.toasts.push(p) } }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => f.receipts }) }))
vi.mock('./memory', () => ({
  memoryRequest: async (r: any) => { f.published.push({ recipientId: r.params.recipientId, requestKey: r.params.requestKey, content: r.params.content }); return {} },
  listContextUpdatesByAuthor: async () => f.records,
}))

import { pushAttributedAgentToast } from './agent-toast-routing'
import { answerQuestion, questionsForOwner, settleQuestionsFor } from './question-coordinator'
import { OWNER_ANSWER_WINDOW_MS } from '../../shared/question-routing'

const pane = (paneId: string, over: Partial<{ title: string; group: string | null }> = {}) => ({
  tabId: `t-${paneId}`, paneId, sessionId: `s-${paneId}`, kind: 'claude', displayName: over.title ?? paneId, title: over.title ?? paneId,
  tabTitle: paneId, group: over.group ?? null, domainId: 'roboshop', lastActivityMs: 1,
  cwd: '/x', claudeSessionId: null, codexSessionId: null, tabColorId: null,
})
const delegated = (from: string, to: string) => ({ at: 10, status: 'delivered', kind: 'delegation', source: { paneId: from, sessionId: `s-${from}` }, target: { paneId: to, sessionId: `s-${to}` } })

/** Route as /api/tasks/escalate does; resolves what `onHeld` reported (undefined = founder path). */
async function push(payload: Parameters<typeof pushAttributedAgentToast>[0], sessionId: string): Promise<{ heldBy: string; note: string } | undefined> {
  let held: { heldBy: string; note: string } | undefined
  // 489: the route also hears a suppression; only a hold is a hold.
  await pushAttributedAgentToast(payload, sessionId, undefined, undefined, undefined, (h) => { if (!('suppressed' in h)) held = h })
  return held
}

/** The exact payload api-server's /api/tasks/escalate builds (341: stamped, with the need the agent declared). */
const escalate = (title: string, incidentId = 'inc-1') => ({
  severity: 'warn' as const, ttlMs: 0, title: 'Needs you · Roboshop', detail: title,
  agentNotice: { kind: 'question' as const, incidentId, sourceEvent: 'tasks-escalate', needsYou: { ask: 'escalation' as const, need: 'decision' as const }, humanRequest: { basis: 'explicit-escalation' as const, reason: title } },
})
const loud = () => f.toasts.filter((t) => !t.quiet)

beforeEach(() => {
  f.panes = [pane('p-lena', { title: 'Lena D.' }), pane('p-pm', { title: 'PM Roboshop Claude', group: 'Lead' })]
  f.receipts = [delegated('p-pm', 'p-lena')]
  f.toasts = []; f.queued = []; f.published = []; f.relations = {}; f.records = []
  vi.useFakeTimers()
})
afterEach(async () => {
  // Close anything still open so module state never leaks between cases.
  for (const q of [...questionsForOwner('p-pm')]) await answerQuestion(q.id, 'done', 'test')
  vi.useRealTimers()
})

describe('279: a worker escalation goes to its owner first', () => {
  it('the owner holds it: answerable item + "[escalation]" line; the founder gets only a quiet row; the caller is told who has it', async () => {
    const held = await push(escalate('Demo calendar: two rooms are free, which should I book?'), 's-p-lena')
    expect(held).toMatchObject({ heldBy: 'PM Roboshop Claude' })
    expect(held!.note).toMatch(/30 min/)
    expect(loud()).toEqual([])
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].agentNotice.questionCoordinator).toMatchObject({ paneId: 'p-pm', stage: 'waiting' })
    expect(f.published.map((p) => p.recipientId)).toEqual(['pane:p-pm'])
    expect(JSON.parse(f.published[0].content)).toMatchObject({ kind: 'escalation', status: 'waiting-on-you', from: 'Lena D.' })
    expect(f.queued).toHaveLength(1)
    expect(f.queued[0]).toMatchObject({ sessionId: 's-p-pm' })
    expect(f.queued[0].text).toMatch(/^\[escalation\] Lena D\. escalated to the founder: Demo calendar: two rooms/)
    expect(questionsForOwner('p-pm')).toHaveLength(1)
  })

  it("survives the asker's own tool boundary and turn end (the escalate call itself)", async () => {
    await push(escalate('pick the plan'), 's-p-lena')
    settleQuestionsFor('s-p-lena')
    expect(questionsForOwner('p-pm')).toHaveLength(1)
  })

  it('a later plain question from the same pane does not close it, and two incidents are two items', async () => {
    await push(escalate('first', 'inc-a'), 's-p-lena')
    await push(escalate('second', 'inc-b'), 's-p-lena')
    await pushAttributedAgentToast({ severity: 'warn', title: 'Lena D. needs your answer', detail: 'A or B?', ttlMs: 0 }, 's-p-lena', 'question')
    expect(questionsForOwner('p-pm').map((q) => q.question).sort()).toEqual(['A or B?', 'first', 'second'])
    // A retry of the SAME incident replaces its item instead of adding one.
    await push(escalate('second, retried', 'inc-b'), 's-p-lena')
    expect(questionsForOwner('p-pm').map((q) => q.question).sort()).toEqual(['A or B?', 'first', 'second, retried'])
  })

  it('unanswered past the owner window it reaches the founder, loud and sticky, still an escalation', async () => {
    await push(escalate('pick the plan'), 's-p-lena')
    // At the first nudge the asker is still WORKING (it carried on after escalating): still the owner's, nudged again.
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 1000)
    expect(loud()).toEqual([])
    expect(questionsForOwner('p-pm')).toHaveLength(1)
    expect(f.queued.at(-1)!.text).toMatch(/^\[escalation\] \(still unanswered\) Lena D\./)
    await vi.advanceTimersByTimeAsync(OWNER_ANSWER_WINDOW_MS)
    expect(loud()).toHaveLength(1)
    expect(loud()[0]).toMatchObject({ ttlMs: 0 })
    expect(loud()[0].agentNotice).toMatchObject({ humanRequest: { basis: 'explicit-escalation' }, questionCoordinator: { stage: 'handed-to-human' } })
    expect(loud()[0].detail).toMatch(/PM Roboshop Claude has not answered in 30 min/)
    expect(questionsForOwner('p-pm')).toEqual([])
  })

  it('389: the hand-over says who decided it: the window (workspace) or the owner itself (questions.toHuman)', async () => {
    const { handToHuman } = await import('./question-coordinator')
    await push(escalate('pick the plan'), 's-p-lena')
    await vi.advanceTimersByTimeAsync(OWNER_ANSWER_WINDOW_MS)
    expect(loud().at(-1)!.agentNotice.questionCoordinator).toMatchObject({ stage: 'handed-to-human', handedBy: 'workspace' })
    await push(escalate('pick the vendor', 'vendor-1'), 's-p-lena')
    const mine = questionsForOwner('p-pm')[0]
    expect((await handToHuman(mine.id, 'a business call', mine.owner.name)).ok).toBe(true)
    expect(loud().at(-1)!.agentNotice.questionCoordinator).toMatchObject({ stage: 'handed-to-human', handedBy: 'owner' })
  })

  it('is never dropped: if the asking pane closes, the next clock tick gives it to the founder', async () => {
    await push(escalate('pick the plan'), 's-p-lena')
    f.panes = f.panes.filter((p) => p.paneId !== 'p-lena')
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 1000)
    expect(loud()).toHaveLength(1)
    expect(loud()[0].detail).toMatch(/pane closed before PM Roboshop Claude answered/)
  })

  it('389 r2: a plain QUESTION whose asking pane closes while its lead holds it is not dropped: the clock gives it to the founder, unsent (so its lead takes it back to hold)', async () => {
    const question = { severity: 'warn' as const, title: 'Lena D. needs your answer', detail: 'A or B?', ttlMs: 0 }
    await pushAttributedAgentToast(question, 's-p-lena', 'question')
    expect(questionsForOwner('p-pm')).toHaveLength(1)
    f.panes = f.panes.filter((p) => p.paneId !== 'p-lena')
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 1000)
    expect(loud()).toHaveLength(1)
    expect(loud()[0].detail).toMatch(/A or B\?.*Lena D\.'s pane closed before PM Roboshop Claude answered/)
    expect(loud()[0].agentNotice).toMatchObject({ kind: 'question', sessionId: 's-p-lena', questionCoordinator: { paneId: 'p-pm', stage: 'handed-to-human', handedBy: 'workspace' } })
    expect(questionsForOwner('p-pm')).toEqual([])
    // 397: an asker that is open and working (a turn Workspace started) has NOT moved on: its lead still holds the question.
    f.panes = [pane('p-lena', { title: 'Lena D.' }), pane('p-pm', { title: 'PM Roboshop Claude', group: 'Lead' })]
    f.toasts = []
    await pushAttributedAgentToast({ ...question, detail: 'C or D?' }, 's-p-lena', 'question')
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 1000)
    expect(loud()).toEqual([])
    expect(questionsForOwner('p-pm').map((q) => q.question)).toEqual(['C or D?'])
    // The human speaking in its pane is what means it moved on: closed quietly at the next clock tick.
    spoke.at = Date.now()
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 1000)
    spoke.at = undefined
    expect(loud()).toEqual([])
    expect(questionsForOwner('p-pm')).toEqual([])
  })

  it('the owner answers it into the asking pane', async () => {
    await push(escalate('pick the plan'), 's-p-lena')
    const [q] = questionsForOwner('p-pm')
    expect(await answerQuestion(q.id, 'plan B', 'PM Roboshop Claude')).toMatchObject({ ok: true })
    expect(f.queued.at(-1)).toEqual({ sessionId: 's-p-lena', text: '[answer from PM Roboshop Claude] plan B' })
    expect(loud()).toEqual([])
  })
})

describe('279: what still goes straight to the founder', () => {
  it("a LEAD's escalation", async () => {
    const held = await push(escalate('press Enter in the builder pane'), 's-p-pm')
    expect(held).toBeUndefined()
    expect(f.published).toEqual([])
    expect(loud()).toHaveLength(1)
    expect(loud()[0].attention).toMatchObject({ to: 'founder', rule: 'lead-escalation' })
  })

  it('no lead to skip, no "skipped the lead": a lead\'s own secret ask keeps today\'s card', async () => {
    await push(escalate('Provide the demo API key for the sample calendar'), 's-p-pm')
    expect(loud()).toHaveLength(1)
    expect(loud()[0].detail).not.toMatch(/skipped the lead/)
    expect(loud()[0].attention).toMatchObject({ to: 'founder', rule: 'lead-escalation' })
  })

  it('a worker with no owner', async () => {
    f.panes = [pane('p-solo', { title: 'Solo' })]; f.receipts = []
    expect(await push(escalate('only you can'), 's-p-solo')).toBeUndefined()
    expect(f.published).toEqual([])
    expect(loud()).toHaveLength(1)
    expect(loud()[0].attention).toMatchObject({ to: 'founder', rule: 'escalation' })
  })

  it('an ask that is his by subject (money)', async () => {
    expect(await push(escalate('approve the $400 per month spend on the paid screen'), 's-p-lena')).toBeUndefined()
    expect(f.published).toEqual([])
    expect(loud()).toHaveLength(1)
  })

  // r2 (the agent): asks only the founder can act on are never held by the lead.
  it("A sample credential request reaches the founder directly, saying why it skipped her lead", async () => {
    expect(await push(escalate('Provide the demo API key for the sample calendar'), 's-p-lena')).toBeUndefined()
    expect(f.published).toEqual([])
    expect(f.queued).toEqual([])
    expect(questionsForOwner('p-pm')).toEqual([])
    expect(loud()).toHaveLength(1)
    expect(loud()[0]).toMatchObject({ ttlMs: 0 })
    expect(loud()[0].agentNotice).toMatchObject({ humanRequest: { basis: 'explicit-escalation' } })
    expect(loud()[0].agentNotice.questionCoordinator).toBeUndefined()
    // 341 (4): the detail is the ask; why it skipped the lead rides on attention.why.
    expect(loud()[0].detail).toBe('Provide the demo API key for the sample calendar')
    expect(loud()[0].attention.why).toBe('it needs a secret or credential: only you have it, so it skipped the lead')
    expect(loud()[0].attention).toMatchObject({ to: 'founder', rule: 'founder-only:secret' })
  })

  it.each([
    ['money', 'Check paid access for a demo calendar: payment overdue'],
    ['legal', 'Accept the new Apple Developer Program license agreement'],
    ['real-world', 'Call the customer back about the broken export'],
    ['publish', 'OK to deploy v41 to production?'],
  ])('a %s ask skips the lead: %s', async (_kind, ask) => {
    expect(await push(escalate(ask), 's-p-lena')).toBeUndefined()
    expect(f.published).toEqual([])
    expect(loud()).toHaveLength(1)
    expect(loud()[0].detail).toBe(ask) // 341 (4)
    expect(loud()[0].attention.why).toMatch(/skipped the lead$/)
  })

  it('a pane the human talks to directly', async () => {
    f.relations = { 'pane:p-lena': 'user' }
    expect(await push(escalate('pick the plan'), 's-p-lena')).toBeUndefined()
    expect(f.published).toEqual([])
    expect(loud()).toHaveLength(1)
  })
})

/**
 * 279 r3 · verdict F4/F5: "an escalation is never dropped" also holds across an app restart and when
 * its owner pane goes away right after taking it. (Verifier probes G and F, tmp/next191/279-codex-quiet/verify-r2.)
 */
describe('279 r3: an escalation outlives its owner pane', () => {
  /** A fresh coordinator, as after an app restart (recovery runs once per process). */
  async function restart() {
    vi.resetModules()
    return import('./question-coordinator')
  }
  const record = (over: Record<string, unknown> = {}, id = 'q-g') => ({
    recipientId: 'pane:p-pm', requestKey: `question:${id}`, status: 'pending',
    content: JSON.stringify({ status: 'waiting-on-you', kind: 'escalation', questionId: id, from: 'Lena D.', askerPaneId: 'p-lena',
      askerSessionId: 's-p-lena', question: 'Which export run do I keep?', askedAt: Date.now(), nudges: 0, ownerName: 'PM Roboshop Claude', ...over }),
  })

  it('the held record names its owner, so a restart that loses that pane can still say who had it', async () => {
    await push(escalate('Which export run do I keep?', 'inc-name'), 's-p-lena')
    const waiting = f.published.find((p) => /^question:[^:]+$/.test(p.requestKey))
    expect(JSON.parse(waiting!.content)).toMatchObject({ kind: 'escalation', ownerName: 'PM Roboshop Claude' })
  })
  it('restart, its lead did not come back, no other owner (probe G): one loud card for the founder at once', async () => {
    f.records = [record()]
    f.panes = f.panes.filter((p) => p.paneId !== 'p-pm')
    const c = await restart()
    await c.recoverQuestions()
    expect(loud()).toHaveLength(1)
    expect(loud()[0].ttlMs).toBe(0)
    expect(loud()[0].detail).toContain('PM Roboshop Claude is no longer open')
    expect(loud()[0].agentNotice.questionCoordinator.stage).toBe('handed-to-human')
    expect(f.published.some((p) => p.requestKey === 'question:q-g:handed-to-human')).toBe(true)
    await vi.advanceTimersByTimeAsync(31 * 60_000)
    expect(loud()).toHaveLength(1)
  })
  it('an older record without the owner name still reaches the founder ("its lead")', async () => {
    f.records = [record({ ownerName: undefined })]
    f.panes = f.panes.filter((p) => p.paneId !== 'p-pm')
    const c = await restart()
    await c.recoverQuestions()
    expect(loud()).toHaveLength(1)
    expect(loud()[0].detail).toContain('its lead is no longer open')
  })
  it('restart, its lead did not come back but another owner did: that owner holds it, no founder card', async () => {
    f.records = [record()]
    f.panes = [pane('p-lena', { title: 'Lena D.' }), pane('p-chief', { title: 'Chief Roboshop', group: 'Lead' })]
    f.receipts = [delegated('p-chief', 'p-lena')]
    const c = await restart()
    await c.recoverQuestions()
    expect(loud()).toHaveLength(0)
    expect(c.questionsForOwner('p-chief').map((q) => q.id)).toEqual(['q-g'])
    for (const q of c.questionsForOwner('p-chief')) await c.answerQuestion(q.id, 'done', 'test')
  })
  it('restart, the asking pane did not come back: the founder gets it (never dropped)', async () => {
    f.records = [record()]
    f.panes = f.panes.filter((p) => p.paneId !== 'p-lena')
    const c = await restart()
    await c.recoverQuestions()
    expect(loud()).toHaveLength(1)
    expect(loud()[0].detail).toContain("Lena D.'s pane did not come back after the restart")
  })
  it('389 r2: restart, a plain QUESTION whose asking pane did not come back is not dropped: the founder gets it, unsent', async () => {
    f.records = [record({ kind: undefined })]
    f.panes = f.panes.filter((p) => p.paneId !== 'p-lena')
    const c = await restart()
    await c.recoverQuestions()
    expect(loud()).toHaveLength(1)
    expect(loud()[0].detail).toContain("Lena D.'s pane did not come back after the restart")
    expect(loud()[0].agentNotice.questionCoordinator).toMatchObject({ stage: 'handed-to-human', handedBy: 'workspace' })
  })
  it('a plain QUESTION whose owner did not come back is unchanged (192): not restored, no card', async () => {
    f.records = [record({ kind: undefined })]
    f.panes = f.panes.filter((p) => p.paneId !== 'p-pm')
    const c = await restart()
    await c.recoverQuestions()
    expect(loud()).toHaveLength(0)
  })
  // 397: on 10 Oct 10:49 the first release287 boot handed 181 questions to the founder in one minute, asked since 22 Sep:
  // closes that older builds never recorded ("the asking agent moved on"), read as unanswered because their panes were gone.
  const stamp = (at: number) => ({ recipientId: 'workspace:question-router', requestKey: `boot:${at}`, status: 'available', content: 'question recovery ran' })
  const gonePlain = (askedAt: number, id: string) => record({ kind: undefined, askedAt }, id)
  it('397: a plain question asked BEFORE the previous restart, with no closing record, is not raised again; its close is recorded', async () => {
    const day = 24 * 60 * 60_000
    f.records = [stamp(Date.now() - 2 * day), stamp(Date.now() - 3 * 60 * 60_000), gonePlain(Date.now() - 18 * day, 'q-sep'), gonePlain(Date.now() - 4 * 60 * 60_000, 'q-yesterday')]
    f.panes = f.panes.filter((p) => p.paneId !== 'p-lena')
    const c = await restart()
    await c.recoverQuestions()
    expect(loud()).toEqual([])
    const closed = f.published.filter((p) => p.requestKey.endsWith(':closed'))
    expect(closed.map((p) => p.requestKey).sort()).toEqual(['question:q-sep:closed', 'question:q-yesterday:closed'])
    expect(JSON.parse(closed[0].content)).toMatchObject({ status: 'closed', from: 'Lena D.', askerPaneId: 'p-lena', question: 'Which export run do I keep?', why: expect.stringContaining('before the previous restart') })
    expect(closed.every((p) => p.recipientId === 'pane:p-pm')).toBe(true)
  })
  it('397: one asked SINCE the previous restart is still unanswered: the founder gets it (389 r2 unchanged)', async () => {
    f.records = [stamp(Date.now() - 3 * 60 * 60_000), gonePlain(Date.now() - 60 * 60_000, 'q-new')]
    f.panes = f.panes.filter((p) => p.paneId !== 'p-lena')
    const c = await restart()
    await c.recoverQuestions()
    expect(loud()).toHaveLength(1)
    expect(loud()[0].detail).toContain("Lena D.'s pane did not come back after the restart")
  })
  it('397: with no stamp yet (the first boot of a build that writes them) recovery reaches back one day, not to September', async () => {
    const { LEGACY_RECOVERY_REACH_MS } = await import('./question-coordinator')
    f.records = [gonePlain(Date.now() - LEGACY_RECOVERY_REACH_MS - 60_000, 'q-old'), gonePlain(Date.now() - LEGACY_RECOVERY_REACH_MS + 60_000, 'q-recent')]
    f.panes = f.panes.filter((p) => p.paneId !== 'p-lena')
    const c = await restart()
    await c.recoverQuestions()
    expect(loud()).toHaveLength(1)
    expect(f.published.filter((p) => p.requestKey.endsWith(':closed')).map((p) => p.requestKey)).toEqual(['question:q-old:closed'])
  })
  it('397: the replay of 10 Oct: 181 unrecorded closes since 22 Sep and no stamp: nobody is alerted', async () => {
    const day = 24 * 60 * 60_000
    f.records = Array.from({ length: 181 }, (_, i) => gonePlain(Date.now() - 2 * day - i * 2 * 60 * 60_000, `q-${i}`))
    f.panes = f.panes.filter((p) => p.paneId !== 'p-lena')
    const c = await restart()
    await c.recoverQuestions()
    expect(loud()).toEqual([])
    expect(f.toasts).toEqual([])
  })
  it('397: every recovery leaves its stamp, and a question with a "closed" record stays closed', async () => {
    f.records = [gonePlain(Date.now() - 60_000, 'q-c'), { recipientId: 'pane:p-pm', requestKey: 'question:q-c:closed', status: 'available', content: '{}' }]
    f.panes = f.panes.filter((p) => p.paneId !== 'p-lena')
    const before = Date.now()
    const c = await restart()
    await c.recoverQuestions()
    expect(loud()).toEqual([])
    const stamps = f.published.filter((p) => /^boot:\d+$/.test(p.requestKey))
    expect(stamps).toHaveLength(1)
    expect(Number(stamps[0].requestKey.slice(5))).toBeGreaterThanOrEqual(before)
    expect(stamps[0].recipientId).toBe('workspace:question-router')
  })
  it('397: an ESCALATION is never dropped, however old (279 r3 unchanged)', async () => {
    f.records = [stamp(Date.now() - 60 * 60_000), record({ askedAt: Date.now() - 20 * 24 * 60 * 60_000 }, 'q-esc')]
    f.panes = f.panes.filter((p) => p.paneId !== 'p-lena')
    const c = await restart()
    await c.recoverQuestions()
    expect(loud()).toHaveLength(1)
  })
  it('its lead closes 1 s after taking it (probe F): the founder has it within a minute, not at the 15-min nudge', async () => {
    const { ESCALATION_OWNER_WATCH_MS } = await import('./question-coordinator')
    expect(ESCALATION_OWNER_WATCH_MS).toBe(60_000)
    await push(escalate('Which export run do I keep?', 'inc-f'), 's-p-lena')
    expect(loud()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1_000)
    f.panes = f.panes.filter((p) => p.paneId !== 'p-pm')
    await vi.advanceTimersByTimeAsync(ESCALATION_OWNER_WATCH_MS)
    expect(loud()).toHaveLength(1)
    expect(loud()[0].detail).toContain('PM Roboshop Claude is no longer open')
  })
  it('a lead that stays open is not disturbed by the watch: no extra relay before the 15-min nudge', async () => {
    await push(escalate('Which export run do I keep?', 'inc-stay'), 's-p-lena')
    const relays = f.queued.length
    await vi.advanceTimersByTimeAsync(14 * 60_000)
    expect(f.queued).toHaveLength(relays)
    expect(loud()).toHaveLength(0)
  })
})

describe('341 r2 (verdict P1): a declared founder-only need skips the lead, whatever the text says', () => {
  const declared = (need: string, text = 'Please handle item 42', incidentId = `inc-${need}`) => {
    const p = escalate(text, incidentId)
    return { ...p, agentNotice: { ...p.agentNotice, needsYou: { ask: 'escalation' as const, need: need as never } } }
  }

  for (const need of ['secret', 'payment', 'legal', 'real-world', 'publish']) {
    it(`need: ${need} with neutral text reaches the founder at once, saying why it skipped the lead`, async () => {
      const held = await push(declared(need), 's-p-lena')
      expect(held).toBeUndefined()
      expect(questionsForOwner('p-pm')).toHaveLength(0)
      expect(f.queued).toHaveLength(0)
      expect(loud()).toHaveLength(1)
      expect(loud()[0].attention).toMatchObject({ to: 'founder', rule: expect.stringMatching(/^founder-only:/) })
      expect(loud()[0].attention.why).toMatch(/skipped the lead/)
    })
  }

  it('need: decision with neutral text still goes to the owner first', async () => {
    expect(await push(declared('decision'), 's-p-lena')).toMatchObject({ heldBy: 'PM Roboshop Claude' })
    expect(loud()).toEqual([])
  })

  it('need: review with neutral text still goes to the owner first', async () => {
    expect(await push(declared('review'), 's-p-lena')).toMatchObject({ heldBy: 'PM Roboshop Claude' })
    expect(loud()).toEqual([])
  })

  it('need: decision whose text asks for a secret still reaches the founder (prose is the fallback)', async () => {
    const held = await push(declared('decision', 'Paste the Stripe live secret key so I can finish the payout job'), 's-p-lena')
    expect(held).toBeUndefined()
    expect(loud()[0]?.attention).toMatchObject({ to: 'founder', rule: expect.stringMatching(/^founder-only:/) })
  })
})
