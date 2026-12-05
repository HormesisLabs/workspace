/**
 * 648 item 2: what the live host says of each reviewer pane. On release339, `getMoveSnapshot` reads a pane stopped at
 * its usage limit or a sign-in prompt as `idle` (640, so it can be moved), and 626's candidates read only `idle`: such a
 * pane passed as a ready reviewer. And every asleep reviewer was refused, although the lanes host itself puts each
 * reviewer to sleep 10–30 s after its verdict (645's note): the standing reviewer was never picked again.
 */
import { beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ archived: false, parked: false, suspended: false, draft: false, dialog: false, state: 'idle', stop: null as null | { kind: string; at: number },
  held: false, live: 'live' }))
vi.mock('../pty-manager', () => ({ ptyManager: {
  getSuspensionCounts: () => ({ liveAgents: 1 }), budgetQueueLength: () => 0,
  getMoveSnapshot: () => ({ state: f.state, draft: f.draft, suspended: f.suspended, ...(f.stop ? { capacityStop: f.stop } : {}) }),
  agentDialog: () => f.dialog ? {} : null, budgetHold: () => f.held ? {} : null, heavyHold: () => null,
} }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], stoppedWhenParked: () => f.parked,
  findPaneById: (id: string) => id === 'gone' ? null : ({ tabId: 'tab', leaf: { paneKind: 'codex', sessionId: id, archived: f.archived ? { at: 1, reason: 'suspend' } : undefined } }), getTabDomainId: () => 'p' } }))
vi.mock('../agent-roles', () => ({ roles: () => ({ list: () => [{ role: 'Reviewer · p · codex', paneId: 'codex', projectId: 'p' }] }) }))
vi.mock('../agent-liveness-wiring', () => ({ agentLivenessHost: () => ({ livenessOf: () => ({ liveness: f.live }), providerStatuses: () => [] }) }))
vi.mock('../accounts/routing-host', () => ({ liveAccountBlockers: () => new Map() }))
vi.mock('../../../shared/accounts', () => ({ DEFAULT_CLAUDE_ACCOUNT_ID: 'default' }))
vi.mock('../accounts/profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: [{ id: 'default' }] }) }) }))
vi.mock('../settings', () => ({ getPerformancePrefsSync: () => ({ liveAgentBudget: 2 }) }))
vi.mock('../codex-usage', () => ({ codexUsage: { read: async () => ({ homes: [{ agentsHere: true, reading: { ok: true, stale: false, windows: [{ usedPercent: 20, expired: false }] } }] }) } }))
import * as host from './reviewer-capacity-host'
import type { LaneRecord } from './schema'
const lane = { id: '648/host', project: 'p', reviewer: { paneId: 'codex' } } as LaneRecord
const one = async () => (await host.reviewerCapacity(lane, () => [])).candidates()[0]
beforeEach(() => { Object.assign(f, { archived: false, parked: false, suspended: false, draft: false, dialog: false, state: 'idle', stop: null, held: false, live: 'live' }) })

it('a pane stopped at its usage limit or at a sign-in prompt is blocked, though the move snapshot reads it idle', async () => {
  f.stop = { kind: 'usage', at: 1 }
  expect((await one()).blocked).toContain('usage limit')
  f.stop = { kind: 'login', at: 1 }
  expect((await one()).blocked).toContain('sign-in')
})

it('an asleep reviewer is on its way (the brief wakes it), unless it was put to sleep stopped at its limit', async () => {
  f.archived = true
  const asleep = await one()
  expect(asleep.blocked).toBeUndefined()
  expect(asleep.waiting).toBe('asleep')
  f.parked = true
  expect((await one()).blocked).toContain('asleep at its limit')
})

it('queued for a slot, waking, starting or working is waiting, not blocked; a dialog, a draft or another state is blocked', async () => {
  f.held = true; f.suspended = true
  expect(await one()).toMatchObject({ waiting: 'queued for a live slot' })
  f.held = false
  expect(await one()).toMatchObject({ waiting: 'waking' })
  f.suspended = false; f.state = 'starting'
  expect(await one()).toMatchObject({ waiting: 'starting' })
  f.state = 'working'
  expect(await one()).toMatchObject({ waiting: 'working' })
  f.state = 'blocked'
  expect((await one()).blocked).toContain('blocked')
  f.state = 'idle'; f.dialog = true
  expect((await one()).blocked).toContain('dialog')
  f.dialog = false; f.draft = true
  expect((await one()).blocked).toContain('draft')
  f.draft = false; f.live = 'unknown'
  expect((await one()).blocked).toContain('not proven live')
})

it('reviewerWaitOf: the service\'s sync question, by pane id (null when ready, blocked or gone)', () => {
  f.held = true; f.suspended = true
  expect(host.reviewerWaitOf('codex')).toBe('queued for a live slot')
  f.held = false; f.suspended = false; f.state = 'working'
  expect(host.reviewerWaitOf('codex')).toBe('working')
  f.state = 'idle'
  expect(host.reviewerWaitOf('codex')).toBeNull()
  f.stop = { kind: 'login', at: 1 }
  expect(host.reviewerWaitOf('codex')).toBeNull()
  expect(host.reviewerWaitOf('gone')).toBeNull()
})

it('a reservation holds only while its lane\'s lookup is in flight: not once that lane stored the pane, nor after it closed', async () => {
  // The rig (648, real Codex): lane A reserved R for 120 s; A was dropped; lane W, 12 s later, was refused R "already reserved".
  const a = { id: 'lane-a', state: 'delivered', reviewer: { paneId: 'pending' } } as unknown as LaneRecord
  const open: LaneRecord[] = [a]
  const pa = await host.reviewerCapacity({ ...lane, id: 'lane-a' } as LaneRecord, () => open)
  const pw = await host.reviewerCapacity({ ...lane, id: 'lane-w' } as LaneRecord, () => open)
  expect(pa.reserve('res-r')).toBe(true)
  expect(pw.reserve('res-r')).toBe(false) // A's lookup is in flight (626's race)
  open[0] = { ...a, reviewer: { paneId: 'res-r' } } as LaneRecord
  expect(pw.reserve('res-r')).toBe(true) // A stored it: its open review decides (`occupied`), not the reservation
  expect(pa.reserve('res-s')).toBe(true)
  open.length = 0 // A dropped
  expect(pw.reserve('res-s')).toBe(true)
})
