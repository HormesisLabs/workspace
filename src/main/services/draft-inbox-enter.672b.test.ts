import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DraftInbox, COMPOSER_VETO_REASON, type DeliveryGuard, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'

// 672b r4 (PM (4), review R3 l.13): the click's answer says whether an Enter was actually WRITTEN. Before r4 a Codex click
// returned "inserted … the Enter was not sent" while the PTY had recorded a carriage return. And the last-moment screen
// veto (any path, any agent) answers "held" with its own reason, never "inserted" or "delivered".

class FakePort implements InboxPort {
  hold: QuickHold = { hold: false }
  results: Array<Partial<InboxDeliveryResult>> = []
  typed: string[] = []
  exists = () => true
  quickHold = () => this.hold
  freshen = async () => {}
  deliver = async (_id: string, text: string, guard: DeliveryGuard): Promise<InboxDeliveryResult> => {
    const r: InboxDeliveryResult = { typed: true, submitted: guard.submit !== false, method: 'bracketed-paste', ...this.results.shift() }
    if (r.typed) this.typed.push(text)
    return r
  }
}

let port: FakePort
let inbox: DraftInbox
beforeEach(() => { vi.useFakeTimers(); port = new FakePort(); inbox = new DraftInbox(port) })
afterEach(() => { inbox.dispose(); vi.useRealTimers() })

function parked() {
  port.hold = { hold: true, reason: 'someone has used this pane' }
  const h = inbox.submit('p', 'relay')
  h.delivery.catch(() => {})
  return h
}

describe('672b r4 · the click says what was written', () => {
  it('an Enter written but not confirmed: inserted, enterWritten, and it says the Enter WAS pressed', async () => {
    parked()
    port.results = [{ submitted: false, enterWritten: true }]
    expect(await inbox.deliverNowChecked('p')).toEqual({ outcome: 'inserted', count: 1, enterWritten: true, reason: expect.stringMatching(/Enter WAS pressed/) })
  })

  it('no Enter written (withheld): inserted, enterWritten false, and it says to press Enter', async () => {
    parked()
    port.results = [{ submitted: false, enterWithheld: 'input-not-settled' }]
    const r = await inbox.deliverNowChecked('p')
    expect(r).toMatchObject({ outcome: 'inserted', enterWritten: false, reason: expect.stringMatching(/Enter was not sent.*press Enter/) })
  })

  it.each(['text', 'unreadable'] as const)('the last-moment screen veto (%s): held with its reason; nothing typed', async (veto) => {
    parked()
    port.results = [{ typed: false, submitted: false, heldForHuman: true, heldByComposer: veto }]
    expect(await inbox.deliverNowChecked('p')).toEqual({ outcome: 'held', reason: COMPOSER_VETO_REASON[veto] })
    expect(port.typed).toEqual([])
    expect(inbox.waiting('p')).toHaveLength(1)
  })
})
