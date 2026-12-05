import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox, HOOK_REASON, INBOX, combineWaiting, type DeliveryGuard, type HookRoute, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'
import { HookWake } from './hook-wake'

// 452 (founder, 22 Oct): "Deliver now types only the first message and the rest never follow, so I click once per
// message." On a pane with no wake hook, one click now types EVERYTHING waiting as one message, in order, each labelled.
// The route comes from a real HookWake in the 21 Oct shape: the poll released to wake the agent, then the woken turn ended
// on an API error (StopFailure fires instead of Stop: no new poll), and Workspace saw the idle prompt.

class FakePort implements InboxPort {
  hold: QuickHold = { hold: false }
  typed: Array<{ text: string; guard: DeliveryGuard }> = []
  results: Array<Partial<InboxDeliveryResult>> = []
  constructor(private readonly hw: HookWake) {}
  exists = () => true
  quickHold = () => this.hold
  // pty-manager's idleRoute / inboxHookRoute, over the real HookWake.
  hookRoute = (id: string): HookRoute => !this.hw.isIdle(id) ? 'boundary' : this.hw.wakeable(id) ? 'wake' : this.hw.hasPoll(id) ? 'backoff' : 'nohook'
  wake = () => {}
  forceWake = (id: string) => this.hw.forceWake(id)
  clickMayType = () => ({ ok: true as const })
  /** r2: hold the typing open (a newer message can arrive meanwhile), then throw or answer. */
  gate: Promise<void> | null = null
  fail: Error | null = null
  deliver = async (_id: string, text: string, guard: DeliveryGuard): Promise<InboxDeliveryResult> => {
    if (this.gate) await this.gate
    if (this.fail) throw this.fail
    const r: InboxDeliveryResult = { typed: true, submitted: true, method: 'bracketed-paste', ...this.results.shift() }
    if (!r.heldForHuman) this.typed.push({ text, guard })
    return r
  }
}

let wake: HookWake
let port: FakePort
let inbox: DraftInbox
beforeEach(() => {
  vi.useFakeTimers()
  wake = new HookWake({
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    take: () => ({ context: 'the lane message', token: 'T1' }),
    settle: () => {},
    receipt: () => true,
    mark: () => 0,
  })
  port = new FakePort(wake)
  inbox = new DraftInbox(port)
  // 21 Oct, the agent: idle with a Stop poll; a message wakes her through it; the woken turn ends on "API Error … ENOTFOUND".
  wake.poll('uma', { event: 'Stop', transcriptPath: '/t/uma.jsonl' }, () => {})
  wake.turnEnded('uma', false)
  vi.advanceTimersByTime(2_000) // the release (kick after settleMs)
  vi.advanceTimersByTime(2_000) // its receipt
  // StopFailure: no Stop hook, no new poll. Workspace sees the idle prompt (claudeLooksIdle) after the silence.
  wake.idleObserved('uma')
})
afterEach(() => { inbox.dispose(); vi.useRealTimers() })

