/** 594 (founder, 7 Nov 13:52 Bucharest, via the haven planner): Workspace refused new work for panes on the builders'
 *  account (Claude MAX2, 10 % of its week left) while "Default Claude (previous account)" had 91 % left on a fresh
 *  reading. Its budget model had 4 of the 6 intervals it needs (confidence none), so its token burn had no budget to
 *  size it, its gauge had no 60-minute rate, and the fleet hold called its room "unproven". Numbers from the app's
 *  telemetry (context-caps.jsonl, 11:48–11:50Z) and `workspace.accounts.capacity` at 12:31Z. This file uses only the
 *  host and `fleetRoom`, which the base has too, so it runs RED on de232493. */
import { describe, expect, it } from 'vitest'
import { DEFAULT_CONTEXT_CAPS } from '../../../shared/context-caps'
import { ContextCapsHost, type AccountFacts, type CapsState, type ContextCapsDeps } from './host'
import { fleetRoom, type AccountBlocker } from './fleet-hold'

const T0 = 1_794_050_000_000
const H = 3600_000
const MIN = 60_000
const acct = (id: string, label: string, over: Partial<AccountFacts>): AccountFacts => ({ id, label, tokensLeft: null, tokensPerHour: null, hoursToReset: null, wallAt: null, weekLeftPercent: null, pctPerHour: null, resetsAt: null, ...over })

/** The builders' account: 10 % left, its tokens project 400 % of that before its reset in 79.2 h → tight, 30 points short. */
const builders = acct('acct_w4n8c2pd', 'Claude MAX2', { weekLeftPercent: 10, budgetTokens: 53_983_923, tokensLeft: 5_398_392, tokensPerHour: 272_646, pctPerHour: 0, hoursToReset: 79.2, resetsAt: T0 + 79.2 * H, readingAt: T0 - 4 * MIN, budgetIntervals: 10 })
/** The account with room: 91 % on a reading two minutes old, a budget with 4 of 6 intervals, tokens burning, no gauge rate. */
const fresh = acct('acct_q7m2k9xz', 'Default Claude (previous account)', { weekLeftPercent: 91, budgetTokens: null, budgetIntervals: 4, tokensLeft: null, tokensPerHour: 70_044_654, pctPerHour: null, hoursToReset: 159, resetsAt: T0 + 159 * H, readingAt: T0 - 2 * MIN })
/** Tight itself (106 % projected, 52 % left), so it never covers. */
const previousMax = acct('acct_ndv5k5nc', 'Claude MAX2 (previous account)', { weekLeftPercent: 52, budgetTokens: 916_528_679, tokensLeft: 476_594_913, tokensPerHour: 4_440_000, pctPerHour: 2.36, hoursToReset: 113.8, resetsAt: T0 + 113.8 * H, readingAt: T0 - MIN, budgetIntervals: 30 })
const alexmo = acct('acct_unjb9hnr', 'alexmo', { weekLeftPercent: 0, hoursToReset: 81.7, resetsAt: T0 + 81.7 * H, readingAt: T0 - 14 * MIN })
const STOPPED: AccountBlocker = { code: 'limit-stop', words: 'was stopped at its usage limit, and no reading since says it has room' }

