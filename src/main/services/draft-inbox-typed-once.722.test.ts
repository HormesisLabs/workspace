import { afterEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox } from './draft-inbox'

// 722 (founder.351 Codex start-screen check, 28 Nov): a queued message landed in Codex's rollout twice. The pump typed it
// ("typed, not submitted"), the turn ran and its Stop deleted the claim before the pump resumed, the pump threw on the
// missing claim BEFORE taking the message off the queue, and the next pump typed it again.
const inboxes: DraftInbox[] = []
afterEach(() => { for (const i of inboxes.splice(0)) i.dispose(); vi.useRealTimers() })

const UNSUBMITTED = { typed: true, submitted: false, method: 'raw' as const }
const SENT = { typed: true, submitted: true, method: 'raw' as const }
const flush = async (): Promise<void> => { for (let i = 0; i < 60; i++) await Promise.resolve() }
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void
  return { wait: new Promise<void>(r => { open = r }), open }
}

function rig(opts: { codex?: boolean; first?: object; now?: () => number } = {}) {
  const rows = new Map<string, any>()
  const notices: string[] = []
  let calls = 0
  const deliver = vi.fn(async (_s: string, _text: string): Promise<any> => (++calls === 1 ? opts.first ?? UNSUBMITTED : SENT))
  const serial: any = {
    enabled: () => opts.codex !== false,
    save: vi.fn(async (_id: string, item: any) => { rows.set(item.id, { ...item }) }),
    remove: vi.fn(async (id: string) => { rows.delete(id) }),
    notice: vi.fn(async (_id: string, item: any, reason: string) => { notices.push(`${item.text}: ${reason}`) }),
  }
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver, serial } as any, opts.now ?? (() => 100))
  inboxes.push(inbox)
  const complete = (): Promise<void> => inbox.completeSerialTurn('p', 150, 200)
  const typed = (): string[] => deliver.mock.calls.map(c => c[1])
  return { inbox, deliver, serial, rows, notices, complete, typed }
}

describe('722 · a message that was typed is never typed again (Codex pane)', () => {
  it('the turn completes while the typing call is still out: no throw, typed once, the next message follows', async () => {
    const r = rig({ first: SENT }) // the override below answers Q1; Q2 gets this
    const typing = gate()
    r.deliver.mockImplementationOnce((async (_s: string, _t: string, guard: any) => { guard.onTyped?.(); await typing.wait; return UNSUBMITTED }) as any)
    const first = r.inbox.submit('p', 'Q1')
    await flush()
    await r.complete()
    typing.open()
    await expect(first.delivery).resolves.toMatchObject({ typed: true })
    const second = r.inbox.submit('p', 'Q2'); await second.delivery
    expect(r.typed()).toEqual(['Q1', 'Q2'])
    expect(r.notices, 'a turn that ran is not "still in the composer"').toEqual([])
    expect([...r.rows.values()].map(i => i.text)).toEqual(['Q2'])
  })

  it('the turn completes while "typed, not submitted" is being saved: the saving pane types nothing again', async () => {
    const r = rig()
    const saving = gate()
    r.serial.save.mockImplementation(async (_id: string, item: any) => {
      if (item.unsubmitted) await saving.wait
      r.rows.set(item.id, { ...item })
    })
    const first = r.inbox.submit('p', 'Q1')
    await flush()
    await r.complete()
    await flush()
    expect(r.typed(), 'nothing is typed again while the pump is still saving').toEqual(['Q1'])
    saving.open()
    await first.delivery
    await flush()
    expect(r.typed()).toEqual(['Q1'])
    expect(r.rows.size, 'the late save leaves no row for a finished turn').toBe(0)
    expect(r.notices).toEqual([])
  })

  it('saving "typed, not submitted" fails: the sender hears it was typed, it is held with a notice, never retried', async () => {
    vi.useFakeTimers()
    const r = rig()
    r.serial.save.mockImplementation(async (_id: string, item: any) => {
      if (item.unsubmitted) throw new Error('disk full')
      r.rows.set(item.id, { ...item })
    })
    const first = r.inbox.submit('p', 'Q1')
    await expect(first.delivery).resolves.toMatchObject({ typed: true, submitted: false })
    const second = r.inbox.submit('p', 'Q2'); await second.decided
    await vi.advanceTimersByTimeAsync(30_000)
    expect(r.typed()).toEqual(['Q1'])
    expect(r.notices.join('\n')).toContain('disk full')
    await r.complete(); await second.delivery
    expect(r.typed()).toEqual(['Q1', 'Q2'])
  })

  it('removing an untyped brief fails: it settles untyped and nothing is thrown', async () => {
    const r = rig({ first: { typed: false, submitted: false, method: 'raw' } })
    r.serial.remove.mockImplementationOnce(async () => { throw new Error('locked') })
    await expect(r.inbox.submit('p', 'Q1').delivery).resolves.toMatchObject({ typed: false })
    await r.inbox.submit('p', 'Q2').delivery
    expect(r.typed()).toEqual(['Q1', 'Q2'])
  })

  it('two pumps during the human override of an unobserved turn type the next message once', async () => {
    let now = 100
    const r = rig({ first: SENT, now: () => now })
    await r.inbox.submit('p', 'Q1').delivery
    const second = r.inbox.submit('p', 'Q2'); await second.decided
    now = 100 + 16 * 60_000
    await r.inbox.deliverNowChecked('p') // the 15-minute notices
    const noticing = gate()
    r.serial.notice.mockImplementation(async () => { await noticing.wait })
    r.inbox.deliverNow('p'); await flush()
    r.inbox.deliverNow('p'); await flush()
    noticing.open(); await flush()
    expect(r.typed()).toEqual(['Q1', 'Q2'])
  })
})

