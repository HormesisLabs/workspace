/** 524 guard: no delivery promise outlives its pane. Every state a waiting message can be in (parked behind the human,
 *  kept, a capacity-wall pause, a setup screen, handed to a hook or a wake with no verdict yet, held across a
 *  replacement) settles when the pane is torn down (`dropPane`: kill, exit, a failed replacement) or the app quits
 *  (`failAll`). A new state that a teardown misses fails here. Real DraftInbox over a fake port. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox, INBOX, type DeliveryGuard, type InboxDeliveryResult, type InboxPort, type QuickHold, type SubmitHandle } from './draft-inbox'

class Port implements InboxPort {
  hold: QuickHold = { hold: false }
  alive = new Set(['p', 'q'])
  exists = (id: string) => this.alive.has(id)
  quickHold = () => this.hold
  route: 'boundary' | null = 'boundary'
  hookRoute = () => this.route
  deliver = async (_id: string, _text: string, _guard: DeliveryGuard): Promise<InboxDeliveryResult> => ({ typed: true, submitted: true, method: 'bracketed-paste' })
}

let port: Port
let inbox: DraftInbox
beforeEach(() => { vi.useFakeTimers(); port = new Port(); inbox = new DraftInbox(port) })
afterEach(() => { inbox.dispose(); vi.useRealTimers() })

const settled = async (h: SubmitHandle) => {
  const seen = h.delivery.then(() => 'resolved', () => 'rejected')
  await vi.advanceTimersByTimeAsync(0)
  return Promise.race([seen, Promise.resolve('PENDING')])
}

/** Put one message into each waiting state at pane `p`; return them by state. */
async function everyState(): Promise<Record<string, SubmitHandle>> {
  const out: Record<string, SubmitHandle> = {}
  port.hold = { hold: true, reason: "the composer holds the human's unsent draft", draft: true }
  out.parked = inbox.submit('p', 'parked behind the human')
  await out.parked.decided
  out.hooked = inbox.submit('p', 'handed to a hook')
  await out.hooked.decided
  expect(inbox.takeForHook('p', 'PostToolUse', 'h1').length).toBe(2) // both handed over, no verdict yet
  out.kept = inbox.submit('p', 'kept parked')
  await out.kept.decided
  inbox.keepParked('p')
  port.hold = { hold: true, paused: true, reason: 'capacity wall on Default Claude: new turns are paused until the reset' }
  out.paused = inbox.submit('p', 'behind a pause')
  await out.paused.decided
  port.hold = { hold: true, reason: 'Claude is asking whether to trust this folder', dialog: 'trust this folder' }
  out.dialog = inbox.submit('p', 'behind a setup screen')
  await out.dialog.decided
  return out
}

describe('524 guard · every waiting delivery settles when its pane is torn down', () => {
  it('dropPane (kill, exit) settles parked, hook-handed, kept, paused and dialog-held messages; nothing is left', async () => {
    const all = await everyState()
    await inbox.dropPane('p', "the pane's terminal closed or was replaced before delivery; resend it if still needed")
    for (const [state, h] of Object.entries(all)) expect([state, await settled(h)]).toEqual([state, 'rejected'])
    expect(inbox.snapshot()).toEqual({})
    expect(inbox.waiting('p')).toEqual([])
  })

  it('a wake handover with no verdict settles on dropPane', async () => {
    port.hold = { hold: true, reason: 'idle agent', draft: true }
    const h = inbox.submit('p', 'for an idle agent')
    await h.decided
    expect(inbox.takeForWake('p').length).toBe(1)
    await inbox.dropPane('p', 'closed')
    expect(await settled(h)).toBe('rejected')
  })

  it('a replacement that is torn down settles what it held: a closed recovery, and a successor that never started', async () => {
    port.hold = { hold: true, reason: 'typing' }
    const a = inbox.submit('p', 'across a recovery')
    await a.decided
    const restore = inbox.holdForReplacement('p')!
    await inbox.dropPane('p', 'old PTY killed by the replacement') // the lock keeps it: the replacement decides
    expect(await settled(a)).toBe('PENDING')
    restore(null) // the recovery closed the pane
    expect(await settled(a)).toBe('rejected')

    const b = inbox.submit('q', 'to a successor that never starts')
    await b.decided
    const restoreQ = inbox.holdForReplacement('q')!
    restoreQ('q-next') // no such PTY: held for a retry of the recovery
    expect(await settled(b)).toBe('PENDING')
    await inbox.dropPane('q-next', 'closed')
    expect(await settled(b)).toBe('rejected')
    expect(inbox.snapshot()).toEqual({})
  })

  it('failAll (quit) settles every pane, including messages held across a replacement', async () => {
    const all = await everyState()
    port.hold = { hold: true, reason: 'typing' }
    const held = inbox.submit('q', 'held across a recovery')
    await held.decided
    inbox.holdForReplacement('q')
    await inbox.failAll('Workspace is quitting', 50)
    for (const [state, h] of Object.entries({ ...all, held })) expect([state, await settled(h)]).toEqual([state, 'rejected'])
  })
})

