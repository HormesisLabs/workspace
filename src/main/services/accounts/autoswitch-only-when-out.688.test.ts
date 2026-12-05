/** 688 (founder, 23 Nov, after Claude Code's notice "Claude can't use thinking from another organization … has to reread
 *  this session"): "we must make it so we only switch when they're outta tokens". Automatic moves happened at the 95 %
 *  threshold for every idle agent; each move to another login lost the agent's preserved thinking and cost a full re-read. */
import { describe, expect, it, vi } from 'vitest'
import { AUTO_SWITCH_DEFAULTS, type AccountProfile, type AutoSwitchSettings } from '../../../shared/accounts'
import { AutoSwitchController, type AutoPane, type QuotaView } from './autoswitch'

const prof = (id: string): AccountProfile => ({ id, label: id.toUpperCase(), provider: 'claude', configDir: `/${id}`, createdAt: 0 })
function rig(panes: AutoPane[], quota: Record<string, QuotaView>) {
  const settings: AutoSwitchSettings = { ...AUTO_SWITCH_DEFAULTS, enabled: true, policyAcceptedAt: 1, profileIds: ['max2', 'default', 'moss'] }
  const move = vi.fn(async (paneId: string, to: string) => { const p = panes.find((x) => x.paneId === paneId)!; p.accountProfileId = to; delete p.limitStopAt; return { ok: true } })
  const c = new AutoSwitchController({
    settings: () => settings, profiles: () => ['max2', 'default', 'moss'].map(prof), usable: () => true, quota: (id) => quota[id] ?? null,
    wallAt: () => null, panes: () => panes, move, resend: vi.fn(async () => true), notify: () => {}, now: () => 1_000_000,
  })
  return { c, move }
}
const idle = (paneId: string, over: Partial<AutoPane> = {}): AutoPane => ({ paneId, sessionId: `s-${paneId}`, title: paneId, accountProfileId: 'max2', state: 'idle', draft: false, ...over })

describe('688: an automatic move only for an agent stopped at its usage limit', () => {
  it('an idle agent on an account at 96 % is NOT moved (it can still work; a move loses its thinking)', async () => {
    const r = rig([idle('pm')], { max2: { usedMax: 96, observedAt: 1_000_000 }, default: { usedMax: 30, observedAt: 1_000_000 }, moss: { usedMax: 50, observedAt: 1_000_000 } })
    expect(await r.c.onReadings()).toEqual([])
    expect(r.move).not.toHaveBeenCalled()
  })
  it('nor when the account\'s wall is near', async () => {
    const r = rig([idle('pm')], { max2: { usedMax: 60, observedAt: 1_000_000 }, default: { usedMax: 30, observedAt: 1_000_000 } })
    expect(await r.c.evaluate('max2')).toBeNull()
    expect(r.move).not.toHaveBeenCalled()
  })
  it('an agent stopped at its limit IS moved, to the account with the most room; the idle one beside it stays', async () => {
    const r = rig([idle('pm'), idle('stopped', { limitStopAt: 999_000 })], { max2: { usedMax: 100, observedAt: 1_000_000 }, default: { usedMax: 30, observedAt: 1_000_000 }, moss: { usedMax: 50, observedAt: 1_000_000 } })
    const batches = await r.c.onReadings()
    expect(batches.map((b) => [b.fromId, b.toId, b.paneIds])).toEqual([['max2', 'default', ['stopped']]])
    expect(r.move).toHaveBeenCalledTimes(1)
    expect(r.move).toHaveBeenCalledWith('stopped', 'default', 'auto-limit')
  })
  it('a StopFailure on the limit moves that agent alone', async () => {
    const r = rig([idle('pm'), idle('failed')], { max2: { usedMax: 90, observedAt: 1_000_000 }, default: { usedMax: 30, observedAt: 1_000_000 } })
    const batch = await r.c.onStopFailure('s-failed', 'usage_limit')
    expect(batch?.paneIds).toEqual(['failed'])
  })
  it('a stop the account has since recovered from (a later reading under the threshold) moves nothing', async () => {
    const r = rig([idle('stale', { limitStopAt: 500_000 })], { max2: { usedMax: 20, observedAt: 1_000_000 }, default: { usedMax: 30, observedAt: 1_000_000 } })
    expect(await r.c.onReadings()).toEqual([])
    expect(r.move).not.toHaveBeenCalled()
  })
  it('placement is unchanged: a NEW agent is still routed off an account at the threshold (placement is not a move)', () => {
    const r = rig([], { max2: { usedMax: 96, observedAt: 1_000_000 }, default: { usedMax: 30, observedAt: 1_000_000 } })
    expect(r.c.routeNewAgent('max2')).toBe('default')
  })
})
