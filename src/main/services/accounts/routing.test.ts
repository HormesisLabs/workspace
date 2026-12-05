import { describe, expect, it } from 'vitest'
import { routeNewAgentByHeadroom, ROUTE_MARGIN, BUDGET_RATIO, WALL_ROUTE_MS } from './routing'

/** Quota-aware default for new agents (docs/PLAN-CAPACITY.md item 4; dedupe follow-up). */
const c = (id: string, weekLeftPercent: number | null, usable = true) => ({ id, weekLeftPercent, usable })

describe('routeNewAgentByHeadroom', () => {
  it('keeps the default unless another account is clearly better (≥ margin more of the week left)', () => {
    expect(routeNewAgentByHeadroom('a', [c('a', 60), c('b', 70)]).id).toBe('a')
    expect(routeNewAgentByHeadroom('a', [c('a', 60), c('b', 60 + ROUTE_MARGIN)]).id).toBe('b')
    expect(routeNewAgentByHeadroom('a', [c('a', 60), c('b', 95), c('c', 99)]).id).toBe('c')
  })
  it('a default under 10 % routes to any account at or above 10 %', () => {
    expect(routeNewAgentByHeadroom('a', [c('a', 4), c('b', 15)])).toMatchObject({ id: 'b' })
    expect(routeNewAgentByHeadroom('a', [c('a', 4), c('b', 8)]).id).toBe('a')
  })
  it('unknown quota never routes (not a "0 %"); unusable accounts are never targets; a missing default stays', () => {
    expect(routeNewAgentByHeadroom('a', [c('a', null), c('b', 99)]).id).toBe('a')
    expect(routeNewAgentByHeadroom('a', [c('a', 5), c('b', null)]).id).toBe('a')
    expect(routeNewAgentByHeadroom('a', [c('a', 5), c('b', 99, false)]).id).toBe('a')
    expect(routeNewAgentByHeadroom('zzz', [c('a', 5), c('b', 99)]).id).toBe('zzz')
  })
  it('says why when it routes', () => {
    expect(routeNewAgentByHeadroom('a', [c('a', 4), c('b', 95)]).reason).toMatch(/default has 4 %.*b has 95 %/)
  })
})

describe('R5c: routing by remaining budget', () => {
  const H = 3600_000, now = 1_800_000_000_000
  const t = (id: string, weekLeftPercent: number, tokensLeft: number | null, wallAt: number | null = null) => ({ id, weekLeftPercent, usable: true, tokensLeft, wallAt })
  it('with estimates on both sides the percentage no longer decides: a bigger remaining budget wins at the ratio, a smaller one never does', () => {
    expect(routeNewAgentByHeadroom('a', [t('a', 80, 100_000_000), t('b', 40, 400_000_000)], now).id).toBe('b')
    expect(routeNewAgentByHeadroom('a', [t('a', 80, 100_000_000), t('b', 40, 100_000_000 * BUDGET_RATIO - 1)], now).id).toBe('a')
    expect(routeNewAgentByHeadroom('a', [t('a', 50, 300_000_000), t('b', 90, 200_000_000)], now).id).toBe('a')
  })
  it('a default whose wall is within 2 h routes away to a candidate whose wall is later (or none)', () => {
    expect(routeNewAgentByHeadroom('a', [t('a', 30, 50_000_000, now + WALL_ROUTE_MS / 2), t('b', 30, 40_000_000, null)], now)).toMatchObject({ id: 'b', reason: /hits its wall in \d+ min/ })
    expect(routeNewAgentByHeadroom('a', [t('a', 30, 50_000_000, now + H), t('b', 30, 40_000_000, now + H / 2)], now).id).toBe('a')
  })
  it('r3 (review required fix): the < 10 % floor runs ahead of the budget ratio — a default at 3 % never receives new agents while another account is above the line', () => {
    expect(routeNewAgentByHeadroom('d', [t('d', 3, 20_000_000), t('b', 90, 25_000_000)], now)).toMatchObject({ id: 'b', reason: 'the default has 3 % of its week left; b has 90 %' })
    // Both under the line: the budget rule still decides (nowhere better by percentage).
    expect(routeNewAgentByHeadroom('d', [t('d', 3, 20_000_000), t('b', 5, 25_000_000)], now).id).toBe('d')
    expect(routeNewAgentByHeadroom('d', [t('d', 3, 20_000_000), t('b', 5, 40_000_000)], now).id).toBe('b')
  })
  it('without an estimate on one side it falls back to the percentage rule', () => {
    expect(routeNewAgentByHeadroom('a', [t('a', 30, null), t('b', 80, 999_000_000)], now).id).toBe('b')
    expect(routeNewAgentByHeadroom('a', [t('a', 30, 5_000_000), t('b', 80, null)], now).id).toBe('b')
  })
})

describe('518: a scheduled node pinned to an exhausted account is placed on one with headroom', () => {
  it('moves only off an account under the low-quota line, to the usable account with the most week left at or above it', async () => {
    const { placeOffExhausted } = await import('./routing')
    expect(placeOffExhausted('a', [c('a', 0), c('b', 40), c('c', 80)])).toMatchObject({ id: 'c' })
    expect(placeOffExhausted('a', [c('a', 0), c('b', 40), c('c', 80, false)])).toMatchObject({ id: 'b' }) // never an unusable account
    expect(placeOffExhausted('a', [c('a', 0), c('b', 5)])).toMatchObject({ id: null, reason: 'a has 0 % of its week left; no other account can take it (b has 5 % of its week left)' }) // stay; the hold is recorded
    expect(placeOffExhausted('a', [c('a', 50), c('b', 99)])).toBeNull() // a pin with headroom is kept, however good another is
    expect(placeOffExhausted('a', [c('a', null), c('b', 99)])).toBeNull() // unknown is not exhausted
    expect(placeOffExhausted('a', [c('a', 3), c('b', 60)])!.reason).toMatch(/a has 3 % of its week left; b has 60 %/)
    expect(placeOffExhausted('a', [c('a', 90, false), c('b', 40)])).toMatchObject({ id: 'b', reason: 'a is not signed in; b has 40 % of its week left' }) // recheck X3
  })

  it('518 × 511: a move names the pin’s blocker as a code and the target’s week, for the pane’s placement line', async () => {
    const { placeOffExhausted } = await import('./routing')
    expect(placeOffExhausted('a', [c('a', 3), c('b', 60)])).toMatchObject({ id: 'b', blocker: { kind: 'low-week', weekLeft: 3 }, weekLeft: 60 })
    expect(placeOffExhausted('a', [c('a', 90, false), c('b', 40)])).toMatchObject({ id: 'b', blocker: { kind: 'signed-out' }, weekLeft: 40 })
    expect(placeOffExhausted('a', [{ ...c('a', 90), blocked: { code: 'terms', words: 'has a pane at Claude’s new-terms screen' } }, c('b', 40)]))
      .toMatchObject({ id: 'b', reason: 'a has a pane at Claude’s new-terms screen; b has 40 % of its week left', blocker: { kind: 'terms' }, weekLeft: 40 })
  })
})
