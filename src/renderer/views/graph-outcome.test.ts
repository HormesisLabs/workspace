import { describe, it, expect } from 'vitest'
import { outcomeLabel, runLabel } from './graph-model'

/** WS-002: a stopped run read as a failed one, and the user asked whether the
 *  refactor had failed while its agents were still working. */
describe('run outcome labels', () => {
  it('a stop is not a failure', () => {
    expect(outcomeLabel({ ok: false, at: 1, reason: 'stopped' })).toBe('Stopped by request')
    expect(outcomeLabel({ ok: false, at: 1, reason: 'failed' })).toBe('Failed')
  })
  it('completed stays completed', () => {
    expect(outcomeLabel({ ok: true, at: 1, reason: 'completed' })).toBe('Completed')
  })
  it('a snapshot without a reason says so instead of guessing', () => {
    expect(outcomeLabel({ ok: false, at: 1 })).toBe('Stopped or failed (not recorded)')
  })
  it('runLabel uses it', () => {
    expect(runLabel({ root: '', runId: 'r', graph: 'g', nodes: {}, edges: {}, verifies: {}, finished: { ok: false, at: 1, reason: 'stopped' } })).toBe('Stopped by request')
  })
})
