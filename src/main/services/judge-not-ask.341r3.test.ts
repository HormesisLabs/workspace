import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createJudgeCard, getJudgeCard, __setJudgeStorePathsForTest } from './judge-store'

/**
 * 341 r3 (the agent, r2 verdict on P2): every pending judge card is a Needs-you row (home-work-model `judgeWorkRows`),
 * so "Not a question" on one must RETIRE the card, not only render a button and close its toast. Through the real judge
 * service and store and the real learn path: the card is withdrawn (expired, notice cleared, the agent told why), and
 * another agent's card is untouched. 489 (the agent, 25 Oct) overturns the rest of r3: a card is an explicit ask, so the
 * click learns nothing and a later card from the same agent still asks (judge-learned.489.test.ts has today's case).
 */
const h = vi.hoisted(() => ({ dir: '', resolved: vi.fn(), toasts: vi.fn(), learned: [] as Array<{ agent: string; kind: string }> }))
vi.mock('electron', () => ({ app: { getPath: () => h.dir }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }))
vi.mock('./toast', () => ({ resolveJudgeNotice: h.resolved, pushToast: h.toasts }))
vi.mock('./surface-service', () => ({ syncJudgeSurface: vi.fn() }))
vi.mock('./pty-manager', () => ({ ptyManager: { restoredApprovalPromptGone: () => false, queueInput: vi.fn() } }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneById: () => null, listActiveAgentPanes: () => [], getTabDomainId: () => undefined } }))
vi.mock('./lead-ownership', () => ({ leadOfPane: () => null }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ judgePosted: vi.fn() }) }))
vi.mock('./settings', () => ({
  getNeedsYouLearnedSync: () => h.learned,
  addNeedsYouLearned: async (r: { agent: string; kind: string }) => { h.learned.push(r) },
}))
const provenance = (paneId: string, agentName: string) => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, agentName, provider: 'claude', group: null, projectId: 'hw', projectName: 'HW', runId: null, nodeId: null, cwd: h.dir, git: null })
vi.mock('./agent-provenance', () => ({
  callerProvenance: async (c: { paneId: string }) => provenance(c.paneId, c.paneId === 'p-nora' ? 'Nora' : 'Kip'),
  callerScope: () => ({ roots: [h.dir], home: h.dir, userData: h.dir }),
}))

const { postJudgeCard, NOT_A_QUESTION_WITHDRAW_REASON } = await import('./judge-service')
const { learnNotAQuestion } = await import('./needs-you-reroute')
// The row's action is the shared one the Needs-you row carries (home-work-model `judgeWorkRows` → `judgeNotAsk`).
const { judgeNotAsk } = await import('../../shared/needs-you-class')

const pending = (paneId: string, agentName: string, key: string) => createJudgeCard(() => h.dir, {
  title: 'Pick the export layout', question: 'Which export layout ships?', artifacts: [],
  choices: { approve: false, reject: false, pick: [] }, commentRequired: false, blocking: true, key, supersedes: null, expiresAt: null,
  provenance: provenance(paneId, agentName) as never, scope: { roots: [h.dir], home: h.dir, userData: h.dir }, now: new Date().toISOString(),
}).card
const press = async (card: ReturnType<typeof pending>) => {
  const notAsk = judgeNotAsk(card)
  expect(notAsk).toBeDefined()
  return learnNotAQuestion(notAsk!.action, vi.fn())
}

beforeEach(() => {
  h.dir = mkdtempSync(join(tmpdir(), 'hw-341r3-judge-'))
  __setJudgeStorePathsForTest(join(h.dir, 'cards.json'), join(h.dir, 'artifacts'))
  h.resolved.mockClear(); h.toasts.mockClear(); h.learned.length = 0
})
afterEach(() => { __setJudgeStorePathsForTest(null, null); rmSync(h.dir, { recursive: true, force: true }) })

describe('341 r3: Not a question retires a judge card', () => {
  it('the pressed card is withdrawn (its row leaves), its notice clears, and the agent is told why', async () => {
    const c = pending('p-nora', 'Nora', 'layout')
    expect(await press(c)).toBe(true)
    const after = getJudgeCard(() => h.dir, c.id)!
    expect(after.state).toBe('expired')
    expect(after.audit.at(-1)?.detail).toContain(NOT_A_QUESTION_WITHDRAW_REASON)
    expect(h.resolved).toHaveBeenCalled()
    // The Needs-you rows are the pending cards (judgeWorkRows): this one is no longer pending, so its row leaves.
  })

  it('489: nothing is learned (a judge card is an explicit ask)', async () => {
    await press(pending('p-nora', 'Nora', 'layout-2'))
    expect(h.learned).toEqual([])
  })

  it("another agent's pending card is untouched", async () => {
    const kip = pending('p-kip', 'Kip', 'kip-1')
    await press(pending('p-nora', 'Nora', 'layout-3'))
    expect(getJudgeCard(() => h.dir, kip.id)!.state).toBe('pending')
  })

  it('489: a later card from the same agent still asks', async () => {
    await press(pending('p-nora', 'Nora', 'layout-4'))
    h.toasts.mockClear()
    const r = await postJudgeCard({ title: 'Pick the icon', question: 'Which icon?', artifacts: [{ kind: 'markdown', text: 'A or B' }], choices: { pick: ['A', 'B'] } }, { paneId: 'p-nora', tabId: 't-p-nora', projectId: 'hw', cwd: h.dir })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.card.state).toBe('pending')
    expect(h.toasts).toHaveBeenCalled()
  })

  it("another agent's later card still asks", async () => {
    await press(pending('p-nora', 'Nora', 'layout-5'))
    h.toasts.mockClear()
    const r = await postJudgeCard({ title: 'Pick the icon', question: 'Which icon?', artifacts: [{ kind: 'markdown', text: 'A or B' }], choices: { pick: ['A', 'B'] } }, { paneId: 'p-kip', tabId: 't-p-kip', projectId: 'hw', cwd: h.dir })
    expect(r.ok && r.card.state).toBe('pending')
    expect(h.toasts).toHaveBeenCalled()
  })
})
