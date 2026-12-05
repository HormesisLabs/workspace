import { describe, expect, it } from 'vitest'
import { FABLE_AMBER_PERCENT, FABLE_CAP_PERCENT, fableShare, fableShareDetail, fableShareLevel, fableShareText, fableWeekStart, type FableShare } from './fable-share'
import { CAPACITY_STALE_MS } from './capacity-gauge'

const NOW = 1_800_000_000_000
const HOUR = 3600_000
const reading = (usedPercent: number, over: Partial<{ at: number; resetsAt: number }> = {}) => ({ at: NOW - 60_000, usedPercent, resetsAt: NOW + 24 * HOUR, ...over })
const share = (fableSharePercent: number | null, over: Partial<FableShare> = {}): FableShare => ({ ...fableShare({ reading: null, estimateTokens: null, budgetTokens: null, now: NOW }), fableSharePercent, ...over })

describe('576 Fable share: the provider row', () => {
  it('reads the row as a share of the Fable limit: 100 % of the limit is 50 % of the week', () => {
    expect(fableShare({ reading: reading(100), estimateTokens: null, budgetTokens: null, now: NOW }).fableSharePercent).toBe(50)
    expect(fableShare({ reading: reading(2), estimateTokens: null, budgetTokens: null, now: NOW }).fableSharePercent).toBe(1)
    expect(fableShare({ reading: reading(3), estimateTokens: null, budgetTokens: null, now: NOW }).fableSharePercent).toBe(1.5)
  })

  it("keeps the provider's own number beside the converted share", () => {
    expect(fableShare({ reading: reading(84), estimateTokens: null, budgetTokens: null, now: NOW })).toMatchObject({ fableSharePercent: 42, fableCapPercent: FABLE_CAP_PERCENT, limitUsedPercent: 84, source: 'provider', confidence: 'provider', stale: false })
  })

  it('wins over a transcript estimate', () => {
    expect(fableShare({ reading: reading(10), estimateTokens: 900, budgetTokens: 1000, now: NOW })).toMatchObject({ fableSharePercent: 5, source: 'provider' })
  })

  it('an old reading stays (use only grows inside a window) but says it is stale', () => {
    expect(fableShare({ reading: reading(90, { at: NOW - CAPACITY_STALE_MS - 1 }), estimateTokens: null, budgetTokens: null, now: NOW })).toMatchObject({ fableSharePercent: 45, stale: true })
  })

  it('a reading from a finished week says nothing: the estimate speaks, or nothing does', () => {
    const finished = reading(90, { resetsAt: NOW - 1 })
    expect(fableShare({ reading: finished, estimateTokens: null, budgetTokens: null, now: NOW })).toMatchObject({ fableSharePercent: null, source: null, confidence: 'none' })
    expect(fableShare({ reading: finished, estimateTokens: 100, budgetTokens: 1000, now: NOW })).toMatchObject({ fableSharePercent: 10, source: 'estimate' })
  })
})

describe('576 Fable share: the transcript estimate', () => {
  it('is Fable weighted tokens over the weekly budget', () => {
    expect(fableShare({ reading: null, estimateTokens: 126_000_000, budgetTokens: 1_260_000_000, now: NOW })).toMatchObject({ fableSharePercent: 10, source: 'estimate', limitUsedPercent: null })
  })

  it('never claims more than low confidence: it measured about 8 times under the provider row', () => {
    expect(fableShare({ reading: null, estimateTokens: 10, budgetTokens: 1000, now: NOW }).confidence).toBe('low')
  })

  it('has no share without a budget or without tokens to count', () => {
    expect(fableShare({ reading: null, estimateTokens: 10, budgetTokens: null, now: NOW })).toMatchObject({ fableSharePercent: null, source: null, confidence: 'none' })
    expect(fableShare({ reading: null, estimateTokens: null, budgetTokens: 1000, now: NOW })).toMatchObject({ fableSharePercent: null, confidence: 'none' })
    expect(fableShare({ reading: null, estimateTokens: 10, budgetTokens: 0, now: NOW }).fableSharePercent).toBeNull()
  })

  it('counts from seven days before the coming reset, and only from a reset still ahead', () => {
    expect(fableWeekStart(NOW + HOUR, NOW)).toBe(NOW + HOUR - 7 * 24 * HOUR)
    expect(fableWeekStart(NOW - 1, NOW)).toBeNull()
    expect(fableWeekStart(null, NOW)).toBeNull()
  })
})

describe('576 Fable share: levels and words', () => {
  it('turns amber at 40 % and red at 50 %', () => {
    expect(FABLE_AMBER_PERCENT).toBe(40)
    expect(fableShareLevel(share(39.9))).toBe('normal')
    expect(fableShareLevel(share(40))).toBe('amber')
    expect(fableShareLevel(share(49.9))).toBe('amber')
    expect(fableShareLevel(share(50))).toBe('red')
    expect(fableShareLevel(share(null))).toBe('normal')
    expect(fableShareLevel(null)).toBe('normal')
  })

  it('an estimate carries a tilde and says so; the provider row names its source', () => {
    const estimate = fableShare({ reading: null, estimateTokens: 120, budgetTokens: 1000, now: NOW })
    expect(fableShareText(estimate)).toBe('Fable ~76 % left')
    expect(fableShareDetail(estimate)).toMatch(/estimate/i)
    expect(fableShareDetail(estimate)).toMatch(/low confidence/i)
    expect(fableShareDetail(estimate)).toMatch(/not Anthropic/i)
    const provider = fableShare({ reading: reading(24), estimateTokens: null, budgetTokens: null, now: NOW })
    expect(fableShareText(provider)).toBe('Fable 76 % left')
    expect(fableShareDetail(provider)).toContain('76 % of the Fable limit left (24 % used)')
  })

  it('reads 0 % left only at the cap', () => {
    expect(fableShareText(fableShare({ reading: reading(99), estimateTokens: null, budgetTokens: null, now: NOW }))).toBe('Fable 1 % left')
    expect(fableShareText(fableShare({ reading: reading(100), estimateTokens: null, budgetTokens: null, now: NOW }))).toBe('Fable 0 % left')
  })

  it('shows one decimal only under 10 % left and nothing when there is no share', () => {
    expect(fableShareText(fableShare({ reading: reading(3), estimateTokens: null, budgetTokens: null, now: NOW }))).toBe('Fable 97 % left')
    expect(fableShareText(share(null))).toBeNull()
    expect(fableShareText(null)).toBeNull()
    expect(fableShareDetail(null)).toBeNull()
  })
})

describe('700 fractional provider readings keep their own number', () => {
  it('99.5 and 99.9 used read 0.5 and 0.1 left, in the text and the detail', () => {
    for (const [used, left] of [[99.5, '0.5'], [99.9, '0.1']] as const) {
      const f = fableShare({ reading: reading(used), estimateTokens: null, budgetTokens: null, now: NOW })
      expect(fableShareText(f)).toBe(`Fable ${left} % left`)
      expect(fableShareDetail(f)).toContain(`${left} % of the Fable limit left`)
    }
  })
})
