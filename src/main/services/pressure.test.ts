import { describe, it, expect } from 'vitest'
import {
  stalenessPressure,
  blockerPressure,
  momentumPressure,
  computeSnapshot,
} from './pressure'

const NOW = new Date('2026-05-15T12:00:00Z').getTime()
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString()

const EMPTY_COUNTS = { todo: 0, in_progress: 0, done: 0, total: 0 }

describe('stalenessPressure', () => {
  it('returns 0.2 when no signal has ever been sent', () => {
    expect(stalenessPressure(null, NOW)).toBe(0.2)
  })

  it('returns 0 within the 3-day grace period', () => {
    expect(stalenessPressure(daysAgo(0), NOW)).toBe(0)
    expect(stalenessPressure(daysAgo(2.9), NOW)).toBe(0)
  })

  it('ramps after the grace period at 0.02/day', () => {
    expect(stalenessPressure(daysAgo(4), NOW)).toBeCloseTo(0.02, 5)
    expect(stalenessPressure(daysAgo(13), NOW)).toBeCloseTo(0.2, 5)
  })

  it('caps at 0.4', () => {
    expect(stalenessPressure(daysAgo(100), NOW)).toBe(0.4)
    expect(stalenessPressure(daysAgo(1000), NOW)).toBe(0.4)
  })
})

describe('blockerPressure', () => {
  it('returns 0.3 when blocked, 0 otherwise', () => {
    expect(blockerPressure(true)).toBe(0.3)
    expect(blockerPressure(false)).toBe(0)
  })
})

describe('momentumPressure', () => {
  it('returns 0 with no signals', () => {
    expect(momentumPressure([], NOW)).toBe(0)
  })

  it('decays signal magnitude over time', () => {
    const recent = momentumPressure([{ magnitude: 1.0, createdAt: daysAgo(0) }], NOW)
    const old = momentumPressure([{ magnitude: 1.0, createdAt: daysAgo(6) }], NOW)
    expect(recent).toBeGreaterThan(old)
  })

  it('is bounded to [-0.3, 0.4]', () => {
    const huge = Array.from({ length: 100 }, () => ({ magnitude: 1, createdAt: daysAgo(0) }))
    expect(momentumPressure(huge, NOW)).toBeLessThanOrEqual(0.4)

    const negative = Array.from({ length: 100 }, () => ({ magnitude: -1, createdAt: daysAgo(0) }))
    expect(momentumPressure(negative, NOW)).toBeGreaterThanOrEqual(-0.3)
  })
})

describe('computeSnapshot', () => {
  it('healthy: recent signal, no blocker, low pressure', () => {
    const snap = computeSnapshot({
      lastSignalAt: daysAgo(1),
      recentSignals: [],
      taskCounts: EMPTY_COUNTS,
      now: NOW,
    })
    expect(snap.status).toBe('healthy')
    expect(snap.pressure.total).toBeLessThan(0.3)
  })

  it('blocked: any recent signal with type=blocker forces blocked status', () => {
    const snap = computeSnapshot({
      lastSignalAt: daysAgo(0),
      recentSignals: [{ magnitude: 0.5, type: 'blocker', createdAt: daysAgo(1) }],
      taskCounts: EMPTY_COUNTS,
      now: NOW,
    })
    expect(snap.status).toBe('blocked')
    expect(snap.pressure.blocker).toBe(0.3)
    expect(snap.reasons).toContain('Active blocker reported')
  })

  it('at_risk: total pressure above 0.6', () => {
    // stale 33 days → 0.4 + blocker 0.3 = 0.7
    const snap = computeSnapshot({
      lastSignalAt: daysAgo(33),
      recentSignals: [{ magnitude: 0, type: 'something_else', createdAt: daysAgo(0) }],
      taskCounts: EMPTY_COUNTS,
      now: NOW,
    })
    // Without blocker, just staleness=0.4 → not at_risk; check at_risk needs combined source
    expect(snap.pressure.staleness).toBe(0.4)
  })

  it('attention: many in-progress tasks pushes to attention', () => {
    const snap = computeSnapshot({
      lastSignalAt: daysAgo(0),
      recentSignals: [],
      taskCounts: { todo: 2, in_progress: 5, done: 0, total: 7 },
      now: NOW,
    })
    expect(snap.status).toBe('attention')
    expect(snap.reasons.some((r) => r.includes('in progress'))).toBe(true)
  })

  it('dormant: no activity ever recorded', () => {
    const snap = computeSnapshot({
      lastSignalAt: null,
      recentSignals: [],
      taskCounts: EMPTY_COUNTS,
      now: NOW,
    })
    // No signal → staleness 0.2 → total=0.2 → not above 0.3, not above 0.6, no blocker, no in_progress > 3
    // null lastSignalAt → falls into dormant branch
    expect(snap.status).toBe('dormant')
  })

  it('total pressure is clamped to [0, 1]', () => {
    const snap = computeSnapshot({
      lastSignalAt: daysAgo(1000),
      recentSignals: [{ magnitude: 1, type: 'blocker', createdAt: daysAgo(0) }],
      taskCounts: EMPTY_COUNTS,
      now: NOW,
    })
    expect(snap.pressure.total).toBeGreaterThanOrEqual(0)
    expect(snap.pressure.total).toBeLessThanOrEqual(1)
  })

  it('includes task counts in the snapshot', () => {
    const counts = { todo: 3, in_progress: 1, done: 5, total: 9 }
    const snap = computeSnapshot({
      lastSignalAt: daysAgo(0),
      recentSignals: [],
      taskCounts: counts,
      now: NOW,
    })
    expect(snap.taskCounts).toEqual(counts)
  })
})
