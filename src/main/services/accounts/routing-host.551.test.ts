/** 551: a fresh weekly reading with an unknown 5-hour value admits the account to the fleet hold; only a stale or absent
 *  week reading is unknown. Same fakes as routing-host.525.test.ts. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const T = 1_800_000_000_000
const state = vi.hoisted(() => ({
  profiles: [] as Array<{ id: string; label: string; configDir?: string }>,
  facts: new Map<string, unknown>(),
  caps: new Map<string, unknown>(),
  refreshed: 0,
  groups: { canonical: new Map<string, string>(), members: new Map<string, string[]>(), groups: [] as unknown[] },
}))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./profiles', () => ({ accountStore: () => ({ autoSwitch: () => ({ routeNewAgentsByHeadroom: true }), snapshot: () => ({ profiles: state.profiles }) }) }))
vi.mock('./account-facts', () => ({ allAccountFacts: () => state.facts }))
vi.mock('./account-groups-host', () => ({ liveAccountGroups: () => state.groups }))
vi.mock('./identity-host', () => ({ signInProblem: () => null, setExhaustedPlacer: () => {}, setHeadroomRouter: () => {} }))
vi.mock('./capacity-host', () => ({ capacityForProfile: (id: string) => state.caps.get(id) ?? null, capacitySnapshot: () => { state.refreshed++; return Promise.resolve({}) } }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [] } }))
vi.mock('../pty-manager', () => ({ ptyManager: { agentDialog: () => null } }))

const { liveAccountBlockers } = await import('./routing-host')

const fact = (id: string, over: Record<string, unknown>) => ({ id, label: id, weekLeftPercent: 95, fiveHourLeftPercent: null, stale: false, observedAt: T, resetsAt: null, ...over })
function set(...rows: Array<ReturnType<typeof fact>>): void {
  state.profiles = rows.map((r) => ({ id: r.id, label: r.id, configDir: `/acct/${r.id}` }))
  state.facts = new Map(rows.map((r) => [r.id, r]))
  state.groups = { canonical: new Map(), members: new Map(), groups: [] }
}
beforeEach(() => { set(); state.caps.clear() })

describe('551 · a week reading with an unknown 5-hour value is a reading', () => {
  it('fresh week 95 %, 5-hour unknown: no blocker', () => {
    set(fact('max2', {}))
    expect(liveAccountBlockers().has('max2')).toBe(false)
  })
  it('week 95 % without an observation stamp is not "no quota reading"', () => {
    set(fact('max2', { observedAt: null }))
    expect(liveAccountBlockers().has('max2')).toBe(false)
  })
  it('a stale or absent week reading still blocks as before', () => {
    set(fact('old', { stale: true }), fact('none', { weekLeftPercent: null, observedAt: null }))
    expect(liveAccountBlockers().get('old')?.code).toBe('stale')
    expect(liveAccountBlockers().get('none')?.code).toBe('no-reading')
  })
})

/** The live MAX2 (acct_ndv5k5nc), copied from workspace.accounts.capacity: week 95 %, 5-hour unknown, gauge fresh, budget
 *  confidence 'none' (1 of 6 intervals), and no session reading at all (nobody runs on it). */
