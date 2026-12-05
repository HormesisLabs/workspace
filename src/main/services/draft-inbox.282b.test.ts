import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'
import { DELIVERY_NOTICE_SOURCE } from '../../shared/delivery-plumbing'

/**
 * 282b (PM ruling on 282, 1 Oct; verifier observation): a `tellSender` delivery note that parks behind the human's
 * draft must not become "<sender> has a message waiting" in Needs you. The inbox snapshot says when everything a pane
 * has waiting is such a note (`plumbing`), so Home can leave it to the pane chip.
 */
class Port implements InboxPort {
  hold: QuickHold = { hold: true, reason: "the composer holds the human's unsent draft", draft: true }
  exists = () => true
  quickHold = () => this.hold
  deliver = async (): Promise<InboxDeliveryResult> => ({ typed: true, submitted: true, method: 'bracketed-paste' })
}

let inbox: DraftInbox
beforeEach(() => { vi.useFakeTimers(); inbox = new DraftInbox(new Port()) })
afterEach(() => { inbox.dispose(); vi.useRealTimers() })

describe('282b · inbox snapshot marks delivery-plumbing-only queues', () => {
  it('only delivery notes waiting → plumbing', async () => {
    void inbox.submit('s', '[workspace] your message to Zoe was not delivered', { source: DELIVERY_NOTICE_SOURCE }).delivery.catch(() => {})
    await vi.advanceTimersByTimeAsync(10)
    expect(inbox.snapshot().s).toMatchObject({ count: 1, plumbing: true })
  })

  it('a real message waiting too → not plumbing (the human may need to act)', async () => {
    void inbox.submit('s', '[workspace] note', { source: DELIVERY_NOTICE_SOURCE }).delivery.catch(() => {})
    void inbox.submit('s', 'relay from the lead', { source: 'queue-input' }).delivery.catch(() => {})
    await vi.advanceTimersByTimeAsync(10)
    expect(inbox.snapshot().s.count).toBe(2)
    expect(inbox.snapshot().s.plumbing).toBeUndefined()
  })
})
