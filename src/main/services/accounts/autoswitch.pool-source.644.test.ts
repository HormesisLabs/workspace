import { describe, expect, it, vi } from 'vitest'
import { AUTO_SWITCH_DEFAULTS, type AccountProfile, type AutoSwitchSettings } from '../../../shared/accounts'
import { AutoSwitchController, type AutoPane, type QuotaView } from './autoswitch'

/**
 * 644 (PM, 17 Nov): the founder's pool is [Default, MAX2] while many agents run on MAX2-previous and alexmo, which are
 * outside it. Does automatic moving take a limit-stopped pane OFF an account outside the pool (to Default, in the pool,
 * with room)? Measured on 338's controller: no. The pool bounds the source as well as the destination
 * (`exhausted` returns null for a non-member, so `evaluate` moves nothing and `reliefBlocker` says 'outside-group').
 */
const IDS = ['acct_default_claude', 'acct_w4n8c2pd', 'acct_ndv5k5nc', 'acct_unjb9hnr'] as const
const prof = (id: string): AccountProfile => ({ id, label: id, provider: 'claude', configDir: `/${id}`, createdAt: 0 })
// 688: these panes are stopped at their usage limit (the transcript's stop): only such a pane moves.
const pane = (paneId: string, account: string): AutoPane => ({ paneId, sessionId: `s-${paneId}`, title: paneId, accountProfileId: account, state: 'idle', draft: false, limitStopAt: 1 })

function founderRig(pool: string[]) {
  const now = 1_000_000
  const settings: AutoSwitchSettings = { ...AUTO_SWITCH_DEFAULTS, enabled: true, policyAcceptedAt: 1, profileIds: pool, thresholdPercent: 95 }
  // Default has room; MAX2 at 0 % used; both outside accounts are out.
  const quota: Record<string, QuotaView> = {
    acct_default_claude: { usedMax: 40, observedAt: now },
    acct_w4n8c2pd: { usedMax: 0, observedAt: now },
    acct_ndv5k5nc: { usedMax: 100, observedAt: now },
    acct_unjb9hnr: { usedMax: 100, observedAt: now },
  }
  const panes = [pane('on-prev', 'acct_ndv5k5nc'), pane('on-alexmo', 'acct_unjb9hnr')]
  const move = vi.fn(async (paneId: string, to: string) => {
    panes.find((p) => p.paneId === paneId)!.accountProfileId = to
    return { ok: true }
  })
  const notices: unknown[] = []
  const c = new AutoSwitchController({
    settings: () => settings,
    profiles: () => IDS.map(prof),
    usable: () => true,
    quota: (id) => quota[id] ?? null,
    panes: () => panes,
    move,
    resend: async () => false,
    notify: (n) => notices.push(n),
    now: () => now,
  })
  return { c, move, notices, panes }
}

describe('644: the automatic-moves pool bounds the source account, not only the target', () => {
  it('founder pool [Default, MAX2]: a pane limit-stopped on MAX2-previous or alexmo is never moved, though Default has room', async () => {
    const r = founderRig(['acct_default_claude', 'acct_w4n8c2pd'])
    // The StopFailure hook path (limit hit in the pane) and the readings path (100 % on its account).
    expect(await r.c.onStopFailure('s-on-prev', 'rate_limit')).toBeNull()
    expect(await r.c.onStopFailure('s-on-alexmo', 'usage_limit')).toBeNull()
    expect(await r.c.onReadings()).toEqual([])
    expect(await r.c.evaluate('acct_ndv5k5nc')).toBeNull()
    expect(r.c.exhausted('acct_ndv5k5nc')).toBeNull()
    expect(r.move).not.toHaveBeenCalled()
    expect(r.notices).toEqual([]) // not even the "no headroom" toast: an outside account is simply not watched
    // The limit-stop notice is told why (limit-stop-host.ts noReliefWhy 'outside-group').
    expect(r.c.reliefBlocker('acct_ndv5k5nc', 'on-prev')).toBe('outside-group')
    expect(r.c.reliefBlocker('acct_unjb9hnr', 'on-alexmo')).toBe('outside-group')
    // The destination is fine: Default is the pick for any pool member that runs out.
    expect(r.c.pickTarget('acct_w4n8c2pd')?.id).toBe('acct_default_claude')
  })

  it('with both accounts added to the pool (card 9c55cde1, 14 Nov), the same stops move to the pool account with most room', async () => {
    const r = founderRig([...IDS])
    const batch = await r.c.onStopFailure('s-on-prev', 'rate_limit')
    expect(batch?.toId).toBe('acct_w4n8c2pd') // MAX2 at 0 % used beats Default at 40 %
    expect(r.move).toHaveBeenCalledWith('on-prev', 'acct_w4n8c2pd', 'auto-limit')
    expect(r.c.reliefBlocker('acct_unjb9hnr', 'on-alexmo')).toBeNull()
  })
})
