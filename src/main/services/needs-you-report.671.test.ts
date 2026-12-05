import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 671 (PM ruling D1): the asking agent's own OSC 7501 report is read when its ask takes the FOUNDER path, through the real
 * routing (the 555 harness), and only there. A lead's turn-end go-ahead from a run that reports `done` is stamped with the
 * report, and the classifier makes it calm. A run that never reported is not stamped (loud, as before). A worker's
 * question still goes to its lead exactly as before: the report never reaches the question coordinator's path.
 */
const f = {
  panes: [] as any[], receipts: [] as any[], toasts: [] as any[],
  queued: [] as Array<{ sessionId: string; text: string }>,
  reports: {} as Record<string, { state: string; kind?: string; at: number }>,
}
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./permission-coordinator', () => ({ coordinatorEligible: () => false, routePermissionToCoordinator: async () => false }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ agentRelationships: {} }), getAttentionMutesSync: () => [], setAttentionMutes: async () => {} }))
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
  getAgentStates: () => Object.fromEntries(f.panes.map((p) => [p.sessionId, 'awaiting'])),
  getSpawnedAt: () => 1,
  humanKeyAt: () => spoke.at,
  queueInput: (sessionId: string, text: string) => { f.queued.push({ sessionId, text }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) } },
  programStatusOf: (sessionId: string) => f.reports[sessionId],
} }))
vi.mock('./toast', () => ({ pushToast: (p: any) => { f.toasts.push(p) } }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => f.receipts }) }))
vi.mock('./memory', () => ({ memoryRequest: async () => ({}), listContextUpdatesByAuthor: async () => [] }))

import { pushAttributedAgentToast } from './agent-toast-routing'
import { settleQuestionsFor } from './question-coordinator'
import { awaitingToast } from '../../shared/agent-question'
import { classifyNeedsYou } from '../../shared/needs-you-class'

const pane = (paneId: string, over: Partial<{ title: string; group: string | null; spawnedByPaneId: string }> = {}) => ({
  tabId: `t-${paneId}`, paneId, sessionId: `s-${paneId}`, kind: 'claude', displayName: over.title ?? paneId, title: over.title ?? paneId,
  tabTitle: paneId, group: over.group ?? null, domainId: 'hw', lastActivityMs: 1, cwd: '/x', claudeSessionId: null, codexSessionId: null, tabColorId: null,
  ...(over.spawnedByPaneId ? { spawnedByPaneId: over.spawnedByPaneId } : {}),
})
async function turnEnds(sessionId: string, message: string): Promise<void> {
  const toast = awaitingToast(message, 'Claude')
  await pushAttributedAgentToast({
    agentNotice: { sourceEvent: 'claude-hook:stop', sessionId, kind: 'question', turnWait: toast.wait },
    severity: toast.severity, title: toast.title, detail: toast.detail, ttlMs: toast.ttlMs,
  }, sessionId)
}
// Chief of Staff's 20 Nov 05:31Z report, paraphrased: a status report the Stop route reads as a go-ahead.
// Its imperative bullets are what make the whole message "ask" under the 380 r5 rule, as on the founder's 20 Nov item.
const STATUS_REPORT = 'One agent investigates; it only reads. It starts when a slot frees up.\n\n- never remove a folder an agent works in;\n- remove rebuildable things first.\n\nBy 14:00 I will give you one page. Nothing gets deleted until you say go.'
const QUESTION = 'The branch is pushed and the gate is green. Shall I merge it now?'

beforeEach(() => {
  f.panes = [pane('p-cos', { title: 'Chief of Staff', group: 'Lead' }), pane('p-lead', { title: 'Lena T. — PM', group: 'Lead' }), pane('p-worker', { title: 'Kip Z. (3) — Builder', group: 'Backend', spawnedByPaneId: 'p-lead' })]
  f.receipts = []; f.toasts = []; f.queued = []; f.reports = {}
  vi.useFakeTimers()
})
afterEach(() => { spoke.at = Number.MAX_SAFE_INTEGER; settleQuestionsFor('s-p-worker'); spoke.at = undefined; vi.useRealTimers() })

describe('671: the report is read on the founder path, and only there', () => {
  it("a lead's status report read as a go-ahead, its run reporting done: stamped, and calm", async () => {
    f.reports['s-p-cos'] = { state: 'done', at: 1 }
    await turnEnds('s-p-cos', STATUS_REPORT)
    expect(f.toasts).toHaveLength(1)
    const notice = f.toasts[0].agentNotice
    expect(notice.humanRequest?.basis).toBe('founder-route')
    expect(notice.agentReport).toEqual({ state: 'done' })
    expect(classifyNeedsYou(notice)).toMatchObject({ ask: true, kind: 'question', calm: 'osc7501:done' })
  })
  it('the same from a run that never reported: not stamped, loud as before', async () => {
    await turnEnds('s-p-cos', STATUS_REPORT)
    expect(f.toasts).toHaveLength(1)
    expect(f.toasts[0].agentNotice.agentReport).toBeUndefined()
    const v = classifyNeedsYou(f.toasts[0].agentNotice)
    expect(v?.ask && v.calm).toBeFalsy()
  })
  it('a report blocked on a question keeps it loud', async () => {
    f.reports['s-p-cos'] = { state: 'blocked', kind: 'question', at: 1 }
    await turnEnds('s-p-cos', QUESTION)
    const v = classifyNeedsYou(f.toasts[0].agentNotice)
    expect(f.toasts[0].agentNotice.agentReport).toEqual({ state: 'blocked', kind: 'question' })
    expect(v?.ask && v.calm).toBeFalsy()
  })
  it("a worker's question goes to its lead as before, report or not: never stamped, never the founder's", async () => {
    f.reports['s-p-worker'] = { state: 'done', at: 1 }
    await turnEnds('s-p-worker', QUESTION)
    expect(f.queued.some((q) => q.sessionId === 's-p-lead'), JSON.stringify(f.queued)).toBe(true)
    for (const t of f.toasts) {
      expect(t.agentNotice.agentReport).toBeUndefined()
      expect(t.agentNotice.humanRequest?.basis).not.toBe('founder-route')
    }
  })
})
