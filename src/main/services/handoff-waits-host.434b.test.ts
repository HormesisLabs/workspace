import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./agent-gc-host', () => ({ readInteractionRecords: vi.fn() }))
import { HANDOFF_WAITS_REFRESH_MS, __resetHandoffWaits, handoffWaitsFor } from './handoff-waits-host'

/** 434 B: the pane rows are polled every 2 s; the ledger is read once per refresh interval, in the background after the
 *  first read, and a failed read never invents or drops a wait. */
const NOW = 1_792_054_235_815
const panes = [{ paneId: 'lead', state: 'idle', name: 'BigLead', lastAgentOutputAt: NOW - 600_000 }, { paneId: 'ada', state: 'working', name: 'Ava V.', lastAgentOutputAt: NOW }]
const review = { id: 'i1', at: NOW - 60_000, updatedAt: NOW - 59_000, kind: 'review' as const, status: 'delivered' as const, source: { paneId: 'lead' }, target: { paneId: 'ada' } }

describe('434 B: handoffWaitsFor (main)', () => {
  beforeEach(() => { __resetHandoffWaits() })
  it('reads the ledger once per interval, then serves the last read', async () => {
    const read = vi.fn(async () => ({ records: [review] as never[], completeFrom: 0 }))
    expect((await handoffWaitsFor(panes, NOW, read)).get('lead')?.on).toBe('Ava V.')
    await handoffWaitsFor(panes, NOW + 1_000, read)
    expect(read).toHaveBeenCalledTimes(1)
    // A wait recomputes from the live pane states on every call, without a read.
    expect((await handoffWaitsFor(panes.map(p => p.paneId === 'lead' ? { ...p, state: 'working' } : p), NOW + 2_000, read)).size).toBe(0)
    expect(read).toHaveBeenCalledTimes(1)
  })
  it('after the interval it refreshes in the background: the poll is answered from the last read', async () => {
    let records: unknown[] = [review]
    const read = vi.fn(async () => ({ records: records as never[], completeFrom: 0 }))
    await handoffWaitsFor(panes, NOW, read)
    records = []
    // On the fixture clock: the real clock let the review age past the 24 h wait horizon a day after NOW (437 r4).
    const stale = await handoffWaitsFor(panes, NOW + HANDOFF_WAITS_REFRESH_MS + 1, read)
    expect(stale.has('lead')).toBe(true)
    await new Promise(r => setTimeout(r, 0))
    expect((await handoffWaitsFor(panes, NOW, read)).has('lead')).toBe(false)
  })
  it('an unreadable store keeps the last good records, and none at first', async () => {
    const read = vi.fn(async () => undefined)
    expect((await handoffWaitsFor(panes, NOW, read)).size).toBe(0)
    __resetHandoffWaits()
    await handoffWaitsFor(panes, NOW, async () => ({ records: [review] as never[], completeFrom: 0 }))
    const failing = vi.fn(async () => { throw new Error('disk') })
    await handoffWaitsFor(panes, NOW + HANDOFF_WAITS_REFRESH_MS + 1, failing)
    await new Promise(r => setTimeout(r, 0))
    expect((await handoffWaitsFor(panes, NOW, failing)).has('lead')).toBe(true)
  })
})
