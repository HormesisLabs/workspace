import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { AUTO_SWITCH_DEFAULTS, DEFAULT_CLAUDE_ACCOUNT_ID, type AccountProfile, type AutoSwitchSettings } from '../../../shared/accounts'
import { AutoSwitchController, agentAutoSwitchPatchAllowed, type AutoPane, type QuotaView } from './autoswitch'
import { AccountStore } from './profiles'

/**
 * 652 (founder card 24be0dbd, 18 Nov): automatic moves cover ALL signed-in accounts when the founder ticks
 * "All signed-in accounts". The source gate (`exhausted`, 644's POOL-MEASURE: autoswitch.ts `inGroup`) and the target
 * pool (`pickTarget`) then take every account; the 10 % floor, fresh readings and headroom order still apply.
 */
const TICKED = ['acct_default_claude', 'acct_w4n8c2pd']
const IDS = [...TICKED, 'acct_ndv5k5nc', 'acct_unjb9hnr', 'acct_fresh0001', 'acct_floor0001', 'acct_signout1'] as const
const prof = (id: string): AccountProfile => ({ id, label: id, provider: 'claude', configDir: `/${id}`, createdAt: 0 })
// 688: these panes are stopped at their usage limit (the transcript's stop): only such a pane moves.
const pane = (paneId: string, account: string): AutoPane => ({ paneId, sessionId: `s-${paneId}`, title: paneId, accountProfileId: account, state: 'idle', draft: false, limitStopAt: 1 })

function rig(allAccounts: boolean) {
  const now = 1_000_000
  const settings: AutoSwitchSettings = { ...AUTO_SWITCH_DEFAULTS, enabled: true, policyAcceptedAt: 1, profileIds: TICKED, thresholdPercent: 95, allAccounts }
  const quota: Record<string, QuotaView> = {
    acct_default_claude: { usedMax: 40, observedAt: now }, // ticked, 60 % left
    acct_w4n8c2pd: { usedMax: 70, observedAt: now }, // ticked, 30 % left
    acct_ndv5k5nc: { usedMax: 100, observedAt: now }, // NOT ticked: the pane's account, at its limit
    acct_unjb9hnr: { usedMax: 100, observedAt: now }, // NOT ticked, also out
    acct_fresh0001: { usedMax: 15, observedAt: now }, // NOT ticked: the most room (85 % left)
    acct_floor0001: { usedMax: 92, observedAt: now }, // NOT ticked: 8 % left, under the 10 % floor (not exhausted at 95)
    acct_signout1: { usedMax: 0, observedAt: now }, // NOT ticked: most room of all, but signed out
  }
  const panes = [pane('limit-stopped', 'acct_ndv5k5nc')]
  const move = vi.fn(async (paneId: string, to: string) => {
    panes.find((p) => p.paneId === paneId)!.accountProfileId = to
    return { ok: true }
  })
  const notices: unknown[] = []
  const c = new AutoSwitchController({
    settings: () => settings,
    profiles: () => IDS.map(prof),
    usable: (p) => p.id !== 'acct_signout1',
    quota: (id) => quota[id] ?? null,
    panes: () => panes,
    move,
    resend: async () => false,
    notify: (n) => notices.push(n),
    now: () => now,
  })
  return { c, move, notices, quota, settings }
}

