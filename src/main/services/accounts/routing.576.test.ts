import { describe, expect, it } from 'vitest'
import { pickFableAccount, type FableCandidate } from './routing'
import { fableShare } from '../../../shared/fable-share'

const NOW = 1_800_000_000_000
const HOUR = 3600_000
const row = (usedPercent: number, resetsInH: number, ageMs = 60_000) => fableShare({ reading: { at: NOW - ageMs, usedPercent, resetsAt: NOW + resetsInH * HOUR }, estimateTokens: null, budgetTokens: null, now: NOW })
const account = (id: string, usedPercent: number, resetsInH: number, over: Partial<FableCandidate> = {}): FableCandidate => ({ id, weekLeftPercent: 60, usable: true, fable: row(usedPercent, resetsInH), ...over })
const pick = (...c: FableCandidate[]) => pickFableAccount(c, 95, NOW)?.id ?? null

describe('576 pickFableAccount', () => {
  it('picks the account whose week resets soonest, among those with Fable headroom', () => {
    expect(pick(account('later', 10, 120), account('soon', 40, 6), account('middle', 10, 48))).toBe('soon')
  })

  it('between resets within the hour, picks the most Fable headroom', () => {
    expect(pick(account('a', 60, 6), account('b', 20, 6.5))).toBe('b')
  })

  it('measures the hour from the soonest reset, so a chain of near resets cannot drift later', () => {
    expect(pick(account('first', 60, 6), account('near', 40, 6.8), account('drift', 0, 7.5))).toBe('near')
  })

  it('never picks an account at its Fable cap', () => {
    expect(pick(account('capped', 100, 1), account('open', 10, 100))).toBe('open')
    expect(pick(account('capped', 100, 1))).toBeNull()
  })

  it('leaves room for the agent it is placing: 49.5 % is no place for one more', () => {
    expect(pick(account('full', 99, 1), account('open', 10, 100))).toBe('open')
    expect(pick(account('edge', 97, 1))).toBe('edge')
    expect(pick(account('edge', 99, 1))).toBeNull()
  })

  it('counts agents already booked since the reading', () => {
    expect(pick(account('booked', 90, 1, { fableBookedPoints: 4 }), account('open', 10, 100))).toBe('booked')
    expect(pick(account('booked', 90, 1, { fableBookedPoints: 5 }), account('open', 10, 100))).toBe('open')
  })

  it('never picks an account whose week is at or under the auto-switch threshold', () => {
    expect(pick(account('low', 10, 1, { weekLeftPercent: 5 }), account('open', 10, 100))).toBe('open')
    expect(pickFableAccount([account('edge', 10, 1, { weekLeftPercent: 30 })], 70, NOW)).toBeNull()
    expect(pickFableAccount([account('above', 10, 1, { weekLeftPercent: 31 })], 70, NOW)?.id).toBe('above')
  })

  it('keeps the < 10 % line whatever the threshold says', () => {
    expect(pickFableAccount([account('low', 10, 1, { weekLeftPercent: 9 })], 99, NOW)).toBeNull()
  })

  it('never picks an account walled within two hours, blocked, signed out or with an unknown week', () => {
    expect(pick(account('wall', 10, 1, { wallAt: NOW + HOUR }), account('open', 10, 100))).toBe('open')
    expect(pick(account('blocked', 10, 1, { blocked: { code: 'limit-stop', words: 'stopped' } }), account('open', 10, 100))).toBe('open')
    expect(pick(account('out', 10, 1, { usable: false }), account('open', 10, 100))).toBe('open')
    expect(pick(account('unknown', 10, 1, { weekLeftPercent: null }), account('open', 10, 100))).toBe('open')
  })

  it('a later wall is no reason to leave', () => {
    expect(pick(account('wall', 10, 1, { wallAt: NOW + 3 * HOUR }), account('open', 10, 100))).toBe('wall')
  })

  it('skips an account near its five-hour wall', () => {
    expect(pick(account('five', 10, 1, { fiveHourLeftPercent: 9 }), account('open', 10, 100))).toBe('open')
  })

  it('unknown never routes: no reading, an estimate, an old reading or a finished week are not targets', () => {
    const estimate = fableShare({ reading: null, estimateTokens: 1, budgetTokens: 1000, now: NOW })
    expect(pick(account('none', 0, 1, { fable: null }))).toBeNull()
    expect(pick(account('estimate', 0, 1, { fable: estimate }))).toBeNull()
    expect(pick(account('old', 0, 1, { fable: row(10, 1, 2 * HOUR) }))).toBeNull()
    expect(pick(account('finished', 0, 1, { fable: { ...row(10, 1), resetsAt: NOW - 1 } }))).toBeNull()
  })

  it('an estimate never routes, even one that carries a time and a reset', () => {
    const estimate = fableShare({ reading: null, estimateTokens: 1, budgetTokens: 1000, now: NOW })
    expect(pick(account('estimate', 0, 1, { fable: { ...estimate, observedAt: NOW - 60_000, resetsAt: NOW + HOUR } }))).toBeNull()
  })

  it('re-checks age at the moment of the pick, not the flag saved with the snapshot', () => {
    const saved = row(10, 1)
    expect(pickFableAccount([account('a', 0, 1, { fable: { ...saved, stale: false, observedAt: NOW - 2 * HOUR } })], 95, NOW)).toBeNull()
  })

  it('says why in words', () => {
    expect(pickFableAccount([account('a', 40, 6)], 95, NOW)?.why).toBe('Started here for Fable: this account has used 20 % of its 50 % and its week resets in 6 h')
  })
})
