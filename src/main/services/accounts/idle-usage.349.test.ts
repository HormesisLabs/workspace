import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IdleUsagePoller, IDLE_USAGE_INTERVAL_MS, IDLE_USAGE_TIMEOUT_MS, UsageTokenCostError, type UsageAccount } from './idle-usage'

const NOW = 1_800_000_000_000
const a = { id: 'a', fingerprint: 'fp-a', configDir: '/fixture/account-a' }
const b = { id: 'b', fingerprint: 'fp-b', configDir: '/fixture/account-b' }
const gauge = { fiveHourUsed: 20, sevenDayUsed: 98, fiveHourResetsAt: NOW + 3600_000, sevenDayResetsAt: NOW + 86400_000 }
let poll: IdleUsagePoller | undefined
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { poll?.stop(); poll = undefined; vi.useRealTimers() })

describe('349: idle account polling', () => {
  it('never retries more than hourly if the CLI unexpectedly reports model tokens', async () => {
    const read = vi.fn(async () => { throw new UsageTokenCostError(12) })
    poll = new IdleUsagePoller({ accounts: () => [a], read, record: vi.fn() })
    poll.start()
    await vi.advanceTimersByTimeAsync(IDLE_USAGE_INTERVAL_MS)
    poll.request()
    expect(read).toHaveBeenCalledTimes(1)
    expect(poll.status(a)?.error).toContain('12 model tokens')
    await vi.advanceTimersByTimeAsync(IDLE_USAGE_INTERVAL_MS)
    expect(read).toHaveBeenCalledTimes(2)
  })
  it('reads each signed-in account in its own directory without an active agent, every 30 minutes', async () => {
    const read = vi.fn(async (_account: UsageAccount, _signal: AbortSignal) => gauge)
    const record = vi.fn()
    poll = new IdleUsagePoller({ accounts: () => [a, b], read, record })
    poll.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(read.mock.calls.map((args) => args[0])).toEqual([a, b])
    expect(record).toHaveBeenCalledWith(a, expect.objectContaining({ ...gauge, at: NOW, fp: 'fp-a' }))
    await vi.advanceTimersByTimeAsync(IDLE_USAGE_INTERVAL_MS - 1)
    expect(read).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('on-demand requests return immediately and coalesce while a read is pending', async () => {
    let finish!: (value: typeof gauge) => void
    const read = vi.fn(() => new Promise<typeof gauge>((resolve) => { finish = resolve }))
    poll = new IdleUsagePoller({ accounts: () => [a], read, record: vi.fn() })
    expect(poll.request()).toBeUndefined()
    poll.request()
    expect(read).toHaveBeenCalledTimes(1)
    finish(gauge)
    await vi.advanceTimersByTimeAsync(0)
    poll.request()
    expect(read).toHaveBeenCalledTimes(1)
    expect(poll.status(a)).toMatchObject({ attemptedAt: NOW, error: null })
  })

  it('records a bounded failure per account and continues to the next account', async () => {
    const read = vi.fn(async (account: UsageAccount) => { if (account.id === 'a') throw new Error('untrusted stderr must not escape'); return gauge })
    const record = vi.fn()
    poll = new IdleUsagePoller({ accounts: () => [a, b], read, record })
    poll.request()
    await vi.advanceTimersByTimeAsync(0)
    expect(poll.status(a)).toMatchObject({ attemptedAt: NOW, error: 'Could not read usage' })
    expect(poll.status(b)).toMatchObject({ error: null })
    expect(record).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(poll.status(a))).not.toContain('untrusted')
  })

  it('bounds a hung gauge read, aborts it and discards a late response', async () => {
    let signal: AbortSignal | undefined
    let finish!: (value: typeof gauge) => void
    const record = vi.fn()
    const read = vi.fn((_account: UsageAccount, abort: AbortSignal) => { signal = abort; return new Promise<typeof gauge>((resolve) => { finish = resolve }) })
    poll = new IdleUsagePoller({ accounts: () => [a], read, record })
    poll.request()
    await vi.advanceTimersByTimeAsync(IDLE_USAGE_TIMEOUT_MS)
    expect(signal?.aborted).toBe(true)
    expect(poll.status(a)?.error).toBe('Usage read timed out')
    finish(gauge)
    await vi.advanceTimersByTimeAsync(0)
    expect(record).not.toHaveBeenCalled()
  })

  it('does not attribute a response to a different sign-in and aborts on stop', async () => {
    let accounts = [a]
    let signal: AbortSignal | undefined
    let finish!: (value: typeof gauge) => void
    const record = vi.fn()
    poll = new IdleUsagePoller({ accounts: () => accounts, read: (_account, abort) => { signal = abort; return new Promise((resolve) => { finish = resolve }) }, record })
    poll.request()
    accounts = [{ ...a, fingerprint: 'different' }]
    finish(gauge)
    await vi.advanceTimersByTimeAsync(0)
    expect(record).not.toHaveBeenCalled()
    poll.request()
    poll.stop()
    expect(signal?.aborted).toBe(true)
  })
})
