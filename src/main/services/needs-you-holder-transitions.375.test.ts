import { it, expect, vi } from 'vitest'

/**
 * 375 r6: the recovery state of an ask is one of live | with a lead | with nobody, never two at once. The reviewer's two
 * r5 probes (the agent, r5/codex-evidence/vera375-r5.test.ts, last two tests), through the real openAsker, the real toast
 * state and the real question route, with the host's lead availability controlled; plus the return leg.
 */
const s = vi.hoisted(() => ({ live: new Map<string, string>(), events: [] as any[], logs: [] as string[] }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => true, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_: string, e: any) => s.events.push(e) } }] },
  Notification: class { static isSupported() { return false } }, app: { getName: () => 'Rig', getPath: () => '/tmp', focus: vi.fn() },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (x: string) => s.logs.push(x), warn: vi.fn(), debug: vi.fn() }) }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: false, muteAll: false, minSeverity: 'info', agentModes: {}, agentRelationships: {} }), getNeedsYouLearnedSync: () => [], addNeedsYouLearned: vi.fn() }))
vi.mock('./attention-policy-host', () => ({ attentionPolicyHost: () => ({ apply: (payload: any) => ({ payload, item: {}, decision: {} }) }) }))
vi.mock('./database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'Review rig' }) }) }) }) }) }))
vi.mock('drizzle-orm', () => ({ eq: vi.fn() }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => s.live.has(id) ? { tabId: id, leaf: { id, sessionId: id, paneKind: 'claude', userTitle: id } } : null,
  findPaneById: () => null,
  get: (id: string) => ({ id, domainId: 'rig', graphRun: { id: `run-${id}`, name: s.live.get(id), nodeId: 'report' } }),
  getTabDisplayName: (id: string) => id, getTabDomainId: () => 'rig', listActiveAgentPanes: () => [],
} }))
vi.mock('./pty-manager', () => ({ ptyManager: { humanKeyAt: () => undefined, listSessions: () => [], getAgentStates: () => ({}), getSpawnedAt: () => 1 } }))
vi.mock('./question-coordinator', () => ({ openQuestion: () => undefined, answerQuestion: vi.fn(), handToHuman: vi.fn(), questionsForOwner: () => [] }))
import { pushToast, resolveAttentionNotice, transferEscalation, markEscalationUnanswerable, recoveredEscalation, closeTransferredEscalation } from './toast'
import { installQuestionApi } from './question-routes'
import { openAsker } from './needs-you-asker'

type Lead = { sessionId: string; paneId: string; name: string }
/** 713: only a LEAD-OWNED ask is handed over: one a lead held first and let lapse. */
const LEAD_HELD = { paneId: 'former-pane', sessionId: 'former-s', name: 'Former F.', via: 'spawn-chain', stage: 'handed-to-human', handedBy: 'workspace' }
function ask(id: string, detail: string) {
  const key = pushToast({ title: 'Decision needed', detail, severity: 'warn', ttlMs: 0,
    agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', sessionId: id, incidentId: id,
      needsYou: { ask: 'escalation', need: 'decision' }, humanRequest: { basis: 'explicit-escalation', reason: detail }, questionCoordinator: LEAD_HELD } as any })
  expect(key, 'the real toast pipeline must accept the ask').toBeTruthy()
  return key!
}
function endpoint(caller: string | null) {
  const routes = new Map<string, any>()
  installQuestionApi({ get: () => {}, post: (p: string, _auth: any, fn: any) => routes.set(p, fn) } as any, (() => {}) as any, { callerPaneId: () => caller })
  return async (id: string, answer: any) => {
    const out = { status: 200, body: undefined as any }
    const res = { status: (n: number) => { out.status = n; return res }, json: (b: any) => { out.body = b; return res } }
    await routes.get('/api/questions/:id/answer')({ params: { id }, body: { answer } }, res)
    return out
  }
}
const resolved = () => s.events.filter(e => e.resolvedAttentionKey).map(e => e.resolvedAttentionKey)
const cardStates = () => s.events.filter(e => e.updateOnly).map(e => e.agentNotice?.askerRecovery)
function fixture(id: string) {
  s.live.set(id, id)
  const a = ask(id, `Which region for ${id}?`), b = ask(`${id}-b`, `Which index for ${id}?`)
  const lead: Lead = { sessionId: `${id}-lead`, paneId: `${id}-lead-pane`, name: 'Holding lead' }
  transferEscalation(a, lead); transferEscalation(b, lead)
  s.events.length = 0; s.logs.length = 0
  return { a, b, lead }
}
function recoveryHost(lead: Lead | null): any {
  return { findPane: () => null, closedRecord: async () => null, projectLead: () => lead ? { ...lead, tabId: 'lead-tab' } : null,
    transfer: (key: string, to: any) => transferEscalation(key, to).ok,
    unanswerable: (key: string) => markEscalationUnanswerable(key),
    rebind: () => {}, journal: () => {}, openTranscript: () => null }
}
const target = (a: string) => ({ paneId: 'missing-worker', attentionKey: a, name: 'Worker' })