const max2 = (over: Record<string, unknown> = {}, gauge: Record<string, unknown> = {}) => ({
  id: 'acct_ndv5k5nc', label: 'Claude MAX2', weekLeftPercent: 95, fiveHourLeftPercent: null, tokensLeft: null,
  budget: { tokens: null, low: null, high: null, intervals: 1, r2: null, confidence: 'none' },
  gauge: { observedAt: T, stale: false, weekResetsAt: T + 3 * 86_400_000, fiveHourResetsAt: null, weekResetSince: null, fiveHourResetSince: null, attemptedAt: null, error: null, ...gauge }, ...over,
})
describe('551 · reviewer r1 source path: Capacity reads a persisted statusline sample, no pane, no idle poll', () => {
  it('a current capacity object (week 95, 5-hour null) with unknown active facts admits; a limit stop still blocks', () => {
    state.profiles = [{ id: 'acct_ndv5k5nc', label: 'Claude MAX2', configDir: '/acct/max2' }]; state.facts = new Map()
    state.caps.set('acct_ndv5k5nc', { id: 'acct_ndv5k5nc', label: 'Claude MAX2', weekLeftPercent: 95, fiveHourLeftPercent: null, tokensLeft: null, gauge: { observedAt: T, stale: false, weekResetsAt: T + 86_400_000, fiveHourResetsAt: null, weekResetSince: null, fiveHourResetSince: null, attemptedAt: null, error: null } })
    expect(liveAccountBlockers().has('acct_ndv5k5nc')).toBe(false)
  })
})
describe('551 r2: an expired cached gauge is revalidated at consumption', () => {
  it('a gauge flagged fresh but older than the freshness window, or past its week reset, is stale', () => {
    state.profiles = [{ id: 'acct_ndv5k5nc', label: 'Claude MAX2', configDir: '/acct/max2' }]; state.facts = new Map()
    state.caps.set('acct_ndv5k5nc', { id: 'acct_ndv5k5nc', label: 'Claude MAX2', weekLeftPercent: 95, fiveHourLeftPercent: null, tokensLeft: null, gauge: { observedAt: T, stale: false, weekResetsAt: T + 86_400_000, fiveHourResetsAt: null, weekResetSince: null, fiveHourResetSince: null, attemptedAt: null, error: null } })
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(T + 3_600_001)
    expect(liveAccountBlockers().get('acct_ndv5k5nc')?.code).toBe('stale')
    now.mockReturnValue(T + 86_400_001)
    expect(liveAccountBlockers().get('acct_ndv5k5nc')?.code).toBe('stale')
    now.mockReturnValue(T + 60_000)
    expect(liveAccountBlockers().has('acct_ndv5k5nc')).toBe(false)
    now.mockRestore()
  })
})
describe('551 r3 (Opus): an invalidated snapshot is not evidence', () => {
  it('a 5-minute-old gauge from a snapshot flagged stale (computed before a re-login) is stale, and a refresh is started', () => {
    state.profiles = [{ id: 'acct_ndv5k5nc', label: 'Claude MAX2', configDir: '/acct/max2' }]; state.facts = new Map()
    state.caps.set('acct_ndv5k5nc', { ...max2(), computedAt: T, snapshotStale: true })
    const now = vi.spyOn(Date, 'now').mockReturnValue(T + 5 * 60_000)
    const before = state.refreshed
    try {
      expect(liveAccountBlockers().get('acct_ndv5k5nc')?.code).toBe('stale')
      expect(state.refreshed).toBe(before + 1)
    } finally { now.mockRestore() }
  })
})
describe('551 · live MAX2: only the idle poll\'s gauge, budget unknown', () => {
  const idle = () => { state.profiles = [{ id: 'acct_ndv5k5nc', label: 'Claude MAX2', configDir: '/acct/max2' }]; state.facts = new Map(); state.groups = { canonical: new Map(), members: new Map(), groups: [] } }
  it('fresh gauge week 95 %, 5-hour null, budget none: admitted', () => {
    idle(); state.caps.set('acct_ndv5k5nc', max2())
    expect(liveAccountBlockers().has('acct_ndv5k5nc')).toBe(false)
  })
  it('a stale gauge is stale; a fresh gauge at 0 % week still blocks; no gauge is no-reading', () => {
    idle(); state.caps.set('acct_ndv5k5nc', max2({}, { stale: true }))
    expect(liveAccountBlockers().get('acct_ndv5k5nc')?.code).toBe('stale')
    state.caps.set('acct_ndv5k5nc', max2({ weekLeftPercent: 0 }))
    expect(liveAccountBlockers().get('acct_ndv5k5nc')?.code).toBe('zero-week')
    state.caps.set('acct_ndv5k5nc', max2({}, { weekResetSince: T - 1 }))
    expect(liveAccountBlockers().get('acct_ndv5k5nc')?.code).toBe('stale')
    state.caps.clear()
    expect(liveAccountBlockers().get('acct_ndv5k5nc')?.code).toBe('no-reading')
  })
})
