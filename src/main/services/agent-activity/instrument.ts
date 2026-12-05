import type { ThroughputBucket } from '../../../shared/agent-throughput'
import type { ThroughputInstrument } from '../../../shared/throughput-instrument'
import { summarize } from './throughput'
export interface InstrumentProfile { id: string; label: string; maximum: ThroughputInstrument['maximum'] }
/** Minute samples are observed volume, not speed/capacity. Missing minutes remain gaps. */
export function makeInstrument(provider: 'claude' | 'codex', buckets: ThroughputBucket[], last: number | null,
  now: number, activeWorkers: number, profile: InstrumentProfile | null = null): ThroughputInstrument {
  const summary = summarize(provider, buckets, last, now)
  const end = Math.floor(now / 60_000) * 60_000
  const minutes = new Map<number, { tokens: number; count: number }>()
  for (const b of buckets) {
    if (b.minute < end - 59 * 60_000 || b.minute >= end || b.usageSamples < 1) continue
    const prior = minutes.get(b.minute) ?? { tokens: 0, count: 0 }
    prior.tokens += b.outputTokens; prior.count += b.usageSamples; minutes.set(b.minute, prior)
  }
  // Exclude the partial current minute: no extrapolated micro-burst or invented zero sample.
  const samples = Array.from({ length: 59 }, (_, i) => {
    const at = end - (59 - i) * 60_000, value = minutes.get(at)
    return { at, rate: value?.tokens ?? null, sampleCount: value?.count ?? 0 }
  })
  const inputMinutes = new Map<number, number>()
  for (const b of buckets) if ((b.inputSamples ?? 0) > 0) inputMinutes.set(b.minute, (inputMinutes.get(b.minute) ?? 0) + (b.inputTokens ?? 0))
  for (const sample of samples as Array<{ at: number; rate: number | null; sampleCount: number; inputRate?: number | null }>) {
    sample.inputRate = inputMinutes.get(sample.at) ?? null
  }
  const latest = (field: 'inputAt' | 'outputAt') => buckets.reduce<number | null>((n, b) => b[field] ? Math.max(n ?? 0, b[field]!) : n, null)
  const observed = samples.filter(s => s.rate !== null).map(s => s.rate!)
  return { key: profile ? `profile:${provider}:${profile.id}` : `provider:${provider}`, provider,
    profile: profile ? { id: profile.id, label: profile.label } : null, scope: profile ? 'profile' : 'provider',
    inputRate: summary.inputTokensPerMinute, freshInputRate: summary.freshInputTokensPerMinute ?? null, inputAt: latest('inputAt'), outputAt: latest('outputAt'),
    currentRate: summary.outputTokensPerMinute, unit: 'output-tokens/min', maximum: profile?.maximum ?? null,
    observedPeak: observed.length ? Math.max(...observed) : null, activeWorkers,
    samples, sampleCount: summary.sampleCount, lastEvidenceAt: summary.lastEvidenceAt, freshness: summary.freshness }
}
