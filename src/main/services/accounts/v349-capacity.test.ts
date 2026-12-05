// 349 verifier (Claude): staleness, reset rollover and failure through the real capacity host (fixtures for its inputs).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountTrendSample } from '../../../shared/accounts'

const H = 3600_000
const NOW = 1_800_000_000_000
const fx = vi.hoisted(() => ({ samples: [] as AccountTrendSample[] }))
vi.mock('../logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('../resources/ledger-live', () => ({ resourceLedger: () => ({ claudeMessagesByAccount: async () => new Map() }) }))
vi.mock('./profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: [{ id: 'a', label: 'Idle', configDir: '/fixture/a', fingerprint: 'fp-a' }] }) }) }))
vi.mock('./identity-host', () => ({ claudeJsonFor: () => '/fixture/a', identityReader: () => ({ read: () => ({ state: 'signed-in', fp: 'fp-a' }) }) }))
vi.mock('./account-groups-host', () => ({ liveAccountGroups: () => ({ members: new Map([['a', ['a']]]), canonical: new Map([['a', 'a']]) }) }))
vi.mock('./account-groups', () => ({ oneProfilePerAccount: (_g: unknown, profiles: unknown[]) => profiles }))
vi.mock('./history-host', async () => {
  const { AccountHistory } = await import('./history')
  return { accountHistory: () => {
    const h = new AccountHistory({ now: () => NOW })
    for (const s of fx.samples) h.observe('a', s)
    return h
  } }
})

import * as host from './capacity-host'

const sample = (at: number, used = 98, five = 70, weekReset = NOW + 3 * 24 * H, fiveReset = NOW + 2 * H): AccountTrendSample =>
  ({ at, fp: 'fp-a', sevenDayUsed: used, fiveHourUsed: five, sevenDayResetsAt: weekReset, fiveHourResetsAt: fiveReset })

beforeEach(() => { fx.samples = []; host.setCapacityUsageSource?.(null) })

describe('v349 capacity freshness through the host', () => {
  it('a 3-day-old idle reading (beyond the 24 h trend) still carries its own time, is stale, and the line says so', async () => {
    fx.samples = [sample(NOW - 3 * 24 * H, 98, 70, NOW + 4 * 24 * H, NOW - 3 * 24 * H + 2 * H)]
    const s = await host.computeCapacity(NOW)
    const a = s.accounts[0]
    expect(a.gauge?.observedAt).toBe(NOW - 3 * 24 * H)
    expect(a.gauge?.stale).toBe(true)
    expect(a.weekLeftPercent).toBe(2)
    expect(a.fiveHourLeftPercent).toBe(100) // 5-hour reset passed long ago
    expect(s.line).toMatch(/as of 3 d 0 h ago · out of date/)
    expect(s.pressure.level).toBe('unknown') // a stale reading never drives pressure
  })

  it('after the known weekly reset: 100 %, "reset since", and the old 2 % appears nowhere in the API line or text', async () => {
    fx.samples = [sample(NOW - 5 * H, 98, 70, NOW - 10 * 60_000)]
    const s = await host.computeCapacity(NOW)
    expect(s.accounts[0].weekLeftPercent).toBe(100)
    expect(s.line).toContain('week reset since 10 m ago')
    expect(s.line).not.toMatch(/\b2 % week left/)
    expect(s.accounts[0].text).not.toMatch(/\b2 %/)
  })

  it('a failed refresh preserves known values and a newer reading clears the notice', async () => {
    fx.samples = [sample(NOW - 20 * 60_000)]
    host.setCapacityUsageSource({ request: () => {}, status: () => ({ attemptedAt: NOW - 60_000, error: 'Could not read usage' }) })
    const s = await host.computeCapacity(NOW)
    expect(s.accounts[0].weekLeftPercent).toBe(2)
    expect(s.accounts[0].fiveHourLeftPercent).toBe(30)
    expect(s.line).toContain("couldn’t refresh")
    expect(s.line).toContain('2 % week left')
    host.setCapacityUsageSource({ request: () => {}, status: () => ({ attemptedAt: NOW - 30 * 60_000, error: 'Could not read usage' }) })
    expect((await host.computeCapacity(NOW)).accounts[0].weekLeftPercent).toBe(2)
  })

  it('F2: capacityForProfile keeps answering between refreshes (routing, auto-switch, context-caps read it synchronously)', async () => {
    vi.useFakeTimers(); vi.setSystemTime(NOW)
    try {
      fx.samples = [sample(NOW - 60_000)]
      await host.capacitySnapshot(NOW)
      expect(host.capacityForProfile('a')).not.toBeNull()
      vi.setSystemTime(NOW + 61_000) // a minute later, nobody has asked for a snapshot yet
      expect(host.capacityForProfile('a')).not.toBeNull()
      expect(host.capacityForProfile('a')).toMatchObject({ computedAt: NOW, snapshotStale: true })
      host.invalidateCapacity?.() // an idle read just finished
      expect(host.capacityForProfile('a')).not.toBeNull()
    } finally { vi.useRealTimers(); host.invalidateCapacity?.() }
  })
})
