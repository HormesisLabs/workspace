import { describe, expect, it } from 'vitest'
import { buildIntervals, burnRate, capacityLine, capacityPressure, WALL_TIGHT_MS, estimateBudget, estimateCapacity, monotone, resetCheck, shortDuration, shortTokens, weightedTokens, type CapacitySample, type TokenEvent } from './capacity'

/** R5a: the budget behind the gauge, from Δ used % vs tokens spent. Synthetic fleet: the account's
 *  true budget is 2,000,000 weighted tokens per week (1 % = 20,000), sampled every 5 min. */
const H = 3600_000, M = 60_000
const T0 = 1_800_000_000_000
const RESET = T0 + 5 * 24 * H

function synth(opts: { intervals: number; budget: number; noise?: number; tokensPerInterval?: (i: number) => number }): { samples: CapacitySample[]; events: TokenEvent[] } {
  const samples: CapacitySample[] = [{ at: T0, sevenDayUsed: 20, fiveHourUsed: 10, sevenDayResetsAt: RESET, fiveHourResetsAt: T0 + 4 * H }]
  const events: TokenEvent[] = []
  let used = 20
  let seed = 7
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - 0.5 }
  for (let i = 1; i <= opts.intervals; i++) {
    const at = T0 + i * 5 * M
    // ~0.3 % of the week per 5 minutes: a day of samples stays well under 100 %.
    const tokens = opts.tokensPerInterval ? opts.tokensPerInterval(i) : 5_000 + Math.round(2_000 * (rnd() + 0.5))
    // Two messages inside the interval.
    events.push({ at: at - 3 * M, tokens: tokens * 0.6 }, { at: at - M, tokens: tokens * 0.4 })
    used += (tokens / opts.budget) * 100 * (1 + (opts.noise ?? 0) * rnd())
    samples.push({ at, sevenDayUsed: Math.min(100, used), fiveHourUsed: 10 + i, sevenDayResetsAt: RESET, fiveHourResetsAt: T0 + 4 * H })
  }
  return { samples, events }
}

describe('weightedTokens', () => {
  it('weights by the relative prices: output 5×, cache write 1.25×, cache read 0.1×', () => {
    expect(weightedTokens({ freshIn: 100, cacheWrite: 100, cacheRead: 1000, out: 10 })).toBe(100 + 125 + 100 + 50)
  })
})

describe('buildIntervals', () => {
  it('pairs consecutive samples with the tokens spent between them; a drop (reset) or a moved reset stamp is no interval', () => {
    const { samples, events } = synth({ intervals: 3, budget: 2_000_000 })
    const iv = buildIntervals(samples, events, 0)
    expect(iv).toHaveLength(3)
    expect(iv[0].tokens).toBeGreaterThan(0)
    const reset = [...samples, { at: samples[3].at + 5 * M, sevenDayUsed: 1, fiveHourUsed: 0, sevenDayResetsAt: RESET + 7 * 24 * H }]
    expect(buildIntervals(reset, events, 0)).toHaveLength(3)
    // A small dip (two sessions reading a few points apart) is noise, not a reset: held at the previous high.
    const dip = [...samples, { at: samples[3].at + 5 * M, sevenDayUsed: samples[3].sevenDayUsed - 2, fiveHourUsed: 0, sevenDayResetsAt: RESET }]
    expect(buildIntervals(dip, events, 0)).toHaveLength(4)
    // Default binning: 30-minute intervals out of 5-minute samples.
    const long = synth({ intervals: 60, budget: 2_000_000 })
    expect(buildIntervals(long.samples, long.events)).toHaveLength(10)
  })
})

