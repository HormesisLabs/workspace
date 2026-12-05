/** 518 review r1 (Kip G., required): a scheduled node moved off its exhausted pin goes only to an account that can take
 *  work NOW. The host derives that from the live blockers (a fresh 0 % window, a limit stop, a terms or sign-in screen),
 *  not from sign-in and weekly headroom alone. Real routing-host, routing and limit-stop record; the stores are fakes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Fact = { id: string; label: string; weekLeftPercent: number | null; fiveHourLeftPercent: number | null; stale: boolean; observedAt: number | null; resetsAt: null }
const T = 1_800_000_000_000
const state = vi.hoisted(() => ({
  profiles: [] as Array<{ id: string; label: string; configDir?: string }>,
  facts: new Map<string, unknown>(),
  signedOut: new Set<string>(),
  panes: [] as Array<{ sessionId: string; kind: 'claude' | 'codex'; accountProfileId?: string | null }>,
  dialogs: new Map<string, string>(),
  groups: { canonical: new Map<string, string>(), members: new Map<string, string[]>(), groups: [] as unknown[] },
  route: true,
}))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./profiles', () => ({ accountStore: () => ({ autoSwitch: () => ({ routeNewAgentsByHeadroom: state.route }), snapshot: () => ({ profiles: state.profiles }) }) }))
vi.mock('./account-facts', () => ({ allAccountFacts: () => state.facts }))
vi.mock('./account-groups-host', () => ({ liveAccountGroups: () => state.groups }))
vi.mock('./identity-host', () => ({ signInProblem: (p: { id: string }) => state.signedOut.has(p.id) ? 'signed out' : null, setExhaustedPlacer: () => {}, setHeadroomRouter: () => {} }))
vi.mock('./capacity-host', () => ({ capacityForProfile: () => null }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => state.panes } }))
vi.mock('../pty-manager', () => ({ ptyManager: { agentDialog: (s: string) => state.dialogs.has(s) ? { kind: state.dialogs.get(s) } : null } }))

const { placeOffExhaustedLive, routeByHeadroomLive, startHeadroomRouting, stopHeadroomRouting } = await import('./routing-host')
const { noteLimitStop, limitStops, __resetLimitStops } = await import('./limit-stops')

function accounts(rows: Record<string, [week: number | null, five: number | null, at?: number, stale?: boolean]>): void {
  state.profiles = Object.keys(rows).map((id) => ({ id, label: id, configDir: `/acct/${id}` }))
  state.facts = new Map(Object.entries(rows).map(([id, [week, five, at = T, stale = false]]) =>
    [id, { id, label: id, weekLeftPercent: week, fiveHourLeftPercent: five, stale, observedAt: at, resetsAt: null } satisfies Fact]))
}

beforeEach(() => {
  state.signedOut.clear(); state.panes = []; state.dialogs.clear(); state.route = true
  state.groups = { canonical: new Map(), members: new Map(), groups: [] }
})
afterEach(() => __resetLimitStops())

describe('518 r1 · a replacement account is judged on its live blockers, not on sign-in and weekly headroom', () => {
  it('a fresh 0 % five-hour window rules an account out, however much of its week is left (Kip G. X1)', () => {
    accounts({ pin: [0, 50], blocked: [90, 0], good: [40, 50] })
    expect(placeOffExhaustedLive('pin')).toMatchObject({ id: 'good', reason: expect.stringMatching(/pin has 0 % of its week left; good has 40 %/) })
  })

  it('a STALE 0 % five-hour reading is not a 0 % (the move gate’s rule), so the account with the most week left wins', () => {
    accounts({ pin: [0, 50], blocked: [90, 0, T, true], good: [40, 50] })
    expect(placeOffExhaustedLive('pin')?.id).toBe('blocked')
  })

  it('a limit stop rules an account out until a reading taken strictly after it; that reading retires the stop', () => {
    accounts({ pin: [0, 50], stopped: [90, 80, T - 1], good: [40, 50] })
    noteLimitStop('stopped', T) // an older reading still says 90 %: no proof the account has room
    expect(placeOffExhaustedLive('pin')).toMatchObject({ id: 'good' })
    accounts({ pin: [0, 50], stopped: [90, 80, T], good: [40, 50] }) // same-time reading: still blocked
    expect(placeOffExhaustedLive('pin')?.id).toBe('good')
    expect(limitStops().has('stopped')).toBe(true)
    accounts({ pin: [0, 50], stopped: [90, 80, T + 1], good: [40, 50] })
    expect(placeOffExhaustedLive('pin')?.id).toBe('stopped')
    expect(limitStops().has('stopped')).toBe(false)
  })

  it('a limit stop on another directory of the same account rules the whole account out', () => {
    accounts({ pin: [0, 50], big: [90, 80], 'big-2': [90, 80], good: [40, 50] })
    state.groups = { canonical: new Map([['big', 'big'], ['big-2', 'big']]), members: new Map([['big', ['big', 'big-2']]]), groups: [] }
    noteLimitStop('big-2', T + 5)
    expect(placeOffExhaustedLive('pin')?.id).toBe('good')
  })

  it.each([
    ['terms', /new-terms screen/],
    ['login', /sign-in screen/],
  ])('a pane on the account at Claude’s %s screen rules the account out', (dialog, why) => {
    accounts({ pin: [0, 50], held: [90, 80], good: [40, 50] })
    state.panes = [{ sessionId: 's-held', kind: 'claude', accountProfileId: 'held' }, { sessionId: 's-good', kind: 'claude', accountProfileId: 'good' }]
    state.dialogs.set('s-held', dialog)
    expect(placeOffExhaustedLive('pin')?.id).toBe('good')
    state.dialogs.delete('s-held')
    expect(placeOffExhaustedLive('pin')?.id).toBe('held') // the screen is answered: the account takes work again
    state.dialogs.set('s-held', dialog)
    state.panes = [{ sessionId: 's-held', kind: 'claude', accountProfileId: 'held' }]
    accounts({ pin: [0, 50], held: [90, 80] })
    expect(placeOffExhaustedLive('pin')?.reason).toMatch(why)
  })

  it('recheck X2: a later STALE reading is no proof of recovery, so the stop stays and the account is ruled out', () => {
    accounts({ pin: [0, 50], stopped: [90, 0, T + 1, true], good: [40, 50] })
    noteLimitStop('stopped', T)
    expect(placeOffExhaustedLive('pin')?.id).toBe('good')
    expect(limitStops().has('stopped')).toBe(true)
  })

  it('recheck X4: a fresh post-stop reading at 0 % is no recovery, and that reading aging stale never becomes one', () => {
    accounts({ pin: [0, 50], stopped: [90, 0, T + 1], good: [40, 50] })
    noteLimitStop('stopped', T)
    expect(placeOffExhaustedLive('pin')?.id).toBe('good')
    expect(limitStops().has('stopped')).toBe(true)
    accounts({ pin: [0, 50], stopped: [90, 0, T + 1, true], good: [40, 50] })
    expect(placeOffExhaustedLive('pin')).toMatchObject({ id: 'good' })
    accounts({ pin: [0, 50], stopped: [90, 30, T + 2], good: [40, 50] }) // fresh, room in both windows: recovered
    expect(placeOffExhaustedLive('pin')?.id).toBe('stopped')
    expect(limitStops().has('stopped')).toBe(false)
  })

  it('recheck X3: a signed-out pin moves whatever its quota says; a signed-out replacement is still never chosen', () => {
    accounts({ pin: [90, 80], good: [40, 50] })
    state.signedOut.add('pin')
    expect(placeOffExhaustedLive('pin')).toMatchObject({ id: 'good', reason: 'pin is not signed in; good has 40 % of its week left' })
    accounts({ pin: [90, 80], out: [95, 90], good: [40, 50] })
    state.signedOut.add('out')
    expect(placeOffExhaustedLive('pin')?.id).toBe('good')
  })

  it('a signed-out account is never a target', () => {
    accounts({ pin: [0, 50], out: [90, 80], good: [40, 50] })
    state.signedOut.add('out')
    expect(placeOffExhaustedLive('pin')?.id).toBe('good')
  })

  it('no eligible account: the pin is kept, and the reason names what ruled out each one', () => {
    accounts({ pin: [0, 50], five: [90, 0], stopped: [80, 80, T - 1], terms: [70, 70], low: [5, 50], out: [60, 60], unknown: [null, null, T] })
    noteLimitStop('stopped', T)
    state.panes = [{ sessionId: 's-terms', kind: 'claude', accountProfileId: 'terms' }]
    state.dialogs.set('s-terms', 'terms')
    state.signedOut.add('out')
    const placed = placeOffExhaustedLive('pin')
    expect(placed?.id).toBeNull()
    expect(placed?.reason).toBe('pin has 0 % of its week left; no other account can take it ('
      + 'five has 0 % of its five-hour window left; stopped was stopped at its usage limit, and no reading since says it has room; '
      + 'terms has a pane at Claude’s new-terms screen, waiting for the founder; low has 5 % of its week left; out is not signed in; '
      + 'unknown has no quota reading)')
  })

  it('518 × 511: a move off a blocked pin names the blocker as a code (five-hour, week, limit stop, sign-in or terms screen)', () => {
    accounts({ pin: [60, 0], good: [40, 50] })
    expect(placeOffExhaustedLive('pin')).toMatchObject({ id: 'good', blocker: { kind: 'zero-five-hour' }, weekLeft: 40 })
    accounts({ pin: [0, 50], good: [40, 50] })
    expect(placeOffExhaustedLive('pin')).toMatchObject({ id: 'good', blocker: { kind: 'zero-week' } })
    accounts({ pin: [90, 80, T - 1], good: [40, 50] })
    noteLimitStop('pin', T)
    expect(placeOffExhaustedLive('pin')).toMatchObject({ id: 'good', blocker: { kind: 'limit-stop' } })
    __resetLimitStops()
    for (const kind of ['login', 'terms'] as const) {
      state.panes = [{ sessionId: 's-pin', kind: 'claude', accountProfileId: 'pin' }]
      state.dialogs.set('s-pin', kind)
      expect(placeOffExhaustedLive('pin')).toMatchObject({ id: 'good', blocker: { kind } })
    }
  })

  it('a pin that is itself blocked (fresh 0 % five-hour, though its week is fine) moves; a stale one stays', () => {
    accounts({ pin: [60, 0], good: [40, 50] })
    expect(placeOffExhaustedLive('pin')).toMatchObject({ id: 'good', reason: 'pin has 0 % of its five-hour window left; good has 40 % of its week left' })
    accounts({ pin: [60, 0, T, true], good: [40, 50] })
    expect(placeOffExhaustedLive('pin')).toBeNull()
  })

  it('the founder’s "route new agents by headroom" switch off keeps every pin, blocked or not', () => {
    accounts({ pin: [0, 0], good: [40, 50] })
    state.route = false
    expect(placeOffExhaustedLive('pin')).toBeNull()
  })

  it('codex panes and a Claude pane that predates accounts (no profile id: the default) are read correctly', () => {
    accounts({ pin: [0, 50], acct_default_claude: [90, 80], good: [40, 50] })
    state.panes = [{ sessionId: 's-cx', kind: 'codex', accountProfileId: null }, { sessionId: 's-old', kind: 'claude', accountProfileId: null }]
    state.dialogs.set('s-cx', 'login')
    expect(placeOffExhaustedLive('pin')?.id).toBe('acct_default_claude') // a codex sign-in screen says nothing about a Claude account
    state.dialogs.set('s-old', 'terms')
    expect(placeOffExhaustedLive('pin')?.id).toBe('good')
  })
})

 it('536: a new default avoids a five-hour wall even when its week has room', () => {
   accounts({ pin: [90, 0], good: [40, 50] })
   expect(routeByHeadroomLive('pin')).toBe('good')
 })
 it('536: a richer candidate at its wall is never preferred', () => {
   accounts({ pin: [40, 50], blocked: [90, 0] })
   expect(routeByHeadroomLive('pin')).toBe('pin')
 })

 it('536: installed admission holds all-walled spawns and excludes unknown/stale alternatives, even with routing off', async () => {
   const { checkSpawnAdmission } = await import('./spawn-admission')
   startHeadroomRouting()
   try {
     accounts({ pin: [0, 50], blocked: [90, 0], unread: [null, null], old: [70, 50, T - 7200_000, true] })
     expect(checkSpawnAdmission('pin')).toMatchObject({ id: null })
     accounts({ pin: [0, 50], good: [40, 50] })
     expect(checkSpawnAdmission('pin')).toMatchObject({ id: 'good' })
     state.route = false
     expect(checkSpawnAdmission('pin')).toMatchObject({ id: null })
     expect(checkSpawnAdmission('good')).toBeNull()
   } finally { stopHeadroomRouting() }
 })
