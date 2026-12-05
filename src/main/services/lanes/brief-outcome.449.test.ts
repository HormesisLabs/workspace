import { describe, expect, it } from 'vitest'
import { briefOutcome } from './events'

/** Record whether a typed brief was queued in a running turn. */
describe('449 s2: what a lane records about a typed brief', () => {
  it('a brief queued into a working Codex says so, never "typed, not submitted"', () => {
    const o = briefOutcome({ typed: true, submitted: false, method: 'bracketed-paste', queuedForAgent: true })
    expect(o).toEqual({ status: 'delivered', detail: "queued while Codex works: it takes it in its running turn (not confirmed yet)" })
    expect(o.detail).not.toMatch(/not submitted/)
  })

  it('the other outcomes keep their words', () => {
    expect(briefOutcome({ typed: true, submitted: true, method: 'bracketed-paste' })).toEqual({ status: 'delivered', detail: 'typed (bracketed-paste)' })
    expect(briefOutcome({ typed: true, submitted: false, method: 'raw' })).toEqual({ status: 'delivered', detail: 'typed, not submitted' })
    expect(briefOutcome({ typed: false, submitted: false, method: 'raw', heldForHuman: true })).toEqual({ status: 'failed', detail: 'held for the human' })
    expect(briefOutcome({ typed: false, submitted: false, method: 'raw' })).toEqual({ status: 'failed', detail: 'not typed' })
  })

  it('524 R2: kept for the restart (Workspace quit with it parked) is parked, not a failed brief', () => {
    expect(briefOutcome({ typed: false, submitted: false, method: 'raw', retained: true })).toEqual({ status: 'parked', detail: 'kept for the restart: Workspace quit before it was typed' })
  })
})
