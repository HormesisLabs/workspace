import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createJudgeCard, getJudgeCard, __setJudgeStorePathsForTest } from './judge-store'

/**
 * 489 (25 Oct 03:45, release322): BirdBite's blocking release card (3731db12, then v2 720afa9a) came back `expired` on
 * create and never reached the founder. Its pane, 388860c3, had a learned (agent × judge) "Not a question" rule from
 * 24 Oct 17:03:27Z: two clicks, 0.8 s apart, on that agent's two stale design picks. The agent was told the card was
 * "decided by the human". Through the real judge service and store and the real learn path, with the rule as it sits
 * in the founder's settings.json.
 */
const PANE = '388860c3-25f1-4563-8356-ca9794835862'
const RULE = { agent: `pane:${PANE}`, kind: 'judge:judge-card', at: Date.parse('2026-10-24T17:03:27.850Z') }
const h = vi.hoisted(() => ({ dir: '', resolved: vi.fn(), toasts: vi.fn(), learned: [] as Array<{ agent: string; kind: string; at?: number }> }))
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
const provenance = (paneId: string) => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, agentName: 'Isaac Y. (2)', provider: 'claude', group: 'Lead', projectId: 'birdbite', projectName: 'BirdBite', runId: null, nodeId: null, cwd: h.dir, git: null })
vi.mock('./agent-provenance', () => ({
  callerProvenance: async (c: { paneId: string }) => provenance(c.paneId),
  callerScope: () => ({ roots: [h.dir], home: h.dir, userData: h.dir }),
}))

const { postJudgeCard, judgeGate } = await import('./judge-service')
const { learnNotAQuestion } = await import('./needs-you-reroute')
const { judgeNotAsk } = await import('../../shared/needs-you-class')
const { formatJudgeLine } = await import('../../shared/judge')

const RELEASE = {
  title: '"AI says" chips + two review-screen hotfixes', question: 'Ship the chips release?', key: 'chips-release-20261025', blocking: true,
  artifacts: [{ kind: 'markdown', text: 'A chips / B keyboard / C bill floor' }], choices: { approve: false, reject: false, pick: ['Ship all', 'Ship A only', 'Ship B + C', 'Hold'] },
}
const caller = { paneId: PANE, tabId: `t-${PANE}`, projectId: 'birdbite', cwd: '' }
const stalePick = (key: string) => createJudgeCard(() => h.dir, {
  title: 'Review queue filter + sort: pick a design option', question: 'Which option?', artifacts: [],
  choices: { approve: false, reject: false, pick: ['A', 'B'] }, commentRequired: false, blocking: false, key, supersedes: null, expiresAt: null,
  provenance: provenance(PANE) as never, scope: { roots: [h.dir], home: h.dir, userData: h.dir }, now: new Date().toISOString(),
}).card

beforeEach(() => {
  h.dir = mkdtempSync(join(tmpdir(), 'hw-489-judge-')); caller.cwd = h.dir
  __setJudgeStorePathsForTest(join(h.dir, 'cards.json'), join(h.dir, 'artifacts'))
  h.resolved.mockClear(); h.toasts.mockClear(); h.learned.length = 0
})
afterEach(() => { __setJudgeStorePathsForTest(null, null); rmSync(h.dir, { recursive: true, force: true }) })

describe('489: a learned rule never withdraws a judge card', () => {
  it("today's case: the blocking release card from a pane with the 24 Oct rule stays pending and reaches Needs you", async () => {
    h.learned.push(RULE)
    const r = await postJudgeCard(RELEASE, caller)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.card.state).toBe('pending')
    expect(JSON.stringify(r.card.audit)).not.toContain('withdrawn')
    expect(h.toasts).toHaveBeenCalled()
    expect(judgeGate(r.card).status).toBe('pending')
  })

  it("the founder's click on a stale pick withdraws THAT card, learns nothing, and the next card still asks", async () => {
    const old = stalePick('queue-filter-sort-options')
    const notAsk = judgeNotAsk(old)!
    expect(await learnNotAQuestion(notAsk.action, vi.fn())).toBe(true)
    expect(getJudgeCard(() => h.dir, old.id)!.state).toBe('expired')
    expect(h.learned).toEqual([])
    h.toasts.mockClear()
    const r = await postJudgeCard(RELEASE, caller)
    expect(r.ok && r.card.state).toBe('pending')
    expect(h.toasts).toHaveBeenCalled()
  })
})

describe('489 (b): a withdrawn card tells its poster the truth', () => {
  it('the reply line says withdrawn, with the reason, never "decided by the human"', async () => {
    const old = stalePick('queue-filter-sort-options-r2')
    await learnNotAQuestion(judgeNotAsk(old)!.action, vi.fn())
    const card = getJudgeCard(() => h.dir, old.id)!
    const line = formatJudgeLine(card)
    expect(line).toContain('decision=withdrawn')
    expect(line).toContain('Not a question')
    expect(line).not.toContain('decided by the human')
  })

  it('judge.get / await carry the withdrawal reason next to the expired gate status', async () => {
    const old = stalePick('queue-filter-sort-options-r3')
    await learnNotAQuestion(judgeNotAsk(old)!.action, vi.fn())
    const gate = judgeGate(getJudgeCard(() => h.dir, old.id)!)
    expect(gate.status).toBe('expired')
    expect(gate.withdrawn).toContain('Not a question')
  })

  it('a card that simply expired says expired, with no withdrawal', () => {
    const line = formatJudgeLine({ id: 'c1', key: null, version: 1, title: 't', decision: null, state: 'expired', audit: [{ event: 'expired', at: '2026-10-25T01:00:00.000Z' }] } as never)
    expect(line).toContain('decision=expired')
    expect(line).not.toContain('withdrawn')
  })
})
