import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DraftInbox, INBOX, InboxFullError, type DeliveryGuard, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'

// WS-027: the inbox policy over a fake port. The port's `hold` is what
// pty-manager's human facts would answer; `typed` records what reached the pane.

class FakePort implements InboxPort {
  hold: QuickHold = { hold: false }
  alive = true
  typed: Array<{ text: string; guard: DeliveryGuard }> = []
  /** Scripted results for successive deliveries (default: submitted). */
  results: Array<Partial<InboxDeliveryResult> | Error> = []
  exists = () => this.alive
  onUndelivered?: InboxPort['onUndelivered']
  quickHold = () => this.hold
  quiet?: InboxPort['quiet']
  idleRedeliverMs?: InboxPort['idleRedeliverMs']
  deliver = async (_id: string, text: string, guard: DeliveryGuard): Promise<InboxDeliveryResult> => {
    const next = this.results.shift()
    if (next instanceof Error) throw next
    const r: InboxDeliveryResult = { typed: true, submitted: true, method: 'bracketed-paste', ...next }
    if (!r.heldForHuman) this.typed.push({ text, guard })
    return r
  }
}

let port: FakePort
let inbox: DraftInbox
beforeEach(() => {
  vi.useFakeTimers()
  port = new FakePort()
  inbox = new DraftInbox(port)
})
afterEach(() => {
  inbox.dispose()
  vi.useRealTimers()
})

