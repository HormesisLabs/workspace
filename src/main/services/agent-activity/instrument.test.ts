import { describe, it, expect } from 'vitest'
import { makeInstrument } from './instrument'
import { ThroughputHistory } from './throughput-history'
import type { ThroughputBucket } from '../../../shared/agent-throughput'
const now = 1_800_000_000_000
const bucket = (minute: number, tokens: number): ThroughputBucket => ({ minute, outputTokens: tokens, usageSamples: 1, completedTurns: 0, durationSamples: 0, turnDurationMs: 0, pairedSamples: 0, pairedOutputTokens: 0, pairedElapsedMs: 0 })
describe('observed throughput instruments', () => {
  it('excludes partial minute from peak/sparkline and does not invent missing samples or maximum', () => {
    const b = [bucket(now - 120_000, 50), bucket(now - 60_000, 100), bucket(now, 9000)]
    const x = makeInstrument('claude', b, now, now + 1000, 3)
    expect(x.observedPeak).toBe(100); expect(x.maximum).toBeNull(); expect(x.profile).toBeNull()
    expect(x.samples).toHaveLength(59); expect(x.samples.filter(s => s.rate !== null)).toHaveLength(2)
    expect(x.samples[0]).toEqual({ at: now - 59 * 60_000, rate: null, inputRate: null, sampleCount: 0 })
    expect(x.activeWorkers).toBe(3); expect(x.currentRate).toBeCloseTo(9150 * 60000 / 241000)
  })
  it('keeps declared maximum distinct from observed peak and quota', () => {
    const x = makeInstrument('codex', [bucket(now - 60_000, 30)], now - 1000, now, 1,
      { id: 'acct_explicit1', label: 'Work', maximum: { value: 500, source: 'declared', at: now - 10_000 } })
    expect(x.maximum?.value).toBe(500); expect(x.observedPeak).toBe(30); expect(x.scope).toBe('profile')
    expect(JSON.stringify(x)).not.toMatch(/quota|capacity|usedPercent/)
  })
  it('preserves stale/unavailable and deduplicates sessions in profile selection', () => {
    const h = new ThroughputHistory()
    h.update('claude', 's', { watermark: now - 70_000, lastEvidenceAt: now - 70_000, total: null, buckets: [bucket(now - 120_000, 25)] }, now)
    const x = h.instrument('claude', now, 0, { id: 'acct_explicit1', label: 'Work', maximum: null }, ['s', 's'])
    expect(x.freshness).toBe('stale'); expect(x.observedPeak).toBe(25)
    expect(h.instrument('codex', now, 0).freshness).toBe('unavailable')
    expect(h.instrument('codex', now, 0).currentRate).toBeNull()
  })
})
