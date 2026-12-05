import { afterEach, expect, it, vi } from 'vitest'
import { HookReceipts, HOOK_RECEIPT } from './hook-receipt'

// Verifier 334b: a receipt that lands after the last 1 s poll but before the 30 s deadline.
// release269 read the transcript once more at the deadline (delivered); a miss re-hands the messages (duplicate).
afterEach(() => vi.useRealTimers())

function rig(receipt: () => boolean | Promise<boolean>) {
  vi.useFakeTimers()
  const settle = vi.fn()
  const r = new HookReceipts({
    mark: () => 0,
    receipt: receipt as never,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: t => clearTimeout(t as ReturnType<typeof setTimeout>),
    settle,
  })
  return { r, settle }
}

it('a receipt written 0.5 s before the deadline (after the last poll) is still a receipt', async () => {
  let written = false
  const { r, settle } = rig(() => written)
  r.begin('p', 'h', 'token', '/rig/t.jsonl')
  await vi.advanceTimersByTimeAsync(HOOK_RECEIPT.receiptMs - 500)
  expect(settle).not.toHaveBeenCalled()
  written = true
  await vi.advanceTimersByTimeAsync(500)
  await vi.advanceTimersByTimeAsync(0)
  expect(settle.mock.calls).toEqual([['p', 'h', true]])
})

it('a receipt read still in flight at the deadline is not discarded as a miss when it finds the entry', async () => {
  const reads: Array<(v: boolean) => void> = []
  const { r, settle } = rig(() => new Promise<boolean>(res => reads.push(res)))
  r.begin('p', 'h', 'token', '/rig/t.jsonl')
  // Every poll resolves false at once except the one that starts at 29.5 s, which is slow (loaded disk).
  for (let t = 0; t < HOOK_RECEIPT.receiptMs - 1_000; t += 1_000) {
    await vi.advanceTimersByTimeAsync(1_000)
    reads.shift()?.(false)
    await vi.advanceTimersByTimeAsync(0)
  }
  await vi.advanceTimersByTimeAsync(1_000) // poll at 29 s starts, unresolved
  await vi.advanceTimersByTimeAsync(1_000) // deadline at 30 s
  reads.shift()?.(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(settle.mock.calls).toEqual([['p', 'h', true]])
})

it('bounds a stalled final probe to two seconds and ignores its late success', async () => {
  let finish!: (seen: boolean) => void
  const { r, settle } = rig(() => new Promise<boolean>(resolve => { finish = resolve }))
  r.begin('p', 'h', 'token', '/rig/t.jsonl')
  await vi.advanceTimersByTimeAsync(HOOK_RECEIPT.receiptMs + 1_999)
  expect(settle).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(settle.mock.calls).toEqual([['p', 'h', false]])
  finish(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(settle).toHaveBeenCalledTimes(1)
})

it('does not settle a replacement handover when the final probe returns', async () => {
  let finish!: (seen: boolean) => void
  const { r, settle } = rig(() => new Promise<boolean>(resolve => { finish = resolve }))
  r.begin('p', 'h', 'old', '/rig/t.jsonl')
  await vi.advanceTimersByTimeAsync(HOOK_RECEIPT.receiptMs)
  r.drop('p')
  r.begin('p', 'h', 'new', '/rig/t.jsonl')
  finish(true)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(settle).not.toHaveBeenCalled()
  r.drop('p')
})
