/** 733 · one reading of "this hand-off is still owed" (Codex RC355 review, required 3; Opus F2). Agent GC keeps a lead awake
 *  while its worker owes an answer, and an "ACK w1, waiting." is no answer (724c); Home, the sidebar and the lead's card read
 *  the same rule now (`handoff-owed.ts`). */
import { describe, expect, it } from 'vitest'
import { OPEN_INTERACTION_HORIZON_MS, answersHandoff, owedHandoffEnds, owedHandoffs } from './handoff-owed'

const NOW = 1_800_000_000_000, H = 3_600_000
type R = Parameters<typeof owedHandoffs>[0][number] & { source: { paneId: string }; target: { paneId: string } }
const r = (id: string, kind: string, from: string, to: string, ago: number, o: Partial<R> = {}): R =>
  ({ id, kind, status: 'delivered', at: NOW - ago, text: '', source: { paneId: from }, target: { paneId: to }, ...o }) as R
const brief = r('d1', 'delegation', 'lead', 'worker', 25 * H)

describe('733 · owed hand-offs', () => {
  it('Codex\'s scenario: ACKed 25 h ago, the worker asleep since: still owed, both ends kept', () => {
    const ack = r('a1', 'reply', 'worker', 'lead', 24.9 * H, { replyTo: 'd1', text: 'ACK w1, waiting.' })
    expect(answersHandoff(ack)).toBe(false)
    expect(owedHandoffs([brief, ack], NOW).map(x => x.id)).toEqual(['d1'])
    expect(owedHandoffEnds([brief, ack], NOW)).toEqual(['lead', 'worker'])
  })
  it('a NOT DELIVERED in flight answers nothing either; one that states an end does', () => {
    expect(owedHandoffs([brief, r('n1', 'reply', 'worker', 'lead', H, { replyTo: 'd1', text: 'NOT DELIVERED T-1: waiting on the build slot' })], NOW)).toHaveLength(1)
    expect(owedHandoffs([brief, r('n2', 'reply', 'worker', 'lead', H, { replyTo: 'd1', text: 'NOT DELIVERED T-1: cannot be done, the repo is gone' })], NOW)).toHaveLength(0)
  })
  it('a real answer closes it: a delivered reply with no ACK-only words, a DELIVERED line, a plain report', () => {
    for (const text of ['DELIVERED T-1: patch at /x', 'VERDICT: PASS', 'Here is what I found.', 'ACK\n…\nDELIVERED: done']) {
      expect(owedHandoffs([brief, r('a', 'reply', 'worker', 'lead', H, { replyTo: 'd1', text })], NOW), text).toHaveLength(0)
    }
  })
  it('a reply still on its way, failed or withdrawn answers nothing yet', () => {
    for (const status of ['pending', 'failed', 'withdrawn']) expect(owedHandoffs([brief, r('a', 'reply', 'worker', 'lead', H, { replyTo: 'd1', text: 'DELIVERED', status })], NOW), status).toHaveLength(1)
  })
  it('closed, never reached, or past GC\'s horizon: not owed', () => {
    expect(owedHandoffs([{ ...brief, closed: { at: NOW } }], NOW)).toHaveLength(0)
    expect(owedHandoffs([{ ...brief, status: 'failed' }], NOW)).toHaveLength(0)
    expect(owedHandoffs([{ ...brief, status: 'withdrawn' }], NOW)).toHaveLength(0)
    expect(owedHandoffs([{ ...brief, at: NOW - OPEN_INTERACTION_HORIZON_MS }], NOW)).toHaveLength(1)
    expect(owedHandoffs([{ ...brief, at: NOW - OPEN_INTERACTION_HORIZON_MS - 1 }], NOW)).toHaveLength(0)
  })
  it('only delegations and reviews are hand-offs; a review owed the same way', () => {
    expect(owedHandoffs([r('m', 'message', 'lead', 'worker', H)], NOW)).toHaveLength(0)
    expect(owedHandoffs([r('v', 'review', 'lead', 'checker', H)], NOW)).toHaveLength(1)
  })
  it('GC\'s precomputed flag is read as GC reads it (its snapshot carries no words)', () => {
    expect(answersHandoff({ kind: 'reply', status: 'delivered', replyTo: 'd1', goesOn: true })).toBe(false)
    expect(answersHandoff({ kind: 'reply', status: 'delivered', replyTo: 'd1' })).toBe(true)
  })
})
