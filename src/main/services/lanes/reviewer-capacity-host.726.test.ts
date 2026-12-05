import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountProfile } from '../../../shared/accounts'

/**
 * 726 (30 Nov): the lane bus auto-created a NEW standing reviewer on "Default Claude" twice (the agent, then the agent), and
 * each stopped at "Please run /login": that folder's sign-in had run out while the same account worked in "Default
 * Claude (previous account)". The account blockers are per ACCOUNT, so the folder passed. The pick must be a folder the
 * spawn admits (`ptyManager.create` refuses any other), and a reviewer already on an expired folder is not ready.
 */
const DEF = 'acct_default_claude', PREV = 'acct_prevaaaa'
const f = vi.hoisted(() => ({ profiles: [] as AccountProfile[], reviewerAccount: 'acct_default_claude' }))
vi.mock('../pty-manager', () => ({ ptyManager: {
  getSuspensionCounts: () => ({ liveAgents: 1 }), budgetQueueLength: () => 0,
  getMoveSnapshot: () => ({ state: 'idle', draft: false, suspended: false }),
  agentDialog: () => null, budgetHold: () => null, heavyHold: () => null,
} }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], stoppedWhenParked: () => false,
  findPaneById: (id: string) => ({ tabId: 'tab', leaf: { paneKind: 'claude', sessionId: id, archived: false, accountProfileId: f.reviewerAccount } }), getTabDomainId: () => 'p' } }))
vi.mock('../agent-roles', () => ({ roles: () => ({ list: () => [{ role: 'Reviewer · p · claude', paneId: 'uma', projectId: 'p' }] }) }))
vi.mock('../agent-liveness-wiring', () => ({ agentLivenessHost: () => ({ livenessOf: () => ({ liveness: 'live' }), providerStatuses: () => [] }) }))
vi.mock('../accounts/routing-host', () => ({ liveAccountBlockers: () => new Map() })) // the account works (in its other folder)
vi.mock('../accounts/profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: f.profiles }), get: (id: string) => f.profiles.find((p) => p.id === id) ?? null }) }))
vi.mock('../settings', () => ({ getPerformancePrefsSync: () => ({ liveAgentBudget: 10 }) }))
vi.mock('../codex-usage', () => ({ codexUsage: { read: async () => ({ homes: [] }) } }))

import { reviewerCapacity } from './reviewer-capacity-host'
import { setSpawnAdmission } from '../accounts/spawn-admission'
import { loginExpiryOf } from '../../../shared/accounts'
import type { LaneRecord } from './schema'

const lane = { id: '726/lane', project: 'p', reviewer: { paneId: 'uma' } } as LaneRecord
beforeEach(() => {
  f.profiles = [
    { id: DEF, label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0, login: { dir: null, stopAt: 2, okAt: 1, reason: 'time-limit' } },
    { id: PREV, label: 'Default Claude (previous account)', provider: 'claude', configDir: '/acct_prevaaaa', createdAt: 1 },
  ]
  f.reviewerAccount = DEF
  // The admission ptyManager.create applies: an expired folder is redirected to its working sibling (685 routing-host).
  setSpawnAdmission((id) => loginExpiryOf(f.profiles.find((p) => p.id === id)) ? { id: PREV, reason: '"Default Claude" can\'t take work: its sign-in reached its time limit.', blocker: { kind: 'login' }, weekLeft: 50 } as never : null)
})
afterEach(() => { setSpawnAdmission(null) })

it('a new standing reviewer goes to a folder the spawn admits, never the expired one first in the list', async () => {
  const c = await reviewerCapacity(lane, () => [])
  expect(c.claudeProfile()).toBe(PREV)
  expect(c.canSpawn('claude')).toBe(true)
  // Both folders out: no Claude reviewer can be made, and the reason says so.
  f.profiles[1].login = { dir: '/acct_prevaaaa', stopAt: 2, okAt: 1 }
  expect(c.claudeProfile()).toBeUndefined()
  expect(c.blockedReason('claude')).toBe('no Claude account with fresh capacity')
})

it('a standing reviewer already on an expired folder is blocked with the reason; on the working folder it is ready', async () => {
  const c = await reviewerCapacity(lane, () => [])
  expect(c.candidates()[0].blocked).toBe('"Default Claude" can\'t take work: its sign-in reached its time limit. Sign it in again, or use the same account\'s other folder.')
  f.reviewerAccount = PREV
  expect(c.candidates()[0].blocked).toBeUndefined()
})