function host(accounts: AccountFacts[], blockers: Record<string, AccountBlocker> = { acct_unjb9hnr: STOPPED }) {
  const holds = new Map<string, string | null>()
  const events: Array<Record<string, unknown>> = []
  let state: CapsState | null = null
  const deps: ContextCapsDeps = {
    now: () => T0,
    caps: () => DEFAULT_CONTEXT_CAPS, setCaps: () => {},
    usage: async () => new Map(), panes: () => [], contextWindow: () => null, openWork: async () => new Map(),
    compact: async () => 'typed', ask: async () => 'typed', handoffPath: () => '/h.md', noteStat: () => null, paneBound: async () => [],
    rotationCard: async () => null, lanes: () => [],
    account: (id) => accounts.find((a) => a.id === id) ?? null,
    accounts: () => accounts,
    notify: async () => 'delivered', printInPane: () => {}, readHandoff: () => null, transcriptPath: async () => null,
    rotate: async () => ({ ok: false, error: 'no' }), ticker: () => {}, wallCard: async () => null, withdrawCard: () => {},
    setPause: () => {},
    setLaneHold: (id, on, why) => { holds.set(id, on ? why : null) },
    accountBlockers: () => new Map(Object.entries(blockers)),
    rolePackPath: () => null, telemetry: (e) => { events.push(e) },
    loadState: () => state, saveState: (s) => { state = JSON.parse(JSON.stringify(s)) }, inbox: () => {}, liveRotation: () => false,
  }
  return { h: new ContextCapsHost(deps), holds, events }
}

