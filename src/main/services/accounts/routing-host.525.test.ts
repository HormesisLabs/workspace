/** 525: the fleet capacity hold (context-caps/fleet-hold.ts) reads each account's live blockers from 518's helpers, not
 *  a third copy: `liveAccountBlockers` = `blockerOf` (a stop or a screen before a 0 % window, since a reset clears only
 *  the window) or signed out, keyed by every directory of the account. Same fakes as routing-host.518.test.ts. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const T = 1_800_000_000_000
const state = vi.hoisted(() => ({
  profiles: [] as Array<{ id: string; label: string; configDir?: string }>,
  facts: new Map<string, unknown>(),
  signedOut: new Set<string>(),
  panes: [] as Array<{ sessionId: string; kind: 'claude' | 'codex'; accountProfileId?: string | null }>,
  dialogs: new Map<string, string>(),
  groups: { canonical: new Map<string, string>(), members: new Map<string, string[]>(), groups: [] as unknown[] },
}))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./profiles', () => ({ accountStore: () => ({ autoSwitch: () => ({ routeNewAgentsByHeadroom: true }), snapshot: () => ({ profiles: state.profiles }) }) }))
vi.mock('./account-facts', () => ({ allAccountFacts: () => state.facts }))
vi.mock('./account-groups-host', () => ({ liveAccountGroups: () => state.groups }))
vi.mock('./identity-host', () => ({ signInProblem: (p: { id: string }) => state.signedOut.has(p.id) ? 'signed out' : null, setExhaustedPlacer: () => {}, setHeadroomRouter: () => {} }))
vi.mock('./capacity-host', () => ({ capacityForProfile: () => null }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => state.panes } }))
vi.mock('../pty-manager', () => ({ ptyManager: { agentDialog: (s: string) => state.dialogs.has(s) ? { kind: state.dialogs.get(s) } : null } }))

const { liveAccountBlockers, placeOffExhaustedLive } = await import('./routing-host')
const { noteLimitStop, __resetLimitStops } = await import('./limit-stops')

function accounts(rows: Record<string, [week: number | null, five: number | null, at?: number]>): void {
  state.profiles = Object.keys(rows).map((id) => ({ id, label: id, configDir: `/acct/${id}` }))
  state.facts = new Map(Object.entries(rows).map(([id, [week, five, at = T]]) => [id, { id, label: id, weekLeftPercent: week, fiveHourLeftPercent: five, stale: false, observedAt: at, resetsAt: null }]))
}

beforeEach(() => { state.signedOut.clear(); state.panes = []; state.dialogs.clear(); state.groups = { canonical: new Map(), members: new Map(), groups: [] } })
afterEach(() => __resetLimitStops())

describe('525 · liveAccountBlockers: 518\'s live blockers for the fleet hold', () => {
  it('names each blocked account by its blocker and leaves the free ones out', () => {
    accounts({ free: [60, 80], used: [0, 50], five: [70, 0], stopped: [90, 80, T - 1], out: [95, 90], terms: [80, 80] })
    noteLimitStop('stopped', T)
    state.signedOut.add('out')
    state.panes = [{ sessionId: 's-terms', kind: 'claude', accountProfileId: 'terms' }]
    state.dialogs.set('s-terms', 'terms')
    const b = liveAccountBlockers()
    expect(b.has('free')).toBe(false)
    expect(b.get('used')).toEqual({ code: 'zero-week', words: 'has 0 % of its week left' })
    expect(b.get('five')).toEqual({ code: 'zero-five-hour', words: 'has 0 % of its five-hour window left' })
    expect(b.get('stopped')?.code).toBe('limit-stop')
    expect(b.get('out')).toEqual({ code: 'signed-out', words: 'is not signed in' })
    expect(b.get('terms')?.code).toBe('terms')
  })

  it('a used-up account with a terms screen reports the screen (a reset will not clear it); 518\'s placement still words the 0 %', () => {
    accounts({ pin: [0, 50], usedterms: [0, 50] })
    state.panes = [{ sessionId: 's', kind: 'claude', accountProfileId: 'usedterms' }]
    state.dialogs.set('s', 'terms')
    expect(liveAccountBlockers().get('usedterms')?.code).toBe('terms')
    expect(placeOffExhaustedLive('pin')?.reason).toMatch(/usedterms has 0 % of its week left/)
  })

  it('keys a blocker by every directory of the account (the capacity model names the canonical one)', () => {
    accounts({ big: [90, 80], 'big-2': [90, 80] })
    state.groups = { canonical: new Map([['big', 'big'], ['big-2', 'big']]), members: new Map([['big', ['big', 'big-2']]]), groups: [] }
    noteLimitStop('big-2', T + 5)
    const b = liveAccountBlockers()
    expect(b.get('big')?.code).toBe('limit-stop')
    expect(b.get('big-2')?.code).toBe('limit-stop')
  })
})

describe('525 r1 R1 (Kip G.): freshness reaches the fleet hold', () => {
  it('a stale freshest reading is `stale` (its 0 % five-hour window no longer shows, but nothing proves room); none is `no-reading`', () => {
    accounts({ a: [70, 0] })
    expect(liveAccountBlockers().get('a')?.code).toBe('zero-five-hour')
    ;(state.facts.get('a') as { stale: boolean }).stale = true
    expect(liveAccountBlockers().get('a')).toEqual({ code: 'stale', words: 'has only a stale quota reading, which proves no room now' })
    state.profiles = [...state.profiles, { id: 'never', label: 'never', configDir: '/acct/never' }]
    expect(liveAccountBlockers().get('never')).toEqual({ code: 'no-reading', words: 'has no quota reading' })
  })
  it('a human blocker still wins over staleness (an aged stop plus a stale later positive reading stays a stop)', () => {
    accounts({ a: [70, 80, T + 1] })
    noteLimitStop('a', T)
    ;(state.facts.get('a') as { stale: boolean }).stale = true
    expect(liveAccountBlockers().get('a')?.code).toBe('limit-stop')
  })
})
