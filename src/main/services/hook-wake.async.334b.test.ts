import { afterEach, expect, it, vi } from 'vitest'
import { HookWake, WAKE } from './hook-wake'

afterEach(() => vi.useRealTimers())
it('a receipt resolving after drop cannot acknowledge a replacement pane wake', async () => {
  vi.useFakeTimers()
  const reads: Array<(seen: boolean) => void> = []
  const settle = vi.fn()
  const wake = new HookWake({
    now: () => Date.now(), setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: t => clearTimeout(t as ReturnType<typeof setTimeout>),
    take: () => ({ token: 'token', context: 'message' }), settle,
    receipt: () => new Promise<boolean>(resolve => reads.push(resolve)),
  })
  const release = () => {
    wake.poll('p', { event: 'Stop', transcriptPath: '/rig/transcript' }, () => {})
    expect(wake.forceWake('p')).toBe(true)
  }
  release()
  await vi.advanceTimersByTimeAsync(WAKE.receiptCheckMs)
  expect(settle).not.toHaveBeenCalled()
  wake.drop('p')
  release()
  reads[0](true)
  await vi.advanceTimersByTimeAsync(0)
  expect(settle).not.toHaveBeenCalled()
  expect(wake.inFlight('p')).toBe(true)
  await vi.advanceTimersByTimeAsync(WAKE.receiptCheckMs)
  reads[1](true)
  await vi.advanceTimersByTimeAsync(0)
  expect(settle.mock.calls).toEqual([['p', true]])
})
