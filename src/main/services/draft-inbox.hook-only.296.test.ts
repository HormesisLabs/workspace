import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox, HOOK_REASON, INBOX, type DeliveryGuard, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'

// 296: the lead's approval message is `hookOnly` — handed over by the lead's own Claude hook (263/277 channel), never
// typed into its terminal: not on an untouched composer, not after the idle countdown, not on Deliver now.

class FakePort implements InboxPort {
  hold: QuickHold = { hold: false }
  route: 'wake' | 'boundary' | null = null
  typed: Array<{ text: string; guard: DeliveryGuard }> = []
  wakes = 0
  exists = () => true
  quickHold = () => this.hold
  quiet = () => ({ lastKeyAt: 0, lastOutputAt: 0, lastHoverAt: 0 })
  idleRedeliverMs = () => 1_000
  hookRoute = () => this.route
  wake = () => { this.wakes++ }
  forceWake = () => false
  deliver = async (_id: string, text: string, guard: DeliveryGuard): Promise<InboxDeliveryResult> => {
    this.typed.push({ text, guard })
    return { typed: true, submitted: true, method: 'bracketed-paste' }
  }
}

let port: FakePort
let inbox: DraftInbox
beforeEach(() => { vi.useFakeTimers(); port = new FakePort(); inbox = new DraftInbox(port) })
afterEach(() => { inbox.dispose(); vi.useRealTimers() })

describe('hookOnly', () => {
  it('a pane with no hook route yet: never typed (idle, quiet, Deliver now); its next hook boundary takes it', async () => {
    const h = inbox.submit('lead', '[approval] Your worker Maya A. …', { source: 'Workspace approvals', hookOnly: true })
    await expect(h.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.hookOnly })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    inbox.deliverNow('lead')
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs * 3)
    expect(port.typed).toEqual([])
    expect(inbox.waiting('lead')[0]).toMatchObject({ viaHook: true, reason: HOOK_REASON.hookOnly })
    // The lead's next PostToolUse / Stop.
    const taken = inbox.takeForHook('lead', 'PostToolUse', 'h1')
    expect(taken.map((t) => t.text)).toEqual(['[approval] Your worker Maya A. …'])
    inbox.settleHook('lead', 'h1', true) // 327: its receipt
    await expect(h.delivery).resolves.toMatchObject({ typed: false, method: 'hook' })
  })

  it('a busy lead (route boundary) gets it at its next tool; an idle lead with a live poll is woken', async () => {
    port.route = 'boundary'
    inbox.submit('lead', 'busy', { hookOnly: true })
    expect(port.typed).toEqual([])
    expect(inbox.takeForHook('lead', 'PostToolUse').map((t) => t.text)).toEqual(['busy'])
    port.route = 'wake'
    inbox.submit('lead', 'idle', { hookOnly: true })
    expect(port.wakes).toBe(1)
    expect(port.typed).toEqual([])
  })

  it('withdrawn at the hook when no longer wanted (the lead stage ended first)', async () => {
    let wanted = true
    const h = inbox.submit('lead', 'stale', { hookOnly: true, stillWanted: () => wanted })
    wanted = false
    expect(inbox.takeForHook('lead', 'Stop')).toEqual([])
    await expect(h.delivery).resolves.toMatchObject({ typed: false, withdrawn: true })
  })

  it('without the flag nothing changes: the same pane is typed into at once (the pre-296 lead path)', () => {
    inbox.submit('lead', 'plain')
    expect(port.typed.map((t) => t.text)).toEqual(['plain'])
  })
})
