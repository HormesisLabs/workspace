import { describe, it, expect } from 'vitest'
import { parseCron, cronMatches } from './cron'

const at = (iso: string) => new Date(iso)
const hits = (expr: string, iso: string) => cronMatches(parseCron(expr), at(iso))

describe('parseCron', () => {
  it('rejects the wrong field count', () => {
    expect(() => parseCron('0 9 * *')).toThrow(/5 fields/)
    expect(() => parseCron('0 0 9 * * *')).toThrow(/5 fields/)
  })

  it('rejects out-of-range and garbage values with the field named', () => {
    expect(() => parseCron('60 * * * *')).toThrow(/minute/)
    expect(() => parseCron('* 24 * * *')).toThrow(/hour/)
    expect(() => parseCron('* * 0 * *')).toThrow(/dom/)
    expect(() => parseCron('* * * 13 *')).toThrow(/month/)
    expect(() => parseCron('* * * * mon')).toThrow(/dow/)
    expect(() => parseCron('*/0 * * * *')).toThrow(/step/)
  })

  it('folds Sunday-as-7 onto 0', () => {
    expect(parseCron('* * * * 7').dow.has(0)).toBe(true)
    expect(parseCron('* * * * 7').dow.has(7)).toBe(false)
  })
})

describe('cronMatches', () => {
  it('matches an exact time', () => {
    expect(hits('30 14 * * *', '2026-09-04T14:30:15')).toBe(true)
    expect(hits('30 14 * * *', '2026-09-04T14:31:00')).toBe(false)
  })

  it('handles lists, ranges and steps', () => {
    expect(hits('0,30 * * * *', '2026-09-04T10:30:00')).toBe(true)
    expect(hits('0 9-17 * * *', '2026-09-04T12:00:00')).toBe(true)
    expect(hits('0 9-17 * * *', '2026-09-04T18:00:00')).toBe(false)
    expect(hits('*/15 * * * *', '2026-09-04T10:45:00')).toBe(true)
    expect(hits('*/15 * * * *', '2026-09-04T10:50:00')).toBe(false)
    // starting-value step: 5, 20, 35, 50
    expect(hits('5/15 * * * *', '2026-09-04T10:35:00')).toBe(true)
    expect(hits('5/15 * * * *', '2026-09-04T10:30:00')).toBe(false)
  })

  it('weekday-only schedules skip weekends', () => {
    // 2026-09-05 is a Saturday, 2026-09-07 a Monday
    expect(hits('0 9 * * 1-5', '2026-09-05T09:00:00')).toBe(false)
    expect(hits('0 9 * * 1-5', '2026-09-07T09:00:00')).toBe(true)
  })

  it('day-of-month and day-of-week are EITHER/OR when both are set (Vixie rule)', () => {
    // "the 1st, and every Monday". 2026-09-07 is a Monday but not the 1st;
    // 2026-09-01 is a Tuesday but is the 1st. Both must match.
    expect(hits('0 9 1 * 1', '2026-09-07T09:00:00')).toBe(true)
    expect(hits('0 9 1 * 1', '2026-09-01T09:00:00')).toBe(true)
    expect(hits('0 9 1 * 1', '2026-09-02T09:00:00')).toBe(false)
  })

  it('ignores seconds', () => {
    expect(hits('0 2 * * *', '2026-09-04T02:00:59')).toBe(true)
  })
})