describe('DraftInbox', () => {
  it('delivers at once, synchronously, when no human is at the pane', async () => {
    const h = inbox.submit('p', 'hello')
    expect(port.typed.map((t) => t.text)).toEqual(['hello']) // no tick needed
    await expect(h.decided).resolves.toMatchObject({ parked: false })
    await expect(h.delivery).resolves.toMatchObject({ submitted: true })
    expect(inbox.snapshot()).toEqual({})
  })

  it('never types while the human is typing or holds a draft, and shows it waiting', async () => {
    port.hold = { hold: true, reason: "the composer holds the human's unsent draft" }
    const h = inbox.submit('p', 'relay from BIG LEAD')
    await expect(h.decided).resolves.toMatchObject({ parked: true, reason: "the composer holds the human's unsent draft" })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(port.typed).toEqual([])
    expect(inbox.snapshot()).toMatchObject({ p: { count: 1, oldestAt: expect.any(Number), reason: "the composer holds the human's unsent draft" } })
    // The human sends (or clears) and goes quiet.
    port.hold = { hold: false }
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
    await expect(h.delivery).resolves.toMatchObject({ submitted: true })
    expect(port.typed.map((t) => t.text)).toEqual(['relay from BIG LEAD'])
    expect(inbox.snapshot()).toEqual({})
  })

  it('a hook boundary takes every waiting message — delivered via the hook once it lands (327), never typed (r7)', async () => {
    port.hold = { hold: true, reason: 'touched', draft: true }
    const a = inbox.submit('p', 'first', { source: 'Lead' })
    const b = inbox.submit('p', 'second', { source: 'Reviewer' })
    await a.decided
    const taken = inbox.takeForHook('p', 'PostToolUse', 'h1')
    expect(taken.map((t) => [t.text, t.source])).toEqual([['first', 'Lead'], ['second', 'Reviewer']])
    inbox.settleHook('p', 'h1', true) // 327: its receipt
    await expect(a.delivery).resolves.toEqual({ typed: false, submitted: false, method: 'hook' })
    await expect(b.delivery).resolves.toEqual({ typed: false, submitted: false, method: 'hook' })
    expect(port.typed).toEqual([])
    expect(inbox.snapshot()).toEqual({})
    expect(inbox.takeForHook('p', 'Stop')).toEqual([]) // nothing left, nothing to emit
  })

  it('a message already being typed stays with that delivery; only the ones behind it go to the hook', async () => {
    let finish!: (r: InboxDeliveryResult) => void
    port.deliver = (_id, text, guard) => { port.typed.push({ text, guard }); return new Promise((r) => { finish = r }) }
    const inFlight = inbox.submit('p', 'typing now')
    const behind = inbox.submit('p', 'waiting behind')
    expect(inbox.takeForHook('p', 'PostToolUse', 'h1').map((t) => t.text)).toEqual(['waiting behind'])
    inbox.settleHook('p', 'h1', true)
    await expect(behind.delivery).resolves.toMatchObject({ method: 'hook' })
    finish({ typed: true, submitted: true, method: 'bracketed-paste' })
    await expect(inFlight.delivery).resolves.toMatchObject({ submitted: true })
  })

  it('keeps order: a new message waits behind older ones even when the pane is clear', async () => {
    port.hold = { hold: true, reason: 'typing' }
    const a = inbox.submit('p', 'first')
    port.hold = { hold: false }
    const b = inbox.submit('p', 'second')
    await expect(b.decided).resolves.toMatchObject({ parked: true, reason: 'waiting behind earlier messages' })
    expect(port.typed).toEqual([])
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
    await a.delivery
    await b.delivery
    expect(port.typed.map((t) => t.text)).toEqual(['first', 'second'])
  })

  it('a click delivers now, marked as human-requested; on a likely draft it types nothing beside it (595, was: no Enter)', async () => {
    port.hold = { hold: true, reason: 'touched', draft: true }
    const h = inbox.submit('p', 'now please')
    await h.decided
    expect(inbox.deliverNow('p')).toBe(1)
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs * 2)
    expect(port.typed).toEqual([])
    port.hold = { hold: true, reason: 'touched' } // the human sent or cleared it: only touched now
    expect(inbox.deliverNow('p')).toBe(1)
    await expect(h.delivery).resolves.toMatchObject({ submitted: true })
    expect(port.typed[0]).toMatchObject({ text: 'now please', guard: { humanRequested: true, submit: true } })
    expect(inbox.deliverNow('p')).toBe(0)
  })

  it('a delivery the last-moment guard refuses goes back to the head of the queue, and the click is spent', async () => {
    port.results = [{ typed: false, submitted: false, heldForHuman: true }]
    const h = inbox.submit('p', 'm')
    await Promise.resolve()
    await Promise.resolve()
    expect(port.typed).toEqual([])
    expect(inbox.snapshot().p).toMatchObject({ count: 1, reason: 'the human started typing before it could be delivered' })
    port.hold = { hold: true, reason: 'typing' }
    await vi.advanceTimersByTimeAsync(5_000)
    expect(port.typed).toEqual([])
    port.hold = { hold: false }
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
    await expect(h.delivery).resolves.toMatchObject({ submitted: true })
  })

  it('a pane that closes rejects what was waiting for it', async () => {
    port.hold = { hold: true, reason: 'typing' }
    const h = inbox.submit('p', 'm')
    const rejected = expect(h.delivery).rejects.toThrow(/pane closed/)
    port.alive = false
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
    await rejected
    expect(inbox.snapshot()).toEqual({})
  })

  it('a pane that is closed or replaced settles its waiting messages at once: record first, then reject (review 3)', async () => {
    port.hold = { hold: true, reason: 'typing' }
    const order: string[] = []
    const h = inbox.submit('p', 'm', { onUndeliverable: async (reason) => { order.push(`record:${reason}`) } })
    const rejected = h.delivery.catch((e: Error) => { order.push(`reject:${e.message}`) })
    await inbox.dropPane('p', "the pane's terminal closed")
    await rejected
    expect(order).toEqual(["record:the pane's terminal closed", "reject:the pane's terminal closed — not delivered"])
    expect(inbox.snapshot()).toEqual({})
    await inbox.dropPane('p', 'again') // idempotent
  })

  it('518: a message parked by a capacity-wall pause is rejected, not left pending, when its pane closes', async () => {
    // BirdBite 27–28 Oct: a graph brief parked this way held its run's start (and the scheduler) until the pane closed.
    port.hold = { hold: true, paused: true, reason: 'capacity wall on Default Claude (previous account): new turns are paused until the reset' }
    const h = inbox.submit('p', 'graph brief')
    await expect(h.decided).resolves.toMatchObject({ parked: true, reason: expect.stringMatching(/capacity wall/) })
    const settled = h.delivery.then(() => 'resolved', (e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs * 3) // a pause has no countdown: nothing settles it while it holds
    expect(await Promise.race([settled, Promise.resolve('pending')])).toBe('pending')
    await inbox.dropPane('p', "the pane's terminal closed or was replaced before delivery; resend it if still needed")
    expect(await settled).toMatch(/terminal closed or was replaced before delivery.*not delivered/)
    expect(inbox.snapshot()).toEqual({})
  })

  it('failAll settles every pane before the app quits, bounded by the grace period (review 3)', async () => {
    port.hold = { hold: true, reason: 'typing' }
    const recorded: string[] = []
    for (const id of ['a', 'b']) void inbox.submit(id, 'm', { onUndeliverable: async () => { recorded.push(id) } }).delivery.catch(() => {})
    void inbox.submit('slow', 'm', { onUndeliverable: () => new Promise(() => {}) }).delivery.catch(() => {})
    const done = inbox.failAll('the app quit before this message could be delivered; resend it', 500)
    await vi.advanceTimersByTimeAsync(500)
    await done
    expect(recorded.sort()).toEqual(['a', 'b'])
    expect(inbox.snapshot()).toEqual({})
  })

  it('a delivery error rejects that message and moves on', async () => {
    port.results = [new Error('agent never became ready — input not delivered')]
    const h = inbox.submit('p', 'm')
    await expect(h.delivery).rejects.toThrow(/never became ready/)
    const next = inbox.submit('p', 'n')
    await expect(next.delivery).resolves.toMatchObject({ submitted: true })
  })

  it('r10: a message nobody awaits that can never be delivered is reported, never an unhandled rejection; an awaiting caller still sees it', async () => {
    vi.useRealTimers() // the rejection tracker runs on real ticks
    const unhandled: unknown[] = []
    const onUnhandled = (e: unknown) => { unhandled.push(e) }
    process.on('unhandledRejection', onUnhandled)
    const reported: string[] = []
    port.onUndelivered = (id, _itemId, err) => { reported.push(`${id}: ${err.message}`) }
    try {
      port.hold = { hold: true, reason: 'typing' }
      inbox.submit('closed', 'fire and forget') // handles discarded, as a fire-and-forget sender does
      inbox.submit('quit', 'fire and forget')
      for (let i = 0; i < INBOX.maxPerPane; i++) inbox.submit('full', `m${i}`)
      inbox.submit('full', 'one too many') // rejected at once; a sender watching only `decided` never reads delivery
      const awaited = inbox.submit('closed', 'awaited')
      await inbox.dropPane('closed', 'pane closed')
      await expect(awaited.delivery).rejects.toThrow('pane closed — not delivered')
      await inbox.failAll('app quit', 100)
      for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r))
      expect(unhandled).toEqual([])
      expect(reported).toEqual(expect.arrayContaining([
        'closed: pane closed — not delivered',
        'quit: app quit — not delivered',
        expect.stringMatching(/^full: this pane's inbox already holds 20 undelivered messages/),
      ]))
      expect(reported).toHaveLength(2 + 1 + INBOX.maxPerPane + 1)
    } finally {
      process.off('unhandledRejection', onUnhandled)
      vi.useFakeTimers()
    }
  })

  // ── r8: idle redelivery ──

  function quietPort(): FakePort & { quiet: NonNullable<InboxPort['quiet']>; idleRedeliverMs: NonNullable<InboxPort['idleRedeliverMs']>; keys: { lastKeyAt: number; lastOutputAt: number; lastHoverAt: number }; waitMs: number } {
    const q = Object.assign(new FakePort(), {
      keys: { lastKeyAt: Date.now(), lastOutputAt: 0, lastHoverAt: 0 },
      waitMs: 5 * 60_000,
      quiet: () => q.keys,
      idleRedeliverMs: () => q.waitMs,
    })
    return q
  }

  it('r8 #2: a touched pane with no draft shows a countdown and is delivered once it has been quiet for the wait', async () => {
    port = quietPort()
    inbox.dispose()
    inbox = new DraftInbox(port)
    port.hold = { hold: true, reason: 'someone has used this pane' }
    const h = inbox.submit('p', 'approve the deploy?')
    await expect(h.decided).resolves.toMatchObject({ parked: true })
    const snap = inbox.snapshot().p
    expect(snap.parkedSince).toBe(Date.now())
    expect(snap.redeliverAt).toBe(Date.now() + 5 * 60_000)
    expect(snap.draft).toBeUndefined()
    expect(inbox.waiting('p')[0]).toMatchObject({ queuePosition: 1, redeliverAt: snap.redeliverAt })
    await vi.advanceTimersByTimeAsync(5 * 60_000 - INBOX.sweepMs)
    expect(port.typed).toEqual([])
    await vi.advanceTimersByTimeAsync(2 * INBOX.sweepMs)
    await expect(h.delivery).resolves.toMatchObject({ submitted: true })
    expect(port.typed.map((t) => t.text)).toEqual(['approve the deploy?'])
    expect(inbox.snapshot()).toEqual({})
  })

  it('r8 #4: a likely draft never starts the countdown — the message waits for the human, however long', async () => {
    port = quietPort()
    inbox.dispose()
    inbox = new DraftInbox(port)
    port.hold = { hold: true, reason: 'a draft is in its composer', draft: true }
    const h = inbox.submit('p', 'm')
    void h.delivery.catch(() => {})
    await expect(h.decided).resolves.toMatchObject({ parked: true })
    expect(inbox.snapshot().p).toMatchObject({ draft: true })
    expect(inbox.snapshot().p.redeliverAt).toBeUndefined()
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
    expect(port.typed).toEqual([])
    expect(inbox.snapshot().p).toMatchObject({ count: 1, draft: true })
  })

  it('r8 #2: a key press, a hover, or agent output during the wait pushes the countdown back', async () => {
    const q = quietPort()
    port = q
    inbox.dispose()
    inbox = new DraftInbox(port)
    port.hold = { hold: true, reason: 'touched' }
    const h = inbox.submit('p', 'm')
    await expect(h.decided).resolves.toMatchObject({ parked: true })
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    q.keys.lastKeyAt = Date.now() // a navigation key at 4:00
    expect(inbox.snapshot().p.redeliverAt).toBe(Date.now() + 5 * 60_000)
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    q.keys.lastHoverAt = Date.now() // the pointer over the pane at 8:00
    expect(inbox.snapshot().p.redeliverAt).toBe(Date.now() + 5 * 60_000)
    await vi.advanceTimersByTimeAsync(4 * 60_000 + 50_000)
    q.keys.lastOutputAt = Date.now() // the agent printed something at 12:50 — it is not idle yet
    expect(inbox.snapshot().p.redeliverAt).toBe(Date.now() + INBOX.idleAfterMs)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(port.typed).toEqual([])
    await vi.advanceTimersByTimeAsync(INBOX.idleAfterMs)
    await expect(h.delivery).resolves.toMatchObject({ submitted: true })
  })

  it('r8 #2: a key press while the idle delivery is being typed aborts it — back to parked, countdown restarted', async () => {
    const q = quietPort()
    port = q
    inbox.dispose()
    inbox = new DraftInbox(port)
    port.hold = { hold: true, reason: 'touched' }
    port.results = [{ typed: false, submitted: false, heldForHuman: true }]
    const h = inbox.submit('p', 'm')
    await expect(h.decided).resolves.toMatchObject({ parked: true })
    await vi.advanceTimersByTimeAsync(5 * 60_000 + INBOX.sweepMs)
    q.keys.lastKeyAt = Date.now()
    await Promise.resolve()
    expect(port.typed).toEqual([])
    expect(inbox.snapshot().p).toMatchObject({ count: 1 })
    expect(inbox.snapshot().p.redeliverAt).toBe(Date.now() + 5 * 60_000)
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 2 * INBOX.sweepMs)
    await expect(h.delivery).resolves.toMatchObject({ submitted: true })
  })

  it('r8 #2: "Keep parked" cancels the countdown until the human clicks, a hook takes it, or the pane goes clean', async () => {
    port = quietPort()
    inbox.dispose()
    inbox = new DraftInbox(port)
    port.hold = { hold: true, reason: 'touched' }
    const h = inbox.submit('p', 'm')
    await expect(h.decided).resolves.toMatchObject({ parked: true })
    expect(inbox.keepParked('p')).toBe(1)
    expect(inbox.snapshot().p).toMatchObject({ kept: true })
    expect(inbox.snapshot().p.redeliverAt).toBeUndefined()
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(port.typed).toEqual([])
    expect(inbox.keepParked('none')).toBe(0)
    port.hold = { hold: false } // the human sent their line: the pane is clean, kept or not
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
    await expect(h.delivery).resolves.toMatchObject({ submitted: true })
    expect(inbox.snapshot()).toEqual({})
  })

  it('r8 #2: idleRedeliverMs 0 means never — a touched pane waits for the human or a hook', async () => {
    const q = quietPort()
    q.waitMs = 0
    port = q
    inbox.dispose()
    inbox = new DraftInbox(port)
    port.hold = { hold: true, reason: 'touched' }
    const h = inbox.submit('p', 'm')
    void h.delivery.catch(() => {})
    await expect(h.decided).resolves.toMatchObject({ parked: true })
    expect(inbox.snapshot().p.redeliverAt).toBeUndefined()
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(port.typed).toEqual([])
  })

  it('154: stillWanted false withdraws a waiting message at delivery time — nothing typed, resolved withdrawn, the queue moves on', async () => {
    port.hold = { hold: true, reason: 'touched' }
    let wanted = true
    const stale = inbox.submit('p', 'continue line', { stillWanted: () => wanted })
    const next = inbox.submit('p', 'next')
    await expect(stale.decided).resolves.toMatchObject({ parked: true })
    wanted = false
    port.hold = { hold: false }
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
    await expect(stale.delivery).resolves.toEqual({ typed: false, submitted: false, method: 'raw', withdrawn: true })
    await expect(next.delivery).resolves.toMatchObject({ submitted: true })
    expect(port.typed.map((t) => t.text)).toEqual(['next'])
  })

  it('154: a hook boundary never hands over a withdrawn message; a throwing check keeps the message', async () => {
    port.hold = { hold: true, reason: 'touched' }
    const stale = inbox.submit('p', 'stale', { stillWanted: () => false })
    const broken = inbox.submit('p', 'kept', { stillWanted: () => { throw new Error('boom') } })
    await Promise.resolve()
    expect(inbox.takeForHook('p', 'Stop', 'h1').map((i) => i.text)).toEqual(['kept'])
    inbox.settleHook('p', 'h1', true)
    await expect(stale.delivery).resolves.toMatchObject({ withdrawn: true })
    await expect(broken.delivery).resolves.toMatchObject({ method: 'hook' })
  })

  it('191: neverPark — a human typing mid-delivery withdraws it; it is never re-parked, so no hook can take it as text', async () => {
    port.results = [{ typed: false, submitted: false, heldForHuman: true }]
    const cmd = inbox.submit('p', '/compact keep task', { neverPark: true })
    await expect(cmd.decided).resolves.toMatchObject({ parked: false }) // it did start delivering
    await expect(cmd.delivery).resolves.toEqual({ typed: false, submitted: false, method: 'raw', withdrawn: true })
    expect(inbox.takeForHook('p', 'PostToolUse')).toEqual([])
    expect(inbox.snapshot()).toEqual({})
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(port.typed).toEqual([])
  })

  it('191: neverPark — held at the pane or queued behind another message, it is withdrawn at once; the queue moves on', async () => {
    port.hold = { hold: true, reason: 'touched', draft: true }
    const held = inbox.submit('p', '/compact a', { neverPark: true })
    await expect(held.decided).resolves.toMatchObject({ parked: true })
    await expect(held.delivery).resolves.toMatchObject({ withdrawn: true })
    const first = inbox.submit('p', 'relay')
    const behind = inbox.submit('p', '/compact b', { neverPark: true })
    await expect(behind.delivery).resolves.toMatchObject({ withdrawn: true })
    expect(inbox.takeForHook('p', 'Stop', 'h1').map((i) => i.text)).toEqual(['relay'])
    inbox.settleHook('p', 'h1', true)
    await expect(first.delivery).resolves.toMatchObject({ method: 'hook' })
    expect(port.typed).toEqual([])
  })

  it('caps a flooded inbox', async () => {
    port.hold = { hold: true, reason: 'typing' }
    for (let i = 0; i < INBOX.maxPerPane; i++) void inbox.submit('p', `m${i}`).delivery.catch(() => {})
    const over = inbox.submit('p', 'one too many')
    await expect(over.delivery).rejects.toBeInstanceOf(InboxFullError)
    expect(inbox.snapshot().p.count).toBe(INBOX.maxPerPane)
  })

  it('runs beforeDeliver right before typing, after the wait', async () => {
    port.hold = { hold: true, reason: 'typing' }
    const order: string[] = []
    const origDeliver = port.deliver
    port.deliver = async (...args) => { order.push('deliver'); return origDeliver(...args) }
    const h = inbox.submit('p', 'm', { beforeDeliver: async () => { order.push('anchor') } })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(order).toEqual([])
    port.hold = { hold: false }
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
    await h.delivery
    expect(order).toEqual(['anchor', 'deliver'])
  })
})

