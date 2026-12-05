import {afterEach, expect, it, vi } from 'vitest'
import { IdleUsagePoller, IDLE_USAGE_TIMEOUT_MS, UsageTokenCostError } from './idle-usage'
const a = { id: 'a', fingerprint: 'same', configDir: '/a' }
const alias = { id: 'alias', fingerprint: 'same', configDir: '/alias' }
const b = { id: 'b', fingerprint: 'other', configDir: '/b' }
const gauge = { sevenDayUsed: 12, fiveHourUsed: 5 }
let poll: IdleUsagePoller
afterEach(() => { poll?.stop(); vi.useRealTimers() })
it('retries failures with exponential backoff without a snapshot caller, resets after success', async () => {
  vi.useFakeTimers()
  const read = vi.fn().mockRejectedValue(new Error('failed'))
  poll = new IdleUsagePoller({ accounts: () => [a], read, record: vi.fn() })
  poll.start(); await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(3600_000); expect(read).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(3600_000); expect(read).toHaveBeenCalledTimes(2)
  read.mockResolvedValue(gauge)
  await vi.advanceTimersByTimeAsync(3600_000); expect(read).toHaveBeenCalledTimes(3)
  expect(poll.status(a)?.error).toBeNull()
  await vi.advanceTimersByTimeAsync(30 * 60_000); expect(read).toHaveBeenCalledTimes(4)
})
it('a hung alias is bounded, another account proceeds, and retry uses the same-account alternate directory', async () => {
  vi.useFakeTimers()
  const read = vi.fn((account) => account.id === 'a' ? new Promise<never>(() => {}) : Promise.resolve(gauge))
  const record = vi.fn()
  poll = new IdleUsagePoller({ accounts: () => [a, alias, b], read, record })
  poll.start(); await vi.advanceTimersByTimeAsync(IDLE_USAGE_TIMEOUT_MS)
  expect(read.mock.calls.map(([account]) => account.id)).toEqual(['a', 'b'])
  await vi.advanceTimersByTimeAsync(3600_000)
  expect(read.mock.calls.filter(([account]) => account.id !== 'b').map(([account]) => account.id)).toEqual(['a', 'alias'])
  expect(read.mock.calls.filter(([account]) => account.id === 'b')).toHaveLength(3)
  expect(record).toHaveBeenCalledWith(alias, expect.objectContaining({ fp: 'same', sevenDayUsed: 12 }))
})

it('caps failure backoff, keeps one request per account, without alias multiplication', async () => {
  vi.useFakeTimers()
  const calls: number[] = []
  const read = vi.fn(async () => { calls.push(Date.now()); throw new Error('failed') })
  poll = new IdleUsagePoller({ accounts: () => [a, alias], read, record: vi.fn() })
  poll.start(); await vi.advanceTimersByTimeAsync(0)
  for (const minutes of [60, 120, 240, 240]) await vi.advanceTimersByTimeAsync(minutes * 60_000)
  expect(calls.slice(1).map((at, i) => (at - calls[i]) / 60_000)).toEqual([60, 120, 240, 240])
})

it('adding an alias cannot bypass the shared hourly model-cost guard', async () => {
  vi.useFakeTimers()
  let accounts = [a]
  const read = vi.fn(async () => { throw new UsageTokenCostError(1) })
  poll = new IdleUsagePoller({ accounts: () => accounts, read, record: vi.fn() })
  poll.start(); await vi.advanceTimersByTimeAsync(0)
  accounts = [a, alias]
  poll.request(); await vi.advanceTimersByTimeAsync(30 * 60_000)
  expect(read).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  expect(read).toHaveBeenCalledTimes(2)
})

it.each(['failure', 'timeout'] as const)('536 S2: an unreported-cost %s waits at least an hour across aliases', async (kind) => {
 vi.useFakeTimers()
 const read=vi.fn(() => kind==='timeout' ? new Promise<never>(()=>{}) : Promise.reject(new Error('failed before cost report')))
 poll=new IdleUsagePoller({accounts:()=>[a,alias],read,record:vi.fn()})
 poll.start(); await vi.advanceTimersByTimeAsync(kind==='timeout'?IDLE_USAGE_TIMEOUT_MS:0)
 await vi.advanceTimersByTimeAsync(3599_999)
 poll.request(); expect(read).toHaveBeenCalledTimes(1)
 await vi.advanceTimersByTimeAsync(1)
 expect(read).toHaveBeenCalledTimes(2)
})
