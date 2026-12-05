/** 678 (c): the Health line for heavy runs queued behind a held admission. */
import { describe, expect, it } from 'vitest'
import { HEAVY_HELD_AFTER_MS, INVARIANTS } from './invariants'

const NOW = 1_800_000_000_000
type Snap = Parameters<typeof INVARIANTS['host-load']>[0]
const held = (over: Partial<NonNullable<Snap['heavyHeld']>> = {}) => ({
  queued: 3, since: NOW - 12 * 60_000,
  holding: ['kernel memory pressure is warn with 7 GB of RAM headroom, under 8 GB: heavy runs wait for normal pressure or more free RAM'],
  cause: { text: 'Memory pressure is raised: swap 8.8 GB of 10 GB used, 12 GB compressed. That is old memory of long-running apps, not the queued runs; it clears as those apps quit, or on a restart.', evidence: ['swap: 8.8 GB of 10 GB used (88 %)'] },
  ...over,
})
const snap = (heavyHeld: Snap['heavyHeld'], host: unknown = null) => ({ now: NOW, bootAt: 0, panes: [], heavyHeld, host }) as unknown as Snap
const lines = (s: Snap) => INVARIANTS['host-load'](s).filter((f) => f.code === 'heavy-held')

describe('678 Health line: heavy runs waiting behind a held admission', () => {
  it('amber, read-only: how many and how long, the cause in plain words, what happens next, the signal as evidence', () => {
    const [f] = lines(snap(held()))
    expect(f).toMatchObject({ code: 'heavy-held', severity: 'amber', since: NOW - 12 * 60_000, actions: [] })
    expect(f.title).toBe('3 heavy runs have waited 12 min to start')
    expect(f.detail).toBe('Memory pressure is raised: swap 8.8 GB of 10 GB used, 12 GB compressed. That is old memory of long-running apps, not the queued runs; it clears as those apps quit, or on a restart. The queued runs start by themselves when this eases; nothing is stopped or lost.')
    expect(f.evidence).toEqual([held().holding[0], 'swap: 8.8 GB of 10 GB used (88 %)'])
    expect(f.plain).toEqual({ title: f.title, detail: f.detail, evidence: f.evidence })
  })

  it('one run reads in the singular; with no measured cause the signal itself is the detail', () => {
    const [f] = lines(snap(held({ queued: 1, cause: null, holding: ['12 GB free on disk (no slots below 15 GB)'] })))
    expect(f.title).toBe('1 heavy run has waited 12 min to start')
    expect(f.detail).toBe('12 GB free on disk (no slots below 15 GB). The queued runs start by themselves when this eases; nothing is stopped or lost.')
  })

  it('r1: a signal the memory cause does not explain is named in its own words, beside the cause or instead of it', () => {
    const recovery = 'recovering from a Jetsam event at 10:50Z: new work waits for 5 min of normal pressure and 10 min after the last Jetsam event (normal for 2 min so far)'
    const [alone] = lines(snap(held({ cause: null, holding: [recovery], other: [recovery] })))
    expect(alone.detail).toBe(`Recovering from a Jetsam event at 10:50Z: new work waits for 5 min of normal pressure and 10 min after the last Jetsam event (normal for 2 min so far). The queued runs start by themselves when this eases; nothing is stopped or lost.`)
    expect(alone.detail).not.toMatch(/Memory pressure is raised|restart/)
    const [both] = lines(snap(held({ holding: [held().holding[0], recovery], other: [recovery] })))
    expect(both.detail).toMatch(/^Memory pressure is raised: .* on a restart\. Recovering from a Jetsam event at 10:50Z: .*\. The queued runs start by themselves/)
  })

  it('silent: nothing queued, admission open (null), a wait under a minute, and while the memory brake has its own line', () => {
    expect(lines(snap(null))).toEqual([])
    expect(lines(snap(held({ queued: 0 })))).toEqual([])
    expect(lines(snap(held({ since: NOW - HEAVY_HELD_AFTER_MS + 1 })))).toEqual([])
    expect(lines(snap(held(), { memoryBrake: true, sample: null, level: 'green' }))).toEqual([])
  })
})
