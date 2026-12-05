// 349 verifier (Claude): idle poll cadence with a fake clock and a fake gauge whose read takes real (fake) time.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IdleUsagePoller, IDLE_USAGE_INTERVAL_MS, type UsageAccount } from './idle-usage'

const NOW = 1_800_000_000_000
const gauge = { fiveHourUsed: 20, sevenDayUsed: 40, fiveHourResetsAt: NOW + 3600_000, sevenDayResetsAt: NOW + 86400_000 }
const acct = (id: string): UsageAccount => ({ id, fingerprint: 'fp-' + id, configDir: '/fixture/' + id })
let poll: IdleUsagePoller | undefined
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { poll?.stop(); poll = undefined; vi.useRealTimers() })

describe('v349 idle poll cadence', () => {
  it('with no other trigger, EVERY account is read about every 30 min (reads take 2 s, then 1.5 s)', async () => {
    const calls: Array<[string, number]> = []
    let ms = 2000
    const read = vi.fn((a: UsageAccount) => { calls.push([a.id, Date.now() - NOW]); return new Promise<typeof gauge>((r) => setTimeout(() => r(gauge), ms)) })
    poll = new IdleUsagePoller({ accounts: () => [acct('a'), acct('b'), acct('c')], read, record: vi.fn() })
    poll.start()
    await vi.advanceTimersByTimeAsync(10_000)
    ms = 1500 // a later read is a little faster than the first one
    await vi.advanceTimersByTimeAsync(IDLE_USAGE_INTERVAL_MS + 10_000 - 10_000 + 10_000)
    const second = calls.filter(([, t]) => t >= IDLE_USAGE_INTERVAL_MS).map(([id]) => id)
    expect(second.sort()).toEqual(['a', 'b', 'c'])
  })

  it('never runs two reads at once and a request during a sweep returns immediately', async () => {
    let inFlight = 0, max = 0
    const read = vi.fn(() => { inFlight++; max = Math.max(max, inFlight); return new Promise<typeof gauge>((r) => setTimeout(() => { inFlight--; r(gauge) }, 1000)) })
    poll = new IdleUsagePoller({ accounts: () => [acct('a'), acct('b')], read, record: vi.fn() })
    poll.start()
    for (let i = 0; i < 20; i++) { expect(poll.request()).toBeUndefined(); await vi.advanceTimersByTimeAsync(100) }
    expect(max).toBe(1)
  })

  it('a failure retries after one hour; success resumes the 30 min cadence', async () => {
    let fail = true
    const read = vi.fn(async () => { if (fail) throw new Error('x'); return gauge })
    poll = new IdleUsagePoller({ accounts: () => [acct('a')], read, record: vi.fn() })
    poll.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(poll.status(acct('a'))?.error).toBe('Could not read usage')
    await vi.advanceTimersByTimeAsync(3599_999)
    poll.request(); await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(1)
    fail = false
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(2)
    expect(poll.status(acct('a'))?.error).toBeNull()
  })
})
