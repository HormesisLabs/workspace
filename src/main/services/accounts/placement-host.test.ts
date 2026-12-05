import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent-userdata', on: () => {} } }))
vi.mock('../tab-store', () => ({ tabStore: {} }))
vi.mock('../pty-manager', () => ({ ptyManager: {} }))
vi.mock('../settings', () => ({ getClaudePlanUsageSync: () => false, getProjectAccountPlacementSync: () => undefined, setProjectAccountPlacement: async () => ({ ok: true }) }))
vi.mock('./account-facts', () => ({ allAccountFacts: () => new Map() }))
vi.mock('./capacity-host', () => ({ capacityForProfile: () => null }))
vi.mock('./identity-host', () => ({ storedDefaultId: () => 'acct_default_claude' }))
vi.mock('./account-groups-host', () => ({ liveAccountGroups: () => ({ groups: [], canonical: new Map(), members: new Map() }) }))
vi.mock('./switch-host', () => ({ moveAgentToAccount: async () => ({ ok: false }) }))

import { SpreadPlacer, RESERVE_MS, LIMIT_STOPPED, setProjectPlacement, type AccountInput, type PlacementHostDeps, type PlacementSnapshot } from './placement-host'
import { planBurst } from './placement'
import { resolveSpawnAccount } from './resolve'
import type { AccountPlacementMode } from '../../../shared/accounts'

const NOW = 50_000_000
const account = (id: string, over: Partial<AccountInput> = {}): AccountInput => ({
  id, label: id, isDefault: false, signedIn: true, weekLeftPercent: 80, fiveHourLeftPercent: 80, stale: false,
  fiveHourFillsAt: null, wallAt: null, budget5hTokens: null, weekTokensLeft: null, ...over,
})
type Pane = PlacementSnapshot['panes'][number]
const pane = (sessionId: string, accountProfileId: string, state = 'idle', over: Partial<Pane> = {}): Pane => ({ sessionId, domainId: 'proj', accountProfileId, state, dialog: null, ...over })

function host(opts: { accounts: AccountInput[]; panes?: Pane[]; canonical?: Record<string, string>; settings?: { policyAcceptedAt: number | null; placement?: AccountPlacementMode }; project?: Record<string, AccountPlacementMode>; now?: () => number }) {
  const state = { panes: opts.panes ?? [], now: NOW }
  const deps: PlacementHostDeps = {
    settings: () => opts.settings ?? { policyAcceptedAt: 1, placement: 'spread' },
    projectPlacement: (id) => (id ? opts.project?.[id] : undefined),
    probeUnknown: () => false,
    now: opts.now ?? (() => state.now),
    snapshot: () => ({ accounts: opts.accounts, panes: state.panes, canonical: (id) => opts.canonical?.[id] ?? id }),
  }
  return { placer: new SpreadPlacer(deps), state }
}

describe('511 placement host — when spread is on', () => {
  it('never without the accepted usage-terms notice, whatever the mode says', () => {
    const { placer } = host({ accounts: [account('a')], settings: { policyAcceptedAt: null, placement: 'spread' } })
    expect(placer.active('proj')).toBe(false)
    expect(placer.place({ projectId: 'proj', callerSessionId: null })).toBeNull()
    expect(placer.reservations()).toEqual([])
  })

  it('off reads nothing: no notice, or a known project where spread is off, never gathers the live snapshot (S1 review)', () => {
    let reads = 0
    const off = host({ accounts: [account('a')], settings: { policyAcceptedAt: null, placement: 'spread' } })
    const offProject = host({ accounts: [account('a')], settings: { policyAcceptedAt: 1, placement: 'default' } })
    for (const h of [off, offProject]) {
      const snapshot = (h.placer as unknown as { deps: PlacementHostDeps }).deps.snapshot
      ;(h.placer as unknown as { deps: PlacementHostDeps }).deps.snapshot = () => { reads++; return snapshot() }
      expect(h.placer.place({ projectId: 'proj', callerSessionId: null })).toBeNull()
    }
    expect(off.placer.place({ projectId: null, callerSessionId: 'x' })).toBeNull()
    expect(reads).toBe(0)
  })

  it('the project’s own choice wins over the global one, both ways', () => {
    const on = host({ accounts: [account('a')], settings: { policyAcceptedAt: 1, placement: 'default' }, project: { p1: 'spread' } }).placer
    expect(on.active('p1')).toBe(true)
    expect(on.active('p2')).toBe(false)
    const off = host({ accounts: [account('a')], settings: { policyAcceptedAt: 1, placement: 'spread' }, project: { p1: 'default' } }).placer
    expect(off.active('p1')).toBe(false)
    expect(off.active('p2')).toBe(true)
    expect(off.active(null)).toBe(true)
  })

  it('a request with no project uses the calling agent’s project (by its current or former PTY id)', () => {
    const { placer } = host({ accounts: [account('a')], settings: { policyAcceptedAt: 1, placement: 'default' }, project: { p1: 'spread' },
      panes: [pane('lead-now', 'a', 'working', { domainId: 'p1', formerSessionIds: ['lead-old'] })] })
    expect(placer.place({ projectId: null, callerSessionId: 'lead-old' })?.id).toBe('a')
    expect(placer.place({ projectId: null, callerSessionId: 'stranger' })).toBeNull()
  })
})

