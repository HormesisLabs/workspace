import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountTrendSample } from '../../../shared/accounts'

const H = 3600_000
const NOW = 1_800_000_000_000
const fixture = vi.hoisted(() => ({ samples: [] as AccountTrendSample[] }))
vi.mock('../logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('../resources/ledger-live', () => ({ resourceLedger: () => ({ claudeMessagesByAccount: async () => new Map() }) }))
vi.mock('./profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: [{ id: 'a', label: 'Idle', configDir: '/fixture/a' }] }) }) }))
vi.mock('./identity-host', () => ({ claudeJsonFor: () => '/fixture/a', identityReader: () => ({ read: () => ({ state: 'signed-in', fp: 'account-a' }) }) }))
vi.mock('./account-groups-host', () => ({ liveAccountGroups: () => ({ members: new Map([['a', ['a']]]), canonical: new Map([['a', 'a']]) }) }))
vi.mock('./account-groups', () => ({ oneProfilePerAccount: (_groups: unknown, profiles: unknown[]) => profiles }))
vi.mock('./history-host', () => ({ accountHistory: () => ({
  trend: () => fixture.samples,
  latest: () => fixture.samples.at(-1) ?? null,
}) }))

import { computeCapacity, setCapacityUsageSource } from './capacity-host'

beforeEach(() => { fixture.samples = []; setCapacityUsageSource?.(null) })
function reading(age: number, reset = NOW + H): AccountTrendSample {
  return { at: NOW - age, fp: 'account-a', sevenDayUsed: 98, fiveHourUsed: 70, sevenDayResetsAt: reset, fiveHourResetsAt: NOW + H }
}

describe('349: idle account capacity tells the time of its gauge', () => {
  it('retains the actual timestamp and known reset times, never snapshot time', async () => {
    fixture.samples = [reading(10 * 60_000)]
    const { accounts: [a], line } = await computeCapacity(NOW)
    expect(a.gauge).toMatchObject({ observedAt: NOW - 10 * 60_000, stale: false, weekResetsAt: NOW + H, fiveHourResetsAt: NOW + H })
    expect(line).toContain('as of 10 m ago')
  })

  it('marks a reading stale only past one hour and includes that in the capacity line', async () => {
    fixture.samples = [reading(H)]
    expect((await computeCapacity(NOW)).accounts[0].gauge?.stale).toBe(false)
    const snap = await computeCapacity(NOW + 1)
    expect(snap.accounts[0].gauge?.stale).toBe(true)
    expect(snap.line).toContain('out of date')
    expect(snap.pressure.level).toBe('unknown')
  })

  it('rolls the week over at the known reset without carrying 2% into the new week', async () => {
    fixture.samples = [reading(2 * H, NOW)]
    const snap = await computeCapacity(NOW)
    expect(snap.accounts[0].weekLeftPercent).toBe(100)
    expect(snap.accounts[0].fiveHourLeftPercent).toBe(30)
    expect(snap.accounts[0].gauge?.weekResetSince).toBe(NOW)
    expect(snap.line).toContain('reset since')
    expect(fixture.samples[0].sevenDayUsed).toBe(98) // inferred reset is not a provider sample
  })

  it('rolls the 5-hour window independently', async () => {
    fixture.samples = [{ ...reading(30 * 60_000), fiveHourResetsAt: NOW }]
    const { accounts: [a] } = await computeCapacity(NOW)
    expect(a.weekLeftPercent).toBe(2)
    expect(a.fiveHourLeftPercent).toBe(100)
    expect(a.gauge?.fiveHourResetSince).toBe(NOW)
  })

  it('keeps missing gauge values unknown', async () => {
    const { accounts: [a], line } = await computeCapacity(NOW)
    expect(a.weekLeftPercent).toBeNull()
    expect(a.fiveHourLeftPercent).toBeNull()
    expect(a.gauge?.observedAt).toBeNull()
    expect(line).toContain('Idle unknown')
  })

  it('a failed account refresh retains the last good values and their age', async () => {
    fixture.samples = [reading(10 * 60_000)]
    const beforeFailure = await computeCapacity(NOW)
    setCapacityUsageSource({ request: () => {}, status: () => ({ attemptedAt: NOW, error: 'Could not read usage' }) })
    const failed = await computeCapacity(NOW)
    expect(failed.pressure).toEqual(beforeFailure.pressure)
    expect(failed.line.split(';')[0]).toBe(beforeFailure.line.split(';')[0])
    expect(failed.accounts[0].weekLeftPercent).toBe(2)
    expect(failed.accounts[0].fiveHourLeftPercent).toBe(30)
    expect(failed.line).toContain('Idle 2 % week left')
    expect(failed.line).toContain("couldn’t refresh")
    expect(failed.accounts[0].gauge?.observedAt).toBe(NOW - 10 * 60_000)
    fixture.samples = [{ ...reading(0), at: NOW + 1 }]
    expect((await computeCapacity(NOW + 1)).accounts[0].weekLeftPercent).toBe(2)
  })
})
