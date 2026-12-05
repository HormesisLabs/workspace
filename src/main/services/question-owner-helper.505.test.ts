import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 505 Part 2 (widened): the REAL owner chain (question-coordinator) with the REAL helper routing (approval-helper-host).
 * The helper becomes the episode's owner, so its own `questions.list` holds the ask and the Fable/Codex owner is never
 * typed into. A helper's own asks go to its owner unrouted (no loop). Opus/Sonnet owners are unchanged.
 */
const f = vi.hoisted(() => ({ tabs: [] as any[], queued: [] as Array<{ sessionId: string; text: string }>, published: [] as string[], receipts: [] as any[], spawns: 0 }))
const leafRows = () => f.tabs.map(t => ({ tab: t, leaf: t.tree }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./heavy-question-host', () => ({ answerHeavyQuestion: async () => false }))
vi.mock('./tab-store', () => ({ tabStore: {
  list: () => f.tabs,
  listActiveAgentPanes: () => leafRows().map(({ tab, leaf }) => ({ tabId: tab.id, paneId: leaf.id, sessionId: leaf.sessionId, kind: leaf.paneKind, title: leaf.agentIdentity?.name, displayName: leaf.agentIdentity?.name, tabTitle: tab.title, group: tab.group, domainId: tab.domainId, lastActivityMs: 1, agentIdentity: leaf.agentIdentity, spawnedByPaneId: leaf.spawnedByPaneId })),
  findPaneById: (id: string) => { const r = leafRows().find(r => r.leaf.id === id); return r && { tabId: r.tab.id, leaf: r.leaf } },
  findPaneBySessionId: (id: string) => { const r = leafRows().find(r => r.leaf.sessionId === id); return r && { tabId: r.tab.id, leaf: r.leaf } },
  addTab: () => { f.spawns++; throw new Error('no spawn in this test') },
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => ({ 's-worker': 'awaiting', 's-helper': 'awaiting' }), getSpawnedAt: () => 1, humanKeyAt: () => undefined,
  getSession: () => ({}), budgetHold: () => null, create: () => 's-new', kill: () => {},
  queueInput: (sessionId: string, text: string) => { f.queued.push({ sessionId, text }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) } },
} }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ agentRelationships: {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: () => Promise.resolve(f.receipts) }) }))
vi.mock('./memory', () => ({ memoryRequest: async (r: any) => { f.published.push(r.params.recipientId); return {} }, listContextUpdatesByAuthor: async () => [] }))
vi.mock('./approval-digest-host', () => ({ queueApprovalDigest: () => true }))
vi.mock('./database', () => ({ domains: {}, getDb: () => { throw new Error('no db') } }))
import { questionsForOwner, resolveQuestionOwner, routeQuestionToOwner, settleQuestionsFor } from './question-coordinator'
import { HELPER_BRIEF } from './approval-helper-host'

const tab = (id: string, leaf: any, group: string | null = null) => ({ id: `t-${id}`, title: id, group, domainId: 'hw', tree: { kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', cwd: '/x', ...leaf } })
const setup = (leadLeaf: any) => {
  f.tabs = [
    tab('lena', { agentIdentity: { name: 'Lena T.', role: 'Lead', source: 'user' }, ...leadLeaf }, 'Lead'),
    tab('helper', { model: 'opus', approvalHelperFor: 'lena', spawnedByPaneId: 'lena', agentIdentity: { name: 'Ida A. — Approvals helper', role: 'Approvals helper', source: 'automatic' } }, 'Lead'),
    tab('worker', { spawnedByPaneId: 'lena', agentIdentity: { name: 'Priya I.', role: 'Agent', source: 'automatic' } }),
  ]
}
const notice = (paneId: string) => ({ kind: 'question' as const, paneId, sessionId: `s-${paneId}`, sourceEvent: 'claude-hook:stop' })
const payload = { severity: 'warn' as const, title: 'Priya I. needs your answer', detail: 'may I run the e2e suite on staging?', ttlMs: 0 }
beforeEach(() => { f.queued = []; f.published = []; f.receipts = []; f.spawns = 0 })

describe('505 · question/approval owner by the owner\'s model', () => {
  it.each([
    ['Fable lead', { model: 'claude-fable-5-1' }, 'helper'],
    ['Codex lead', { paneKind: 'codex' }, 'helper'],
    ['Opus lead', { model: 'opus' }, 'lena'],
    ['Sonnet lead', { model: 'claude-sonnet-5-5' }, 'lena'],
  ])('%s', async (_what, leadLeaf, owner) => {
    setup(leadLeaf)
    expect((await resolveQuestionOwner('worker'))?.paneId).toBe(owner)
  })
  it('a Fable lead\'s worker asks: the helper holds it (list, record, line with its brief); the lead is never typed into', async () => {
    setup({ model: 'claude-fable-5-1' })
    const owner = (await resolveQuestionOwner('worker'))!
    expect(await routeQuestionToOwner(payload, owner, notice('worker'))).toBe(true)
    expect(questionsForOwner('helper')).toHaveLength(1)
    expect(questionsForOwner('lena')).toHaveLength(0)
    expect(f.published).toEqual(['pane:helper'])
    expect(f.queued.map(q => q.sessionId)).toEqual(['s-helper'])
    expect(f.queued[0].text.startsWith(HELPER_BRIEF)).toBe(true)
    settleQuestionsFor('s-worker')
  })
  it('no loop: the helper\'s own ask goes to the lead it serves, unrouted (Fable or Codex alike)', async () => {
    for (const leadLeaf of [{ model: 'claude-fable-5-1' }, { paneKind: 'codex' }]) {
      setup(leadLeaf)
      expect((await resolveQuestionOwner('helper'))?.paneId).toBe('lena')
    }
    expect(f.spawns).toBe(0)
  })
})
