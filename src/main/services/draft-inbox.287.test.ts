import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DraftInbox, INBOX, type DeliveryGuard, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'

// 287: "even if I click Deliver now it doesn't work". A click on a held pane re-parked the message on the same hold
// and returned a count the chip ignored — silent. Now every click is answered (delivered, inserted, held and why,
// failed and why), the screen is re-read (awaited) before deciding, and a prompt hold re-reads every promptRecheckMs.
//
// The fake port separates what the pane's screen SHOWS (`screen`) from what the mirror has PARSED so far (`parsed`,
// what quickHold reads): `freshen` — the awaited read — brings the parse up to the screen.

const PROMPT_HOLD: QuickHold = {
  hold: true, paused: true, dialog: 'answer a prompt',
  reason: 'Claude is showing a prompt in this pane (a permission, a question or a plan to approve), and typing would answer it; it is delivered once someone answers it there',
  prompt: { rule: 'select', line: '❯ 1. Yes' },
}

class FakePort implements InboxPort {
  screen: QuickHold = { hold: false }
  parsed: QuickHold = { hold: false }
  alive = true
  freshened = 0
  typed: Array<{ text: string; guard: DeliveryGuard }> = []
  results: Array<Partial<InboxDeliveryResult> | Error> = []
  exists = () => this.alive
  quickHold = () => this.parsed
  freshen = async () => { this.freshened++; this.parsed = this.screen }
  deliver = async (_id: string, text: string, guard: DeliveryGuard): Promise<InboxDeliveryResult> => {
    const next = this.results.shift()
    if (next instanceof Error) throw next
    const r: InboxDeliveryResult = { typed: true, submitted: guard.submit !== false, method: 'bracketed-paste', ...(guard.submit === false ? { leftInComposer: true } : {}), ...next }
    if (!r.heldForHuman) this.typed.push({ text, guard })
    return r
  }
  set(h: QuickHold) { this.screen = h; this.parsed = h }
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

function parkBehind(hold: QuickHold, text = 'relay') {
  port.set(hold)
  const h = inbox.submit('p', text)
  h.delivery.catch(() => {})
  return h
}

describe('287 · the prompt hold names its rule and row', () => {
  it('the inbox item and the snapshot carry { rule, line } while the prompt holds', async () => {
    const h = parkBehind(PROMPT_HOLD)
    expect(await h.decided).toMatchObject({ parked: true })
    expect(inbox.waiting('p')[0]).toMatchObject({ dialog: 'answer a prompt', prompt: { rule: 'select', line: '❯ 1. Yes', seenAt: expect.any(Number) } })
    expect(inbox.snapshot().p).toMatchObject({ dialog: 'answer a prompt', prompt: { rule: 'select', line: '❯ 1. Yes' } })
  })

  it('r2 F3: once another hold takes over, the recorded prompt row is not shown (only the prompt hold shows a row)', async () => {
    parkBehind(PROMPT_HOLD)
    port.set({ hold: true, reason: 'someone is writing in this pane', draft: true })
    const item = inbox.waiting('p')[0]
    expect(item).toMatchObject({ draft: true })
    expect(item.prompt).toBeUndefined()
    expect(item.dialog).toBeUndefined()
    expect(inbox.snapshot().p.prompt).toBeUndefined()
  })

  it('r2 F3: under one of Claude\'s own screens (trust…), the old prompt row is never shown', async () => {
    parkBehind(PROMPT_HOLD)
    port.set({ hold: true, paused: true, dialog: 'trust this folder', reason: 'Claude is showing its "trust this folder" screen in this pane' })
    expect(inbox.waiting('p')[0].prompt).toBeUndefined()
    expect(inbox.snapshot().p).toMatchObject({ dialog: 'trust this folder' })
    expect(inbox.snapshot().p.prompt).toBeUndefined()
  })

  it('r2 F3: the "answer a prompt" hold without a live row (e.g. a hook) falls back to the row recorded at parking', async () => {
    parkBehind(PROMPT_HOLD)
    const { prompt: _drop, ...noRow } = PROMPT_HOLD as Extract<QuickHold, { hold: true }>
    port.set(noRow)
    expect(inbox.waiting('p')[0]).toMatchObject({ dialog: 'answer a prompt', prompt: { rule: 'select', line: '❯ 1. Yes' } })
    expect(inbox.snapshot().p).toMatchObject({ prompt: { rule: 'select', line: '❯ 1. Yes' } })
  })
})

describe('287 · Deliver now is never silent', () => {
  it('a real prompt still up: held, with the reason and the row — nothing typed', async () => {
    parkBehind(PROMPT_HOLD)
    const out = await inbox.deliverNowChecked('p')
    expect(out).toEqual({ outcome: 'held', reason: PROMPT_HOLD.hold && PROMPT_HOLD.reason, dialog: 'answer a prompt', prompt: expect.objectContaining({ rule: 'select', line: '❯ 1. Yes' }) })
    expect(port.typed).toEqual([])
    expect(port.freshened).toBe(1)
  })

  it('a false hold the fresh read clears: the click delivers at once', async () => {
    parkBehind(PROMPT_HOLD)
    port.screen = { hold: false } // the screen is clean; the parse-so-far still says prompt
    const out = await inbox.deliverNowChecked('p')
    expect(out).toEqual({ outcome: 'delivered', count: 1 })
    expect(port.typed.map((t) => t.text)).toEqual(['relay'])
    expect(port.typed[0].guard.humanRequested).toBe(true)
  })

  it('a draft: nothing typed beside it; the click answers with the two ways on (595, was: inserted without Enter)', async () => {
    parkBehind({ hold: true, reason: 'someone is writing in this pane', draft: true })
    const out = await inbox.deliverNowChecked('p')
    expect(out).toMatchObject({ outcome: 'held', draftChoice: true, reason: 'someone is writing in this pane' })
    expect(port.typed).toEqual([])
  })

  it('paused (capacity wall): the click delivers', async () => {
    parkBehind({ hold: true, reason: 'new turns are paused on this account', paused: true })
    expect(await inbox.deliverNowChecked('p')).toEqual({ outcome: 'delivered', count: 1 })
  })

  it('Keep parked: the click delivers', async () => {
    parkBehind({ hold: true, reason: 'someone has used this pane' })
    inbox.keepParked('p')
    expect(await inbox.deliverNowChecked('p')).toEqual({ outcome: 'delivered', count: 1 })
  })

  it('waiting behind earlier messages: the click delivers the head, and the rest follow in order', async () => {
    port.set({ hold: true, reason: 'someone has used this pane' })
    const a = inbox.submit('p', 'first')
    const b = inbox.submit('p', 'second')
    expect(inbox.waiting('p').map((i) => i.reason)).toEqual(['someone has used this pane', 'waiting behind earlier messages'])
    expect(await inbox.deliverNowChecked('p')).toEqual({ outcome: 'delivered', count: 2 })
    await expect(a.delivery).resolves.toMatchObject({ submitted: true })
    await expect(b.delivery).resolves.toMatchObject({ submitted: true })
    expect(port.typed.map((t) => t.text)).toEqual(['first', 'second'])
  })

  it('behind a prompt, the whole queue stays and the click says why', async () => {
    port.set(PROMPT_HOLD)
    inbox.submit('p', 'first').delivery.catch(() => {})
    inbox.submit('p', 'second').delivery.catch(() => {})
    expect(await inbox.deliverNowChecked('p')).toMatchObject({ outcome: 'held', dialog: 'answer a prompt' })
    expect(inbox.waiting('p')).toHaveLength(2)
  })

  it('a delivery that fails: the reason comes back to the click (not only a log line)', async () => {
    parkBehind({ hold: true, reason: 'someone has used this pane' })
    port.results = [new Error("Claude's composer was not ready for input (its composer is not on screen) — input not typed")]
    expect(await inbox.deliverNowChecked('p')).toEqual({ outcome: 'failed', reason: expect.stringMatching(/composer was not ready/) })
  })

  it('typed but the Enter withheld for a prompt: inserted, and it says the prompt came up', async () => {
    parkBehind({ hold: true, reason: 'someone has used this pane' })
    port.results = [{ submitted: false, enterWithheld: 'prompt' }]
    expect(await inbox.deliverNowChecked('p')).toMatchObject({ outcome: 'inserted', reason: expect.stringMatching(/prompt came up before the Enter/) })
  })

  it('the human typing during it: held, and it says so', async () => {
    parkBehind({ hold: true, reason: 'someone has used this pane' })
    port.results = [{ heldForHuman: true, typed: false, submitted: false }]
    expect(await inbox.deliverNowChecked('p')).toEqual({ outcome: 'held', reason: 'the human started typing before it could be delivered' })
  })

  it('the pane gone: failed, and it says so', async () => {
    parkBehind({ hold: true, reason: 'someone has used this pane' })
    port.alive = false
    expect(await inbox.deliverNowChecked('p')).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/pane closed/) })
  })

  it('a delivery already in flight: busy, and the click is kept for the rest', async () => {
    let release!: () => void
    port.deliver = vi.fn(() => new Promise<InboxDeliveryResult>((r) => { release = () => r({ typed: true, submitted: true, method: 'bracketed-paste' }) }))
    inbox.submit('p', 'first')
    inbox.submit('p', 'second')
    expect(await inbox.deliverNowChecked('p')).toMatchObject({ outcome: 'busy' })
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(port.deliver).toHaveBeenCalledTimes(2)
  })

  it('r2 F2: a withdrawn head does not answer the click: the message behind it does (held by the prompt, with its row)', async () => {
    port.set(PROMPT_HOLD)
    let wanted = true
    inbox.submit('p', 'restart continue', { stillWanted: () => wanted }).delivery.catch(() => {})
    inbox.submit('p', 'the real message').delivery.catch(() => {})
    wanted = false
    const out = await inbox.deliverNowChecked('p')
    expect(out).toMatchObject({ outcome: 'held', dialog: 'answer a prompt', prompt: { line: '❯ 1. Yes' } })
    expect(inbox.waiting('p').map((i) => i.text)).toEqual(['the real message'])
  })

  it('r2 F2: a withdrawn head, then a clear pane: the click delivers the message behind it', async () => {
    port.set({ hold: true, reason: 'someone has used this pane' })
    let wanted = true
    inbox.submit('p', 'restart continue', { stillWanted: () => wanted }).delivery.catch(() => {})
    const real = inbox.submit('p', 'the real message')
    wanted = false
    expect(await inbox.deliverNowChecked('p')).toEqual({ outcome: 'delivered', count: 2 })
    await expect(real.delivery).resolves.toMatchObject({ submitted: true })
    expect(port.typed.map((t) => t.text)).toEqual(['the real message'])
  })

  it('r2 F2: only withdrawn messages waiting: empty', async () => {
    port.set(PROMPT_HOLD)
    let wanted = true
    inbox.submit('p', 'restart continue', { stillWanted: () => wanted }).delivery.catch(() => {})
    wanted = false
    expect(await inbox.deliverNowChecked('p')).toEqual({ outcome: 'empty' })
  })

  it('nothing waiting: empty (the chip says so rather than nothing)', async () => {
    expect(await inbox.deliverNowChecked('p')).toEqual({ outcome: 'empty' })
  })
})

