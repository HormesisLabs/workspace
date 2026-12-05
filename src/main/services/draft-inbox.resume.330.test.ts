import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox, HOOK_REASON, INBOX, type DeliveryGuard, type HookRoute, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'

// 330: a resumed Claude (woken from sleep, restored after a relaunch) routes `resuming` until its SessionStart(resume)
// poll arrives, `resumeNoHook` if it never does. Nothing is typed on its own on either route; the human's Deliver now
// keeps 320's consent rule: typed only into an idle agent's empty composer, otherwise the click says why.

class FakePort implements InboxPort {
  hold: QuickHold = { hold: false }
  route: HookRoute | null = 'resuming'
  may: { ok: true } | { ok: false; why: string } = { ok: true }
  typed: Array<{ text: string; guard: DeliveryGuard }> = []
  exists = () => true
  quickHold = () => this.hold
  hookRoute = () => this.route
  wake = () => {}
  forceWake = () => false // no poll yet
  clickMayType = () => this.may
  deliver = async (_id: string, text: string, guard: DeliveryGuard): Promise<InboxDeliveryResult> => {
    this.typed.push({ text, guard })
    return { typed: true, submitted: true, method: 'bracketed-paste' }
  }
}

let port: FakePort
let inbox: DraftInbox
beforeEach(() => { vi.useFakeTimers(); port = new FakePort(); inbox = new DraftInbox(port) })
afterEach(() => { inbox.dispose(); vi.useRealTimers() })

describe('a resumed agent with no hook yet (330)', () => {
  it('resuming: parked for its hook, never typed on its own, no "no hook" chip while the poll is still to come', async () => {
    const h = inbox.submit('p', 'one')
    await expect(h.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.resuming })
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(port.typed).toEqual([])
    expect(inbox.snapshot().p).toMatchObject({ count: 1, viaHook: true, reason: HOOK_REASON.resuming })
    expect(inbox.snapshot().p.noHook).toBeUndefined()
  })

  it('the poll arrives (route turns to wake): the wake takes it, nothing typed', async () => {
    inbox.submit('p', 'one')
    port.route = 'wake'
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
    expect(inbox.takeForWake('p').map((i) => i.text)).toEqual(['one'])
    expect(port.typed).toEqual([])
  })

  it('resumeNoHook: the chip says the hook never started and offers Deliver now; still never typed on its own', async () => {
    port.route = 'resumeNoHook'
    const h = inbox.submit('p', 'one')
    await expect(h.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.resumeNoHook })
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(port.typed).toEqual([])
    expect(inbox.snapshot().p).toMatchObject({ viaHook: true, noHook: true })
  })

  it('Deliver now types the waiting messages into an idle empty composer (the human\'s consent), on either route (452: all of them, as one)', async () => {
    for (const route of ['resuming', 'resumeNoHook'] as const) {
      port.route = route
      port.typed = []
      inbox.submit(route, 'one')
      inbox.submit(route, 'two')
      const click = await inbox.deliverNowChecked(route)
      expect(click).toEqual({ outcome: 'delivered', count: 2, typedNoHook: { rest: 0 } })
      expect(port.typed).toEqual([{ text: expect.stringMatching(/\[1\/2\][^\n]*\none\n\n\[2\/2\][^\n]*\ntwo$/), guard: expect.objectContaining({ humanRequested: true, submit: true }) }])
    }
  })

  it('where typing is not safe the click types nothing and says the resumed hook has not started (not "its poll ended")', async () => {
    inbox.submit('p', 'one')
    port.may = { ok: false, why: 'the agent is working' }
    const click = await inbox.deliverNowChecked('p')
    expect(click).toEqual({ outcome: 'held', reason: `${HOOK_REASON.noPollResume}, and the agent is working: it goes at the agent's next tool, end of turn or wake (nothing is typed)` })
    expect(inbox.snapshot().p).toMatchObject({ noHook: true })
    expect(port.typed).toEqual([])
  })
})
