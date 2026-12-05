/** 686 (release344, 23 Nov: "the PM keeps restarting"). Claude MAX2 reached the 95 % threshold. On every plan reading
 *  (debounced 2 s) auto-switch moved each idle pane off it, and the PM's move failed. A failed move had already
 *  released the agent and relaunched it on MAX2 (switch.ts rollback). `evaluate` never read `failedMoves`, so the PM was
 *  killed again every time it came back idle: a new PTY every 7–15 s on his log. */
import { describe, expect, it, vi } from 'vitest'
import { AUTO_SWITCH_DEFAULTS, type AccountProfile, type AutoSwitchSettings } from '../../../shared/accounts'
import { AutoSwitchController, type AutoPane, type QuotaView } from './autoswitch'

const prof = (id: string): AccountProfile => ({ id, label: id.toUpperCase(), provider: 'claude', configDir: `/${id}`, createdAt: 0 })
const fresh = (usedMax: number, observedAt = 1_000_000): QuotaView => ({ usedMax, observedAt })

function rig(moveOk: (paneId: string) => boolean) {
  const settings: AutoSwitchSettings = { ...AUTO_SWITCH_DEFAULTS, enabled: true, policyAcceptedAt: 1, profileIds: ['max2', 'default'] }
  const quota: Record<string, QuotaView> = { max2: fresh(95), default: fresh(34) }
  const panes: AutoPane[] = [
    // 688: both stopped at their usage limit (only such panes move).
    { paneId: 'pm', sessionId: 's-pm', title: 'Hormesis Workspace PM', accountProfileId: 'max2', state: 'idle', draft: false, limitStopAt: 1 },
    { paneId: 'w1', sessionId: 's-w1', title: 'worker', accountProfileId: 'max2', state: 'idle', draft: false, limitStopAt: 1 },
  ]
  const move = vi.fn(async (paneId: string, to: string) => {
    if (!moveOk(paneId)) return { ok: false, error: 'not moved: copying the conversation failed (ENAMETOOLONG)' }
    panes.find((p) => p.paneId === paneId)!.accountProfileId = to
    return { ok: true }
  })
  const c = new AutoSwitchController({
    settings: () => settings, profiles: () => ['max2', 'default'].map(prof), usable: () => true,
    quota: (id) => quota[id] ?? null, wallAt: () => null, panes: () => panes, move, resend: vi.fn(async () => true),
    notify: () => {}, now: () => 1_000_000,
  })
  return { c, move, panes }
}

describe('686: a failed automatic move is not retried on every plan reading', () => {
  it('the PM whose move failed is tried once, not on each of the next readings (each try killed and relaunched it)', async () => {
    const r = rig((paneId) => paneId !== 'pm')
    await r.c.onReadings()
    expect(r.move.mock.calls.filter(([id]) => id === 'pm')).toHaveLength(1)
    for (let i = 0; i < 5; i++) await r.c.onReadings()
    expect(r.move.mock.calls.filter(([id]) => id === 'pm'), 'one try, not one per reading').toHaveLength(1)
    expect(r.c.reliefBlocker('max2', 'pm'), 'and it says why').toBe('move-failed')
  })
  it('the other idle agents still move (one failure does not stop the account\'s relief)', async () => {
    const r = rig((paneId) => paneId !== 'pm')
    await r.c.onReadings()
    expect(r.panes.find((p) => p.paneId === 'w1')!.accountProfileId).toBe('default')
  })
})

describe('686: an automatic move never restarts a pane kept alive', async () => {
  const { automaticMoveRefusal } = await import('./switch-host')
  const keep = { reason: 'PM coordinating the release; the founder is talking to it', at: 1, by: 'agent' as const }
  it.each(['auto-limit', 'auto-threshold', 'rebalance'])('%s: refused while kept alive', (reason) => {
    expect(automaticMoveRefusal(reason, keep, 1_000)).toMatch(/kept alive \(PM coordinating/)
  })
  it('a human\'s or an agent\'s explicit move, an expired keep-alive, or no keep-alive: not refused here', () => {
    expect(automaticMoveRefusal('manual', keep, 1_000)).toBeNull()
    expect(automaticMoveRefusal('when-idle', keep, 1_000)).toBeNull()
    expect(automaticMoveRefusal(undefined, keep, 1_000)).toBeNull()
    expect(automaticMoveRefusal('auto-threshold', { ...keep, until: 999 }, 1_000)).toBeNull()
    expect(automaticMoveRefusal('auto-threshold', undefined, 1_000)).toBeNull()
  })
})
