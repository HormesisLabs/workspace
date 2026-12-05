import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox, HOOK_REASON, INBOX, type DeliveryGuard, type HookRoute, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'
import { HookWake } from './hook-wake'

// 320 (founder, 4 Oct): "6 messages waiting — Deliver now" did nothing in a Claude pane whose wake poll had ended (Claude
// kills an async hook at its 600 s default timeout). The click is the human's consent: where no wake hook listens, it
// TYPES the first message — only into an idle agent's empty composer with nothing on screen to answer — and says so.
// Never into a draft, never as an answer to a prompt, never a hook-only message.

class FakePort implements InboxPort {
  hold: QuickHold = { hold: false }
  route: HookRoute | null = 'nohook'
  may: { ok: true } | { ok: false; why: string } = { ok: true }
  typed: Array<{ text: string; guard: DeliveryGuard }> = []
  asked = 0
  exists = () => true
  quickHold = () => this.hold
  hookRoute = () => this.route
  wake = () => {}
  forceWake = () => false // no poll to release through
  clickMayType = () => { this.asked++; return this.may }
  deliver = async (_id: string, text: string, guard: DeliveryGuard): Promise<InboxDeliveryResult> => {
    this.typed.push({ text, guard })
    return { typed: true, submitted: true, method: 'bracketed-paste' }
  }
}

let port: FakePort
let inbox: DraftInbox
beforeEach(() => { vi.useFakeTimers(); port = new FakePort(); inbox = new DraftInbox(port) })
afterEach(() => { inbox.dispose(); vi.useRealTimers() })

describe('Deliver now where no wake hook listens (320)', () => {
  it('nothing is typed on its own: the chip names the real reason, not "the agent is working"', async () => {
    const h = inbox.submit('p', 'one')
    await expect(h.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.nohook })
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(port.typed).toEqual([])
    expect(inbox.snapshot().p).toMatchObject({ count: 1, viaHook: true, noHook: true, reason: HOOK_REASON.nohook })
    expect(HOOK_REASON.nohook).not.toMatch(/working/)
    expect(HOOK_REASON.nohook).toMatch(/Deliver now/)
  })

  it('the click types the WHOLE queue as one message (a human request, with Enter) and says so (452: it typed only the first)', async () => {
    inbox.submit('p', 'one')
    inbox.submit('p', 'two')
    inbox.submit('p', 'three')
    const click = await inbox.deliverNowChecked('p')
    expect(click).toEqual({ outcome: 'delivered', count: 3, typedNoHook: { rest: 0 } })
    expect(port.typed).toHaveLength(1)
    expect(port.typed[0].guard).toEqual(expect.objectContaining({ humanRequested: true, submit: true }))
    expect(port.typed[0].text).toMatch(/\[1\/3\][^\n]*\none\n\n\[2\/3\][^\n]*\ntwo\n\n\[3\/3\][^\n]*\nthree$/)
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs * 5)
    expect(port.typed).toHaveLength(1) // one click, one typed message
    expect(inbox.waiting('p')).toEqual([])
  })

  it('where typing is not safe (a draft, a prompt, the agent working) nothing is typed and the click says exactly why', async () => {
    inbox.submit('p', 'one')
    for (const why of ['its composer has text in it (a draft): send or clear it, then click Deliver now again', 'a prompt is showing in this pane: answer it first', 'the agent is working']) {
      port.may = { ok: false, why }
      const click = await inbox.deliverNowChecked('p')
      expect(click).toEqual({ outcome: 'held', reason: `${HOOK_REASON.noPoll}, and ${why}: it goes at the agent's next tool, end of turn or wake (nothing is typed)` })
      expect(inbox.snapshot().p).toMatchObject({ noHook: true })
    }
    expect(port.typed).toEqual([])
  })

  it('a likely draft seen by the inbox itself still stops it, even if the port allowed it', async () => {
    inbox.submit('p', 'one')
    port.hold = { hold: true, reason: 'someone is writing in this pane', draft: true }
    const click = await inbox.deliverNowChecked('p')
    expect(click.outcome).toBe('held')
    expect(port.typed).toEqual([])
  })

  it('a hook-only message is never typed, not on this click either', async () => {
    inbox.submit('p', 'approval', { hookOnly: true })
    const click = await inbox.deliverNowChecked('p')
    expect(click.outcome).toBe('held')
    expect(port.asked).toBe(0)
    expect(port.typed).toEqual([])
  })

  it('with a live wake poll the click wakes it and never types (277 unchanged)', async () => {
    port.route = 'boundary'
    port.forceWake = () => true
    inbox.submit('p', 'one')
    const click = await inbox.deliverNowChecked('p')
    expect(click).toEqual({ outcome: 'busy', reason: HOOK_REASON.forced })
    expect(port.asked).toBe(0)
    expect(port.typed).toEqual([])
  })
})

describe('HookWake knows when no poll listens (320)', () => {
  function rig() {
    let waiting: string[] = []
    const logs: string[] = []
    const wake = new HookWake({
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
      take: () => { if (!waiting.length) return null; const c = waiting.join('\n'); waiting = []; return { context: c, token: 'T' } },
      settle: () => {},
      receipt: () => false,
      mark: () => 0,
      log: (m) => logs.push(m),
    })
    return { wake, logs, queue: (t: string) => { waiting.push(t) } }
  }

  it('a poll Claude ends (its timeout, the hook process dying) leaves the pane not listening, logged with when and how; a new poll clears it', () => {
    const r = rig()
    const cancel = r.wake.poll('p', { event: 'Stop', transcriptPath: '/t/s.jsonl' }, () => {})
    r.wake.turnEnded('p', false)
    expect(r.wake.listening('p')).toBe(true)
    expect(r.wake.pollEnded('p')).toBeUndefined()
    vi.advanceTimersByTime(100_000) // (inside one 230 s hold: after an "again" the script re-posts a new poll)
    cancel() // Claude killed the hook (its 600 s timeout): the request closes unanswered
    expect(r.wake.listening('p')).toBe(false)
    expect(r.wake.pollEnded('p')).toEqual({ at: Date.now(), how: 'closed' })
    expect(r.logs.some((l) => /ended without an answer/.test(l))).toBe(true)
    r.wake.poll('p', { event: 'Notification', notificationType: 'idle_prompt', transcriptPath: '/t/s.jsonl' }, () => {})
    expect(r.wake.listening('p')).toBe(true)
    expect(r.wake.pollEnded('p')).toBeUndefined()
  })

  it('a release uses the poll up: listening while it is in flight, then not (until the woken turn arms another)', () => {
    const r = rig()
    r.wake.poll('p', { event: 'Stop', transcriptPath: '/t/s.jsonl' }, () => {})
    r.wake.turnEnded('p', false)
    r.queue('hi')
    vi.advanceTimersByTime(2_000)
    expect(r.wake.inFlight('p')).toBe(true)
    expect(r.wake.listening('p')).toBe(true)
    vi.advanceTimersByTime(60_000) // no receipt
    expect(r.wake.listening('p')).toBe(false)
    expect(r.wake.pollEnded('p')?.how).toBe('released')
  })
})
