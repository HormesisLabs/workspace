import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 318 · the lead holding a worker's escalation is its PANE, whatever PTY that pane holds now.
 *
 * Before 318 the owner watch compared the lead's PTY id: a lead that slept and woke (308), restarted or moved account
 * read as "no longer open" within a minute, the question was re-routed and the lead re-prompted before its window;
 * relays went to the PTY id written down when the question arrived. Harness copied from question-escalation.279.test.ts
 * (copied, not shared). The 279 header follows for the harness:
 *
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
vi.mock('./pty-manager', () => ({ ptyManager: {
  listSessions: () => f.panes.map((p) => ({ id: p.sessionId, lastHumanInputAt: 0 })),
  // The asker carries on working after escalating: a question would be "moved on"; an escalation is not.
  getAgentStates: () => Object.fromEntries(f.panes.map((p) => [p.sessionId, 'working'])),
  getSpawnedAt: () => 1,
  queueInput: (sessionId: string, text: string) => { f.queued.push({ sessionId, text }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) } },
} }))
vi.mock('./toast', () => ({ pushToast: (p: any) => { f.toasts.push(p) } }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => f.receipts }) }))
vi.mock('./memory', () => ({
  memoryRequest: async (r: any) => { f.published.push({ recipientId: r.params.recipientId, requestKey: r.params.requestKey, content: r.params.content }); return {} },
  listContextUpdatesByAuthor: async () => f.records,
}))

import { pushAttributedAgentToast } from './agent-toast-routing'
import { answerQuestion, questionsForOwner } from './question-coordinator'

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

/** The exact payload api-server's /api/tasks/escalate builds. */
const escalate = (title: string, incidentId = 'inc-1') => ({
  severity: 'warn' as const, ttlMs: 0, title: 'Needs you · Roboshop', detail: title,
  agentNotice: { kind: 'question' as const, incidentId, needsYou: { ask: 'escalation' as const, need: 'decision' as const }, humanRequest: { basis: 'explicit-escalation' as const, reason: title } },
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

describe("318: an escalation stays with its lead across the lead's respawn", () => {
  const respawn = (paneId: string, sessionId: string) => { f.panes = f.panes.map((p) => (p.paneId === paneId ? { ...p, sessionId } : p)) }

  it('the owner watch keeps it: no premature re-prompt and nothing to the founder while the lead is open under a new PTY', async () => {
    const { ESCALATION_OWNER_WATCH_MS } = await import('./question-coordinator')
    await push(escalate('Which export run do I keep?', 'inc-318'), 's-p-lena')
    const relays = f.queued.length
    respawn('p-pm', 's-p-pm-woken')
    await vi.advanceTimersByTimeAsync(5 * ESCALATION_OWNER_WATCH_MS)
    expect(f.queued, 'no extra relay before the 15-min nudge').toHaveLength(relays)
    expect(questionsForOwner('p-pm')).toHaveLength(1)
    expect(loud()).toEqual([])
  })

  it('the 15-min nudge reaches the lead\'s CURRENT PTY, not the one it had when the question arrived', async () => {
    await push(escalate('Which export run do I keep?', 'inc-318b'), 's-p-lena')
    const relays = f.queued.length
    respawn('p-pm', 's-p-pm-woken')
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 1_000)
    const nudges = f.queued.slice(relays)
    expect(nudges.length).toBeGreaterThan(0)
    expect(nudges.map((q) => q.sessionId)).toEqual(nudges.map(() => 's-p-pm-woken'))
    expect(loud()).toEqual([])
  })
})