describe('511 placement host — load and safety', () => {
  it('busy = working, starting, queued and blocked panes; an idle pane counts only while its placement is fresh', () => {
    const { placer } = host({
      accounts: [account('a'), account('b')],
      panes: [
        pane('1', 'a', 'working'), pane('2', 'a', 'starting'), pane('3', 'a', 'queued'), pane('4', 'a', 'blocked'),
        pane('5', 'b', 'idle'), pane('6', 'b', 'awaiting', { placement: { via: 'spread', at: NOW - 1000, id: 'pl_x' } }),
        pane('7', 'b', 'idle', { placement: { via: 'spread', at: NOW - RESERVE_MS, id: 'pl_y' } }),
      ],
    })
    expect(placer.inputs().map((a) => [a.id, a.busy])).toEqual([['a', 4], ['b', 1]])
  })

  it('two directories of one sign-in are one budget: their panes load the one account', () => {
    const { placer } = host({ accounts: [account('a'), account('b')], canonical: { a2: 'a' }, panes: [pane('1', 'a', 'working'), pane('2', 'a2', 'working')] })
    expect(placer.inputs().find((x) => x.id === 'a')!.busy).toBe(2)
    expect(placer.place({ projectId: 'proj', callerSessionId: null })?.id).toBe('b')
  })

  it('an account with a pane at Claude’s sign-in screen in its own (canonical) folder is blocked', () => {
    const { placer } = host({ accounts: [account('a', { fiveHourLeftPercent: 100 }), account('b', { fiveHourLeftPercent: 10.5 })], canonical: { a2: 'a' },
      panes: [pane('1', 'a', 'idle', { dialog: 'login' })] })
    expect(placer.inputs()[0].blocked).toMatch(/sign-in/)
    expect(placer.place({ projectId: 'proj', callerSessionId: null })?.id).toBe('b')
  })

  it('685: a sign-in screen in ANOTHER folder of the account blocks only that folder, never the working one', () => {
    // Claude keeps one sign-in per folder (Keychain item named after it): a2's screen says nothing about a's sign-in.
    const { placer } = host({ accounts: [account('a', { fiveHourLeftPercent: 100 }), account('b', { fiveHourLeftPercent: 10.5 })], canonical: { a2: 'a' },
      panes: [pane('1', 'a2', 'idle', { dialog: 'login' })] })
    expect(placer.inputs()[0].blocked ?? null).toBeNull()
    expect(placer.place({ projectId: 'proj', callerSessionId: null })?.id).toBe('a')
  })

  it('S3: a pane on Claude’s new-terms screen (509’s `terms` kind) blocks its account until the founder answers it', () => {
    const { placer, state } = host({ accounts: [account('a', { fiveHourLeftPercent: 100 }), account('b', { fiveHourLeftPercent: 20 })],
      panes: [pane('1', 'a', 'idle', { dialog: 'terms' })] })
    expect(placer.inputs()[0].blocked).toMatch(/new-terms screen/)
    expect(placer.place({ projectId: 'proj', callerSessionId: null })?.id).toBe('b')
    state.panes = [pane('1', 'a', 'idle', { dialog: null })]
    expect(placer.place({ projectId: 'proj', callerSessionId: null })?.id).toBe('a')
  })

  it('a signed-out account is never placed on, and nothing qualifying → null (the usual rule decides), nothing booked', () => {
    const { placer } = host({ accounts: [account('a', { signedIn: false }), account('b', { weekLeftPercent: 5 })] })
    expect(placer.place({ projectId: 'proj', callerSessionId: null })).toBeNull()
    expect(placer.reservations()).toEqual([])
  })
})

