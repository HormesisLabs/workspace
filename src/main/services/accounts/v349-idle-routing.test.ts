import { afterEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ at: 1_800_000_000_000, error: null as string | null, weekUsed: 98, fiveUsed: 10, source: 'idle-poll' as string | undefined }))
vi.mock('electron', () => ({ app: { getPath: () => '/fixture' } }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [] } }))
vi.mock('../pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}), agentDialog: () => null } }))
vi.mock('../agent-activity/claude-plan-usage', () => ({ claudePlanUsageQuota: () => null }))
vi.mock('../settings', () => ({ getClaudePlanUsageSync: () => true }))
vi.mock('./profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: [{ id: 'a', label: 'Idle', configDir: '/fixture/a', fingerprint: 'fp' }] }), autoSwitch: () => ({}), claudeDirFor: () => '/fixture/a', get: () => ({ id: 'a' }), observeFingerprint: () => 'verified' }) }))
vi.mock('./identity-host', () => ({ claudeJsonFor: () => '/fixture/a/.claude.json', identityReader: () => ({ read: () => ({ state: 'signed-in', fp: 'fp' }) }), storedDefaultId: () => 'a', effectiveDefaultId: () => 'a', signInProblem: () => null, setHeadroomRouter: () => {}, setExhaustedPlacer: () => {} }))
vi.mock('./account-groups-host', () => ({ liveAccountGroups: () => ({ canonical: new Map([['a','a']]), members: new Map([['a',['a']]]) }) }))
vi.mock('./account-facts', () => ({ accountFacts: () => null, allAccountFacts: () => new Map([['a', { id: 'a', label: 'Idle', ...headroomOf(accountQuotaReadings(quotaInputs()).get('a')?.freshest) }]]) }))
vi.mock('./capacity-host', () => ({ accountUsageStatus: () => f.error ? { attemptedAt: f.at + 60_000, error: f.error } : null, capacityForProfile: () => null, capacitySnapshot: async () => null }))
vi.mock('./history-host', () => ({ accountHistory: () => ({ latest: () => ({ at: f.at, fp: 'fp', source: f.source, sevenDayUsed: f.weekUsed, fiveHourUsed: f.fiveUsed, sevenDayResetsAt: f.at + 3 * 86400_000, fiveHourResetsAt: f.at + 5 * 3600_000 }), observe: vi.fn() }) }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
import { headroomOf } from './account-headroom'
import { spawnAdmissionLive } from './routing-host'
import { accountChipsSnapshot, quotaInputs } from './chips-host'
import { accountQuotaReadings } from './chips'
afterEach(() => vi.useRealTimers())
it('536: recent verified idle history remains available to routing; untagged history cannot echo', () => {
 vi.useFakeTimers();vi.setSystemTime(f.at);f.source='idle-poll'
 expect(accountChipsSnapshot().chips[0].quota?.windows.find(w => w.kind==='seven_day')?.leftPercent).toBe(2)
 expect(accountQuotaReadings(quotaInputs()).get('a')?.freshest?.windows.find(w => w.kind==='seven_day')?.usedPercent).toBe(98)
 f.error='Usage read timed out'
 vi.setSystemTime(f.at + 120_000)
 expect(accountQuotaReadings(quotaInputs()).get('a')?.freshest?.observedAt).toBe(f.at)
 vi.setSystemTime(f.at + 7200_000)
 expect(accountQuotaReadings(quotaInputs()).get('a')?.freshest).toBeNull()
 expect(accountChipsSnapshot().chips[0].quota?.stale).toBe(true)
 f.source=undefined
 expect(accountChipsSnapshot().chips[0].quota).toBeNull()
})

it.each(['week', 'five'] as const)('536 S1: stale used-up %s window blocks a newcomer until its own reset', (window) => {
 vi.useFakeTimers(); f.source='idle-poll'; f.error='Usage read timed out'
 f.weekUsed=window==='week'?100:40; f.fiveUsed=window==='five'?100:10
 vi.setSystemTime(f.at + 2 * 3600_000)
 const reading=accountQuotaReadings(quotaInputs()).get('a')?.freshest
 expect(spawnAdmissionLive('a')).toMatchObject({ id: null })
 expect(reading?.stale).toBe(true)
 // Keep the display honestly stale; neither a failed read nor age proves a reset.
 expect(accountChipsSnapshot().chips[0].quota?.stale).toBe(true)
 const reset=f.at+(window==='week'?3*86400_000:5*3600_000)
 vi.setSystemTime(reset-1); expect(spawnAdmissionLive('a')).toMatchObject({ id: null })
 vi.setSystemTime(reset); expect(spawnAdmissionLive('a')).toBeNull()
 f.weekUsed=98; f.fiveUsed=10
})
