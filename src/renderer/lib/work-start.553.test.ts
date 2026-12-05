import { describe, expect, it } from 'vitest'
import { SETTLED_MS, START_MOTION_MS, WorkStarts } from './work-start'

/** 553 cut 2: motion plays only on a REAL change (out of a state held ≥ SETTLED_MS); a flapping card changes quietly. */
describe('WorkStarts', () => {
  it('a card first seen working plays its start motion, for START_MOTION_MS only', () => {
    const w = new WorkStarts()
    expect(w.observe('a', 'working', 1000)).toEqual({ start: true, quiet: false })
    expect(w.observe('a', 'working', 1000 + START_MOTION_MS - 1).start).toBe(true)
    expect(w.observe('a', 'working', 1000 + START_MOTION_MS).start).toBe(false)
  })

  it('the first change after a card appears is real (how long it was held before is unknown)', () => {
    const w = new WorkStarts()
    w.observe('a', 'idle', 0)
    expect(w.observe('a', 'working', 5_000)).toEqual({ start: true, quiet: false })
  })

  it('a quick resume (working again < 60 s after it stopped) changes quietly, with no start motion', () => {
    const w = new WorkStarts()
    w.observe('a', 'idle', 0)
    w.observe('a', 'working', 1_000) // real start
    expect(w.observe('a', 'idle', 14_000)).toEqual({ start: false, quiet: true }) // worked 13 s: not settled
    expect(w.observe('a', 'working', 45_000)).toEqual({ start: false, quiet: true }) // idle 31 s: not settled
    expect(w.observe('a', 'working', 46_000)).toEqual({ start: false, quiet: true })
  })

  it('a state held ≥ 60 s settles: transitions come back, and the next start is real', () => {
    const w = new WorkStarts()
    w.observe('a', 'idle', 0)
    w.observe('a', 'working', 1_000)
    w.observe('a', 'idle', 14_000) // quiet
    expect(w.observe('a', 'idle', 14_000 + SETTLED_MS - 1).quiet).toBe(true)
    expect(w.observe('a', 'idle', 14_000 + SETTLED_MS).quiet).toBe(false)
    expect(w.observe('a', 'working', 14_000 + SETTLED_MS + 1)).toEqual({ start: true, quiet: false })
  })

  it('settles by time even when no render saw the moment: a start after a long idle is real', () => {
    const w = new WorkStarts()
    w.observe('a', 'working', 0)
    w.observe('a', 'idle', 10_000) // quiet (worked 10 s)
    expect(w.observe('a', 'working', 10_000 + SETTLED_MS)).toEqual({ start: true, quiet: false })
  })

  it('is idempotent for the same state and clock (a StrictMode double render answers the same)', () => {
    const w = new WorkStarts()
    w.observe('a', 'idle', 0)
    const first = w.observe('a', 'working', 2_000)
    expect(w.observe('a', 'working', 2_000)).toEqual(first)
  })

  it('a non-working change is never a start, and the start state is configurable', () => {
    const w = new WorkStarts()
    expect(w.observe('a', 'needs-you', 0)).toEqual({ start: false, quiet: false })
    const glow = new WorkStarts('on')
    expect(glow.observe('wire', 'on', 0).start).toBe(true)
    glow.observe('wire', 'off', 3_000)
    expect(glow.observe('wire', 'on', 6_000).start).toBe(false)
  })

  it('retain forgets cards that left the map', () => {
    const w = new WorkStarts()
    w.observe('a', 'idle', 0); w.observe('b', 'idle', 0)
    w.retain(new Set(['b']))
    expect(w.size).toBe(1)
    // A card that comes back is first seen again: its start is real.
    expect(w.observe('a', 'working', 1_000).start).toBe(true)
  })
})
