import { describe, expect, it, vi } from 'vitest'
import { dueOccurrence, MonitorQueue, occurrencesBetween, reapOrphans, type MonitorJob } from './scheduler'
import type { MonitorSchedule } from '../../../shared/monitors'

const ms = Date.parse
const cron = (expr: string, catchUp: 'once' | 'skip' = 'once'): MonitorSchedule => ({ kind: 'cron', expr, catchUp })
const job = (key: string, projectId = 'a', scheduledFor = 1, resourceLock: string | null = null): MonitorJob => ({ key, projectId, scheduledFor, generation: 1, resourceLock, reason: 'schedule' })
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r }); return { promise, resolve } }

describe('monitor occurrences (host timezone must not affect results)', () => {
  it.each([
    ['2026-03-28T00:00Z', '2026-03-30T23:00Z', ['2026-03-28T07:00Z', '2026-03-29T06:00Z', '2026-03-30T06:00Z']],
    ['2026-10-24T00:00Z', '2026-10-26T23:00Z', ['2026-10-24T06:00Z', '2026-10-25T07:00Z', '2026-10-26T07:00Z']],
  ] as Array<[string, string, string[]]>)('09:00 Bucharest across DST from %s', (from, to, expected) => {
    expect(occurrencesBetween(cron('0 9 * * *'), 'Europe/Bucharest', ms(from), ms(to), 10)).toEqual(expected.map(ms))
  })
  it('moves a missing 03:30 to the first valid minute and suppresses the repeated 03:30 even across queries', () => {
    expect(occurrencesBetween(cron('30 3 * * *'), 'Europe/Bucharest', ms('2026-03-29T00:00Z'), ms('2026-03-29T03:00Z'), 10)).toEqual([ms('2026-03-29T01:00Z')])
    expect(occurrencesBetween(cron('30 3 * * *'), 'Europe/Bucharest', ms('2026-10-25T00:30Z'), ms('2026-10-25T03:00Z'), 10)).toEqual([])
    expect(occurrencesBetween(cron('30 3 * * *'), 'Europe/Bucharest', ms('2026-10-25T00:00Z'), ms('2026-10-25T03:00Z'), 10)).toEqual([ms('2026-10-25T00:30Z')])
  })
  it('coalesces sleep to the latest missed occurrence, never to observation time', () => {
    const from = ms('2026-10-05T05:00Z'), now = ms('2026-10-05T08:40Z')
    expect(dueOccurrence(cron('0 9 * * *'), 'Europe/Bucharest', from, now, from)).toEqual({ scheduledFor: ms('2026-10-05T06:00Z'), reason: 'catchup' })
    expect(dueOccurrence(cron('0 9 * * *', 'skip'), 'Europe/Bucharest', from, now, from)).toBeNull()
    expect(dueOccurrence(cron('0 9 * * *'), 'Europe/Bucharest', null, now, now)).toBeNull()
    expect(dueOccurrence(cron('0 9 * * *'), 'Europe/Bucharest', from, ms('2026-10-07T08:40Z'), from)?.scheduledFor).toBe(ms('2026-10-07T06:00Z'))
  })
  it('every is anchored to enable / last occurrence and current cron minute tolerates tick jitter', () => {
    expect(dueOccurrence({ kind: 'every', minutes: 15 }, 'UTC', null, 47 * 60_000, 2 * 60_000)).toEqual({ scheduledFor: 47 * 60_000, reason: 'schedule' })
    expect(dueOccurrence(cron('0 9 * * *', 'skip'), 'UTC', ms('2026-10-05T08:00Z'), ms('2026-10-05T09:00:42Z'), 0)).toEqual({ scheduledFor: ms('2026-10-05T09:00Z'), reason: 'schedule' })
  })
})