describe('287 · the prompt hold re-reads the screen every promptRecheckMs', () => {
  it('a prompt that is gone from the screen is delivered within promptRecheckMs, with no click', async () => {
    const h = parkBehind(PROMPT_HOLD)
    await vi.advanceTimersByTimeAsync(INBOX.promptRecheckMs + INBOX.sweepMs) // the first awaited read
    const reads = port.freshened
    expect(reads).toBeGreaterThanOrEqual(1)
    port.screen = { hold: false } // gone on screen; the parse-so-far (quickHold) still says prompt
    await vi.advanceTimersByTimeAsync(INBOX.promptRecheckMs + INBOX.sweepMs)
    await expect(h.delivery).resolves.toMatchObject({ submitted: true })
    expect(port.freshened).toBeGreaterThan(reads)
  })

  it('a real prompt keeps holding: re-read each period, nothing typed', async () => {
    parkBehind(PROMPT_HOLD)
    await vi.advanceTimersByTimeAsync(6 * INBOX.promptRecheckMs)
    expect(port.typed).toEqual([])
    expect(port.freshened).toBeGreaterThanOrEqual(5)
    expect(port.freshened).toBeLessThanOrEqual(7) // every promptRecheckMs, not every sweep
  })

  it('only prompt holds are re-read: a draft hold never calls freshen', async () => {
    parkBehind({ hold: true, reason: 'someone is writing in this pane', draft: true })
    await vi.advanceTimersByTimeAsync(4 * INBOX.promptRecheckMs)
    expect(port.freshened).toBe(0)
  })
})