it('lead → nobody: the card says nobody, the former holder holds nothing and its close is refused', async () => {
  const { a, b, lead } = fixture('no-holder')
  const result = await openAsker(target(a), recoveryHost(null))
  expect(result).toMatchObject({ how: 'gone', actor: null })
  expect(s.events.findLast(e => e.updateOnly)?.agentNotice?.askerRecovery).toEqual({ state: 'none' })
  expect(recoveredEscalation(a)).toEqual({ key: a, ref: 'no-holder' })
  const response = await endpoint(lead.paneId)('no-holder', 'Done after losing the ask')
  expect({ status: response.status, resolved: resolved() }, 'a card saying nobody holds this ask must not accept its former holder').toEqual({ status: 404, resolved: [] })
  expect(s.logs.some(x => x.includes('no-holder has nobody to take the answer: Holding lead no longer holds it'))).toBe(true)
  // The other ask the lead holds is untouched: it can still close that one.
  expect((await endpoint(lead.paneId)('no-holder-b', 'Published')).status).toBe(200)
  expect(resolved()).toEqual([b])
  // Nobody holds A, so only the founder closes it.
  expect(closeTransferredEscalation(a, { who: 'founder' })).toBe(true)
  expect(resolved()).toEqual([b, a])
})

it('lead → nobody → the same lead: Open refreshes the card to name the lead, who can close it again', async () => {
  const { a, b, lead } = fixture('returns')
  await openAsker(target(a), recoveryHost(null))
  expect(s.events.findLast(e => e.updateOnly)?.agentNotice?.askerRecovery).toEqual({ state: 'none' })
  s.events.length = 0
  const result = await openAsker(target(a), recoveryHost(lead))
  expect(result).toMatchObject({ how: 'lead', transferred: true, actor: lead.name })
  expect(cardStates(), 'Open says handed over again, so the item must name the holder again').toEqual([{ state: 'lead', paneId: lead.paneId, name: lead.name }])
  expect(recoveredEscalation(a)?.holder).toEqual({ paneId: lead.paneId, name: lead.name })
  expect((await endpoint(lead.paneId)('returns', 'Sent')).status).toBe(200)
  expect(resolved()).toEqual([a])
  resolveAttentionNotice(b)
})

it('lead → nobody → a different lead: the card names the new one; the first is refused', async () => {
  const { a, b, lead } = fixture('other')
  await openAsker(target(a), recoveryHost(null))
  s.events.length = 0
  const next: Lead = { sessionId: 'next-lead', paneId: 'next-lead-pane', name: 'Next lead' }
  await openAsker(target(a), recoveryHost(next))
  expect(cardStates()).toEqual([{ state: 'lead', paneId: next.paneId, name: next.name }])
  expect((await endpoint(lead.paneId)('other', 'Done')).status).toBe(403)
  expect(resolved()).toEqual([])
  resolveAttentionNotice(a); resolveAttentionNotice(b)
})

it('a repeated Open in the same state emits no second card update (lead, then nobody)', async () => {
  const { a, b, lead } = fixture('repeat')
  await openAsker(target(a), recoveryHost(lead))
  expect(cardStates(), 'already with this lead').toEqual([])
  await openAsker(target(a), recoveryHost(null))
  await openAsker(target(a), recoveryHost(null))
  expect(cardStates(), 'one change to nobody, not two').toEqual([{ state: 'none' }])
  resolveAttentionNotice(a); resolveAttentionNotice(b)
})
