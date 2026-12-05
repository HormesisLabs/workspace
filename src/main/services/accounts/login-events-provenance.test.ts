import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AccountProfile } from '../../../shared/accounts'
import type { ClaudePlanUsageQuota } from '../../../shared/claude-plan-usage'
import type { JudgeAccountTile } from '../../../shared/judge'

const profiles: AccountProfile[] = [
  { id: 'account-a', label: 'A', provider: 'claude', configDir: '/fixture/a', createdAt: 1, fingerprint: 'old-a', fingerprintSeenAt: 1 },
  { id: 'account-b', label: 'B', provider: 'claude', configDir: '/fixture/b', createdAt: 2, fingerprint: 'other-b', fingerprintSeenAt: 2 },
]
// All four pins still say A, including the readings coming from B.
const panes = ['old-a', 'old-b', 'new-a', 'new-b'].map(id => ({
  paneId: id, kind: 'claude', title: id, accountProfileId: 'account-a', claudeSessionId: id, state: 'idle',
}))
const readings = new Map<string, ClaudePlanUsageQuota>()
const post = vi.fn(async (_card: { artifacts: Array<{ kind: string; from?: JudgeAccountTile; to?: JudgeAccountTile }> }) => ({ ok: true, card: { id: 'login-254' } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => panes } }))
vi.mock('./profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles }) }) }))
vi.mock('./identity-host', () => ({
  claudeJsonFor: (p: AccountProfile) => p.id,
  identityReader: () => ({ read: (id: string) => ({ state: 'signed-in', fp: id === 'account-a' ? 'new-a' : 'other-b', orgFp: null }) }),
}))
vi.mock('./account-facts', () => ({ displayIdentityOf: (p: AccountProfile) => ({ email: `${p.id}@example.test`, plan: null }) }))
vi.mock('./chips-host', () => ({ quotaInputs: () => ({
  profiles, panes, quotaFor: (id: string) => readings.get(id) ?? null,
  profileForQuota: (q: ClaudePlanUsageQuota) => q.accountKey ?? null,
}) }))
vi.mock('./login-intercept-host', () => ({ installLoginIntercept: vi.fn() }))
vi.mock('../judge-service', () => ({ postJudgeCard: (card: Parameters<typeof post>[0]) => post(card), awaitJudge: async () => null }))

import { LOGIN_TICK_MS, startLoginEvents, stopLoginEvents } from './login-events-host'

afterEach(() => { stopLoginEvents(); vi.useRealTimers(); readings.clear(); post.mockClear() })

describe('login-event host quota attribution', () => {
  it('254-r2 A6: both sides of a login event exclude fresher readings from another reporting account', async () => {
    vi.useFakeTimers()
    const start = 1_800_000_000_000
    vi.setSystemTime(start)
    const boundary = start + LOGIN_TICK_MS
    for (const [id, account, observedAt, usedPercent] of [
      ['old-a', 'account-a', boundary - 1000, 11],
      ['old-b', 'account-b', boundary - 500, 99],
      ['new-a', 'account-a', boundary, 20],
      ['new-b', 'account-b', boundary + 1, 90],
    ] as const) {
      readings.set(id, { source: 'claude-statusline', sessionId: id, accountKey: account, observedAt, stale: false,
        windows: [{ kind: 'seven_day', windowMinutes: 10080, usedPercent, resetsAt: boundary / 1000 + 3600, expired: false }] })
    }
    startLoginEvents()
    await vi.advanceTimersByTimeAsync(LOGIN_TICK_MS)
    expect(post).toHaveBeenCalledOnce()
    const card = post.mock.calls[0][0].artifacts.find(a => a.kind === 'accounts')!
    expect(card.to).toMatchObject({ id: 'account-a', weekLeftPercent: 80 })
    expect(card.from).toMatchObject({ weekLeftPercent: 89, signedInNowhere: true })
  })
})
