import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'events'
import { HookReceipts, HOOK_RECEIPT } from './hook-receipt'
import { isModelFacingReceipt } from './transcript-tail-token'
import { reportHookReply } from './hook-inbox-routes'
import { DraftInbox, HOOK_REASON, INBOX, type InboxPort } from './draft-inbox'

/**
 * 327 (325 messaging P1 1): the units behind "a hook handover is delivered only when it lands". The end-to-end path
 * through the real pty-manager is pty-manager-hook-receipt.327.test.ts.
 */

describe('the receipt: the hook context as the model got it', () => {
  const TOKEN = '2f81431df796cf5fc5a7af5f'
  const ctx = `[Hormesis Workspace] A message…\nBEGIN HW-MESSAGES-${TOKEN}\n{"from":"x","body":"y"}\nEND HW-MESSAGES-${TOKEN}`
  it('a hook_additional_context attachment holding the token is one (the shape Claude 2.1.285–2.1.287 records, content as an array)', () => {
    expect(isModelFacingReceipt({ type: 'attachment', attachment: { type: 'hook_additional_context', content: [ctx], hookName: 'PostToolUse:Bash', hookEvent: 'PostToolUse' } }, TOKEN)).toBe(true)
    expect(isModelFacingReceipt({ type: 'attachment', attachment: { type: 'hook_additional_context', content: ctx, hookEvent: 'Stop' } }, TOKEN)).toBe(true)
  })
  it('another delivery\'s context, and Claude\'s own hook bookkeeping, are not', () => {
    expect(isModelFacingReceipt({ type: 'attachment', attachment: { type: 'hook_additional_context', content: ['BEGIN HW-MESSAGES-other'] } }, TOKEN)).toBe(false)
    expect(isModelFacingReceipt({ type: 'attachment', attachment: { type: 'hook_success', content: ctx } }, TOKEN)).toBe(false)
    expect(isModelFacingReceipt({ type: 'attachment', attachment: { type: 'hook_system_message', content: ctx } }, TOKEN)).toBe(false)
  })
})

describe('the route reports whether the reply reached the hook', () => {
  const res = () => Object.assign(new EventEmitter(), { writableFinished: false })
  it('finished → written; closed first (the hook was killed) → not; reported once', () => {
    const sent = vi.fn()
    const ok = res()
    reportHookReply(ok, 'h1', sent)
    ok.writableFinished = true
    ok.emit('finish'); ok.emit('close')
    const lost = res()
    reportHookReply(lost, 'h2', sent)
    lost.emit('close')
    expect(sent.mock.calls).toEqual([['h1', true], ['h2', false]])
  })
})

describe('HookReceipts', () => {
  function rig(seen: () => boolean) {
    vi.useFakeTimers()
    const settle = vi.fn()
    const r = new HookReceipts({ setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>), mark: () => 10, receipt: seen, settle })
    return { r, settle }
  }
  it('the receipt settles it delivered, even before the reply is reported', async () => {
    let landed = false
    const { r, settle } = rig(() => landed)
    r.begin('p', 'h', 'tok', '/t.jsonl')
    await vi.advanceTimersByTimeAsync(HOOK_RECEIPT.receiptCheckMs)
    expect(settle).not.toHaveBeenCalled()
    landed = true
    await vi.advanceTimersByTimeAsync(HOOK_RECEIPT.receiptCheckMs)
    r.sent('h', true)
    expect(settle.mock.calls).toEqual([['p', 'h', true]])
    vi.useRealTimers()
  })
  it('a reply written to the hook is not a receipt when there is a transcript to read; the deadline is', async () => {
    const { r, settle } = rig(() => false)
    r.begin('p', 'h', 'tok', '/t.jsonl')
    r.sent('h', true)
    expect(settle).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(HOOK_RECEIPT.receiptMs)
    expect(settle.mock.calls).toEqual([['p', 'h', false]])
    vi.useRealTimers()
  })
  it('a dropped pane forgets its handovers (the inbox drops the messages)', async () => {
    const { r, settle } = rig(() => true)
    r.begin('p', 'h', 'tok', '/t.jsonl')
    r.drop('p')
    await vi.advanceTimersByTimeAsync(HOOK_RECEIPT.receiptMs)
    expect(settle).not.toHaveBeenCalled()
    vi.useRealTimers()
  })
})

describe('DraftInbox: a hook handover is provisional', () => {
  const port = (): InboxPort => ({
    exists: () => true,
    quickHold: () => ({ hold: false }),
    deliver: async () => ({ typed: true, submitted: true, method: 'bracketed-paste' }),
    hookRoute: () => 'boundary',
  })
  it('taken is not delivered; settled delivered resolves it; not delivered puts it back first, parked for the hook', async () => {
    const inbox = new DraftInbox(port())
    const a = inbox.submit('p', 'A', { source: 's' })
    let settled = false
    void a.delivery.then(() => { settled = true })
    await a.decided
    expect(inbox.takeForHook('p', 'PostToolUse', 'h1').map((i) => i.text)).toEqual(['A'])
    expect(inbox.pending('p')).toBe(1)
    const b = inbox.submit('p', 'B')
    await b.decided
    inbox.settleHook('p', 'h1', false)
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(inbox.waiting('p').map((i) => [i.text, i.viaHook, i.reason])).toEqual([['A', true, HOOK_REASON.missedHook], ['B', true, HOOK_REASON.boundary]])
    expect(inbox.takeForHook('p', 'Stop', 'h2').map((i) => i.text)).toEqual(['A', 'B'])
    inbox.settleHook('p', 'h2', true)
    await expect(a.delivery).resolves.toEqual({ typed: false, submitted: false, method: 'hook' })
    await expect(b.delivery).resolves.toMatchObject({ method: 'hook' })
    expect(inbox.pending('p')).toBe(0)
    inbox.dispose()
  })
  it(`fails after ${INBOX.hookMaxMisses} lost handovers, telling the sender; a dropped pane rejects what is handed over`, async () => {
    const inbox = new DraftInbox(port())
    const onUndeliverable = vi.fn(async () => {})
    const a = inbox.submit('p', 'A', { onUndeliverable })
    for (let i = 0; i < INBOX.hookMaxMisses; i++) { inbox.takeForHook('p', 'PostToolUse', `h${i}`); inbox.settleHook('p', `h${i}`, false) }
    await expect(a.delivery).rejects.toThrow(/3 times, but its transcript never showed it — not delivered/)
    expect(onUndeliverable).toHaveBeenCalledTimes(1)
    const b = inbox.submit('p', 'B')
    inbox.takeForHook('p', 'PostToolUse', 'hx')
    await inbox.dropPane('p', 'pane closed')
    await expect(b.delivery).rejects.toThrow(/pane closed — not delivered/)
    inbox.settleHook('p', 'hx', true) // too late: nothing to settle
    inbox.dispose()
  })
})