/** founder.170 composition review C1 (Quill B.): a capacity-wall pause must survive the r8 idle redelivery. */
describe('paused hold (PLAN-CAPACITY-ALERTS wall) × idle redelivery', () => {
  const quiet = () => ({ lastKeyAt: 0, lastOutputAt: 0, lastHoverAt: 0 })
  it('a harness delivery parked by the wall pause stays parked while the pause holds (idle pane, 30 min) — Quill\'s probe', async () => {
    port.hold = { hold: true, reason: 'capacity wall on Acme: new turns are paused until the reset', paused: true }
    port.quiet = quiet; port.idleRedeliverMs = () => 5 * 60_000
    const h = inbox.submit('p', 'lane brief: 170/x delivered', { source: 'Workspace lane bus (harness)' })
    expect((await h.decided).parked).toBe(true)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(port.typed).toEqual([])
    expect(inbox.waiting('p')[0]).toMatchObject({ paused: true, redeliverAt: undefined, reason: expect.stringMatching(/capacity wall/) })
  })
  it('the same hold WITHOUT `paused` (a touched composer) is released after the countdown — the r8 rule the pause must not inherit', async () => {
    port.hold = { hold: true, reason: 'touched' }
    port.quiet = quiet; port.idleRedeliverMs = () => 5 * 60_000
    inbox.submit('p', 'x', { source: 's' })
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(port.typed.map((t) => t.text)).toEqual(['x'])
  })
  it('the pause lifting delivers on the next pump; Deliver now (the human) delivers through a pause', async () => {
    port.hold = { hold: true, reason: 'capacity wall', paused: true }
    port.quiet = quiet; port.idleRedeliverMs = () => 5 * 60_000
    inbox.submit('p', 'a', { source: 's' })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(port.typed).toEqual([])
    port.hold = { hold: false }
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs * 2)
    expect(port.typed.map((t) => t.text)).toEqual(['a'])
    port.hold = { hold: true, reason: 'capacity wall', paused: true }
    inbox.submit('p', 'b', { source: 's' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(inbox.deliverNow('p')).toBe(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(port.typed.map((t) => t.text)).toEqual(['a', 'b'])
  })
})