describe('511 burst — ten spawns in one second land as one decision', () => {
  const accounts = [account('a', { fiveHourLeftPercent: 70, isDefault: true }), account('b', { fiveHourLeftPercent: 50 }), account('c', { fiveHourLeftPercent: 30 })]
  const busyPanes = [pane('w1', 'a', 'working')]
  const batch = planBurst(accounts.map((a) => ({ ...a, busy: a.id === 'a' ? 1 : 0, blocked: null })), 10, { now: NOW, probeUnknown: false }).map((p) => p.id)

  it('before any pane exists (the ledger alone), the picks equal planBurst(10)', () => {
    const { placer } = host({ accounts, panes: busyPanes })
    const picks = Array.from({ length: 10 }, () => placer.place({ projectId: 'proj', callerSessionId: null })!.id)
    expect(picks).toEqual(batch)
    expect(new Set(picks).size).toBe(3)
  })

  it('as each pane appears with its placement id, it is counted once (pane, not ledger too)', () => {
    const { placer, state } = host({ accounts, panes: [...busyPanes] })
    const picks: string[] = []
    for (let i = 0; i < 10; i++) {
      const pick = placer.place({ projectId: 'proj', callerSessionId: null })!
      picks.push(pick.id)
      state.panes = [...state.panes, pane(`n${i}`, pick.id, 'starting', { placement: { via: 'spread', at: NOW, id: pick.placementId } })]
    }
    expect(picks).toEqual(batch)
    const busy = Object.fromEntries(placer.inputs().map((a) => [a.id, a.busy]))
    expect(busy).toEqual({ a: 1 + batch.filter((x) => x === 'a').length, b: batch.filter((x) => x === 'b').length, c: batch.filter((x) => x === 'c').length })
  })

  it('reservations lapse after RESERVE_MS: an old burst no longer weighs on the next pick', () => {
    let now = NOW
    const { placer } = host({ accounts: [account('a', { isDefault: true }), account('b')], now: () => now })
    expect(placer.place({ projectId: 'proj', callerSessionId: null })?.id).toBe('a')
    expect(placer.place({ projectId: 'proj', callerSessionId: null })?.id).toBe('b')
    now += RESERVE_MS
    expect(placer.inputs().map((a) => a.busy)).toEqual([0, 0])
    expect(placer.place({ projectId: 'proj', callerSessionId: null })?.id).toBe('a')
  })

  it('through resolveSpawnAccount: a lead’s ten workers spread instead of following the lead’s account', () => {
    const { placer } = host({ accounts, panes: busyPanes })
    const profiles = ['a', 'b', 'c'].map((id, i) => ({ id, label: id, provider: 'claude' as const, configDir: `/${id}`, createdAt: i }))
    const deps = { resolve: (r: string) => profiles.find((p) => p.id === r) ?? null, profileForClaudeSession: () => null, defaultId: () => 'a', unusable: () => null, spread: (req: Parameters<SpreadPlacer['place']>[0]) => placer.place(req) }
    const got = Array.from({ length: 10 }, () => resolveSpawnAccount({ callerAccountId: 'a', spawn: { byAgent: true, projectId: 'proj' } }, deps))
    expect(got.map((r) => (r.ok ? r.id : 'refused'))).toEqual(batch)
    expect(got.every((r) => r.ok && r.via === 'spread' && r.placement.id?.startsWith('pl_'))).toBe(true)
  })
})

