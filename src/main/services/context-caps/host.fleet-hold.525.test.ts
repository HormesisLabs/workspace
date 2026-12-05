/** 525 (FOLLOWUPS 27 Oct 06:30): the capacity hold judged one account alone. alexmo was "tight, 141 % of what is left
 *  before reset in 17.7 h" while fixture-inbox refilled in 14.7 h, and the hold refused lanes.create all week. A
 *  tight account's hold now counts the fleet over its window, with 518's live blockers; the refusal names every account
 *  it counted and when it clears. */
import { describe, expect, it } from 'vitest'
import { DEFAULT_CONTEXT_CAPS } from '../../../shared/context-caps'
import { ContextCapsHost, LANE_RESERVE_MS, type AccountFacts, type CapsState, type ContextCapsDeps } from './host'
import { burnOf, fleetRoom, type AccountBlocker } from './fleet-hold'

const T0 = 1_700_000_000_000
const H = 3600_000
const acct = (id: string, over: Partial<AccountFacts>): AccountFacts => ({ id, label: id, tokensLeft: null, tokensPerHour: null, hoursToReset: null, wallAt: null, weekLeftPercent: null, pctPerHour: null, resetsAt: null, ...over })
/** alexmo on 27 Oct: 30 % left, burning 2.39 % of the week an hour, 17.7 h to its reset → 141 % projected = tight. */
const alexmo = acct('alexmo', { weekLeftPercent: 30, pctPerHour: 2.39, hoursToReset: 17.7, resetsAt: T0 + 17.7 * H })
const ZERO_WEEK: AccountBlocker = { code: 'zero-week', words: 'has 0 % of its week left' }

