import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox, type DeliveryGuard, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'

// 726 RC353 r3: the sign-in recovery asks the inbox about the messages ITS retry released (`pendingItems` before the retry,
// `outcomeOf` after): delivered for certain (submitted, or a hook receipt), or left typed with no Enter. Another message's
// receipt, or one settled before the retry, never answers for them.

class FakePort implements InboxPort {
  hold: QuickHold = { hold: false }
  route: 'wake' | 'boundary' | null = null
  result: InboxDeliveryResult = { typed: true, submitted: true, method: 'bracketed-paste' }
  exists = () => true
  quickHold = () => this.hold
  quiet = () => ({ lastKeyAt: 0, lastOutputAt: 0, lastHoverAt: 0 })
  idleRedeliverMs = () => 1_000
  hookRoute = () => this.route
  wake = () => {}
  forceWake = () => false
  deliver = async (_id: string, _text: string, _guard: DeliveryGuard): Promise<InboxDeliveryResult> => this.result
}

let port: FakePort
let inbox: DraftInbox
let now = 1_000
beforeEach(() => { vi.useFakeTimers(); now = 1_000; port = new FakePort(); inbox = new DraftInbox(port, () => now) })
afterEach(() => { inbox.dispose(); vi.useRealTimers() })

describe('726 RC353 r3: message outcomes by id', () => {
  it('names what is pending (with its source), then says which of THOSE was delivered after `since`', async () => {
    port.route = 'boundary' // a busy agent: both wait for its next hook
    inbox.submit('p', 'the founder\'s message', { source: 'The user', hookOnly: true })
    inbox.submit('p', '/login', { source: 'account-login', hookOnly: true })
    const pending = inbox.pendingItems('p')
    expect(pending.map((i) => i.source)).toEqual(['The user', 'account-login'])
    const mine = [pending[0].id]
    now = 5_000
    inbox.takeForHook('p', 'PostToolUse', 'h1')
    expect(inbox.pendingItems('p')).toHaveLength(2) // handed over, not yet received: still pending
    inbox.settleHook('p', 'h1', true) // its receipt
    await vi.advanceTimersByTimeAsync(0)
    expect(inbox.pendingItems('p')).toEqual([])
    expect(inbox.outcomeOf('p', mine, 2_000)).toEqual({ deliveredAt: 5_000 })
    expect(inbox.outcomeOf('p', mine, 6_000)).toEqual({}) // settled before the retry began: not this recovery's
    expect(inbox.outcomeOf('p', ['someone-else'], 0)).toEqual({}) // another message's receipt answers nothing
  })

  it('a hook handover with no receipt is no delivery; typed with no Enter is `pastedAt`; withdrawn is nothing', async () => {
    port.route = 'boundary'
    const h = inbox.submit('p', 'one', { hookOnly: true })
    const [one] = inbox.pendingItems('p')
    inbox.takeForHook('p', 'Stop', 'h1')
    inbox.settleHook('p', 'h1', false) // no receipt: back in line
    expect(inbox.outcomeOf('p', [one.id], 0)).toEqual({})
    void h.delivery.catch(() => {})
    port.route = null
    port.result = { typed: true, submitted: false, method: 'bracketed-paste', typedAt: now }
    now = 7_000
    const typed = inbox.submit('p2', 'two')
    const [two] = inbox.pendingItems('p2')
    await typed.delivery
    expect(inbox.outcomeOf('p2', [two.id], 0)).toEqual({ pastedAt: 7_000 })
    let wanted = true
    const w = inbox.submit('p3', 'three', { stillWanted: () => wanted, hookOnly: true })
    const [three] = inbox.pendingItems('p3')
    wanted = false
    inbox.takeForHook('p3', 'Stop', 'h3') // withdrawn as stale at the take
    await expect(w.delivery).resolves.toMatchObject({ withdrawn: true })
    expect(inbox.outcomeOf('p3', [three.id], 0)).toEqual({})
  })

  it('forgets a pane\'s outcomes with its PTY', async () => {
    const h = inbox.submit('p', 'one')
    const [one] = inbox.pendingItems('p')
    await h.delivery
    expect(inbox.outcomeOf('p', [one.id], 0)).toEqual({ deliveredAt: 1_000 })
    await inbox.dropPane('p', 'exited')
    expect(inbox.outcomeOf('p', [one.id], 0)).toEqual({})
  })
})