describe('511 review r1 · a limit stop blocks the account, whatever its last reading says', () => {
  function stopped(stops: Map<string, number>, accounts: AccountInput[], canonical: Record<string, string> = {}) {
    const h = host({ accounts, canonical })
    const deps = (h.placer as unknown as { deps: PlacementHostDeps }).deps
    const cleared: Array<[string, number]> = []
    deps.limitStops = () => stops
    deps.clearLimitStop = (id, at) => { cleared.push([id, at]); stops.delete(id) }
    return { ...h, cleared }
  }

  it('a stop on one directory blocks its whole account although its reading (taken before) still shows 90 % left', () => {
    const { placer, cleared } = stopped(new Map([['a2', NOW - 60_000]]),
      [account('a', { fiveHourLeftPercent: 90, observedAt: NOW - 120_000 }), account('b', { fiveHourLeftPercent: 20, observedAt: NOW - 120_000 })], { a2: 'a' })
    expect(placer.inputs().find((x) => x.id === 'a')!.blocked).toBe(LIMIT_STOPPED)
    expect(placer.place({ projectId: 'proj', callerSessionId: null })?.id).toBe('b')
    expect(placer.preview()?.id).toBe('b')
    expect(cleared).toEqual([])
  })

  it('a reading taken after the stop supersedes it; that reading’s numbers judge the account again', () => {
    const stops = new Map([['a', NOW - 60_000]])
    const { placer, cleared } = stopped(stops, [account('a', { fiveHourLeftPercent: 90, observedAt: NOW - 30_000 }), account('b', { fiveHourLeftPercent: 20 })])
    expect(placer.place({ projectId: 'proj', callerSessionId: null })?.id).toBe('a')
    expect(cleared).toEqual([['a', NOW - 60_000]])
    const low = stopped(new Map([['a', NOW - 60_000]]), [account('a', { fiveHourLeftPercent: 3, observedAt: NOW - 30_000 }), account('b', { fiveHourLeftPercent: 20 })]).placer
    expect(low.place({ projectId: 'proj', callerSessionId: null })?.id).toBe('b')
  })

  it('an account with no reading at all stays blocked after a stop (nothing proves it recovered)', () => {
    const { placer } = stopped(new Map([['a', NOW - 60_000]]), [account('a', { fiveHourLeftPercent: null, weekLeftPercent: null, observedAt: null }), account('b', { fiveHourLeftPercent: 20 })])
    expect(placer.inputs()[0].blocked).toBe(LIMIT_STOPPED)
  })
})

describe('511 review r2 · a limit stop never expires on age: only a strictly newer reading retires it', () => {
  const WEEK = 7 * 24 * 3600_000 // r1's age cap, now gone: a week passing is not a reading taken after the stop

  // the agent's r2 probe (tmp/reviews/511-s2s3/r2-probes.patch), with the removed LIMIT_STOP_MAX_MS written out as WEEK.
  it('review r2: no reading cannot clear a real limit-stop record at seven days', async () => {
    const { noteLimitStop, limitStops, clearLimitStop, __resetLimitStops } = await import('./limit-stops')
    __resetLimitStops()
    try {
      const stoppedAt = 10_000
      let now = stoppedAt + 1
      const h = host({ accounts: [account('a', { fiveHourLeftPercent: null, weekLeftPercent: null, observedAt: null })], now: () => now })
      const deps = (h.placer as unknown as { deps: PlacementHostDeps }).deps
      deps.limitStops = limitStops
      deps.clearLimitStop = clearLimitStop
      deps.probeUnknown = () => true
      noteLimitStop('a', stoppedAt)
      expect(h.placer.place({ projectId: 'proj', callerSessionId: null })).toBeNull()
      now = stoppedAt + WEEK
      expect(h.placer.place({ projectId: 'proj', callerSessionId: null })).toBeNull()
    } finally { __resetLimitStops() }
  })

  it('an older or same-time reading keeps it blocked past a week too; a strictly newer one retires it', async () => {
    const { noteLimitStop, limitStops, clearLimitStop, __resetLimitStops } = await import('./limit-stops')
    __resetLimitStops()
    try {
      const stoppedAt = 10_000
      let now = stoppedAt + 1
      const a = account('a', { fiveHourLeftPercent: 90, weekLeftPercent: 90, observedAt: stoppedAt - 1 })
      const h = host({ accounts: [a], now: () => now })
      const deps = (h.placer as unknown as { deps: PlacementHostDeps }).deps
      deps.limitStops = limitStops
      deps.clearLimitStop = clearLimitStop
      noteLimitStop('a', stoppedAt)
      for (const t of [stoppedAt + WEEK - 1, stoppedAt + WEEK, stoppedAt + WEEK + 1, stoppedAt + 5 * WEEK]) {
        now = t
        expect(h.placer.place({ projectId: 'proj', callerSessionId: null })).toBeNull()
        expect(h.placer.inputs()[0].blocked).toBe(LIMIT_STOPPED)
      }
      a.observedAt = stoppedAt // same time: not after the stop
      expect(h.placer.place({ projectId: 'proj', callerSessionId: null })).toBeNull()
      a.observedAt = stoppedAt + 5 * WEEK - 1 // taken after the stop, however long after
      expect(h.placer.place({ projectId: 'proj', callerSessionId: null })?.id).toBe('a')
      expect([...limitStops()]).toEqual([])
    } finally { __resetLimitStops() }
  })
})

