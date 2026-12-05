import { describe, it, expect } from 'vitest'
import { packAgentPanes, unpackAgentPanes, instrumentKey, contentEtag } from './agent-panes-wire'
import type { ThroughputInstrument } from './throughput-instrument'

const instrument = (key: string, profile: ThroughputInstrument['profile'] = null, rate = 1200): ThroughputInstrument => ({
  key, provider: 'claude', profile, scope: profile ? 'profile' : 'provider', currentRate: rate, unit: 'output-tokens/min', maximum: null, observedPeak: 4000, activeWorkers: 3,
  samples: Array.from({ length: 59 }, (_, i) => ({ at: 1_000_000 + i * 60_000, rate: rate + i, sampleCount: 2 })), sampleCount: 180, lastEvidenceAt: 5_000_000, freshness: 'fresh',
})
const row = (sessionId: string, activity?: Record<string, unknown>) => ({ sessionId, state: 'working', ...(activity ? { activity: { latest: null, active: [], availability: 'available', historyLimited: false, ...activity } } : {}) }) as unknown as { sessionId: string; activity?: ThroughputInstrument extends never ? never : import('./agent-activity').AgentActivitySnapshot }

describe('agent-panes wire', () => {
  it('sends each distinct instrument once and puts it back on every row that referenced it', () => {
    const provider = instrument('claude'), account = instrument('claude:p1', { id: 'p1', label: 'Max' })
    const rows = [row('a', { providerInstrument: provider, accountInstrument: account }), row('b', { providerInstrument: provider, accountInstrument: null }), row('c', { providerInstrument: provider }), row('d')]
    const packed = packAgentPanes(rows)
    expect(Object.keys(packed.instruments!).sort()).toEqual([instrumentKey(provider), instrumentKey(account)].sort())
    for (const r of packed.rows!.filter((r) => r.activity)) {
      expect('providerInstrument' in r.activity!).toBe(false)
      expect('accountInstrument' in r.activity!).toBe(false)
    }
    expect(packed.rows![1].activity?.accountInstrumentRef).toBeNull()
    expect(packed.rows![2].activity?.accountInstrumentRef).toBeUndefined()
    const back = unpackAgentPanes(packed)!
    expect(back).toEqual(rows)
    // Shared objects within one reply: the reader compares them once.
    expect(back[0].activity!.providerInstrument).toBe(back[1].activity!.providerInstrument)
    expect(back[0].activity!.providerInstrument).toBe(back[2].activity!.providerInstrument)
    expect(back[1].activity!.accountInstrument).toBeNull()
    expect('accountInstrument' in back[2].activity!).toBe(false)
    expect(back[3].activity).toBeUndefined()
    // The packed reply is what crosses the bridge: at 20 rows on one provider
    // instrument it is a small fraction of the per-row copy.
    const fleet = Array.from({ length: 20 }, (_, i) => row(`s${i}`, { providerInstrument: provider, accountInstrument: account }))
    expect(JSON.stringify(packAgentPanes(fleet)).length).toBeLessThan(JSON.stringify(fleet).length / 10)
  })

  it('answers `{ etag }` alone for the caller whose last reply had the same content, and rows again once anything changed', () => {
    const provider = instrument('claude')
    const rows = [row('a', { providerInstrument: provider }), row('b', { providerInstrument: provider })]
    const first = packAgentPanes(rows)
    expect(first.rows).toHaveLength(2)
    const same = packAgentPanes(rows.map((r) => ({ ...r })), first.etag)
    expect(same).toEqual({ etag: first.etag })
    expect(unpackAgentPanes(same)).toBeNull()
    const changed = packAgentPanes([rows[0], { ...rows[1], state: 'idle' }], first.etag)
    expect(changed.etag).not.toBe(first.etag)
    expect(changed.rows).toHaveLength(2)
    const faster = instrument('claude', null, 1300)
    const rate = packAgentPanes([row('a', { providerInstrument: faster }), row('b', { providerInstrument: faster })], first.etag)
    expect(rate.rows).toBeDefined()
    // A stale or foreign tag never suppresses a reply.
    expect(packAgentPanes(rows, 'nope').rows).toHaveLength(2)
    expect(packAgentPanes(rows, null).rows).toHaveLength(2)
  })

  it('etag is a content tag: same text, same tag; one character apart, a different tag', () => {
    expect(contentEtag('abc')).toBe(contentEtag('abc'))
    expect(contentEtag('abc')).not.toBe(contentEtag('abd'))
    expect(contentEtag('')).toMatch(/^0-[0-9a-f]+$/)
  })
})
