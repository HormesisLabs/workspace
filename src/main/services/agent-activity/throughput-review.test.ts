import { makeInstrument } from './instrument'
import { describe, it, expect } from 'vitest'
import { ThroughputTracker } from './throughput'
const t = 1_800_000_000_000
const row = (n: number, rest: object) => ({ timestamp: new Date(t + n).toISOString(), sessionId: 's', ...rest })
const user = (n: number, text = 'real prompt', extra: object = {}) => row(n, { type: 'user', uuid: 'u' + n, message: { content: text }, ...extra })
const usage = (n: number, tokens = 20) => row(n, { type: 'assistant', message: { id: 'native-message-private', usage: { output_tokens: tokens } } })
const done = row(11000, { type: 'system', subtype: 'turn_duration', uuid: 'end', durationMs: 10000 })
const feed = (a: ThroughputTracker, records: object[]) => records.forEach(r => a.ingest(r as Record<string, unknown>, t + 20000))
describe('independent review repairs', () => {
  it.each([{ isMeta: true }, { isCompactSummary: true }, {}])('preserves whole-turn usage across meta/summary/steering %j', extra => {
    const a = new ThroughputTracker('claude', 's')
    feed(a, [user(1000), usage(2000), user(3000, 'injected or steering', extra), usage(4000, 50), done])
    expect(a.snapshot(t + 12000).effectiveOutputTokensPerSecond).toBe(5)
  })
  it('does not invent a start from local-command text and invalidates an interrupted pairing', () => {
    const a = new ThroughputTracker('claude', 's')
    feed(a, [user(1000, '<command-name>/help</command-name>'), usage(2000), done])
    expect(a.snapshot(t + 12000).pairedSampleCount).toBe(0)
    const b = new ThroughputTracker('claude', 's')
    feed(b, [user(1000), usage(2000), user(3000, '[Request interrupted by user]'), done])
    expect(b.snapshot(t + 12000).pairedSampleCount).toBe(0)
  })
  it('does not recharge identical usage across a checkpoint, but accepts later native increments', () => {
    const a = new ThroughputTracker('claude', 's')
    feed(a, [user(1000), usage(2000), done])
    const state = a.export(t + 12000)
    expect(JSON.stringify(state)).not.toContain('native-message-private')
    expect(state.claudeUsage?.[0][0]).toMatch(/^[a-f0-9]{64}$/)
    const resumed = new ThroughputTracker('claude', 's', state)
    feed(resumed, [usage(12000), usage(13000, 30)])
    expect(resumed.snapshot(t + 14000).outputTokens).toBe(30)
    expect(resumed.snapshot(t + 14000).sampleCount).toBe(2)
    resumed.reset(); feed(resumed, [usage(14000, 30)])
    expect(resumed.snapshot(t + 15000).outputTokens).toBe(30)
  })
  it('keeps a late native increment visible after its original sample leaves the rolling window', () => {
    const a = new ThroughputTracker('claude', 's')
    a.ingest(usage(1000, 20), t + 2000)
    const resumed = new ThroughputTracker('claude', 's', a.export(t + 2000))
    resumed.ingest(usage(301000, 30), t + 302000)
    const snapshot = resumed.snapshot(t + 302000)
    expect(snapshot.outputTokens).toBe(10)
    expect(snapshot.sampleCount).toBe(1)
    expect(snapshot.outputTokensPerMinute).toBeGreaterThan(0)
    const state = resumed.export(t + 361000)
    const instrument = makeInstrument('claude', state.buckets, state.lastEvidenceAt, t + 361000, 0)
    expect(instrument.samples.find(s => s.at === t + 300000)).toEqual({ at: t + 300000, rate: 10, inputRate: null, sampleCount: 1 })
  })

})
