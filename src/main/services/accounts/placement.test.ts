import { describe, it, expect } from 'vitest'
import { planBurst, pickSpread, nearFiveHourWall, notACandidate, FIVE_HOUR_FILL_MS, type PlacementAccount } from './placement'

const NOW = 10_000_000
const acct = (id: string, over: Partial<PlacementAccount> = {}): PlacementAccount => ({
  id, label: id.toUpperCase(), isDefault: false, signedIn: true, blocked: null,
  weekLeftPercent: 80, fiveHourLeftPercent: 80, stale: false,
  fiveHourFillsAt: null, wallAt: null, budget5hTokens: null, weekTokensLeft: null, busy: 0, ...over,
})
const opts = { now: NOW, probeUnknown: false }
const ids = (accounts: PlacementAccount[], n: number, o = opts) => planBurst(accounts, n, o).map((p) => p.id)

describe('511 placement table', () => {
  it('picks the account with the most 5-hour room', () => {
    expect(pickSpread([acct('a', { fiveHourLeftPercent: 30 }), acct('b', { fiveHourLeftPercent: 70 }), acct('c', { fiveHourLeftPercent: 50 })], opts)?.id).toBe('b')
  })

  it('the 5-hour window comes first: a full week does not beat 5-hour room', () => {
    expect(pickSpread([acct('a', { weekLeftPercent: 95, fiveHourLeftPercent: 20 }), acct('b', { weekLeftPercent: 40, fiveHourLeftPercent: 90 })], opts)?.id).toBe('b')
  })

  it('balances busy agents: room divided by (busy + 1)', () => {
    // a: 80/(3+1)=20 · b: 50/(0+1)=50 → b
    expect(pickSpread([acct('a', { fiveHourLeftPercent: 80, busy: 3 }), acct('b', { fiveHourLeftPercent: 50 })], opts)?.id).toBe('b')
  })

  it('is burn-aware: a window that fills in 2 h has half its room over the next hour', () => {
    // a: 80 % but fills in 2 h → 40 · b: 60 % not burning → 60
    const a = acct('a', { fiveHourLeftPercent: 80, fiveHourFillsAt: NOW + 2 * 3600_000 })
    expect(pickSpread([a, acct('b', { fiveHourLeftPercent: 60 })], opts)?.id).toBe('b')
  })

  it('ties go to the stored default, then to the first account', () => {
    expect(pickSpread([acct('a'), acct('b', { isDefault: true }), acct('c')], opts)?.id).toBe('b')
    expect(pickSpread([acct('a'), acct('b'), acct('c')], opts)?.id).toBe('a')
  })

  it('never a signed-out or blocked account, whatever its room', () => {
    expect(pickSpread([acct('a', { signedIn: false, fiveHourLeftPercent: 100 }), acct('b', { fiveHourLeftPercent: 20 })], opts)?.id).toBe('b')
    expect(pickSpread([acct('a', { blocked: 'a pane on it is at Claude’s sign-in screen', fiveHourLeftPercent: 100 }), acct('b', { fiveHourLeftPercent: 20 })], opts)?.id).toBe('b')
  })

  it('never under the < 10 % week line, never with a weekly wall within 2 h', () => {
    expect(pickSpread([acct('a', { weekLeftPercent: 9, fiveHourLeftPercent: 100 }), acct('b', { fiveHourLeftPercent: 20 })], opts)?.id).toBe('b')
    expect(pickSpread([acct('a', { wallAt: NOW + 3600_000, fiveHourLeftPercent: 100 }), acct('b', { fiveHourLeftPercent: 20 })], opts)?.id).toBe('b')
  })

  it('never near its 5-hour wall (under 10 % or filling within 30 min): what rebalance moves OFF is never a target', () => {
    const low = acct('a', { fiveHourLeftPercent: 9, weekLeftPercent: 100 })
    const filling = acct('a', { fiveHourLeftPercent: 60, fiveHourFillsAt: NOW + FIVE_HOUR_FILL_MS - 1 })
    for (const a of [low, filling]) {
      expect(nearFiveHourWall(a, NOW)).toBe(true)
      expect(notACandidate(a, NOW)).toMatch(/5-hour/)
      expect(pickSpread([a, acct('b', { fiveHourLeftPercent: 15 })], opts)?.id).toBe('b')
    }
  })

  it('nothing qualifies → no pick (the caller keeps its own rule)', () => {
    expect(pickSpread([acct('a', { signedIn: false }), acct('b', { weekLeftPercent: 3 })], opts)).toBeNull()
    expect(pickSpread([], opts)).toBeNull()
  })

  it('unknown or stale quota is no number: no candidate with usage polling off', () => {
    const unknown = acct('a', { weekLeftPercent: null, fiveHourLeftPercent: null })
    const stale = acct('c', { stale: true, fiveHourLeftPercent: 100 })
    expect(ids([unknown, stale, acct('b', { fiveHourLeftPercent: 10 })], 3)).toEqual(['b', 'b', 'b'])
    expect(pickSpread([unknown, stale], opts)).toBeNull()
  })

  it('with usage polling on, an account with no reading takes ONE agent (at the median room) until it has one', () => {
    const unknown = acct('u', { weekLeftPercent: null, fiveHourLeftPercent: null })
    const picks = planBurst([acct('a', { fiveHourLeftPercent: 60 }), unknown], 4, { now: NOW, probeUnknown: true })
    expect(picks.map((p) => p.id)).toEqual(['a', 'u', 'a', 'a'])
    expect(picks[1].why).toMatch(/no usage reading yet/)
    expect(pickSpread([acct('a', { fiveHourLeftPercent: 60 }), { ...unknown, busy: 1 }], { now: NOW, probeUnknown: true })?.id).toBe('a')
  })

  it('compares plans by tokens when every known account has a 5-hour budget (a bigger plan at a lower % can have more room)', () => {
    const small = acct('pro', { fiveHourLeftPercent: 90, budget5hTokens: 1_000_000 }) // 0.9M
    const big = acct('max', { fiveHourLeftPercent: 40, budget5hTokens: 10_000_000 }) // 4M
    expect(pickSpread([small, big], opts)?.id).toBe('max')
    // the week's tokens cap the room
    expect(pickSpread([small, { ...big, weekTokensLeft: 500_000 }], opts)?.id).toBe('pro')
    // one account without an estimate → percent for all (90 % beats 40 %)
    expect(pickSpread([small, { ...big, budget5hTokens: null }], opts)?.id).toBe('pro')
  })

  it('says why in one line, naming the runner-up', () => {
    const why = pickSpread([acct('a', { fiveHourLeftPercent: 62, busy: 2 }), acct('b', { fiveHourLeftPercent: 40, busy: 4 })], opts)!.why
    expect(why).toBe('spread: 62 % of its 5-hour window left, 2 busy here · B: 40 % of its 5-hour window left, 4 busy')
  })
})

