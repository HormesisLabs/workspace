import { beforeEach, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({
  budget: 2, live: [] as Array<{ id: string; kind: string }>, hold: false, paused: false,
  found: new Map<string, { leaf: { id: string; paneKind: string; accountProfileId: string } }>(),
  create: vi.fn((_options: unknown) => 'session'), addTab: vi.fn(), queueInput: vi.fn(() => ({ delivery: Promise.resolve({ submitted: true }) })),
}))
vi.mock('../tab-store', () => ({ tabStore: {
  findPaneById: (id: string) => id === 'owner' ? { leaf: { id, paneKind: 'claude', accountProfileId: 'account' } } : h.found.get(id),
  listActiveAgentPanes: () => [{ paneId: 'owner', domainId: 'project' }], addTab: h.addTab,
} }))
vi.mock('../pty-manager', () => ({ ptyManager: { listSessions: () => h.live, getSession: () => ({}), create: h.create, queueInput: h.queueInput, kill: vi.fn() } }))
vi.mock('../accounts/profiles', () => ({ accountStore: () => ({ get: () => ({ id: 'account' }) }) }))
vi.mock('../accounts/identity-host', () => ({ effectiveDefaultId: () => 'default', signInProblem: () => null }))
vi.mock('../context-caps/live', () => ({ contextCaps: () => ({ accountIdOf: () => 'account', accountLevels: () => [{ id: 'account', level: 'normal', laneHold: h.hold, paused: h.paused, why: 'hold' }] }) }))
vi.mock('../settings', () => ({ getPerformancePrefsSync: () => ({ liveAgentBudget: h.budget }) }))
vi.mock('../logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
import { liveResponder } from './responder-live'
const input = { key: 'project:check|run#1', projectId: 'project', root: '/project', name: 'check', incidentId: 'run', episode: 1,
  detail: 'check failed', action: { ownerPaneId: 'owner', runbook: 'Read logs', model: 'claude-sonnet-5-5' } }
beforeEach(() => { h.live = []; h.hold = false; h.paused = false; h.found.clear(); vi.clearAllMocks() })
it('launches a fresh Sonnet on the admitted account with a background budget demand and a brief', async () => {
  expect(liveResponder.admit(input)).toBeNull()
  await liveResponder.spawn(input)
  expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ accountProfileId: 'account', autoCommand: 'claude --model claude-sonnet-5-5' }))
  expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty('demand')
  expect(h.addTab).toHaveBeenCalledWith(expect.objectContaining({ activate: false, spawnedByPaneId: 'owner', model: 'claude-sonnet-5-5' }))
  expect(h.queueInput).toHaveBeenCalledWith('session', expect.stringContaining('check failed'), expect.anything())
})
it('holds on live budget, capacity and wall; no spawn bypass', async () => {
  h.live = [{ id: 'a', kind: 'claude' }, { id: 'b', kind: 'codex' }]
  expect(liveResponder.admit(input)).toContain('budget')
  await expect(liveResponder.spawn(input)).rejects.toThrow('budget')
  h.live = []; h.hold = true
  expect(liveResponder.admit(input)).toContain('capacity')
  h.hold = false; h.paused = true
  await expect(liveResponder.spawn(input)).rejects.toThrow('capacity')
  expect(h.create).not.toHaveBeenCalled()
})
it('uses a stable incident pane id and never launches twice when the pane exists', async () => {
  const first = await liveResponder.spawn(input)
  h.found.set(first.paneId, { leaf: { id: first.paneId, paneKind: 'claude', accountProfileId: 'account' } })
  expect(await liveResponder.spawn(input)).toEqual(first)
  expect(h.create).toHaveBeenCalledTimes(1)
})