describe('524 R2 · a saved message at quit settles, and its bytes stay for the restart', () => {
  it('Kip G. X4: failAll settles the old delivery `retained` and leaves the journal entry for the restarted inbox', async () => {
    const saved = new Map<string, unknown>()
    ;(port as InboxPort).serial = { enabled: () => true, save: async (_s, item) => { saved.set(item.id, item) }, remove: async (id) => { saved.delete(id) } }
    port.hold = { hold: true, paused: true, reason: 'capacity wall' }
    const a = inbox.submit('p', 'durable', { interactionId: 'durable' })
    await a.decided
    await inbox.failAll('quit', 50)
    expect(await settled(a)).toBe('resolved')
    await expect(a.delivery).resolves.toEqual({ typed: false, submitted: false, method: 'raw', retained: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(saved.size).toBe(1) // still journaled after the settle ran: the restart delivers it
  })
})

describe('524 · withdraw takes a waiting message back', () => {
  it('a parked message resolves withdrawn (by its sender), leaves the queue, and the next one is delivered', async () => {
    port.route = null // a pane that is typed into (no hooks)
    port.hold = { hold: true, reason: 'typing' }
    const a = inbox.submit('p', 'stale brief', { interactionId: 'int-a' })
    const b = inbox.submit('p', 'next', { interactionId: 'int-b' })
    await a.decided
    expect(inbox.withdraw('p', { interactionId: 'int-a' }, 'sender')).toMatchObject({ ok: true, interactionId: 'int-a' })
    const r = await a.delivery
    expect(r).toEqual({ typed: false, submitted: false, method: 'raw', withdrawn: true })
    expect(r.withdrawnBy).toBe('sender')
    expect(inbox.waiting('p').map((i) => i.text)).toEqual(['next'])
    port.hold = { hold: false }
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
    await expect(b.delivery).resolves.toMatchObject({ typed: true, submitted: true })
    expect(inbox.withdraw('p', { interactionId: 'int-a' }, 'sender')).toMatchObject({ ok: false, code: 'not-found' })
  })

  it('refused once the message is with the agent: handed to a hook with no verdict yet', async () => {
    port.hold = { hold: true, reason: 'typing' }
    const a = inbox.submit('p', 'm', { interactionId: 'int-h' })
    await a.decided
    inbox.takeForHook('p', 'PostToolUse', 'h1')
    expect(inbox.withdraw('p', { interactionId: 'int-h' }, 'sender')).toMatchObject({ ok: false, code: 'handed' })
    expect(await settled(a)).toBe('PENDING') // the hook's verdict settles it
  })

  it('a message held across a replacement can be withdrawn too', async () => {
    port.hold = { hold: true, reason: 'typing' }
    const a = inbox.submit('p', 'm', { interactionId: 'int-r' })
    await a.decided
    inbox.holdForReplacement('p')
    expect(inbox.withdraw('p', { interactionId: 'int-r' }, 'human')).toMatchObject({ ok: true })
    expect((await a.delivery).withdrawnBy).toBe('human')
  })
})

it('630: archive history keeps full bytes and refuses an active hook handover', async () => {
  port.hold = { hold: true, reason: 'working', draft: true }
  const text = 'full message '.repeat(100)
  const queued = inbox.submit('p', text, { interactionId: 'receipt' })
  await queued.decided
  expect(inbox.archiveHistory('p')).toMatchObject([{ text, interactionId: 'receipt' }])
  inbox.takeForHook('p', 'Stop', 'hook')
  expect(inbox.archiveHistory('p')).toBeNull()
  await inbox.dropPane('p', 'closed')
  expect(await settled(queued)).toBe('rejected')
})
