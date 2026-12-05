import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DraftInbox, type DeliveryGuard, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'
import { deliveryOf } from './queue-input-confirm'

// 414: a hook handover says which boundary it happened at, without changing the shape of the delivery result.

class FakePort implements InboxPort {
  hold: QuickHold = { hold: true, reason: 'touched', draft: true }
  exists = () => true
  quickHold = () => this.hold
  deliver = async (_id: string, _text: string, _guard: DeliveryGuard): Promise<InboxDeliveryResult> => ({ typed: true, submitted: true, method: 'bracketed-paste' })
}

let inbox: DraftInbox
beforeEach(() => { vi.useFakeTimers(); inbox = new DraftInbox(new FakePort()) })
afterEach(() => { inbox.dispose(); vi.useRealTimers() })

describe('414: the boundary of a hook handover', () => {
  it('a tool boundary is read as mid-turn, and the result still equals { typed, submitted, method }', async () => {
    const a = inbox.submit('p', 'brief')
    await a.decided
    inbox.takeForHook('p', 'PostToolUse', 'h1')
    inbox.settleHook('p', 'h1', true)
    const result = await a.delivery
    expect(result).toEqual({ typed: false, submitted: false, method: 'hook' })
    expect(Object.keys(result)).toEqual(['typed', 'submitted', 'method'])
    expect(JSON.parse(JSON.stringify(result))).toEqual({ typed: false, submitted: false, method: 'hook' })
    expect(result.boundary).toBe('PostToolUse')
    expect(deliveryOf(result)).toEqual({ mode: 'mid-turn' })
  })

  it('a Stop boundary is read as the start of the next turn, handed over at a Stop', async () => {
    const a = inbox.submit('p', 'brief')
    await a.decided
    inbox.takeForHook('p', 'Stop', 'h2')
    inbox.settleHook('p', 'h2', true)
    const result = await a.delivery
    expect(result).toEqual({ typed: false, submitted: false, method: 'hook' })
    expect(deliveryOf(result)).toEqual({ mode: 'turn-start', atStop: true })
  })

  it('a copy of the result has lost the boundary and gives no delivery mode: no evidence, no guess', async () => {
    const a = inbox.submit('p', 'brief')
    await a.decided
    inbox.takeForHook('p', 'PostToolUse', 'h3')
    inbox.settleHook('p', 'h3', true)
    expect(deliveryOf({ ...(await a.delivery) })).toBeUndefined()
  })
})
