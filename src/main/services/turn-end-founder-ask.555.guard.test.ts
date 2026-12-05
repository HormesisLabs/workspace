import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 555 guard (lead ruling, 31 Oct, tmp/reviews/555-r1/LEAD-RULING.md): a turn-end ask is never quieted because it names
 * another agent. Class (c), "a wait addressed to a peer is not the founder's", was dropped after two Codex reviews found
 * founder asks it silenced: above a peer closer, behind a peer status label, and between two sentences to a peer. These
 * are Codex's probes (tmp/reviews/555-r1/turn-addressee.555.test.ts:95, r2-turn-addressee.555.test.ts:153) and the
 * shapes behind them, through the REAL emission path (the 416 harness): each reaches the founder as on the base. A
 * future peer-quiet rule (FOLLOWUPS) must keep every one of them loud.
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
  f.panes = [pane('p-lone', { title: 'Will G. — Launch Lead' }), pane('p-lena', { title: 'Lena T. (2) — Workspace PM' }), pane('p-cos', { title: 'Chief of Staff' })]
  f.receipts = []
  f.toasts = []; f.queued = []; f.published = []; f.log = []
  vi.useFakeTimers()
})
afterEach(() => { spoke.at = Number.MAX_SAFE_INTEGER; settleQuestionsFor('s-p-lone'); spoke.at = undefined; vi.useRealTimers() })

const founderAsk = (t: any) => !!t && t.agentNotice.humanRequest?.basis === 'founder-route' && !t.quiet

describe('555 guard: a turn-end ask that names another agent still reaches the founder', () => {
  for (const [why, message] of [
    // Codex r1
    ['an explicit founder ask above a peer closer', 'Alexis, may I publish the release to customers?\n\nLena A.: the gate is green. Waiting for your go to merge.'],
    ['a money ask behind a peer status label', 'Lena T.: review complete. May I charge your credit card for the release?'],
    // Codex r2: asks in the middle, in their own paragraph or between sentences to the peer
    ['a founder-named ask between peer paragraphs', 'Lena T.: the checks are done.\n\nAlexis, should I pause the lane or continue?\n\nLena A.: shall I keep the branch ready?'],
    ['an unaddressed ask between peer paragraphs', 'Lena T.: the checks are done.\n\nShould I pause the lane or continue?\n\nLena A.: shall I keep the branch ready?'],
    ['an ask for the human between sentences to the peer', 'Lena T.: the checks are done. For the human reading this, should I pause the lane or continue? Lena T.: shall I keep the branch ready?'],
    ['an ask that says it is not the peer\'s', 'Lena T.: the checks are done. I need your answer, not Lena’s: should I pause the lane or continue? Lena T.: shall I keep the branch ready?'],
    ['the human at the keyboard, inside a peer paragraph', 'Lena T.: the checks are done. Can the human at the keyboard tell me whether to pause or continue? Lena T.: shall I keep the branch ready?'],
    ['a question declared to be for the human, inside a peer paragraph', 'Lena T.: review complete. Do you want me to stop the lane? This question is for the human reading this. Lena T.: shall I keep the branch ready?'],
    // the shapes behind them
    ['an ask before the peer vocative in the same paragraph', 'The gate is green. Shall I merge it? Lena, the branch is pushed.'],
    ['an ask opened by a live peer\'s name alone', 'Lena T.: the gate is green. Shall I merge it now?'],
    ['31 Oct #10 (Will G.): agents named in passing', "I've asked the Chief of Staff to warn Amira N. that the pages are coming.\n\nYour only ask is unchanged: the App Store Connect sitting. Shall I book it for tomorrow?"],
  ] as const) it(why, async () => {
    await turnEnds('s-p-lone', message)
    expect(f.toasts).toHaveLength(1)
    expect(founderAsk(f.toasts[0]), JSON.stringify(f.toasts[0]?.agentNotice)).toBe(true)
    expect(f.toasts[0].agentNotice.needsYou?.nonAsk).toBeUndefined()
  })
})