describe('511 burst', () => {
  it('10 workers across 3 equal accounts: 4 · 3 · 3, interleaved, never all on one', () => {
    const accounts = [acct('a', { isDefault: true }), acct('b'), acct('c')]
    const picks = ids(accounts, 10)
    expect(picks).toEqual(['a', 'b', 'c', 'a', 'b', 'c', 'a', 'b', 'c', 'a'])
  })

  it('10 workers across 3 accounts by room: the shares follow the room', () => {
    const accounts = [acct('a', { fiveHourLeftPercent: 60 }), acct('b', { fiveHourLeftPercent: 30 }), acct('c', { fiveHourLeftPercent: 10 + 0 })]
    const picks = ids(accounts, 10)
    const count = (id: string) => picks.filter((p) => p === id).length
    expect([count('a'), count('b'), count('c')]).toEqual([6, 3, 1])
  })

  it('existing load counts: a busy account gets fewer of the burst', () => {
    const picks = ids([acct('a', { busy: 4 }), acct('b'), acct('c')], 6)
    expect(picks.filter((p) => p === 'a').length).toBe(0)
    expect(picks.filter((p) => p === 'b').length).toBe(3)
  })

  it('N single picks with busy raised after each equal the batch (what the host reservations rely on)', () => {
    const accounts = [acct('a', { fiveHourLeftPercent: 70, busy: 1 }), acct('b', { fiveHourLeftPercent: 45 }), acct('c', { fiveHourLeftPercent: 25, isDefault: true })]
    const batch = ids(accounts, 10)
    const sequential: string[] = []
    const live = accounts.map((a) => ({ ...a }))
    for (let i = 0; i < 10; i++) {
      const p = pickSpread(live, opts)!
      sequential.push(p.id)
      live.find((a) => a.id === p.id)!.busy++
    }
    expect(sequential).toEqual(batch)
  })
})
