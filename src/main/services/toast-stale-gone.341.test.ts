import { it, expect, vi, beforeEach } from 'vitest'

/**
 * 341 r2 (c) · the agent, 6 Oct, the founder's morning screenshot: Needs you held permission prompts 11–16 h old
 * ("Agent asks: Requested: backend/.venv/bin/python…") whose agents had long moved on. Through the real pushToast and
 * its stale-card sweep: a card goes once nobody waits on it (pane closed, agent gone, turn over on two sweeps), and
 * stays while its prompt can still be open. Escalations and judge cards are never swept.
 */
const sent = vi.hoisted(() => [] as Array<Record<string, any>>)
const w = vi.hoisted(() => ({
  panes: [] as Array<{ paneId: string; sessionId: string; title: string }>,
  states: {} as Record<string, string>,
  spawned: {} as Record<string, number | null>,
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => true, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_c: string, p: Record<string, any>) => sent.push(p) } }] },
  Notification: class { static isSupported() { return false } on() {} show() {} },
  app: { focus: vi.fn(), getName: () => 'Hormesis Workspace', getPath: () => '/tmp' },
}))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./settings', () => ({
  getNotificationPrefsSync: () => ({ nativeEnabled: false, muteAll: false, minSeverity: 'info', agentModes: {}, agentRelationships: {} }),
  getAttentionPolicySync: () => ({ rules: [], mode: 'normal', offHours: { enabled: false, start: '22:00', end: '08:00' }, digestTimes: [] }),
  setAttentionPolicy: vi.fn(async () => undefined),
  getNeedsYouLearnedSync: () => [],
  addNeedsYouLearned: vi.fn(async () => undefined),
}))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (s: string) => { const p = w.panes.find(x => x.sessionId === s); return p ? { tabId: `${p.paneId}-tab`, leaf: { id: p.paneId, paneKind: 'codex', userTitle: p.title } } : null },
  findPaneById: () => null,
  getTabDisplayName: (tabId: string) => w.panes.find(p => `${p.paneId}-tab` === tabId)?.title,
  getTabDomainId: () => 'birdbite',
  listActiveAgentPanes: () => w.panes,
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  queueInput: () => ({ decided: Promise.resolve({ parked: false }), delivery: Promise.resolve() }),
  humanKeyAt: () => undefined,
  listSessions: () => [],
  getAgentStates: () => w.states,
  getSpawnedAt: (s: string) => (s in w.spawned ? w.spawned[s] : 1),
} }))
vi.mock('./database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'BirdBite' }) }) }) }) }) }))
vi.mock('drizzle-orm', () => ({ eq: () => ({}) }))
vi.mock('./attention-policy-host', () => ({ attentionPolicyHost: () => ({ apply: (p: unknown) => ({ payload: p, item: { class: 'question' }, decision: { channel: 'now', rule: 'test' } }) }) }))

const { pushToast, sweepStaleCards } = await import('./toast')

const OMAR = { paneId: 'omar-pane', sessionId: 'omar-s', title: 'Omar J.' }
const MILA = { paneId: 'mila-pane', sessionId: 'mila-s', title: 'Mila G.' }
const resolved = () => sent.filter(p => p.resolvedAttentionKey).map(p => p.resolvedAttentionKey as string)
const permission = (sessionId: string, id: string) => pushToast({ severity: 'warn', title: 'Codex needs approval', detail: 'Requested: backend/.venv/bin/python -m pytest', ttlMs: 0,
  agentNotice: { kind: 'permission', sourceEvent: 'codex-hook:PermissionRequest', sessionId, incidentId: `call:${id}`, humanRequest: { basis: 'native-permission', reason: 'Native Codex permission request' } } })
export const question = (sessionId: string) => pushToast({ severity: 'warn', title: 'Claude needs you', detail: 'Which branch should I merge first?', ttlMs: 0,
  agentNotice: { kind: 'question', sourceEvent: 'claude-hook:notification', sessionId, incidentId: 'approval:q:in-pane', humanRequest: { basis: 'native-permission', reason: 'The agent asked you a question' } } })

beforeEach(() => {
  sent.length = 0
  // Drain what earlier tests left: with every pane closed, every non-escalation card goes.
  w.panes = []; sweepStaleCards()
  w.panes = [OMAR, MILA]; w.states = { 'omar-s': 'blocked', 'mila-s': 'awaiting' }; w.spawned = {}; sent.length = 0
})


it('independent: an exited agent with its pane shell still alive does not keep an impossible permission request in Needs you',()=>{
 const key=permission('omar-s','ind-gone')
 expect(key).toBeTruthy()
 expect(sent.some(p=>p.attentionKey===key && !p.quiet && p.intendedResponder?.kind==='human')).toBe(true)
 // Production agentStateOf returns gone on launch failure; getSpawnedAt still names the surviving PTY shell.
 w.states['omar-s']='gone';w.spawned['omar-s']=1
 sweepStaleCards();sweepStaleCards()
 expect(resolved()).toContain(key)
})
it('independent: a live blocked agent retains its real permission card',()=>{
 const key=permission('omar-s','ind-blocked')
 expect(key).toBeTruthy()
 w.states['omar-s']='blocked';w.spawned['omar-s']=1
 sweepStaleCards();sweepStaleCards()
 expect(resolved()).not.toContain(key)
})
