import { describe, it, expect, vi, beforeEach } from 'vitest'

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
const question = (sessionId: string) => pushToast({ severity: 'warn', title: 'Claude needs you', detail: 'Which branch should I merge first?', ttlMs: 0,
  agentNotice: { kind: 'question', sourceEvent: 'claude-hook:notification', sessionId, incidentId: 'approval:q:in-pane', humanRequest: { basis: 'native-permission', reason: 'The agent asked you a question' } } })

beforeEach(() => {
  sent.length = 0
  // Drain what earlier tests left: with every pane closed, every permission card goes.
  w.panes = []; sweepStaleCards()
  w.panes = [OMAR, MILA]; w.states = { 'omar-s': 'blocked', 'mila-s': 'awaiting' }; w.spawned = {}; sent.length = 0
})

describe('341 r2 (c): a card nobody waits on drops off', () => {
  it('a permission card stays while its agent is blocked on it', () => {
    const key = permission('omar-s', 'a1')
    expect(key).toBeTruthy()
    expect(sweepStaleCards()).toBe(0); expect(sweepStaleCards()).toBe(0)
    expect(resolved()).not.toContain(key)
  })

  it('its agent ended the turn: gone on the second sweep, not the first', () => {
    const key = permission('omar-s', 'a2')!
    w.states['omar-s'] = 'idle'
    expect(sweepStaleCards()).toBe(0)
    expect(sweepStaleCards()).toBe(1)
    expect(resolved()).toEqual([key])
  })

  it('a turn over on one sweep only (blocked again in between) keeps it', () => {
    const key = permission('omar-s', 'a3')!
    w.states['omar-s'] = 'awaiting'; sweepStaleCards()
    w.states['omar-s'] = 'blocked'; sweepStaleCards()
    w.states['omar-s'] = 'awaiting'; sweepStaleCards()
    expect(resolved()).not.toContain(key)
  })

  it('working alone proves nothing (a sibling tool can finish while the prompt waits)', () => {
    const key = permission('omar-s', 'a4')!
    w.states['omar-s'] = 'working'
    sweepStaleCards(); sweepStaleCards(); sweepStaleCards()
    expect(resolved()).not.toContain(key)
  })

  it('its agent is no longer running (exited, slept, restarted): gone at once', () => {
    const key = permission('omar-s', 'a5')!
    w.spawned['omar-s'] = null
    expect(sweepStaleCards()).toBe(1)
    expect(resolved()).toEqual([key])
  })

  it('its pane is closed: gone at once', () => {
    const key = permission('omar-s', 'a6')!
    w.panes = [MILA]
    expect(sweepStaleCards()).toBe(1)
    expect(resolved()).toEqual([key])
  })

  it('an unknown state keeps the card', () => {
    const key = permission('omar-s', 'a7')!
    w.states = {}
    sweepStaleCards(); sweepStaleCards()
    expect(resolved()).not.toContain(key)
  })

  it('a question waits on the founder while its agent is idle, and still does when its pane closes (389 r2: it is handed to the lead or stays his, never retired)', () => {
    const key = question('mila-s')!
    sweepStaleCards(); sweepStaleCards()
    expect(resolved()).not.toContain(key)
    w.panes = [OMAR]
    expect(sweepStaleCards()).toBe(0)
    expect(resolved()).not.toContain(key)
  })

  it('an escalation is never swept, even from a closed pane (222, 279)', () => {
    pushToast({ severity: 'warn', title: 'Mila G. needs you', detail: 'Approve the Stripe payout change?', ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'workspace:tasks.escalate', sessionId: 'mila-s', incidentId: 'esc-1', need: 'decision', humanRequest: { basis: 'explicit-escalation', reason: 'Approve the Stripe payout change?' } } as any })
    w.panes = [OMAR]; w.spawned['mila-s'] = null
    expect(sweepStaleCards()).toBe(0)
  })

  it('once retired by its own resolver, the sweep does not resolve it again', () => {
    permission('omar-s', 'a8')
    w.spawned['omar-s'] = null
    expect(sweepStaleCards()).toBe(1)
    expect(sweepStaleCards()).toBe(0)
  })
})
