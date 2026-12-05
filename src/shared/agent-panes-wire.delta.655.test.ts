import { describe, expect, it } from 'vitest'
import { applyAgentPanes, packAgentPanesDelta, type AgentPanesHeld, type AgentPanesSent } from './agent-panes-wire'
import type { ThroughputInstrument } from './throughput-instrument'

// 655: the 2 s poll sends only the rows that changed since the caller's last reply.
const instrument = (rate: number): ThroughputInstrument => ({
  key: 'claude', provider: 'claude', profile: null, scope: 'provider', currentRate: rate, unit: 'output-tokens/min', maximum: null, observedPeak: 4000, activeWorkers: 3,
  samples: Array.from({ length: 59 }, (_, i) => ({ at: 1_000_000 + i * 60_000, rate: rate + i, sampleCount: 2 })), sampleCount: 180, lastEvidenceAt: 5_000_000, freshness: 'fresh',
})
type Row = { paneId: string; sessionId: string; state: string; lastOutputAt: number; activity?: import('./agent-activity').AgentActivitySnapshot }
const step = (tool: string) => ({ latest: { provider: 'claude', sessionId: 'x', toolId: tool, toolName: tool, status: 'started', evidenceSource: 'claude-jsonl', timestamp: null, observedAt: 1 }, active: [], availability: 'available', historyLimited: false }) as unknown as NonNullable<Row['activity']>
const fleet = (n: number, inst = instrument(1200)): Row[] => Array.from({ length: n }, (_, i) => ({ paneId: `p${i}`, sessionId: `s${i}`, state: i % 10 ? 'idle' : 'working', lastOutputAt: 100, activity: { ...step('Bash'), providerInstrument: inst } }))

/** One caller polling main: main's per-caller `sent`, the caller's `held` and etag, as the handler and the store keep them. */
function caller() {
  let sent: AgentPanesSent | undefined, held: AgentPanesHeld<Row> | null = null, etag: string | null = null
  return {
    poll(rows: Row[]) {
      const r = packAgentPanesDelta(rows, etag, sent); sent = r.sent
      const applied = applyAgentPanes(held, r.reply)
      if (applied.kind === 'rows') { held = applied.held; etag = r.reply.etag }
      return { reply: r.reply, applied, bytes: JSON.stringify(r.reply).length }
    },
    forget() { etag = null },
  }
}

describe('655 agent-panes delta wire', () => {
  it('after the first full reply, a poll carries only the changed rows, and applies to the same rows main has', () => {
    const c = caller(), rows = fleet(260)
    const first = c.poll(rows)
    expect(first.reply.rows).toHaveLength(260)
    if (first.applied.kind !== 'rows') throw new Error('rows expected')
    const before = first.applied.rows
    const next = rows.map((r, i) => i % 20 ? r : { ...r, lastOutputAt: 200, activity: { ...r.activity!, ...step('Edit') } })
    const second = c.poll(next)
    expect(second.reply.rows).toBeUndefined()
    expect(Object.keys(second.reply.delta!.changed)).toHaveLength(13)
    expect(second.reply.delta!.keys).toBeUndefined() // same members, same order
    expect(second.reply.instruments).toBeUndefined() // the instrument did not change
    expect(second.bytes).toBeLessThan(first.bytes / 10)
    if (second.applied.kind !== 'rows') throw new Error('rows expected')
    // The rows equal main's rows, with their instruments back in place…
    expect(second.applied.rows).toEqual(next)
    // …and an unchanged row is the same object the caller already held; a changed one is new.
    expect(second.applied.rows[1]).toBe(before[1])
    expect(second.applied.rows[0]).not.toBe(before[0])
    expect(second.applied.rows[0].activity!.latest!.toolName).toBe('Edit')
    // Nothing changed: `{ etag }` alone.
    expect(c.poll(next).reply).toEqual({ etag: second.reply.etag })
  })

  it('a member joining, leaving or moving sends the key list; a changed instrument re-materialises the rows on it', () => {
    const c = caller(), rows = fleet(5)
    c.poll(rows)
    const moved = [rows[1], rows[0], ...rows.slice(2, 4), { ...rows[0], paneId: 'p9', sessionId: 's9' }]
    const r = c.poll(moved)
    expect(r.reply.delta!.keys).toEqual(['p1', 'p0', 'p2', 'p3', 'p9'])
    expect(Object.keys(r.reply.delta!.changed)).toEqual(['p9'])
    if (r.applied.kind !== 'rows') throw new Error('rows expected')
    expect(r.applied.rows).toEqual(moved)
    const faster = instrument(1500)
    const rated = moved.map(x => ({ ...x, activity: { ...x.activity!, providerInstrument: faster } }))
    const r2 = c.poll(rated)
    expect(Object.keys(r2.reply.delta!.changed)).toEqual([]) // rows reference the instrument by key
    expect(Object.keys(r2.reply.instruments!)).toEqual(['claude|provider|claude'])
    if (r2.applied.kind !== 'rows') throw new Error('rows expected')
    expect(r2.applied.rows).toEqual(rated)
    const got = r2.applied.rows
    expect(got.every(x => x.activity!.providerInstrument === got[0].activity!.providerInstrument)).toBe(true)
  })

  it('a caller that does not hold the base gets a full reply; a delta onto other rows asks to resync', () => {
    const c = caller(), rows = fleet(4)
    c.poll(rows)
    c.forget() // a reload: no `since`
    expect(c.poll(rows.map(r => ({ ...r, state: 'working' }))).reply.rows).toHaveLength(4)
    // Main answered someone else's base (two polls in flight): the caller holds other rows.
    const a = packAgentPanesDelta(rows, null, undefined)
    const b = packAgentPanesDelta(rows.map(r => ({ ...r, lastOutputAt: 9 })), a.reply.etag, a.sent)
    expect(b.reply.delta).toBeDefined()
    expect(applyAgentPanes(null, b.reply)).toEqual({ kind: 'resync' })
    const other = applyAgentPanes(null, packAgentPanesDelta(fleet(2), null, undefined).reply)
    if (other.kind !== 'rows') throw new Error('rows expected')
    expect(applyAgentPanes(other.held, b.reply)).toEqual({ kind: 'resync' })
    // Duplicate keys are never sent as a delta.
    const dup = [rows[0], rows[0]]
    const d1 = packAgentPanesDelta(dup, null, undefined)
    expect(packAgentPanesDelta([rows[0], { ...rows[0], state: 'idle' }], d1.reply.etag, d1.sent).reply.rows).toHaveLength(2)
  })
})