describe('511 S4 · status for Settings, Project settings and the accounts chips', () => {
  it('off: says so, and reads no account facts (the chips ask on every pane change)', () => {
    let reads = 0
    const { placer } = host({ accounts: [account('a')], settings: { policyAcceptedAt: 1, placement: 'default' } })
    const deps = (placer as unknown as { deps: PlacementHostDeps }).deps
    const snapshot = deps.snapshot
    deps.snapshot = () => { reads++; return snapshot() }
    expect(placer.status()).toEqual({ accepted: true, mode: 'default', on: false, next: null })
    expect(placer.status('p1')).toEqual({ accepted: true, mode: 'default', project: 'inherit', on: false, next: null })
    expect(reads).toBe(0)
  })

  it('on: names where the next worker would go, without booking it', () => {
    const { placer } = host({ accounts: [account('a', { fiveHourLeftPercent: 30 }), account('b', { fiveHourLeftPercent: 90 })] })
    const s = placer.status()
    expect(s).toMatchObject({ accepted: true, mode: 'spread', on: true, next: { id: 'b' } })
    expect(s.next!.why).toMatch(/^spread: /)
    expect(placer.reservations()).toEqual([])
    expect(placer.status().next!.id).toBe('b')
  })

  it('a project’s own choice shows, and decides `on` for that project; never on without the notice', () => {
    const { placer } = host({ accounts: [account('a')], settings: { policyAcceptedAt: 1, placement: 'default' }, project: { p1: 'spread' } })
    expect(placer.status('p1')).toMatchObject({ project: 'spread', on: true, next: { id: 'a' } })
    expect(placer.status('p2')).toMatchObject({ project: 'inherit', on: false, next: null })
    const off = host({ accounts: [account('a')], settings: { policyAcceptedAt: null, placement: 'spread' }, project: { p1: 'spread' } }).placer
    expect(off.status('p1')).toMatchObject({ accepted: false, on: false, next: null })
  })

  it('a project can be set to spread only once the notice is accepted; inherit and don’t-spread always', async () => {
    const saved: Array<[string, string]> = []
    const deps = (accepted: boolean) => ({ accepted: () => accepted, save: async (id: string, mode: string) => { saved.push([id, mode]) } })
    await expect(setProjectPlacement('p1', 'spread', deps(false))).rejects.toThrow(/accept the usage-terms notice/)
    await setProjectPlacement('p1', 'default', deps(false))
    await setProjectPlacement('p1', 'inherit', deps(false))
    await setProjectPlacement('p1', 'spread', deps(true))
    expect(saved).toEqual([['p1', 'default'], ['p1', 'inherit'], ['p1', 'spread']])
  })
})
