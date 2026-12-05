import { beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ archived: false, suspended: false, draft: false, dialog: false, state: 'idle', live: 1,
  quota: 20, blocked: false, readingStale: false, quotaStop: false, lanes: [] as any[] }))
vi.mock('../pty-manager', () => ({ ptyManager: {
  getSuspensionCounts: () => ({ liveAgents: f.live }), budgetQueueLength: () => 0,
  getMoveSnapshot: () => ({ state: f.state, draft: f.draft, suspended: f.suspended }),
  agentDialog: () => f.dialog ? {} : null, budgetHold: () => f.live >= 2 ? {} : null, heavyHold: () => null,
} }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], stoppedWhenParked: () => false, findPaneById: (id: string) => ({ tabId: 'tab', leaf: { paneKind: id === 'claude' ? 'claude' : 'codex', sessionId: id, archived: f.archived } }), getTabDomainId: () => 'p' } }))
vi.mock('../agent-roles', () => ({ roles: () => ({ list: () => [{ role: 'Reviewer · p · codex', paneId: 'codex', projectId: 'p' }, { role: 'Reviewer · p · claude', paneId: 'claude', projectId: 'p' }] }) }))
vi.mock('../agent-liveness-wiring', () => ({ agentLivenessHost: () => ({ livenessOf: () => ({ liveness: 'live' }), providerStatuses: () => f.quotaStop ? [{ provider: 'codex', retryAt: Date.now() + 60000, reason: 'provider limit stop' }] : [] }) }))
vi.mock('../accounts/routing-host', () => ({ liveAccountBlockers: () => f.blocked ? new Map([['default', { words: 'out of credit' }]]) : new Map() }))
vi.mock('../../../shared/accounts', () => ({ DEFAULT_CLAUDE_ACCOUNT_ID: 'default' }))
vi.mock('../accounts/profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: [{ id: 'default' }] }) }) }))
vi.mock('../settings', () => ({ getPerformancePrefsSync: () => ({ liveAgentBudget: 2 }) }))
vi.mock('../codex-usage', () => ({ codexUsage: { read: async () => ({ homes: [{ agentsHere: true, reading: { ok: true, stale: f.readingStale, windows: [{ usedPercent: f.quota, expired: false, resetsAt: 1234 }] } }] }) } }))
import { reviewerCapacity, reviewerStarted } from './reviewer-capacity-host'
import type { LaneRecord } from './schema'
const lane = { id: '626/host', project: 'p', reviewer: { paneId: 'codex' } } as LaneRecord
beforeEach(() => { Object.assign(f, { archived: false, suspended: false, draft: false, dialog: false, state: 'idle', live: 1, quota: 20, blocked: false, readingStale: false, quotaStop: false, lanes: [] }) })
it('reads archived, asleep, draft and dialog facts from the live host', async () => {
  const p = await reviewerCapacity(lane, () => f.lanes)
  expect(p.candidates()[0].blocked).toBeUndefined()
  // 648: asleep (the brief wakes it) and queued for a slot are waiting, not ready and not blocked.
  f.archived = true; expect(p.candidates()[0]).toMatchObject({ waiting: 'asleep' }); expect(p.candidates()[0].blocked).toBeUndefined()
  f.archived = false; f.suspended = true; f.live = 2
  expect(p.candidates()[0].waiting).toBe('queued for a live slot'); expect(p.canSpawn('codex')).toBe(false)
  f.suspended = false; f.draft = true; expect(p.candidates()[0].blocked).toContain('draft')
  f.draft = false; f.dialog = true; expect(p.candidates()[0].blocked).toContain('dialog')
})
it('uses Codex gauge and Claude account blockers, with reset evidence', async () => {
  f.quota = 100; f.blocked = true
  const p = await reviewerCapacity(lane, () => [])
  expect(p.candidates().find(c => c.kind === 'codex')?.blocked).toContain('resets 1234')
  expect(p.candidates().find(c => c.kind === 'claude')?.blocked).toBe('out of credit')
  expect(p.canSpawn('claude')).toBe(false); expect(p.canSpawn('codex')).toBe(false)
})
it('reserves across lanes and uses persisted assignments after the temporary reservation', async () => {
  // 648: the reserving lane is open (its lookup in flight); a reservation of a closed lane holds nothing.
  f.lanes = [{ id: '626/host', state: 'working', reviewer: { paneId: 'codex' } }]
  const p = await reviewerCapacity(lane, () => f.lanes)
  expect(p.reserve('occupied')).toBe(true)
  const other = await reviewerCapacity({ ...lane, id: 'other' }, () => f.lanes)
  expect(other.reserve('occupied')).toBe(false)
  // 648: an open review elsewhere makes it wait (only its own lane waits for it); a lane still being built does not.
  f.lanes = [{ id: 'other', state: 'working', reviewer: { paneId: 'codex' } }]
  expect(p.candidates()[0].waiting).toBeUndefined()
  f.lanes = [{ id: 'other', state: 'reviewing', reviewer: { paneId: 'codex' } }]
  expect(p.candidates()[0].waiting).toBe('reviewing another lane')
})
it('bootstrap allowance ends on delivery and never bypasses a draft or live budget', async () => {
  const p = await reviewerCapacity(lane, () => [])
  p.reserve('codex', true); f.state = 'working'
  expect(p.candidates()[0].blocked).toBeUndefined()
  f.draft = true; expect(p.candidates()[0].blocked).toContain('draft')
  f.draft = false; f.suspended = true; f.live = 2
  expect(p.candidates()[0].waiting).toBe('queued for a live slot')
  reviewerStarted('codex'); f.suspended = false
  expect(p.candidates()[0].waiting).toBe('working')
})

it('honors a newer provider limit stop even when the last gauge had headroom', async () => {
  f.quotaStop = true
  const p = await reviewerCapacity(lane, () => [])
  expect(p.candidates()[0].blocked).toContain('provider limit stop')
  expect(p.canSpawn('codex')).toBe(false)
})
it('a stale non-exhausted gauge permits an existing live Codex probe, but no new spawn', async () => {
  f.readingStale = true
  const p = await reviewerCapacity({ ...lane, id: 'stale-probe' }, () => [])
  expect(p.candidates()[0].blocked).toBeUndefined()
  expect(p.canSpawn('codex')).toBe(false)
})
it('an unknown Codex gauge without a live reviewer leaves the review open, never waived', async () => {
  f.readingStale = true
  const reviewLane = { ...lane, id: 'unknown-no-live', owner: { paneId: 'author' } } as LaneRecord
  const p = await reviewerCapacity(reviewLane, () => [])
  const { standingReviewerFor } = await import('./standing-reviewer')
  const result = await standingReviewerFor(reviewLane, { ...p,
    candidates: () => p.candidates().filter(c => c.kind === 'claude'),
    kindOf: () => 'claude', codexAvailable: () => true, holderOf: () => null, live: () => null,
    spawn: async () => null, claim: () => {}, brief: async () => {},
  })
  expect(result).toMatchObject({ ok: false })
})
