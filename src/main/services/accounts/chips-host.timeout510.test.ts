import { afterEach, expect, it, vi } from 'vitest'
/** 510 (founder, 26 Oct): two idle /usage reads timed out at swap 97 %; both chips dropped a 29-minute-old reading and
 *  said "can't read usage — sign in again" for an hour, and the accounts folded into "Accounts · 5". The real chips host,
 *  its usage status and its history reading; only the app around it is a fixture. */
const f = vi.hoisted(() => ({ at: 1_800_000_000_000, readAt: 0, status: null as null | { attemptedAt: number; error: string | null } }))
vi.mock('electron', () => ({ app: { getPath: () => '/fixture' } }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [] } }))
vi.mock('../pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}) } }))
vi.mock('../agent-activity/claude-plan-usage', () => ({ claudePlanUsageQuota: () => null }))
vi.mock('../settings', () => ({ getClaudePlanUsageSync: () => true }))
vi.mock('./profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: [{ id: 'a', label: 'Claude MAX2', configDir: '/fixture/a', fingerprint: 'fp' }] }), claudeDirFor: () => '/fixture/a', get: () => ({ id: 'a' }), observeFingerprint: () => 'verified' }) }))
vi.mock('./identity-host', () => ({ claudeJsonFor: () => '/fixture/a/.claude.json', identityReader: () => ({ read: () => ({ state: 'signed-in', fp: 'fp' }) }), storedDefaultId: () => 'a', effectiveDefaultId: () => 'a' }))
vi.mock('./account-groups-host', () => ({ liveAccountGroups: () => ({ canonical: new Map([['a', 'a']]), members: new Map([['a', ['a']]]) }) }))
vi.mock('./account-facts', () => ({ accountFacts: () => null }))
vi.mock('./capacity-host', () => ({ accountUsageStatus: () => f.status, capacityForProfile: () => null, capacitySnapshot: async () => null }))
vi.mock('./history-host', () => ({ accountHistory: () => ({ latest: () => ({ at: f.readAt, fp: 'fp', source: 'idle-poll', sevenDayUsed: 60, fiveHourUsed: 10, sevenDayResetsAt: f.at + 86400_000, fiveHourResetsAt: f.at + 3600_000 }), observe: vi.fn() }) }))
import { accountChipsSnapshot } from './chips-host'
import { USAGE_READ_TIMED_OUT } from '../../../shared/capacity-gauge'
afterEach(() => vi.useRealTimers())

const chip = () => accountChipsSnapshot().chips[0]
const week = () => chip().quota?.windows.find((w) => w.kind === 'seven_day')?.leftPercent ?? null

it('510: a timed-out read keeps a reading that was current when it was tried: "40% left", no "sign in again"', () => {
  vi.useFakeTimers(); vi.setSystemTime(f.at)
  f.readAt = f.at - 29 * 60_000
  f.status = { attemptedAt: f.at - 60_000, error: USAGE_READ_TIMED_OUT }
  expect(week()).toBe(40)
  expect(chip().usageError).toBeFalsy()
})

it('510: a failed refresh retains stale and recent readings; only age controls routing freshness', () => {
  vi.useFakeTimers(); vi.setSystemTime(f.at)
  f.readAt = f.at - 2 * 3600_000
  f.status = { attemptedAt: f.at - 60_000, error: USAGE_READ_TIMED_OUT }
  expect([week(), chip().usageError]).toEqual([40, undefined])
  f.readAt = f.at - 29 * 60_000
  f.status = { attemptedAt: f.at - 60_000, error: 'Could not read usage' }
  expect([week(), chip().usageError]).toEqual([40, undefined])
  // A reading after the failure always shows.
  f.status = { attemptedAt: f.at - 40 * 60_000, error: 'Could not read usage' }
  expect([week(), chip().usageError ?? false]).toEqual([40, false])
})
