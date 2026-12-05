import { afterEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox, OWN_BRIEF_PENDING, UNSUBMITTED_HOLD, type OwnBriefOutcome } from './draft-inbox'

// 532 item 8 (founder, 29 Oct 13:20Z): Workspace typed a brief into a busy Codex pane (the agent (2), a0c388ab), the
// submit did not take, and every later message to that pane waited behind "previous brief is still in the composer;
// submit or clear it" for a founder click (3 messages, 82 min, measured 29 Oct). Workspace knows what it typed: it sends
// it itself when the turn ends, and the queue moves on. It parks only when the composer changed.
afterEach(() => { vi.useRealTimers() })

function rig(submitOwn: (claim: { text: string }) => Promise<OwnBriefOutcome>) {
  const saved = new Map<string, any>()
  const notices: string[] = []
  const sent: string[] = []
  const deliver = vi.fn(async (_s: string, text: string) => text === 'Q1'
    // A busy Codex: the brief is typed, its Enter is not taken (queued in the composer, as typeSubmit reports it).
    ? { typed: true, submitted: false, method: 'raw' as const, queuedForAgent: true }
    : { typed: true, submitted: true, method: 'raw' as const })
  const serial: any = {
    enabled: () => true,
    save: async (_id: string, item: any) => { saved.set(item.id, { ...item }) },
    remove: async (id: string) => { saved.delete(id) },
    notice: async (_id: string, item: any, reason: string) => { notices.push(`${item.text}: ${reason}`); saved.set(item.id, { ...item }) },
    submitOwn: vi.fn(async (_id: string, claim: any) => submitOwn(claim)),
    ownSent: async (_id: string, claim: any) => { sent.push(claim.text) },
  }
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver, serial } as any, () => Date.now())
  return { inbox, deliver, serial, saved, notices, sent }
}

describe('532 item 8 · Workspace sends the brief it typed itself, and the queue moves on', () => {
  it('a submit swallowed mid-turn: sent by Workspace when the turn ends; the next brief follows that turn', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000)
    let turn: 'running' | 'ended' = 'running'
    const r = rig(async () => turn === 'running' ? { kind: 'wait', why: 'the Codex turn is still running' } : { kind: 'submitted' })
    try {
      await r.inbox.submit('codex', 'Q1').delivery
      const q2 = r.inbox.submit('codex', 'Q2'); await q2.decided
      await vi.advanceTimersByTimeAsync(5_000)
      expect(r.deliver.mock.calls.map(c => c[1])).toEqual(['Q1'])
      expect(r.inbox.waiting('codex')[0]?.reason, 'nothing for the human to do').toBe(OWN_BRIEF_PENDING)
      expect(r.notices, 'no "submit or clear it" to its sender').toEqual([])
      turn = 'ended'
      await vi.advanceTimersByTimeAsync(2_000)
      expect(r.sent).toEqual(['Q1'])
      expect(r.deliver, 'Q2 still waits for Q1\'s own turn').toHaveBeenCalledTimes(1)
      await r.inbox.completeSerialTurn('codex', Date.now() - 500, Date.now())
      await q2.delivery
      expect(r.deliver.mock.calls.map(c => c[1])).toEqual(['Q1', 'Q2'])
    } finally { r.inbox.dispose() }
  })

  it('the human edited the composer: it parks for the human, its sender is told once, and Workspace never presses Enter', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000)
    const r = rig(async () => ({ kind: 'edited', why: 'someone typed, pasted or cleared in that composer after Workspace typed its brief' }))
    try {
      await r.inbox.submit('codex', 'Q1').delivery
      const q2 = r.inbox.submit('codex', 'Q2'); await q2.decided
      await vi.advanceTimersByTimeAsync(60_000)
      expect(r.deliver.mock.calls.map(c => c[1])).toEqual(['Q1'])
      expect(r.inbox.waiting('codex')[0]?.reason.startsWith(UNSUBMITTED_HOLD)).toBe(true)
      expect(r.inbox.waiting('codex')[0]?.reason).toContain('someone typed')
      expect(r.notices).toHaveLength(1)
      expect(r.notices[0]).toMatch(/^Q1: brief was typed but not submitted, and someone typed/)
      expect(r.serial.submitOwn, 'asked once; a stuck brief is never retried').toHaveBeenCalledTimes(1)
      expect([...r.saved.values()].find(i => i.text === 'Q1')?.ownStuck).toMatch(/someone typed/)
    } finally { r.inbox.dispose() }
  })

  it('an Enter Codex did not take parks too, and is never pressed again', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000)
    const r = rig(async () => ({ kind: 'failed', why: 'Codex showed no sign of taking it' }))
    try {
      await r.inbox.submit('codex', 'Q1').delivery
      await r.inbox.submit('codex', 'Q2').decided
      await vi.advanceTimersByTimeAsync(30_000)
      expect(r.serial.submitOwn).toHaveBeenCalledTimes(1)
      expect(r.inbox.waiting('codex')[0]?.reason.startsWith(UNSUBMITTED_HOLD)).toBe(true)
    } finally { r.inbox.dispose() }
  })

  it('a lone typed brief (nothing queued behind it) is sent too', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000)
    const r = rig(async () => ({ kind: 'submitted' }))
    try {
      await r.inbox.submit('codex', 'Q1').delivery
      await vi.advanceTimersByTimeAsync(2_000)
      expect(r.sent).toEqual(['Q1'])
    } finally { r.inbox.dispose() }
  })

  it('a composer the human cleared drops the brief with a notice to its sender, and the queue moves on', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000)
    let cleared = false
    const r = rig(async () => ({ kind: 'wait', why: 'the Codex turn is still running' }))
    r.serial.composerClearedAfter = () => cleared
    try {
      await r.inbox.submit('codex', 'Q1').delivery
      const q2 = r.inbox.submit('codex', 'Q2'); await q2.decided
      await vi.advanceTimersByTimeAsync(3_000)
      cleared = true
      await vi.advanceTimersByTimeAsync(2_000)
      await q2.delivery
      expect(r.notices).toEqual(['Q1: dropped: the Codex composer was cleared before the brief was sent; resend it if it is still needed'])
      expect(r.deliver.mock.calls.map(c => c[1])).toEqual(['Q1', 'Q2'])
    } finally { r.inbox.dispose() }
  })
})


describe('568 · Deliver now checks an already typed brief', () => {
  it('does not report empty when a lone Workspace brief still needs Enter', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000)
    const r = rig(async () => ({ kind: 'submitted' }))
    try {
      await r.inbox.submit('codex', 'Q1').delivery
      expect(r.inbox.snapshot().codex).toMatchObject({ count: 1 })
      expect(await r.inbox.deliverNowChecked('codex')).toMatchObject({ outcome: 'delivered', count: 1 })
      expect(r.inbox.snapshot().codex).toBeUndefined()
      expect(r.sent).toEqual(['Q1'])
      expect(r.deliver).toHaveBeenCalledTimes(1)
    } finally { r.inbox.dispose() }
  })
  it('reports the hold when the input changed, without sending or retyping', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000)
    const r = rig(async () => ({ kind: 'edited', why: 'someone edited the input' }))
    try {
      await r.inbox.submit('codex', 'Q1').delivery
      expect(await r.inbox.deliverNowChecked('codex')).toMatchObject({ outcome: 'held', reason: expect.stringContaining('someone edited') })
      expect(r.sent).toEqual([])
      expect(r.deliver).toHaveBeenCalledTimes(1)
    } finally { r.inbox.dispose() }
  })
})