describe('452: one click delivers the whole queue where no wake hook listens', () => {
  it('a lane brief to a pane whose last turn was a StopFailure is delivered by the click, with everything else waiting', async () => {
    expect(wake.listening('uma')).toBe(false)
    for (let n = 1; n <= 16; n++) inbox.submit('uma', `Lane mkt/feature-video-kits is yours (pull ${n})`, { source: 'Workspace lane bus (harness)', replaceKey: 'lane:mkt/feature-video-kits:next' })
    const pm = inbox.submit('uma', 'studio reel r4 notes', { sender: { who: 'Hormesis Workspace PM', standing: "this pane's lead in Workspace" } })
    const cos = inbox.submit('uma', 'close mkt/c1-studio-reel-writing', { sender: { who: 'Chief of Staff' } })
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(port.typed).toEqual([]) // nothing on its own: no hook listens
    expect(inbox.snapshot().uma).toMatchObject({ count: 3, noHook: true, reason: HOOK_REASON.nohook })

    const click = await inbox.deliverNowChecked('uma')
    expect(click).toEqual({ outcome: 'delivered', count: 3, typedNoHook: { rest: 0 } })
    expect(port.typed).toHaveLength(1)
    const { text, guard } = port.typed[0]
    expect(guard).toMatchObject({ humanRequested: true, submit: true, sender: { what: '3 waiting messages' } })
    expect(text).toMatch(/^3 messages were waiting for you\./)
    expect(text).toContain('[1/3] From Workspace lane bus (harness) · waiting 30 min:\nLane mkt/feature-video-kits is yours (pull 16)')
    expect(text).toContain('[2/3] From Hormesis Workspace PM · waiting 30 min:\nstudio reel r4 notes')
    expect(text).toContain('[3/3] From Chief of Staff · waiting 30 min:\nclose mkt/c1-studio-reel-writing')
    await expect(pm.delivery).resolves.toMatchObject({ submitted: true })
    await expect(cos.delivery).resolves.toMatchObject({ submitted: true })
    expect(inbox.waiting('uma')).toEqual([])
  })

  it('a hook-only message and a slash command are never typed with them: they keep waiting, and the click says so', async () => {
    inbox.submit('uma', 'one')
    inbox.submit('uma', '[approval] lead stage', { hookOnly: true })
    inbox.submit('uma', 'two')
    const click = await inbox.deliverNowChecked('uma')
    expect(click).toEqual({ outcome: 'delivered', count: 3, typedNoHook: { rest: 1 } })
    expect(port.typed).toHaveLength(1)
    expect(port.typed[0].text).toContain('[2/2] From')
    expect(port.typed[0].text).not.toContain('[approval]')
    expect(inbox.waiting('uma').map((i) => i.text)).toEqual(['[approval] lead stage'])
  })

  it('the human starts typing first: nothing is delivered and nothing moves', async () => {
    inbox.submit('uma', 'one')
    inbox.submit('uma', 'two')
    inbox.submit('uma', 'three')
    port.results.push({ typed: false, submitted: false, heldForHuman: true })
    const click = await inbox.deliverNowChecked('uma')
    expect(click.outcome).toBe('held')
    expect(port.typed).toEqual([])
    expect(inbox.waiting('uma').map((i) => i.text)).toEqual(['one', 'two', 'three'])
  })

  it('one message alone is typed as itself (its own sender line), as before', async () => {
    inbox.submit('uma', 'just one', { sender: { who: 'Chief of Staff' } })
    await inbox.deliverNowChecked('uma')
    expect(port.typed).toEqual([{ text: 'just one', guard: expect.objectContaining({ sender: { who: 'Chief of Staff' } }) }])
  })
})

describe('561a: cancellation while a click batch waits for readiness', () => {
  it.each(['head', 'extra', 'deadline', 'all', 'human'])(
    '%s: withdraws stale members and preserves valid messages', async (scenario) => {
      let wanted = true
      const deadline = Date.now() + 100
      let release!: () => void
      const ready = new Promise<void>(r => { release = r })
      const attempts: DeliveryGuard[] = []
      port.deliver = async (_id, text, guard) => {
        attempts.push(guard)
        await ready
        if (guard.stillWanted?.() === false) return { typed: false, submitted: false, method: 'raw', withdrawn: true }
        if (scenario === 'human') return { typed: false, submitted: false, method: 'raw', heldForHuman: true }
        port.typed.push({ text, guard })
        return { typed: true, submitted: true, method: 'raw' }
      }
      const stale = () => scenario === 'deadline' ? Date.now() < deadline : wanted
      const firstStale = scenario !== 'extra'
      const first = inbox.submit('uma', firstStale ? 'stale first' : 'valid first', { stillWanted: firstStale ? stale : () => true })
      const secondStale = scenario === 'extra' || scenario === 'all'
      const second = inbox.submit('uma', secondStale ? 'stale second' : 'valid second', { stillWanted: secondStale ? stale : () => true })
      await vi.advanceTimersByTimeAsync(0)
      const click = inbox.deliverNowChecked('uma')
      await vi.advanceTimersByTimeAsync(0)
      wanted = false
      await vi.advanceTimersByTimeAsync(101)
      release()
      await click
      expect(port.typed.every(x => !x.text.includes('stale'))).toBe(true)
      await expect((firstStale ? first : second).delivery).resolves.toMatchObject({ withdrawn: true, typed: false })
      if (scenario === 'all') {
        await expect(second.delivery).resolves.toMatchObject({ withdrawn: true })
        expect(port.typed).toHaveLength(0)
      } else if (scenario === 'human') {
        expect(inbox.waiting('uma').map(x => x.text)).toEqual(['valid second'])
        expect(port.typed).toHaveLength(0)
      } else {
        expect(port.typed).toHaveLength(1)
        expect(port.typed[0].text).toBe(firstStale ? 'valid second' : 'valid first')
        await expect((firstStale ? second : first).delivery).resolves.toMatchObject({ submitted: true })
        expect(inbox.waiting('uma')).toEqual([])
      }
      expect(new Set(attempts.map(x => x.requestedAt)).size).toBe(1)
    },
  )
})

