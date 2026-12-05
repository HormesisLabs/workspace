import { afterEach, expect, it, vi } from 'vitest'
import { HookReceipts, HOOK_RECEIPT } from './hook-receipt'

afterEach(() => vi.useRealTimers())

function rig() {
  vi.useFakeTimers()
  const reads: Array<(seen: boolean) => void> = []
  const settle = vi.fn()
  const receipt = vi.fn(() => new Promise<boolean>(resolve => reads.push(resolve)))
  const r = new HookReceipts({
    mark: () => 0,
    receipt: receipt as never, // also runs on the synchronous release269 baseline
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
    settle,
  })
  return { r, reads, settle, receipt }
}

it('an unresolved or false asynchronous read is never counted as a receipt', async () => {
  const { r, reads, settle } = rig()
  r.begin('p', 'h', 'token', '/rig/transcript.jsonl')
  await vi.advanceTimersByTimeAsync(HOOK_RECEIPT.receiptCheckMs)
  expect(reads).toHaveLength(1)
  expect(settle).not.toHaveBeenCalled()
  reads[0](false)
  await vi.advanceTimersByTimeAsync(0)
  expect(settle).not.toHaveBeenCalled()
})

it('a read completing after a dropped handover cannot settle a replacement with the same id', async () => {
  const { r, reads, settle } = rig()
  r.begin('p', 'h', 'old-token', '/rig/transcript.jsonl')
  await vi.advanceTimersByTimeAsync(HOOK_RECEIPT.receiptCheckMs)
  r.drop('p')
  r.begin('p', 'h', 'new-token', '/rig/transcript.jsonl')
  reads[0](true)
  await vi.advanceTimersByTimeAsync(0)
  expect(settle).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(HOOK_RECEIPT.receiptCheckMs)
  reads[1](true)
  await vi.advanceTimersByTimeAsync(0)
  expect(settle.mock.calls).toEqual([['p', 'h', true]])
})

it('polls are single-flight and a late successful read cannot resurrect a failed reply', async () => {
  const { r, reads, settle, receipt } = rig()
  r.begin('p', 'h', 'token', '/rig/transcript.jsonl')
  r.sent('h', true)
  await vi.advanceTimersByTimeAsync(5 * HOOK_RECEIPT.receiptCheckMs)
  expect(receipt).toHaveBeenCalledTimes(1)
  r.sent('h', false)
  reads[0](true)
  await vi.advanceTimersByTimeAsync(0)
  expect(settle.mock.calls).toEqual([['p', 'h', false]])
})
