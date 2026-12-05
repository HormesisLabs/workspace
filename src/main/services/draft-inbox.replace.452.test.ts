import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox, INBOX, type DeliveryGuard, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'

// 452 (founder, 22 Oct): the lane bus re-sent "Lane X is yours … lanes.start" every 30 min into a queue nobody drained.
// the agent: 16 of 18 waiting were copies of mkt/feature-video-kits; the agent: 18 of 19 of v411/gate-run. Real messages sat
// behind them, and at 20 the inbox rejected new ones. One waiting message per key: a newer one REPLACES it, in place.

class FakePort implements InboxPort {
  hold: QuickHold = { hold: true, reason: "the composer holds the human's unsent draft", draft: true }
  typed: string[] = []
  gate: Promise<void> | null = null
  exists = () => true
  quickHold = () => this.hold
  deliver = async (_id: string, text: string, _guard: DeliveryGuard): Promise<InboxDeliveryResult> => {
    if (this.gate) await this.gate
    this.typed.push(text)
    return { typed: true, submitted: true, method: 'bracketed-paste' }
  }
}

const KEY = 'lane:mkt/feature-video-kits:next'
const brief = (n: number) => `Lane mkt/feature-video-kits is yours (pull ${n}). workspace.lanes.start({ id: "mkt/feature-video-kits" })`

let port: FakePort
let inbox: DraftInbox
beforeEach(() => { vi.useFakeTimers(); port = new FakePort(); inbox = new DraftInbox(port) })
afterEach(() => { inbox.dispose(); vi.useRealTimers() })

describe('452: one waiting message per replaceKey', () => {
  it('a newer brief replaces the waiting one at its place in line; the old one settles withdrawn', async () => {
    const first = inbox.submit('p', brief(1), { replaceKey: KEY })
    inbox.submit('p', 'Lena T. → Uma D.: studio reel r4 notes')
    const second = inbox.submit('p', brief(2), { replaceKey: KEY })
    await expect(first.delivery).resolves.toMatchObject({ typed: false, withdrawn: true })
    await expect(second.decided).resolves.toMatchObject({ parked: true })
    expect(inbox.waiting('p').map((i) => i.text)).toEqual([brief(2), 'Lena T. → Uma D.: studio reel r4 notes'])
  })

  it('the 21 Oct shape: 30 idle pulls leave ONE brief, and the real messages are never rejected', async () => {
    for (let n = 1; n <= 30; n++) inbox.submit('p', brief(n), { replaceKey: KEY })
    const real = Array.from({ length: INBOX.maxPerPane - 1 }, (_, i) => inbox.submit('p', `real ${i + 1}`))
    expect(inbox.waiting('p')).toHaveLength(INBOX.maxPerPane)
    // The queue is full, yet a newer copy still replaces (it adds nothing).
    const again = inbox.submit('p', brief(31), { replaceKey: KEY })
    await expect(again.decided).resolves.toMatchObject({ parked: true })
    expect(inbox.waiting('p').map((i) => i.text)).toEqual([brief(31), ...real.map((_, i) => `real ${i + 1}`)])
  })

  it('another lane or another kind is another key: both stay', () => {
    inbox.submit('p', brief(1), { replaceKey: KEY })
    inbox.submit('p', 'review FAIL r1 for mkt/feature-video-kits', { replaceKey: 'lane:mkt/feature-video-kits:failed' })
    inbox.submit('p', 'Lane v411/gate-run is yours', { replaceKey: 'lane:v411/gate-run:next' })
    expect(inbox.waiting('p')).toHaveLength(3)
  })

  it('a brief being typed is never replaced: the newer one waits behind it', async () => {
    port.hold = { hold: false }
    let open!: () => void
    port.gate = new Promise((r) => { open = r })
    const typing = inbox.submit('p', brief(1), { replaceKey: KEY })
    const next = inbox.submit('p', brief(2), { replaceKey: KEY })
    open()
    await expect(typing.delivery).resolves.toMatchObject({ submitted: true })
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
    await expect(next.delivery).resolves.toMatchObject({ submitted: true })
    expect(port.typed).toEqual([brief(1), brief(2)])
  })

  it('a copy that comes back from an unconfirmed wake is replaced by a newer one that arrived meanwhile', async () => {
    const old = inbox.submit('p', brief(1), { replaceKey: KEY })
    expect(inbox.takeForWake('p').map((i) => i.text)).toEqual([brief(1)])
    inbox.submit('p', 'real message')
    inbox.submit('p', brief(2), { replaceKey: KEY })
    inbox.settleWake('p', false)
    await expect(old.delivery).resolves.toMatchObject({ withdrawn: true })
    expect(inbox.waiting('p').map((i) => i.text)).toEqual([brief(2), 'real message'])
  })

  it('without a key nothing changes: identical texts are both kept', () => {
    inbox.submit('p', 'same')
    inbox.submit('p', 'same')
    expect(inbox.waiting('p')).toHaveLength(2)
  })
})