describe('594 · a fresh, unmodelled account with room is not empty', () => {
  it('7 Nov: 91 % left on a fresh reading, budget 4 of 6 intervals → it covers the builders\' 30-point shortfall', async () => {
    const { h, holds, events } = host([fresh, builders, previousMax, alexmo])
    await h.tick()
    expect(h.accountLevels().find((a) => a.id === builders.id)).toMatchObject({ level: 'tight', laneHold: false, laneCover: fresh.label })
    expect(holds.get(builders.id)).toBeNull()
    const cover = events.find((e) => e.event === 'fleet-cover' && e.account === builders.id)
    expect(cover).toMatchObject({ by: fresh.id, words: 'has 91 % left; its burn is not measured yet (its budget has 4 of the 6 intervals it needs), so its gauge counts: 71.0 points above the 20 % floor' })
  })

  it('lanes start against that room (525\'s reservations unchanged), and the one that does not fit is told where to move', async () => {
    // Without the other tight account: 71 − 30 shortfall = 41; one lane on an account with no agents reserves its whole
    // projected use (525: 400 % of 10 = 40 points), so one lane starts and the next is refused, naming the move.
    const { h } = host([fresh, builders, alexmo])
    await h.tick()
    const admit = (id: string, owner: string) => (h.admitLane as (id: string, owner?: string | null) => string | null)(id, owner)
    expect(admit(builders.id, 'pane-owner-1')).toBeNull()
    const refused = admit(builders.id, 'pane-owner-2')
    expect(refused).toMatch(/one more lane needs 40\.0 of its points, 1\.0 are free\); clears when a lane's reservation ends in 60 min, or when Claude MAX2 resets in 79\.2 h\. Running lanes finish\. To start it now, move the lane's owner to Default Claude \(previous account\)/)
    expect(refused).toContain('workspace.agents.switchAccount({ paneId: "pane-owner-2", account: "acct_q7m2k9xz", when: "idle" })')
  })

  it('organisation names that differ (the "plan" 525 compares): the hold stays, and the refusal names the account and the one-step move', async () => {
    const b = { ...builders, plan: 'Org of the builders' }
    const f = { ...fresh, plan: 'Org of the default login' }
    const { h, holds } = host([f, b, { ...previousMax, plan: 'Org of the builders' }, alexmo])
    await h.tick()
    expect(holds.get(b.id)).toContain("Default Claude (previous account) has 91 % left; its burn is not measured yet (its budget has 4 of the 6 intervals it needs), so its gauge counts: 71.0 points above the 20 % floor; its plan (Org of the default login) is not Claude MAX2's (Org of the builders) and no token budget sizes the two")
    const refusal = (h.admitLane as (id: string, owner?: string | null) => string | null)(b.id, 'pane-owner-1')
    expect(refusal).toMatch(/^Claude MAX2 is tight: 400 % of what is left would be used before the reset in 79\.2 h; no other account has room/)
    expect(refusal).toContain('To start it now, move the lane\'s owner to Default Claude (previous account): it has 91 % of its week left on a fresh reading (its budget has 4 of the 6 intervals it needs, so its gauge counts), and its own lanes are not held. One step: workspace.agents.switchAccount({ paneId: "pane-owner-1", account: "acct_q7m2k9xz", when: "idle" }) puts one move card in front of the founder; create the lane again once the owner has moved.')
  })

  it('the floor and freshness: 20 % or less, an hour-old reading, no stamp or any blocker → no room on the gauge alone', () => {
    const end = T0 + 79.2 * H
    const at = (over: Partial<AccountFacts>) => fleetRoom({ ...fresh, ...over }, null, end, T0)
    expect(at({ weekLeftPercent: 20 })).toMatchObject({ room: false, words: 'has 20 % left; no burn reading, so its room is unproven; its gauge alone counts only above 20 %' })
    expect(at({ weekLeftPercent: 21 })).toMatchObject({ room: true, spare: 1 })
    expect(at({ readingAt: T0 - 61 * MIN })).toMatchObject({ room: false, words: 'has 91 % left; no burn reading, so its room is unproven' })
    expect(at({ readingAt: null }).room).toBe(false)
    expect(at({ readingAt: T0 + 5 * MIN }).room).toBe(false)
    expect(fleetRoom(fresh, { code: 'stale', words: 'has only a stale quota reading, which proves no room now' }, end, T0).room).toBe(false)
    expect(fleetRoom(fresh, { code: 'zero-five-hour', words: 'has 0 % of its five-hour window left' }, end, T0).room).toBe(false)
    // Its refill inside the window is not counted on the gauge path: 71 points, not 171.
    expect(fleetRoom({ ...fresh, resetsAt: T0 + 10 * H, hoursToReset: 10 }, null, end, T0)).toMatchObject({ room: true, spare: 71 })
  })

  it('the model keeps the burn: a measured gauge rate still decides, with or without a budget', () => {
    const end = T0 + 79.2 * H
    // 23.9 %/h (the same account at 12:31Z, once the fleet moved onto it): 2080 % of its 91 points before the window ends.
    expect(fleetRoom({ ...fresh, pctPerHour: 23.9 }, null, end, T0)).toMatchObject({ room: false, words: 'has 91 % left; would use 2080 % of that before then at 23.9 %/h by its gauge (its tokens burn too, with no budget to size them)' })
    // A measured zero gauge with no token burn still projects as before (measured room, all 91 points).
    expect(fleetRoom({ ...fresh, pctPerHour: 0, tokensPerHour: 0 }, null, end, T0)).toMatchObject({ room: true, spare: 91 })
  })

  it('a wall gets the move too; no account fit to take the work → the refusal is unchanged', async () => {
    const walled = acct('wall', 'walled', { weekLeftPercent: 0, hoursToReset: 30, resetsAt: T0 + 30 * H, readingAt: T0 - MIN })
    const admit = (h: ContextCapsHost, id: string, owner: string) => (h.admitLane as (id: string, owner?: string | null) => string | null)(id, owner)
    const ok = host([walled, fresh], {})
    await ok.h.tick()
    expect(admit(ok.h, 'wall', 'p1')).toMatch(/^walled is wall: the week is used up \(0 % left\); running lanes finish, no new lane starts on it\. To start it now, move the lane's owner to Default Claude \(previous account\)/)
    for (const [other, blockers] of [
      [{ ...fresh, weekLeftPercent: 15 }, {}],
      [fresh, { acct_q7m2k9xz: { code: 'terms', words: 'has a pane at Claude’s new-terms screen, waiting for the founder' } }],
      [{ ...fresh, readingAt: T0 - 2 * H }, {}],
      [{ ...previousMax }, {}],
    ] as Array<[AccountFacts, Record<string, AccountBlocker>]>) {
      const t = host([walled, other], blockers)
      await t.h.tick()
      expect(admit(t.h, 'wall', 'p1')).toBe('walled is wall: the week is used up (0 % left); running lanes finish, no new lane starts on it')
    }
  })
})