describe('452: combineWaiting', () => {
  const at = Date.UTC(2026, 9, 21, 10, 0, 0)
  const item = (text: string, minAgo: number, source = 'lanes') => ({ text, createdAt: at - minAgo * 60_000, source })

  it('labels each message with its sender and age, oldest first, whole', () => {
    const c = combineWaiting([item('a\nsecond line', 905), item('b', 65), item('c', 1)], at)
    expect(c).toMatchObject({ count: 3, left: 0 })
    expect(c.text).toContain('[1/3] From lanes · waiting 15 h 5 min:\na\nsecond line\n\n[2/3] From lanes · waiting 1 h 5 min:\nb\n\n[3/3] From lanes · waiting 1 min:\nc')
  })

  it('past the cap: whole messages only, never cut, and the rest is named', () => {
    const big = 'x'.repeat(400)
    const c = combineWaiting([item(big, 3), item(big, 2), item(big, 1)], at, 1_000)
    expect(c).toMatchObject({ count: 1, left: 2 })
    expect(c.text).toContain(big)
    expect(c.text).toMatch(/2 more messages are still waiting: the human can click Deliver now again/)
    // The first always goes, even alone over the cap.
    expect(combineWaiting([item('y'.repeat(2_000), 1), item('z', 1)], at, 1_000)).toMatchObject({ count: 1, left: 1 })
  })

  it('over the cap in the inbox: what does not fit stays waiting, in order, right behind', async () => {
    const big = 'q'.repeat(30_000)
    inbox.submit('uma', big)
    inbox.submit('uma', 'small')
    inbox.submit('uma', big)
    inbox.submit('uma', 'last')
    const click = await inbox.deliverNowChecked('uma')
    expect(click).toEqual({ outcome: 'delivered', count: 4, typedNoHook: { rest: 2 } })
    expect(inbox.waiting('uma').map((i) => i.text.slice(0, 4))).toEqual(['qqqq', 'last'])
    expect(INBOX.maxPerPane).toBe(20)
  })
})

// 452 r2 (review FAIL r1): while a combined batch is typed, its other messages are out of the queue. A newer brief of the
// same lane arriving then is appended (nothing to replace). If the typing does not go through (the human typed first, or
// it threw), the batch comes back: the older brief must not come back BESIDE its replacement.
describe('452 r2: a replacement that arrives while the batch is typed', () => {
  const KEY = 'lane:v411/gate-run:next'
  const brief = (n: number) => `Lane v411/gate-run is yours (pull ${n})`

  async function typingWithOldBrief(): Promise<{ old: ReturnType<DraftInbox['submit']>; head: ReturnType<DraftInbox['submit']>; click: Promise<unknown>; open: () => void }> {
    const head = inbox.submit('uma', 'real message')
    const old = inbox.submit('uma', brief(1), { replaceKey: KEY })
    let open!: () => void
    port.gate = new Promise((r) => { open = r })
    const click = inbox.deliverNowChecked('uma')
    await vi.advanceTimersByTimeAsync(0) // the click is now awaiting the typing
    expect(inbox.waiting('uma').map((i) => i.text)).toEqual(['real message']) // the brief rides with the head
    return { old, head, click, open }
  }

  it('the human typed first: the newest brief stays at the old one\'s place, the old one settles withdrawn', async () => {
    const { old, click, open } = await typingWithOldBrief()
    port.results.push({ typed: false, submitted: false, heldForHuman: true })
    const fresh = inbox.submit('uma', brief(2), { replaceKey: KEY })
    open()
    expect(await click).toMatchObject({ outcome: 'held' })
    await expect(old.delivery).resolves.toMatchObject({ withdrawn: true })
    expect(inbox.waiting('uma').map((i) => i.text)).toEqual(['real message', brief(2)])
    void fresh.delivery.catch(() => {})
  })

  it('the typing threw: the head fails as before, and only the newest brief is left', async () => {
    const { old, head, click, open } = await typingWithOldBrief()
    void head.delivery.catch(() => {})
    port.fail = new Error('the agent was not ready')
    const fresh = inbox.submit('uma', brief(2), { replaceKey: KEY })
    open()
    expect(await click).toMatchObject({ outcome: 'failed' })
    await expect(head.delivery).rejects.toThrow('the agent was not ready')
    await expect(old.delivery).resolves.toMatchObject({ withdrawn: true })
    expect(inbox.waiting('uma').map((i) => i.text)).toEqual([brief(2)])
    void fresh.delivery.catch(() => {})
  })
})
