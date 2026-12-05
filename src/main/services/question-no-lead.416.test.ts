import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 416, through the REAL emission path (`pushAttributedAgentToast`, the 380 harness): a worker's question in a project with
 * NO lead pane was a quiet board item addressed to nobody (`intendedResponder` unknown, so never a Needs-you row) while
 * its pane read `awaiting` and wore a hand. It is now the founder's ask: addressed to him, sticky, not quiet. A stated
 * wait from the same worker stays unfiled (380).
 */
const f = {
  panes: [] as any[], receipts: [] as any[], toasts: [] as any[],
  queued: [] as Array<{ sessionId: string; text: string }>,
  published: [] as Array<{ recipientId: string; requestKey: string; content: string }>,
  log: [] as string[],
}
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (m: string) => { f.log.push(m) }, warn: () => {} }) }))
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
  // 397: a question closes at its asker's boundary only when the human spoke there; the clean-up below says he did.
  humanKeyAt: () => spoke.at,
  queueInput: (sessionId: string, text: string) => { f.queued.push({ sessionId, text }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) } },
} }))
vi.mock('./toast', () => ({ pushToast: (p: any) => { f.toasts.push(p) } }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => f.receipts }) }))
vi.mock('./memory', () => ({
  memoryRequest: async (r: any) => { f.published.push({ recipientId: r.params.recipientId, requestKey: r.params.requestKey, content: r.params.content }); return {} },
  listContextUpdatesByAuthor: async () => [],
}))

import { pushAttributedAgentToast } from './agent-toast-routing'
import { settleQuestionsFor } from './question-coordinator'
import { awaitingToast, finalMessageAsksQuestion } from '../../shared/agent-question'
import { paneWaitOf } from './pane-waits'

const pane = (paneId: string, over: Partial<{ title: string; group: string | null }> = {}) => ({
  tabId: `t-${paneId}`, paneId, sessionId: `s-${paneId}`, kind: 'claude', displayName: over.title ?? paneId, title: over.title ?? paneId,
  tabTitle: paneId, group: over.group ?? null, domainId: 'hw', lastActivityMs: 1, cwd: '/x', claudeSessionId: null, codexSessionId: null, tabColorId: null,
})
/** A Claude turn ends on `message`: what api-server's Stop route does with it (the notice, the card, the kind). */
async function turnEnds(sessionId: string, message: string, denial?: string): Promise<void> {
  expect(finalMessageAsksQuestion(message, denial), 'the Stop route reads this turn as parked').toBe(true)
  const toast = awaitingToast(message, 'Claude', denial)
  await pushAttributedAgentToast({
    agentNotice: { sourceEvent: 'claude-hook:stop', sessionId, kind: 'question', turnWait: toast.wait },
    severity: toast.severity, title: toast.title, detail: toast.detail, ttlMs: toast.ttlMs,
  }, sessionId)
}
beforeEach(() => {
  f.panes = [pane('p-lone', { title: 'Lone W.' })]
  f.receipts = []
  f.toasts = []; f.queued = []; f.published = []; f.log = []
  vi.useFakeTimers()
})
afterEach(() => { spoke.at = Number.MAX_SAFE_INTEGER; settleQuestionsFor('s-p-lone'); spoke.at = undefined; vi.useRealTimers() })

describe('416: a question held by nobody reaches the founder as his ask', () => {
  it('a worker with no lead asks: one toast, addressed to him (founder-route), sticky and not quiet; its pane waits on you', async () => {
    await turnEnds('s-p-lone', 'The export is ready. Which bucket should it go to, staging or prod?')
    expect(f.toasts).toHaveLength(1)
    const t = f.toasts[0]
    expect(t.attention).toMatchObject({ to: 'board', rule: 'worker-question-no-lead' })
    expect(t.agentNotice.humanRequest).toMatchObject({ basis: 'founder-route' })
    expect(t.quiet).toBeUndefined()
    expect(t.ttlMs).toBe(0)
    expect(paneWaitOf('s-p-lone')).toMatchObject({ who: 'founder', on: 'you' })
    expect(f.queued).toEqual([])
  })

  // On the base this made a quiet board item (never a Needs-you row). Now it is treated as 380 treats a lead's stated wait
  // on the founder: nothing filed, nobody pinged; the pane's own quiet "waiting on you" mark says it.
  it('380 as for a lead: the same worker only stating its wait files nothing and pings nobody', async () => {
    await turnEnds('s-p-lone', "Hand-off note written. Nothing is running and no slot is held. I'm waiting on the founder's pick on judge card 6f3b1db2.")
    expect(f.toasts).toEqual([])
    expect(f.queued).toEqual([])
  })
})