describe('estimateBudget', () => {
  it('recovers the true budget from clean data with a tight band and high confidence', () => {
    const { samples, events } = synth({ intervals: 150, budget: 2_000_000 }) // 12.5 h of 5-minute samples → 25 half-hour intervals
    const b = estimateBudget(buildIntervals(samples, events))
    expect(b.confidence).toBe('high')
    expect(b.budgetTokens!).toBeGreaterThan(1_950_000); expect(b.budgetTokens!).toBeLessThan(2_050_000)
    expect(b.budgetLow!).toBeLessThan(b.budgetTokens!); expect(b.budgetHigh!).toBeGreaterThan(b.budgetTokens!)
    expect(b.r2!).toBeGreaterThan(0.95)
  })
  it('noisy data still lands within 15 % with a wider band; too few intervals is "none"', () => {
    const { samples, events } = synth({ intervals: 90, budget: 2_000_000, noise: 0.4 }) // 15 half-hour intervals
    const b = estimateBudget(buildIntervals(samples, events))
    expect(b.confidence).toBe('medium')
    expect(Math.abs(b.budgetTokens! - 2_000_000) / 2_000_000).toBeLessThan(0.15)
    expect(b.budgetHigh! - b.budgetLow!).toBeGreaterThan(0)
    const few = synth({ intervals: 24, budget: 2_000_000 }) // 4 half-hour intervals
    expect(estimateBudget(buildIntervals(few.samples, few.events)).confidence).toBe('none')
  })
  it('zero-token intervals carry no information; a gauge that never moves gives no budget', () => {
    const { samples, events } = synth({ intervals: 60, budget: 2_000_000, tokensPerInterval: () => 0 })
    expect(estimateBudget(buildIntervals(samples, events)).confidence).toBe('none')
  })
})

describe('R5a r2: quantised gauge, the 5-hour window, and the check against a known reset', () => {
  it('a gauge that moves in whole percent: the pooled ratio recovers the budget where per-interval slopes are mostly noise; a constant Δ is a perfect fit', () => {
    // 5,000 tokens per 5 min against a 2 M budget = 0.25 % per sample, reported as whole percent.
    const { samples, events } = synth({ intervals: 150, budget: 2_000_000, tokensPerInterval: () => 5_000 })
    const rounded = samples.map((x) => ({ ...x, sevenDayUsed: Math.round(x.sevenDayUsed) }))
    const b = estimateBudget(buildIntervals(rounded, events))
    expect(Math.abs(b.budgetTokens! - 2_000_000) / 2_000_000).toBeLessThan(0.1)
    expect(b.budgetLow!).toBeLessThan(b.budgetTokens!); expect(b.budgetHigh!).toBeGreaterThan(b.budgetTokens!)
    // Every interval identical (6 samples × 5,000 = 30,000 tokens = 1.5 %): zero residual → r² 1, not "null → medium at best".
    const exact = synth({ intervals: 150, budget: 2_000_000, tokensPerInterval: () => 5_000 })
    expect(estimateBudget(buildIntervals(exact.samples, exact.events)).r2).toBe(1)
  })
  it('the same model on the 5-hour window: its own runs (a reset every few hours), its own budget', () => {
    const { samples, events } = synth({ intervals: 150, budget: 2_000_000 })
    // 5-hour used climbs 1 point per sample from 10; make it reset at sample 60 (→ 0) and climb again.
    const five = samples.map((x, i) => ({ ...x, fiveHourUsed: i < 60 ? 10 + i : i - 60, fiveHourResetsAt: i < 60 ? T0 + 4 * H : T0 + 9 * H }))
    expect(monotone(five, 'fiveHour').length).toBe(2)
    const b5 = estimateBudget(buildIntervals(five, events, undefined, 'fiveHour'))
    expect(b5.budgetTokens).not.toBeNull() // 1 point per 5 min at ~6,000 tokens → ~600k per 5-hour window
    expect(b5.budgetTokens!).toBeGreaterThan(400_000); expect(b5.budgetTokens!).toBeLessThan(800_000)
    expect(estimateCapacity(five, events, T0 + 150 * 5 * M).budget5h.budgetTokens).toBe(b5.budgetTokens)
  })
  it('checked against a known reset: tokens spent since the window last started predict the gauge; the error is what the panel shows', () => {
    const { samples, events } = synth({ intervals: 150, budget: 2_000_000 })
    const five = samples.map((x, i) => ({ ...x, fiveHourUsed: i < 60 ? 10 + i : i - 60, fiveHourResetsAt: i < 60 ? T0 + 4 * H : T0 + 9 * H }))
    const c = resetCheck(five, events, 600_000, 'fiveHour')!
    expect(c).toMatchObject({ window: 'fiveHour', resetAt: T0 + 60 * 5 * M, at: T0 + 150 * 5 * M, actualPercent: 90 })
    expect(Math.abs(c.error)).toBeLessThan(15)
    expect(resetCheck(samples, events, 2_000_000, 'week')).toBeNull() // no weekly reset observed yet
    expect(estimateCapacity(five, events, T0 + 150 * 5 * M).checks.map((x) => x.window)).toEqual(['fiveHour'])
  })
})

