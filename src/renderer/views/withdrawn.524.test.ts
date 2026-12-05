/** 524: on the map and the cockpit, a withdrawn message is not traffic: it never travelled. No packet flies for it, it
 *  is no assignment, no inbound brief and no connection. (Failed keeps its red bounce: it did try.) */
import { describe, expect, it } from 'vitest'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { observeReceipts, type SeenReceipts } from './home/packets'
import { leadWorkplates, messageConnections, responderFor } from './home-overview-model'
import { messageRate } from './home-message-rate'

const NOW = 1_800_000_000_000
const rx = (id: string, status: AgentInteraction['status'], over: Partial<AgentInteraction> = {}): AgentInteraction => ({
  id, at: NOW - 2_000, updatedAt: NOW - 1_000, kind: 'delegation', status, text: 'brief', truncated: false,
  source: { sessionId: 's-lead', paneId: 'lead', title: 'Lead' }, target: { sessionId: 's-w', paneId: 'w', title: 'Worker' }, ...over,
})

describe('524 · a withdrawn message is not traffic', () => {
  it('pending → withdrawn flies no packet (a delivered-looking one would say it arrived); → failed still bounces', () => {
    const seen: SeenReceipts = new Map([['a', new Set(['pending'])], ['b', new Set(['pending'])]])
    expect(observeReceipts(seen, [rx('a', 'withdrawn'), rx('b', 'failed')], NOW).map(p => [p.id, p.kind])).toEqual([['rcpt:b:failed', 'failed']])
    expect(seen.get('a')?.has('withdrawn')).toBe(true) // seen, so it never animates later either
  })

  it('is no assignment on the lead\'s plate, and not the brief a worker answers to', () => {
    expect(leadWorkplates([{ paneId: 'lead' }], [], [rx('a', 'delivered')], NOW).get('lead')?.roles).toContainEqual({ kind: 'assigner', text: 'Assigned 1 handoff' })
    expect(leadWorkplates([{ paneId: 'lead' }], [], [rx('a', 'withdrawn')], NOW).get('lead')?.roles ?? []).not.toContainEqual(expect.objectContaining({ kind: 'assigner' }))
    expect(responderFor('w', [rx('a', 'withdrawn')], [])).toEqual({ kind: 'human' })
  })

  it('is no connection, and does not stretch the message rate\'s recorded history', () => {
    expect(messageConnections([rx('a', 'withdrawn', { kind: 'message' })], { now: NOW })).toEqual([])
    const old = rx('old', 'withdrawn', { kind: 'message', at: NOW - 10 * 3_600_000 })
    expect(messageRate([], Number.MAX_SAFE_INTEGER, NOW, [old]).hours).toBe(1)
  })
})