describe('652: "All signed-in accounts" widens the automatic-moves group to every account', () => {
  it("on: a limit-stopped pane on a non-ticked account moves to the signed-in account with the most room, above the 10 % floor", async () => {
    const r = rig(true)
    expect(r.c.reliefBlocker('acct_ndv5k5nc', 'limit-stopped')).toBeNull()
    const batch = await r.c.onStopFailure('s-limit-stopped', 'usage_limit')
    // Not the signed-out account (0 % used), not a ticked one: the non-ticked account with 85 % left.
    expect(batch?.toId).toBe('acct_fresh0001')
    expect(r.move).toHaveBeenCalledWith('limit-stopped', 'acct_fresh0001', 'auto-limit')
  })

  it('off: the same pane stays where it is and the notice says the account is outside the group', async () => {
    const r = rig(false)
    expect(await r.c.onStopFailure('s-limit-stopped', 'usage_limit')).toBeNull()
    expect(await r.c.onReadings()).toEqual([])
    expect(r.move).not.toHaveBeenCalled()
    expect(r.c.reliefBlocker('acct_ndv5k5nc', 'limit-stopped')).toBe('outside-group')
    // And the target pool stays the ticked accounts: Default (60 % left), never the non-ticked 85 %.
    expect(r.c.pickTarget('acct_w4n8c2pd')?.id).toBe('acct_default_claude')
  })

  it('on: fresh readings alone move the pane too (onReadings walks every account, not only the ticked ones)', async () => {
    const r = rig(true)
    const batches = await r.c.onReadings()
    expect(batches.map((b) => [b.fromId, b.toId])).toEqual([['acct_ndv5k5nc', 'acct_fresh0001']])
  })

  it('on: the floor and the fresh-reading rule still hold: no account with a fresh reading above 10 % left → nothing moves', async () => {
    const r = rig(true)
    r.quota.acct_default_claude.usedMax = 95 // exhausted
    r.quota.acct_w4n8c2pd.usedMax = 91 // 9 % left: under the floor
    delete (r.quota as Record<string, QuotaView>).acct_fresh0001 // unknown: never headroom
    expect(r.c.pickTarget('acct_ndv5k5nc')).toBeNull()
    expect(await r.c.onStopFailure('s-limit-stopped', 'usage_limit')).toBeNull()
    expect(r.move).not.toHaveBeenCalled()
    expect(r.notices).toEqual([{ kind: 'no-headroom', fromLabel: 'acct_ndv5k5nc', reason: 'auto-limit' }])
  })

  it('on with fewer than two ticks is still active (the group is every account)', async () => {
    const r = rig(true)
    r.settings.profileIds = []
    expect((await r.c.onStopFailure('s-limit-stopped', 'usage_limit'))?.toId).toBe('acct_fresh0001')
  })
})

describe('652: the setting is the founder\'s, behind the usage-terms notice', () => {
  const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-652-all-accounts-')))
  let n = 0
  const store = () => { n++; return new AccountStore({ file: () => join(dir, `profiles-${n}.json`), accountsRoot: () => join(dir, `accounts-${n}`) }) }

  it('refuses "all" before the notice is accepted, and keeps the existing acceptance once it is', () => {
    const s = store()
    expect(() => s.setAutoSwitch({ allAccounts: true })).toThrow(/usage-terms notice/)
    expect(s.autoSwitch().allAccounts).toBeFalsy()
    s.setAutoSwitch({ allAccounts: true, acceptPolicy: true }, 5)
    expect(s.autoSwitch()).toMatchObject({ allAccounts: true, policyAcceptedAt: 5 })
    // Enabling no longer needs two ticks: the group is every account.
    expect(s.setAutoSwitch({ enabled: true, profileIds: [DEFAULT_CLAUDE_ACCOUNT_ID] })).toMatchObject({ enabled: true, allAccounts: true })
    // Turning "all" off with one tick while moves are on is refused (the ticked group needs two).
    expect(() => s.setAutoSwitch({ allAccounts: false })).toThrow(/at least two accounts/)
  })

  it('survives a restart only with the notice on record', () => {
    const file = join(dir, 'persist.json')
    const s = new AccountStore({ file: () => file, accountsRoot: () => join(dir, 'persist-acc') })
    s.setAutoSwitch({ allAccounts: true, acceptPolicy: true }, 7)
    expect(new AccountStore({ file: () => file, accountsRoot: () => join(dir, 'persist-acc') }).autoSwitch().allAccounts).toBe(true)
  })

  it('an agent (API/MCP) can never set it', () => {
    expect(agentAutoSwitchPatchAllowed({ allAccounts: true })).toBe(false)
    expect(agentAutoSwitchPatchAllowed({ enabled: false, allAccounts: true })).toBe(false)
  })
})