describe('one queue for scheduled and manual monitor runs', () => {
  it('holds two global slots, coalesces a running key, serializes shared resources and rotates projects', async () => {
    const gate = deferred(), starts: string[] = [], running = new Set<string>(), locks = new Set<string>()
    let peak = 0
    const q = new MonitorQueue({ concurrency: 2, now: () => 0, log: vi.fn<(msg: string) => void>(), execute: async (j) => {
      expect(running.has(j.key)).toBe(false)
      if (j.resourceLock) { expect(locks.has(j.resourceLock)).toBe(false); locks.add(j.resourceLock) }
      running.add(j.key); peak = Math.max(peak, running.size); starts.push(`${j.key}:${j.scheduledFor}`)
      if (j.key === 'slow' || j.key === 'manual' || j.key === 'held') await gate.promise
      running.delete(j.key); if (j.resourceLock) locks.delete(j.resourceLock)
    } })
    q.offer(job('slow', 'a', 1, 'docker'))
    q.offer(job('slow', 'a', 2, 'docker'))
    q.offer(job('slow', 'a', 3, 'docker'))
    q.offer(job('shared', 'a', 1, 'docker'))
    q.offer({ ...job('manual', 'b'), reason: 'run-now' })
    q.offer(job('held', 'c')) // a third runnable, unlocked job: it waits for a slot (r2, the agent: a 3-slot mutant passed)
    await Promise.resolve(); await Promise.resolve()
    expect(starts).toContain('manual:1'); expect(starts).not.toContain('shared:1'); expect(starts).not.toContain('held:1')
    gate.resolve(); await q.drain()
    expect(peak).toBe(2); expect(starts.filter((s) => s.startsWith('slow:'))).toEqual(['slow:1', 'slow:3'])
  })
  it('does not starve another project behind a backlog', async () => {
    const gate = deferred(), starts: string[] = []
    const q = new MonitorQueue({ concurrency: 1, now: () => 0, log: vi.fn<(msg: string) => void>(), execute: async (j) => { starts.push(j.key); if (j.key === 'a1') await gate.promise } })
    q.offer(job('a1')); q.offer(job('a2')); q.offer(job('a3')); q.offer(job('b1', 'b'))
    gate.resolve(); await q.drain()
    expect(starts).toEqual(['a1', 'b1', 'a2', 'a3'])
  })
  it('rejects a paused/stale generation at execution and releases slots after errors', async () => {
    const gate = deferred(), execute = vi.fn(async (j: MonitorJob) => { if (j.key === 'hold') await gate.promise; else throw new Error('collector failed') })
    let current = true
    const q = new MonitorQueue({ concurrency: 1, now: () => 0, log: vi.fn<(msg: string) => void>(), execute, isCurrent: (j) => j.key !== 'stale' || current })
    q.offer(job('hold')); q.offer(job('stale')); current = false
    q.offer(job('old')); q.invalidate('old', 2); q.offer(job('old'))
    q.offer(job('error')); gate.resolve(); await q.drain()
    expect(execute.mock.calls.map(([j]) => j.key)).toEqual(['hold', 'error'])
    expect(q.inflight()).toEqual([])
  })
  it('reaps only owned, still-identical process groups; retains failures for retry', async () => {
    const rows = [{ runId: 'a', pgid: 41 }, { runId: 'b', pgid: 42 }, { runId: 'bad', pgid: 0 }]
    const killGroup = vi.fn(async () => {}), forget = vi.fn(async (_runId: string) => {})
    await reapOrphans({ list: () => rows, isOwnedAlive: async (r) => r.runId === 'a', killGroup, forget })
    expect(killGroup).toHaveBeenCalledExactlyOnceWith(41)
    expect(forget.mock.calls.map(([id]) => id)).toEqual(['a', 'b'])
  })
  it('does not forget a group whose kill failed and still reaps other groups', async () => {
    const forget = vi.fn(async () => {})
    await expect(reapOrphans({ list: () => [{ runId: 'denied', pgid: 41 }, { runId: 'ok', pgid: 42 }],
      isOwnedAlive: async () => true, killGroup: async (id) => { if (id === 41) throw new Error('EPERM') }, forget,
    })).rejects.toThrow('monitor orphan cleanup incomplete')
    expect(forget.mock.calls).toEqual([['ok']])
  })
})