describe('burn rate, wall and the brief line', () => {
  it('%/h over the window, tokens/min, the wall from the 60-minute burn, and the 5-hour fill (or reset first)', () => {
    const { samples, events } = synth({ intervals: 60, budget: 2_000_000 })
    const now = samples[samples.length - 1].at
    const b60 = burnRate(samples, events, now, 60)
    expect(b60.pctPerHour!).toBeGreaterThan(0)
    expect(b60.tokensPerMinute!).toBeGreaterThan(0)
    const est = estimateCapacity(samples, events, now)
    expect(est.samples).toBe(61)
    expect(est.wallAt).not.toBeNull()
    expect(est.wallAt!).toBeGreaterThan(now)
    expect(est.tokensLeft!).toBeGreaterThan(0)
    // The 5-hour window: +1 %/5 min = 12 %/h from ~34 % used → fills in ~5.5 h, after its reset at +4 h → null.
    expect(est.fiveHourFillsAt).toBeNull()
    expect(capacityLine([{ label: 'MAX2', estimate: est }], now)).toMatch(/^capacity: \d+ % of the week left across 1 account, ~.* until the first wall at current burn \(MAX2 \d+ % · [\d.]+ %\/h · wall in .*\)$/)
    expect(capacityLine([], now)).toBe('capacity: no plan readings yet')
  })
  it('formats', () => {
    expect(shortTokens(2_000_000)).toBe('2.0M'); expect(shortTokens(830_000)).toBe('830k'); expect(shortTokens(412)).toBe('412')
    expect(shortDuration(3 * 24 * H + 4 * H)).toBe('3 d 4 h'); expect(shortDuration(2 * H + 10 * M)).toBe('2 h 10 m'); expect(shortDuration(25 * M)).toBe('25 m')
  })
})

describe('R5c: fleet pressure', () => {
  const now = 1_800_000_000_000
  const a = (weekLeftPercent: number | null, wallAt: number | null) => ({ weekLeftPercent, wallAt, burnPctPerHour: 1 })
  it('exhausting when every account with a reading walls before its reset (or is already at 0 %); tight when the first wall is within 6 h; else ok; unknown without readings', () => {
    expect(capacityPressure([a(57, now + 13 * H), a(0, null)], now)).toMatchObject({ level: 'exhausting', soonestWallAt: now + 13 * H })
    expect(capacityPressure([a(57, now + 3 * H), a(80, null)], now).level).toBe('tight')
    expect(capacityPressure([a(57, now + WALL_TIGHT_MS + H), a(80, null)], now).level).toBe('ok')
    expect(capacityPressure([a(null, null)], now).level).toBe('unknown')
    expect(capacityPressure([], now).level).toBe('unknown')
  })
})

it('552: credit-backed Codex prevents an exhausted fleet verdict without inventing allowance', () => {
  expect(capacityPressure([{ wallAt: T0, weekLeftPercent: 0, burnPctPerHour: 12, creditsAvailable: true }], T0).level).toBe('ok')
  expect(capacityPressure([{ wallAt: T0, weekLeftPercent: 0, burnPctPerHour: 12, creditsAvailable: false }], T0).level).toBe('exhausting')
})
