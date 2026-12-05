import { describe, expect, it } from 'vitest'
import { capacityLevel, atLeast } from './capacity-levels'

/** PLAN-CAPACITY-ALERTS §1: the level per account, from the capacity model's numbers. */
const H = 3600_000, now = 1_800_000_000_000
const a = (over: Partial<Parameters<typeof capacityLevel>[0]> = {}) => ({ tokensLeft: 100_000_000, tokensPerHour: 1_000_000, hoursToReset: 50, wallAt: null, weekLeftPercent: 40, ...over })

describe('capacityLevel', () => {
  it('normal < 90 % projected; watch ≥ 90 %; tight ≥ 100 % with > 2 h to the reset', () => {
    expect(capacityLevel(a(), now)).toMatchObject({ level: 'normal', projectedShare: 0.5 })
    expect(capacityLevel(a({ tokensPerHour: 1_800_000 }), now)).toMatchObject({ level: 'watch', projectedShare: 0.9 })
    expect(capacityLevel(a({ tokensPerHour: 2_100_000 }), now)).toMatchObject({ level: 'tight' })
    // ≥ 100 % but the reset is within 2 h: not tight (the reset resolves it) — watch
    expect(capacityLevel(a({ tokensPerHour: 60_000_000, hoursToReset: 1.5 }), now).level).toBe('watch')
  })
  it('wall: < 2 h to a projected wall, or the week at 0 %', () => {
    expect(capacityLevel(a({ wallAt: now + 1.9 * H }), now)).toMatchObject({ level: 'wall', hoursToWall: 1.9 })
    expect(capacityLevel(a({ wallAt: now + 2.1 * H, tokensPerHour: 2_100_000 }), now).level).toBe('tight')
    expect(capacityLevel(a({ weekLeftPercent: 0, tokensPerHour: null }), now)).toMatchObject({ level: 'wall', why: 'the week is used up (0 % left)' })
  })
  it('R5a r2: no token budget yet → the projection is made in percent (burn %/h × hours to reset vs % left)', () => {
    expect(capacityLevel(a({ tokensLeft: null, tokensPerHour: null, pctPerHour: 1.0, hoursToReset: 50, weekLeftPercent: 60 }), now)).toMatchObject({ level: 'normal', projectedShare: 50 / 60 })
    expect(capacityLevel(a({ tokensLeft: null, tokensPerHour: null, pctPerHour: 1.2, hoursToReset: 50, weekLeftPercent: 60 }), now).level).toBe('tight')
    expect(capacityLevel(a({ tokensLeft: null, tokensPerHour: null, pctPerHour: 0, hoursToReset: 50, weekLeftPercent: 60 }), now).level).toBe('normal')
  })
  it('unknown burn or budget is normal, never a false alarm', () => {
    expect(capacityLevel(a({ tokensPerHour: null }), now)).toMatchObject({ level: 'normal', projectedShare: null })
    expect(capacityLevel(a({ tokensLeft: null }), now).level).toBe('normal')
    expect(capacityLevel(a({ tokensLeft: 0, tokensPerHour: 1 }), now).level).toBe('tight')
  })
  it('ordering', () => { expect(atLeast('tight', 'watch')).toBe(true); expect(atLeast('watch', 'tight')).toBe(false); expect(atLeast('wall', 'wall')).toBe(true) })
})
