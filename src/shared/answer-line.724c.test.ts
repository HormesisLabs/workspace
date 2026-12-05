import { describe, expect, it } from 'vitest'
import { workGoesOn } from './answer-line'

// 724c: a reply that only says the work goes on answers no hand-off (agent-gc `handoffInFlight`, GcInteraction.goesOn).
describe('724c · workGoesOn', () => {
  it('scenario U: an ACK is the work received, not ended', () => {
    expect(workGoesOn('ACK w1, waiting.')).toBe(true)
    expect(workGoesOn('Got it.\n**ACK** T-460ZV3: starting')).toBe(true)
  })
  it('a NOT DELIVERED in flight (434e) goes on; one that states an end does not', () => {
    expect(workGoesOn('NOT DELIVERED T-460ZV3: waiting on the rest of the brief')).toBe(true)
    expect(workGoesOn('NOT DELIVERED T-460ZV3: cannot be done, the repo is gone')).toBe(false)
  })
  it('any answer that ends the task wins over an ACK in the same text', () => {
    expect(workGoesOn('ACK\n…\nDELIVERED T-460ZV3: done')).toBe(false)
    expect(workGoesOn('VERDICT: PASS')).toBe(false)
    expect(workGoesOn('DONE')).toBe(false)
  })
  it('a text with no answer line, or only quoted ones, says neither', () => {
    expect(workGoesOn('Here is what I found.')).toBe(false)
    expect(workGoesOn('> ACK w1, waiting.\nquoted from w1')).toBe(false)
    expect(workGoesOn('')).toBe(false)
    expect(workGoesOn(null)).toBe(false)
  })
})
