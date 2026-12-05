import { describe, expect, it } from 'vitest'
import type { ClaudePlanUsageQuota } from '../../../shared/claude-plan-usage'
import { headroomOf, headroomText, lowQuotaVerdict, LOW_QUOTA_PERCENT, resetText, UNKNOWN_HEADROOM } from './account-headroom'

/** 158 incident: agents were queued onto an account at 100 % of its week. The gate that stops it. */
const quota = (over: Partial<ClaudePlanUsageQuota> = {}): ClaudePlanUsageQuota => ({
  source: 'claude-statusline', sessionId: 's', observedAt: 1_000, stale: false,
  windows: [
    { kind: 'five_hour', windowMinutes: 300, usedPercent: 40, resetsAt: 2_000, expired: false },
    { kind: 'seven_day', windowMinutes: 10_080, usedPercent: 96, resetsAt: 3_000, expired: false },
  ],
  ...over,
})

describe('headroomOf', () => {
  it('reads the weekly and 5-hour windows as "% left" with both resets in ms; unknown stays unknown', () => {
    expect(headroomOf(quota())).toEqual({ weekLeftPercent: 4, fiveHourLeftPercent: 60, resetsAt: 3_000_000, fiveHourResetsAt: 2_000_000, stale: false, observedAt: 1_000 })
    expect(headroomOf(null)).toEqual(UNKNOWN_HEADROOM)
    expect(headroomOf(quota({ windows: [] }))).toEqual(UNKNOWN_HEADROOM)
    // An expired weekly window is no reading of the current week.
    expect(headroomOf(quota({ windows: [{ kind: 'seven_day', windowMinutes: 10_080, usedPercent: 100, resetsAt: 1, expired: true }] })).weekLeftPercent).toBeNull()
    expect(headroomOf(quota({ stale: true })).stale).toBe(true)
  })
  it('texts', () => {
    expect(headroomText(headroomOf(quota()))).toBe('4 % left')
    expect(headroomText(headroomOf(quota({ stale: true })))).toBe('4 % left (old reading)')
    expect(headroomText(null)).toBe('quota unknown')
    expect(resetText(null)).toBe('')
    expect(resetText(Date.now() + 2 * 3600_000)).toBe('resets in 2 h')
    expect(resetText(Date.now() + 3 * 86_400_000)).toMatch(/^resets \w{3}$/)
  })
})

describe('lowQuotaVerdict (the < 10 % gate)', () => {
  it(`refuses a target under ${LOW_QUOTA_PERCENT} % with the number and the consequence; passes at or above it`, () => {
    const v = lowQuotaVerdict(headroomOf(quota()), 'Default Claude')
    expect(v).toMatchObject({ ok: false, percentLeft: 4 })
    if (!v.ok) expect(v.error).toMatch(/"Default Claude" has only 4 % of its week left.*agents moved there will stall/)
    expect(lowQuotaVerdict({ ...UNKNOWN_HEADROOM, weekLeftPercent: 10 }, 'x')).toEqual({ ok: true })
    expect(lowQuotaVerdict({ ...UNKNOWN_HEADROOM, weekLeftPercent: 95 }, 'x')).toEqual({ ok: true })
  })
  it('the human confirms with the number they saw (±1, readings move); a different number is not a confirmation', () => {
    const h = headroomOf(quota())
    expect(lowQuotaVerdict(h, 'x', 4)).toEqual({ ok: true })
    expect(lowQuotaVerdict(h, 'x', 5)).toEqual({ ok: true })
    expect(lowQuotaVerdict(h, 'x', 40).ok).toBe(false)
    expect(lowQuotaVerdict(h, 'x', Number.NaN).ok).toBe(false)
  })
  it('unknown or absent quota is not a "0 %": no gate, and the text says unknown', () => {
    expect(lowQuotaVerdict(null, 'x')).toEqual({ ok: true })
    expect(lowQuotaVerdict(UNKNOWN_HEADROOM, 'x')).toEqual({ ok: true })
  })
})

it('468 refuses either exhausted window even with confirmation', () => {
  expect(lowQuotaVerdict({ ...UNKNOWN_HEADROOM, weekLeftPercent: 0 }, 'Work', 0)).toMatchObject({ ok: false, percentLeft: 0 })
  expect(lowQuotaVerdict({ ...UNKNOWN_HEADROOM, weekLeftPercent: 90, fiveHourLeftPercent: 0 }, 'Work')).toMatchObject({ ok: false, error: expect.stringContaining('0 % capacity') })
})