describe('722 · a pane without the Codex journal (Claude)', () => {
  it('typed but not submitted leaves the queue', async () => {
    const r = rig({ codex: false })
    await r.inbox.submit('p', 'Q1').delivery
    await r.inbox.submit('p', 'Q2').delivery
    expect(r.typed()).toEqual(['Q1', 'Q2'])
  })

  for (const codex of [false, true]) {
    it(`typed AND reported held is not typed again (${codex ? 'Codex' : 'Claude'})`, async () => {
      const r = rig({ codex, first: { typed: true, submitted: false, method: 'raw', heldForHuman: true } })
      await expect(r.inbox.submit('p', 'Q1').delivery).resolves.toMatchObject({ typed: true })
      r.inbox.deliverNow('p'); await flush()
      expect(r.typed()).toEqual(['Q1'])
    })
  }
})

// Review round 1 (Codex): two messages known to be untyped must still be delivered.
describe('722 r2 · a message proved untyped is still delivered', () => {
  const restartDelivers = async (rows: Map<string, any>): Promise<string[]> => {
    const next = rig({ first: SENT })
    for (const row of rows.values()) next.inbox.restoreSerial('p', { ...row })
    await flush()
    return next.typed()
  }
  const refusal = (name: string, message: string) => Object.assign(new Error(message), { name, neverTyped: true })

  it('a transient readiness refusal keeps the brief in line; it is written exactly once, when the pane is ready', async () => {
    vi.useFakeTimers()
    const r = rig({ first: SENT, now: () => Date.now() })
    const written: string[] = []
    let ready = false
    r.deliver.mockImplementation(async (_s: string, text: string) => {
      if (!ready) throw refusal('AgentNotReadyError', 'Codex has not finished starting — input not delivered')
      written.push(text); return SENT
    })
    const first = r.inbox.submit('p', 'Q1')
    await vi.advanceTimersByTimeAsync(5_000)
    expect([...r.rows.values()].map(i => [i.text, i.dispatchedAt])).toEqual([['Q1', undefined]])
    expect(await restartDelivers(r.rows), 'a restart now still delivers it, once').toEqual(['Q1'])
    ready = true
    await vi.advanceTimersByTimeAsync(40_000)
    await expect(first.delivery).resolves.toMatchObject({ submitted: true })
    expect(written).toEqual(['Q1'])
  })

  it('a pane that never gets ready fails the brief to its sender after the bound, not never', async () => {
    vi.useFakeTimers()
    const r = rig({ now: () => Date.now() })
    r.deliver.mockImplementation(async () => { throw refusal('AgentNotReadyError', 'Codex is still on its start screen') })
    const outcome = r.inbox.submit('p', 'Q1').delivery.then(() => 'delivered', (e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    await expect(outcome).resolves.toContain('start screen')
    expect(r.rows.size).toBe(0)
  })

  it('an agent that is gone still fails the brief to its sender', async () => {
    const r = rig()
    r.deliver.mockImplementation(async () => { throw refusal('AgentExitedError', 'agent has exited — nothing was typed') })
    await expect(r.inbox.submit('p', 'Q1').delivery).rejects.toThrow(/exited/)
    expect(r.rows.size).toBe(0)
  })

  const held = { typed: false, submitted: false, method: 'raw' as const, heldForSlot: true }
  const failWaitingSaves = (r: ReturnType<typeof rig>, times: number): void => {
    let saves = 0, failed = 0
    r.serial.save.mockImplementation(async (_id: string, item: any) => {
      // the 1st save journals it, the 2nd marks it dispatched; later undispatched saves put it back to waiting
      if (++saves > 2 && !item.dispatchedAt && failed < times) { failed++; throw new Error('disk busy') }
      r.rows.set(item.id, { ...item })
    })
  }

  it('a slot hold whose waiting state fails to save once: a restart still delivers it', async () => {
    const r = rig({ first: held })
    failWaitingSaves(r, 1)
    void r.inbox.submit('p', 'Q1').delivery
    await flush()
    expect(await restartDelivers(r.rows)).toEqual(['Q1'])
  })

  it('…and when it keeps failing, the sender is told, and the next sweep that can save repairs the journal', async () => {
    vi.useFakeTimers()
    const r = rig({ first: held })
    r.deliver.mockImplementation(async () => held)
    failWaitingSaves(r, 3)
    void r.inbox.submit('p', 'Q1').delivery
    await vi.advanceTimersByTimeAsync(100)
    expect(r.notices.join('\n')).toContain('disk busy')
    r.inbox.dispose()
    const again = rig({ first: held })
    again.deliver.mockImplementation(async () => held)
    failWaitingSaves(again, 2)
    const blocked = vi.fn(() => ({ hold: false }))
    ;(again.inbox as any).port.quickHold = blocked
    void again.inbox.submit('p', 'Q1').delivery
    await vi.advanceTimersByTimeAsync(100)
    blocked.mockReturnValue({ hold: true, reason: 'held', paused: true } as never)
    await vi.advanceTimersByTimeAsync(30_000)
    expect([...again.rows.values()].map(i => [i.text, i.dispatchedAt])).toEqual([['Q1', undefined]])
    again.inbox.dispose()
    vi.useRealTimers()
    expect(await restartDelivers(again.rows)).toEqual(['Q1'])
  })
})

// Review round 2 (Codex): both waiting-state saves fail, then a restart before any sweep: Q1 was never delivered.
describe('722 r3 · a dispatch whose outcome was never recorded is not lost across a restart', () => {
  it('the reviewer probe: 0-byte slot hold, every later save rejected, restart, Deliver now: exactly one write', async () => {
    vi.useFakeTimers()
    const r = rig({ first: { typed: false, submitted: false, method: 'raw', heldForSlot: true } })
    let saves = 0
    r.serial.save.mockImplementation(async (_id: string, item: any) => {
      if (++saves > 2) throw new Error('disk gone')
      r.rows.set(item.id, { ...item })
    })
    void r.inbox.submit('p', 'Q1').delivery
    await vi.advanceTimersByTimeAsync(100)
    const surviving = [...r.rows.values()].map(i => ({ ...i }))
    r.inbox.dispose()

    const next = rig({ first: SENT })
    for (const row of surviving) next.inbox.restoreSerial('p', row)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(next.typed(), 'it may have been typed: never by itself').toEqual([])
    expect(next.inbox.waiting('p')[0]?.reason).toContain('Deliver now')
    // …and a second restart before the click still asks first.
    const third = rig({ first: SENT })
    for (const row of next.rows.values()) third.inbox.restoreSerial('p', { ...row })
    next.inbox.dispose()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(third.typed()).toEqual([])
    await third.inbox.deliverNowChecked('p')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(third.typed()).toEqual(['Q1'])
  })

  for (const result of [SENT, UNSUBMITTED]) {
    it(`a typed brief (${result.submitted ? 'submitted' : 'not submitted'}) is recorded as such: a restart never offers to type it`, async () => {
      const r = rig({ first: result })
      await r.inbox.submit('p', 'Q1').delivery
      const next = rig({ first: SENT })
      for (const row of r.rows.values()) next.inbox.restoreSerial('p', { ...row })
      await next.inbox.deliverNowChecked('p')
      await flush()
      expect(next.typed()).toEqual([])
      expect(next.inbox.waiting('p')).toEqual([])
    })
  }
})

// 722c (352 RC review): a different turn's completion consumed an in-flight claim that had typed nothing yet.
describe('722c · a completion consumes an in-flight claim only if it can be this delivery', () => {
  const inFlight = async (typedFirst: boolean) => {
    const r = rig()
    const typing = gate()
    r.deliver.mockImplementationOnce((async (_s: string, _t: string, guard: any) => {
      if (typedFirst) guard.onTyped?.()
      await typing.wait; return SENT
    }) as any)
    const q1 = r.inbox.submit('p', 'Q1')
    await flush()
    return { r, typing, q1 }
  }

  it('nothing typed yet: another turn ending leaves the claim and its journal row', async () => {
    const { r, typing, q1 } = await inFlight(false)
    await r.complete()
    expect([...r.rows.values()].map(i => i.text)).toEqual(['Q1'])
    typing.open(); await q1.delivery
    expect([...r.rows.values()].map(i => i.text), 'still the fence for Q1\'s own turn').toEqual(['Q1'])
  })

  it('control: typed, and its turn ends before the delivery returns: consumed, as before', async () => {
    const { r, typing, q1 } = await inFlight(true)
    await r.complete()
    expect(r.rows.size).toBe(0)
    typing.open(); await q1.delivery
    expect(r.rows.size).toBe(0)
  })
})

// 722b (Codex review r3): the agent's own inbox read handed the restored, possibly already typed brief back to it.
describe('722b · an own inbox read leaves a brief that waits for the human', () => {
  it('typed, every later save rejected, restart, own read: nothing is handed over, and it stays journalled for the click', async () => {
    vi.useFakeTimers()
    const r = rig({ first: SENT })
    let saves = 0
    r.serial.save.mockImplementation(async (_id: string, item: any) => {
      if (++saves > 2) throw new Error('storage unavailable')
      r.rows.set(item.id, { ...item })
    })
    r.serial.notice.mockImplementation(async () => { throw new Error('storage unavailable') })
    void r.inbox.submit('p', 'Q1').delivery
    await vi.advanceTimersByTimeAsync(0)
    const surviving = [...r.rows.values()].map(i => ({ ...i }))
    expect(r.typed()).toEqual(['Q1'])
    r.inbox.dispose()

    const next = rig({ first: SENT })
    for (const row of surviving) next.inbox.restoreSerial('p', row)
    await vi.advanceTimersByTimeAsync(30_000)
    const read = next.inbox.takeForRead('p', 'own-inbox')
    await next.inbox.settleRead('p', 'own-inbox', true)
    expect(read.map(item => item.text)).toEqual([])
    expect(next.inbox.waiting('p').map(item => item.text)).toEqual(['Q1'])
    expect([...next.rows.values()].map(i => [i.text, i.askFirst])).toEqual([['Q1', true]])
    await next.inbox.deliverNowChecked('p')
    expect(next.typed()).toEqual(['Q1'])
  })
})