function host(accounts: AccountFacts[], blockers: Record<string, AccountBlocker> = {}, clock = { now: T0 }) {
  const holds = new Map<string, string | null>()
  const events: Array<Record<string, unknown>> = []
  let state: CapsState | null = null
  const deps: ContextCapsDeps = {
    now: () => clock.now,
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

describe('525 · the capacity hold counts the fleet over the held account\'s window', () => {
  it('one tight + one refilling before the tight one resets → no hold: lanes.create is allowed (the 27 Oct case)', async () => {
    const fixtureInbox = acct('fixture-inbox', { weekLeftPercent: 0, pctPerHour: 0, hoursToReset: 14.7, resetsAt: T0 + 14.7 * H })
    const { h, holds, events } = host([alexmo, fixtureInbox], { 'fixture-inbox': ZERO_WEEK })
    await h.tick()
    expect(h.accountLevels().find((a) => a.id === 'alexmo')).toMatchObject({ level: 'tight', laneHold: false })
    expect(holds.get('alexmo')).toBeNull()
    expect(events).toContainEqual(expect.objectContaining({ event: 'fleet-cover', account: 'alexmo', by: 'fixture-inbox' }))
    // The used-up account itself stays held: its own panes are paused at the wall.
    expect(holds.get('fixture-inbox')).toMatch(/is wall/)
  })

  it('one tight + one with room now (normal over the window) → no hold', async () => {
    const roomy = acct('roomy', { weekLeftPercent: 70, pctPerHour: 0.5, hoursToReset: 100, resetsAt: T0 + 100 * H })
    const { h, holds } = host([alexmo, roomy])
    await h.tick()
    expect(holds.get('alexmo')).toBeNull()
    expect(h.accountLevels().find((a) => a.id === 'alexmo')?.laneHold).toBe(false)
  })

  it('all blocked → refused, naming each account it counted and why, and when it clears', async () => {
    const accounts = [
      alexmo,
      acct('terms', { weekLeftPercent: 60, hoursToReset: 40 }),
      acct('signedout', { weekLeftPercent: 80, hoursToReset: 40 }),
      acct('stopped', { weekLeftPercent: 50, hoursToReset: 10 }),
      acct('unread', { weekLeftPercent: null, hoursToReset: 5 }),
    ]
    const { h, holds } = host(accounts, {
      terms: { code: 'terms', words: 'has a pane at Claude’s new-terms screen, waiting for the founder' },
      signedout: { code: 'signed-out', words: 'is not signed in' },
      stopped: { code: 'limit-stop', words: 'was stopped at its usage limit, and no reading since says it has room' },
    })
    await h.tick()
    const why = holds.get('alexmo')
    expect(why).toMatch(/^alexmo is tight: 141 % of what is left would be used before the reset in 17\.7 h; no other account has room before its reset in 17\.7 h/)
    expect(why).toContain('terms has a pane at Claude’s new-terms screen')
    expect(why).toContain('signedout is not signed in')
    expect(why).toContain('stopped was stopped at its usage limit')
    expect(why).toContain('unread has no quota reading')
    expect(why).toMatch(/clears when alexmo resets in 17\.7 h, or sooner when one of them can take work/)
    expect(h.accountLevels().find((a) => a.id === 'alexmo')?.laneHold).toBe(true)
  })

  it('the window decides: a refill after it is no room, and an account tight by itself never covers (r1 R3)', async () => {
    const late = acct('late', { weekLeftPercent: 0, hoursToReset: 20, resetsAt: T0 + 20 * H })
    const busy = acct('busy', { weekLeftPercent: 40, pctPerHour: 3, hoursToReset: 60, resetsAt: T0 + 60 * H })
    const five = acct('five', { weekLeftPercent: 90, hoursToReset: 30, resetsAt: T0 + 30 * H })
    const { h, holds } = host([alexmo, late, busy, five], { late: ZERO_WEEK, five: { code: 'zero-five-hour', words: 'has 0 % of its five-hour window left' } })
    await h.tick()
    const why = holds.get('alexmo')
    expect(why).toContain('late has 0 % of its week left; resets in 20.0 h, after the window')
    expect(why).toContain('busy is tight itself')
    expect(why).toContain('five has 0 % of its five-hour window left; resets in 30.0 h, after the window')
  })

  it('a week under 518\'s 10 % line is no room now, however idle; its refill inside the window still counts', async () => {
    const dregs = acct('dregs', { weekLeftPercent: 5, hoursToReset: 40, resetsAt: T0 + 40 * H })
    const held = host([alexmo, dregs])
    await held.h.tick()
    expect(held.holds.get('alexmo')).toContain('dregs has 5 % of its week left, under the 10 % line; resets in 40.0 h, after the window')
    const refilling = host([alexmo, acct('dregs', { weekLeftPercent: 5, pctPerHour: 0, hoursToReset: 6, resetsAt: T0 + 6 * H })])
    await refilling.h.tick()
    expect(refilling.holds.get('alexmo')).toBeNull()
  })

  it('a refill inside the window does not lift a blocker a reset cannot clear (terms screen, limit stop)', async () => {
    const soon = acct('soon', { weekLeftPercent: 0, hoursToReset: 3, resetsAt: T0 + 3 * H })
    const { h, holds } = host([alexmo, soon], { soon: { code: 'terms', words: 'has a pane at Claude’s new-terms screen, waiting for the founder' } })
    await h.tick()
    expect(holds.get('alexmo')).toContain('soon has a pane at Claude’s new-terms screen')
  })

  it('the hold changing is recorded once per change, not every tick', async () => {
    const fixtureInbox = acct('fixture-inbox', { weekLeftPercent: 0, pctPerHour: 0, hoursToReset: 14.7, resetsAt: T0 + 14.7 * H })
    const { h, events } = host([alexmo, fixtureInbox], { 'fixture-inbox': ZERO_WEEK })
    await h.tick(); await h.tick(); await h.tick()
    expect(events.filter((e) => e.event === 'fleet-cover' && e.account === 'alexmo')).toHaveLength(1)
  })
})

describe('525 · accountLevels names the account that covers new lanes (chip hover, Health)', () => {
  it('laneCover is the covering account\'s label while it covers, null while held', async () => {
    const fixtureInbox = acct('fixture-inbox', { weekLeftPercent: 0, pctPerHour: 0, hoursToReset: 14.7, resetsAt: T0 + 14.7 * H })
    const covered = host([alexmo, fixtureInbox], { 'fixture-inbox': ZERO_WEEK })
    await covered.h.tick()
    expect(covered.h.accountLevels().find((a) => a.id === 'alexmo')).toMatchObject({ laneHold: false, laneCover: 'fixture-inbox' })
    const held = host([alexmo])
    await held.h.tick()
    expect(held.h.accountLevels()[0]).toMatchObject({ laneHold: true, laneCover: null })
  })
})

describe('525 r1 (Kip G., tmp/reviews/525-r1/REVIEW.md)', () => {
  const END = T0 + 17.7 * H
  it('R1: a stale reading is no room now; only a weekly reset inside the window refills it', () => {
    const stale: AccountBlocker = { code: 'stale', words: 'has only a stale quota reading, which proves no room now' }
    const a = acct('a', { weekLeftPercent: 70, pctPerHour: 1, hoursToReset: 100, resetsAt: T0 + 100 * H })
    expect(fleetRoom(a, stale, END, T0)).toMatchObject({ room: false, words: 'has only a stale quota reading, which proves no room now; resets in 100.0 h, after the window' })
    expect(fleetRoom({ ...a, pctPerHour: 0, resetsAt: T0 + 5 * H }, stale, END, T0).room).toBe(true)
    expect(fleetRoom(a, { code: 'no-reading', words: 'has no quota reading' }, END, T0).room).toBe(false)
  })
  it('R2: an unknown burn proves no room; a measured zero does; the higher of gauge and tokens counts, and says so', () => {
    expect(burnOf(acct('x', { weekLeftPercent: 50 }))).toBeNull()
    expect(fleetRoom(acct('x', { weekLeftPercent: 50, hoursToReset: 40 }), null, END, T0)).toMatchObject({ room: false, words: 'has 50 % left; no burn reading, so its room is unproven' })
    expect(fleetRoom(acct('x', { weekLeftPercent: 50, pctPerHour: 0, hoursToReset: 40 }), null, END, T0).room).toBe(true)
    // 100 tokens/h against 100 tokens left = 50 %/h, above the gauge's 0: 885 % of what it has.
    expect(burnOf(acct('x', { weekLeftPercent: 50, pctPerHour: 0, tokensPerHour: 100, tokensLeft: 100 }))).toEqual({ pctPerHour: 50, basis: 'its tokens, above its gauge' })
    expect(fleetRoom(acct('x', { weekLeftPercent: 50, pctPerHour: 0, tokensPerHour: 100, tokensLeft: 100, hoursToReset: 40 }), null, END, T0).words).toBe('has 50 % left; would use 1770 % of that before then at 50.0 %/h by its tokens, above its gauge')
    expect(burnOf(acct('x', { weekLeftPercent: 50, pctPerHour: 0, tokensPerHour: 100, tokensLeft: null }))).toBeNull()
    expect(burnOf(acct('x', { weekLeftPercent: 50, pctPerHour: 2, tokensPerHour: 100, tokensLeft: null }))?.basis).toBe('its gauge (its tokens burn too, with no budget to size them)')
    expect(burnOf(acct('x', { weekLeftPercent: 50, pctPerHour: 2, tokensPerHour: 100, tokensLeft: 0 }))?.pctPerHour).toBe(Number.POSITIVE_INFINITY)
  })
  it('R3: one spare covers only the shortfalls it can pay for, each once (two tight accounts lacking 12.3 points each, 20 spare)', async () => {
    const tight2 = { ...alexmo, id: 'tight2', label: 'tight2' }
    const spare = acct('spare', { weekLeftPercent: 20, pctPerHour: 0, hoursToReset: 100, resetsAt: T0 + 100 * H })
    const t = host([alexmo, tight2, spare]); await t.h.tick()
    expect(t.holds.get('alexmo')).toBeNull()
    expect(t.holds.get('tight2')).toContain('spare has 20 % left; would use 0 % of that before then at 0.0 %/h by its gauge; 7.7 points of it are free over every window it already covers, short of the 12.3 points tight2 lacks')
  })
  it('R3a (recheck): a cover shared by two deadlines is charged against its room at each of them, earliest reset first', async () => {
    // Each lacks 12 points (10 % left, 2.2× projected); the cover has 30 and burns 1 point an hour: 27 by the first
    // reset (3 h: a tight level needs more than 2 h), 20 by the second (10 h). Both (24) fit the first window, not the second.
    const short = acct('short', { weekLeftPercent: 10, pctPerHour: 22 / 3, hoursToReset: 3, resetsAt: T0 + 3 * H })
    const long = acct('long', { weekLeftPercent: 10, pctPerHour: 2.2, hoursToReset: 10, resetsAt: T0 + 10 * H })
    const cover = acct('cover', { weekLeftPercent: 30, pctPerHour: 1, hoursToReset: 20, resetsAt: T0 + 20 * H })
    for (const order of [[long, short, cover], [short, long, cover]]) {
      const t = host(order); await t.h.tick()
      expect(t.holds.get('short')).toBeNull()
      expect(t.holds.get('long')).toContain('cover has 30 % left; would use 33 % of that before then at 1.0 %/h by its gauge; 8.0 points of it are free over every window it already covers, short of the 12.0 points long lacks')
    }
  })
  it('R3: a tight account never covers another, and plans known to differ are not compared in percent', async () => {
    const pro = acct('pro', { weekLeftPercent: 90, pctPerHour: 0, hoursToReset: 100, resetsAt: T0 + 100 * H, plan: 'Claude Pro' })
    const t = host([{ ...alexmo, plan: 'Claude Max' }, pro]); await t.h.tick()
    expect(t.holds.get('alexmo')).toContain("its plan (Claude Pro) is not alexmo's (Claude Max) and no token budget sizes the two")
    const sized = host([{ ...alexmo, plan: 'Claude Max', budgetTokens: 1000 }, { ...pro, budgetTokens: 100 }]); await sized.h.tick()
    // 12.3 of alexmo's points are 123 of pro's: more than its 90.
    expect(sized.holds.get('alexmo')).toContain('short of the 123.0 points alexmo lacks')
  })
  it('R3: lanes started between ticks reserve their share of the cover; when it is spent the next one is refused, and the reservation ends after an hour', async () => {
    const clock = { now: T0 }
    const fixtureInbox = acct('fixture-inbox', { weekLeftPercent: 0, pctPerHour: 0, hoursToReset: 14.7, resetsAt: T0 + 14.7 * H })
    const { h, holds } = host([alexmo, fixtureInbox], { 'fixture-inbox': ZERO_WEEK }, clock)
    await h.tick()
    // 100 refilled points − alexmo's 12.3 shortfall = 87.7; one lane (no agents on alexmo) = its whole projected 42.3.
    expect(h.admitLane('alexmo')).toBeNull()
    expect(h.admitLane('alexmo')).toBeNull()
    const refused = h.admitLane('alexmo')
    expect(refused).toMatch(/^alexmo is tight: 141 % .*the room fixture-inbox has before alexmo's reset is taken \(its shortfall and 2 lanes started since .*Z; one more lane needs 42\.3 of its points, 3\.1 are free\); clears when a lane's reservation ends in 60 min, or when alexmo resets in 17\.7 h\. Running lanes finish\.$/)
    expect(h.accountLevels().find((a) => a.id === 'alexmo')).toMatchObject({ laneHold: true, laneCover: null })
    // The reservations outlive the tick: 100 − 84.6 reserved still pays the 12.3 shortfall, and 3.1 stay free, so the
    // account is covered but a third lane is still refused.
    await h.tick()
    expect(holds.get('alexmo')).toBeNull()
    expect(h.admitLane('alexmo')).toMatch(/one more lane needs 42\.3 of its points, 3\.1 are free/)
    clock.now = T0 + LANE_RESERVE_MS + 1
    await h.tick()
    expect(holds.get('alexmo')).toBeNull()
    expect(h.admitLane('alexmo')).toBeNull()
    expect(h.admitLane('fixture-inbox')).toMatch(/is wall/)
    const calm = host([acct('calm', { weekLeftPercent: 80, pctPerHour: 0.1, hoursToReset: 50, resetsAt: T0 + 50 * H })])
    await calm.h.tick()
    expect(calm.h.admitLane('calm')).toBeNull()
  })
})
