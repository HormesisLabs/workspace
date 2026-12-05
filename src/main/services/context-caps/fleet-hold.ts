import { LEVEL_TIGHT_SHARE, type CapacityLevel, type CapacityLevelVerdict } from '../../../shared/capacity-levels'
import { CAPACITY_STALE_MS } from '../../../shared/capacity-gauge'
import { LOW_QUOTA_PERCENT } from '../accounts/account-headroom'
import { BUDGET_THRESHOLDS } from '../accounts/capacity'
import type { AccountFacts } from './host'

/**
 * 525: the WIP hold of a TIGHT account counts the fleet (FOLLOWUPS 27 Oct 06:30: alexmo "tight, 141 % of what is left
 * before reset in 17.7 h" held every lane all week while fixture-inbox refilled in 14.7 h). Over the held
 * account's window (now → its weekly reset) another account has room when its MEASURED burn stays under what it has:
 * its % left now plus a full week if its own reset falls inside the window. Its live blockers are 518's
 * (accounts/routing-host `liveAccountBlockers`): a fresh 0 % window, a week under the 10 % line or a STALE reading means
 * no room now (r1 R1: an old reading proves nothing; only the scheduled weekly reset inside the window refills it); a
 * limit stop, a sign-in or terms screen, signed out or no reading means none at all (a reset clears none of them).
 *
 * r1 R2: an unknown burn is no proof of room, and when the gauge and the tokens disagree the higher burn counts.
 * r1 R3: room is spent once. `planFleetHolds` charges each tight account's shortfall (points it lacks before its reset)
 * to ONE account with room, in comparable units (weighted tokens when both budgets are known; percent points only when
 * the plans are not known to differ), so two tight accounts never both lean on the same 20 points. What is left on a
 * cover is what lanes admitted between ticks may reserve (host `admitLane`). Tight accounts never cover. A WALL keeps its
 * own hold (its panes are paused). Pure: facts in, words out.
 */

/** A live blocker of an account, as routing-host words it ("has a pane at Claude's new-terms screen"). */
export interface AccountBlocker { code: string; words: string }

/** Blockers that say "no room now" but not "none in the window": 518's fresh zero windows, and a stale reading. */
const ZERO_NOW = new Set(['zero-week', 'zero-five-hour', 'stale'])

/** `spare`: points of its OWN week it has left over the window after its own burn (0 without room). */
export interface FleetRoom { id: string; label: string; room: boolean; words: string; spare: number }
/** `deficit`: points of the held account's week it lacks before its reset; `factor` turns them into the cover's points;
 *  `laneCost`: one lane's share of the held account's projected use (its points), what an admitted lane reserves. */
export interface FleetHold { hold: string | null; cover: FleetRoom | null; rooms: FleetRoom[]; deficit: number; factor: number; laneCost: number; label: string; why: string; resetAt: number | null }
export interface FleetPlan { holds: Map<string, FleetHold>; remaining: Map<string, number> }

const H = 3600_000
const h = (x: number): string => `${x.toFixed(1)} h`
const pct = (x: number): string => `${Math.round(x * 100)} %`
const pts = (x: number): string => `${x.toFixed(1)} points`

export function resetOf(a: AccountFacts, now: number): number | null {
  return a.resetsAt ?? (a.hoursToReset !== null ? now + a.hoursToReset * H : null)
}

/** The account's burn in % of its week per hour and what it rests on; null = unknown (no reading proves a rate). A
 *  measured zero is a rate. The gauge's 60-min rate and the tokens' share of what is left: the higher one counts; a
 *  token burn with no budget to size it only confirms a positive gauge, it never lets a zero stand. */
export function burnOf(a: AccountFacts): { pctPerHour: number; basis: string } | null {
  const gauge = a.pctPerHour != null ? Math.max(0, a.pctPerHour) : null
  let tokens: number | 'unsized' | null = null
  if (a.tokensPerHour !== null) {
    if (a.tokensPerHour <= 0) tokens = 0
    else if (a.tokensLeft !== null && a.tokensLeft <= 0) tokens = Number.POSITIVE_INFINITY
    else if (a.tokensLeft !== null && a.weekLeftPercent !== null && a.weekLeftPercent > 0) tokens = (a.tokensPerHour / a.tokensLeft) * a.weekLeftPercent
    else tokens = 'unsized'
  }
  if (tokens === 'unsized') return gauge !== null && gauge > 0 ? { pctPerHour: gauge, basis: 'its gauge (its tokens burn too, with no budget to size them)' } : null
  if (gauge === null && tokens === null) return null
  if (tokens === null) return { pctPerHour: gauge!, basis: 'its gauge' }
  if (gauge === null) return { pctPerHour: tokens, basis: 'its tokens' }
  if (tokens > gauge) return { pctPerHour: tokens, basis: 'its tokens, above its gauge' }
  return { pctPerHour: gauge, basis: tokens < gauge ? 'its gauge, above its tokens' : 'its gauge and tokens' }
}

const rateWords = (b: { pctPerHour: number; basis: string }): string => Number.isFinite(b.pctPerHour) ? `at ${b.pctPerHour.toFixed(1)} %/h by ${b.basis}` : 'its token budget is spent'

/**
 * 594 (founder, 7 Nov 13:52 Bucharest): "Default Claude (previous account)" had 91 % of its week left on a fresh reading,
 * but its budget model had 4 of the 6 intervals it needs, so its token burn had no budget to size it, its gauge had no
 * 60-minute rate, `burnOf` was null and the hold called its room "unproven": a fresh, unmodelled account counted as
 * empty while the builders' account sat at 10 %. When the burn is not measured, the provider's own week gauge counts,
 * but only the points above this floor, and only on a reading that is fresh (taken within CAPACITY_STALE_MS, nothing
 * blocks the account).
 *
 * Why 20: the room counted ends 10 points above LOW_QUOTA_PERCENT (10), the line under which moves, placement and the
 * move gate refuse an account, so a cover spent to its floor is still a legal move target. The 10 points are the margin
 * for the burn the model has not measured: the gauge path lasts only until two readings inside an hour show the gauge
 * moving (a positive rate; then the measured burn decides, as before; a flat gauge means under a point in that hour), and
 * a reading older than CAPACITY_STALE_MS is a `stale` blocker. Its refill is
 * not counted (no burn to weigh the window with). The model keeps the burn and wall estimates; nothing here changes them.
 */
export const GAUGE_ROOM_FLOOR_PERCENT = 20

/** 594: when the week % the facts use was observed (`AccountFacts.readingAt`), from the source that gave it: the capacity
 *  snapshot's gauge first, else the session reading. A stale reading, or a reset inferred since (the % is then a guess),
 *  is no reading. An older snapshot keeps its reading's true stamp; `freshReading` ages it against the tick's clock. */
export function weekReadingAt(
  cap: { weekLeftPercent: number | null; gauge?: { observedAt: number | null; stale: boolean; weekResetSince: number | null } } | null,
  session: { weekLeftPercent: number | null; stale: boolean; observedAt: number | null } | null,
): number | null {
  if (cap?.weekLeftPercent != null) { const g = cap.gauge; return g && !g.stale && g.weekResetSince === null ? g.observedAt : null }
  return session?.weekLeftPercent != null && !session.stale ? session.observedAt : null
}

/** The week % left comes from a provider reading taken within CAPACITY_STALE_MS of `now` (`readingAt`); a stamp more than
 *  a minute in the future (a skewed clock) proves nothing. */
export function freshReading(a: AccountFacts, now: number): boolean {
  return a.readingAt != null && now - a.readingAt <= CAPACITY_STALE_MS && a.readingAt <= now + 60_000
}

/** Why the model has no burn for it, in the founder's words ("its budget has 4 of the 6 intervals it needs"). */
function unmeasuredWords(a: AccountFacts): string {
  if (a.budgetTokens == null) return a.budgetIntervals != null ? `its budget has ${a.budgetIntervals} of the ${BUDGET_THRESHOLDS.minIntervals} intervals it needs` : 'it has no budget yet'
  return 'its burn has no reading yet'
}

/** 594: room on the gauge alone, for an account whose burn the model has not measured; null when the gauge cannot count. */
function gaugeRoom(o: AccountFacts, blocker: AccountBlocker | null, now: number): { spare: number; words: string } | null {
  if (blocker || o.weekLeftPercent === null || !freshReading(o, now)) return null
  const spare = o.weekLeftPercent - GAUGE_ROOM_FLOOR_PERCENT
  if (spare <= 0) return null
  return { spare, words: `its burn is not measured yet (${unmeasuredWords(o)}), so its gauge counts: ${pts(spare)} above the ${GAUGE_ROOM_FLOOR_PERCENT} % floor` }
}

/** Whether `o` has room over the window that ends at `end` (null = the held account's reset is unknown: no room). */
export function fleetRoom(o: AccountFacts, blocker: AccountBlocker | null, end: number | null, now: number): FleetRoom {
  const out = (room: boolean, words: string, spare = 0): FleetRoom => ({ id: o.id, label: o.label, room, words, spare })
  if (blocker && !ZERO_NOW.has(blocker.code)) return out(false, blocker.words)
  if (o.weekLeftPercent === null) return out(false, 'has no quota reading')
  if (end === null) return out(false, 'cannot be weighed: the held account\'s reset is unknown')
  const reset = resetOf(o, now)
  const refills = reset !== null && reset > now && reset <= end
  const low = !blocker && o.weekLeftPercent < LOW_QUOTA_PERCENT
  const left = blocker || low ? 0 : o.weekLeftPercent
  const has = left + (refills ? 100 : 0)
  const refill = refills ? `; refills in ${h((reset! - now) / H)}` : ''
  const nowWords = blocker ? blocker.words : low ? `has ${o.weekLeftPercent} % of its week left, under the ${LOW_QUOTA_PERCENT} % line` : `has ${left} % left`
  if (has <= 0) return out(false, `${nowWords}${reset !== null && reset > now ? `; resets in ${h((reset - now) / H)}, after the window` : ''}`)
  const burn = burnOf(o)
  if (!burn) {
    const gauge = gaugeRoom(o, blocker, now)
    if (gauge) return out(true, `${nowWords}; ${gauge.words}`, gauge.spare)
    const under = !blocker && !low && freshReading(o, now) ? `; its gauge alone counts only above ${GAUGE_ROOM_FLOOR_PERCENT} %` : ''
    return out(false, `${nowWords}${refill}; no burn reading, so its room is unproven${under}`)
  }
  const use = burn.pctPerHour * Math.max(0, (end - now) / H)
  const share = use / has
  const words = `${nowWords}${refill}; would use ${Number.isFinite(share) ? pct(share) : 'more than all'} of that before then ${rateWords(burn)}`
  return share < LEVEL_TIGHT_SHARE ? out(true, words, has - use) : out(false, words)
}

/** How many of `o`'s points one of `held`'s is: by weighted tokens when both budgets are known; 1 when the plans are not
 *  known to differ; null when they differ and no budget sizes them (no cover). */
export function pointsFactor(held: AccountFacts, o: AccountFacts): number | null {
  if (held.budgetTokens && o.budgetTokens) return held.budgetTokens / o.budgetTokens
  if (held.plan && o.plan && held.plan !== o.plan) return null
  return 1
}

/** Points of its week the tight account lacks before its reset, from its own verdict; Infinity when not measurable. */
function deficitOf(a: AccountFacts, v: CapacityLevelVerdict): { deficit: number; projected: number } {
  const share = v.projectedShare
  const leftPts = a.weekLeftPercent ?? (a.tokensLeft !== null && a.budgetTokens ? (a.tokensLeft / a.budgetTokens) * 100 : null)
  if (share === null || !Number.isFinite(share) || leftPts === null) return { deficit: Number.POSITIVE_INFINITY, projected: Number.POSITIVE_INFINITY }
  return { deficit: Math.max(0, (share - 1) * leftPts), projected: share * leftPts }
}

export interface TightAccount { account: AccountFacts; verdict: CapacityLevelVerdict; agents: number }

/** One tick's fleet decision for every TIGHT account, earliest reset first: each shortfall is charged to one account
 *  with room and never charged twice; `reserved` = points (of each cover) lanes admitted earlier still hold. r1 recheck
 *  R3a (Kip G.): a cover's room is a different number at each held account's reset (its own burn runs on; its refill
 *  lands at its reset), so every charge on it, and every reservation, must fit inside its room at EACH of the deadlines
 *  it covers: the smallest of those rooms bounds the sum (as if all of it were spent by the earliest; conservative).
 *  `remaining` = what each charged cover has left under that bound for lanes admitted before the next tick. */
export function planFleetHolds(tight: TightAccount[], accounts: AccountFacts[], blockers: ReadonlyMap<string, AccountBlocker>, reserved: ReadonlyMap<string, number>, now: number): FleetPlan {
  const tightIds = new Set(tight.map((t) => t.account.id))
  const remaining = new Map<string, number>()
  const holds = new Map<string, FleetHold>()
  /** Per cover: the charges on it (need in its points) and each one's deadline (the held account's reset). */
  const charged = new Map<string, Array<{ need: number; deadline: number }>>()
  const roomAt = (o: AccountFacts, deadline: number): number => fleetRoom(o, blockers.get(o.id) ?? null, deadline, now).spare
  const ordered = [...tight].sort((x, y) => (resetOf(x.account, now) ?? Number.POSITIVE_INFINITY) - (resetOf(y.account, now) ?? Number.POSITIVE_INFINITY))
  for (const { account: held, verdict: v, agents } of ordered) {
    const end = resetOf(held, now)
    const { deficit, projected } = deficitOf(held, v)
    const rooms = accounts.filter((o) => o.id !== held.id).map((o) => tightIds.has(o.id)
      ? { id: o.id, label: o.label, room: false, words: 'is tight itself', spare: 0 }
      : fleetRoom(o, blockers.get(o.id) ?? null, end, now))
    let cover: FleetRoom | null = null, factor = 1
    for (const r of rooms) {
      if (!r.room) continue
      const o = accounts.find((x) => x.id === r.id)!
      const k = pointsFactor(held, o)
      if (k === null) { r.room = false; r.words += `; its plan (${o.plan}) is not ${held.label}'s (${held.plan}) and no token budget sizes the two`; continue }
      const prior = charged.get(o.id) ?? []
      const spent = prior.reduce((t, c) => t + c.need, 0) + (reserved.get(o.id) ?? 0)
      // Its room at every deadline it would then cover (this one is `r.spare`), the smallest bounding all of it.
      const bound = Math.min(r.spare, ...prior.map((c) => roomAt(o, c.deadline)))
      const left = Math.max(0, bound - spent)
      const need = deficit * k
      if (end !== null && Number.isFinite(need) && left >= need) {
        charged.set(o.id, [...prior, { need, deadline: end }])
        remaining.set(o.id, left - need)
        cover = r; factor = k; break
      }
      r.room = false
      r.words += Number.isFinite(need)
        ? `; ${pts(left)} of it ${spent > 0 || bound < r.spare ? 'are free over every window it already covers' : 'are free'}, short of the ${pts(need)} ${held.label} lacks`
        : `; ${held.label}'s shortfall cannot be measured`
    }
    const laneCost = Number.isFinite(projected) ? projected / Math.max(1, agents) : Number.POSITIVE_INFINITY
    const base = { cover, rooms, deficit, factor, laneCost, label: held.label, why: v.why, resetAt: end }
    if (cover) { holds.set(held.id, { ...base, hold: null }); continue }
    const window = end !== null ? ` before its reset in ${h(Math.max(0, end - now) / H)}` : ''
    const counted = rooms.length ? rooms.map((r) => `${r.label} ${r.words}`).join('; ') : 'it is the only account'
    const clears = end !== null ? `clears when ${held.label} resets in ${h(Math.max(0, end - now) / H)}, or sooner when one of them can take work` : `clears when a reading shows room on ${held.label} or another account`
    holds.set(held.id, { ...base, hold: `${held.label} is ${v.level}: ${v.why}; no other account has room${window} (${counted}); ${clears}. Running lanes finish.` })
  }
  return { holds, remaining }
}

/** 594: where a held account's lane owner can go so the lane starts: an account whose own lanes are not held. */
export interface MoveTarget { id: string; label: string; weekLeftPercent: number; level: CapacityLevel; measured: boolean; words: string }

/** 594: the account a lane owner on the held account `heldId` can move to so its lane starts at once: its own level is
 *  normal or watch (lanes there are not held), nothing blocks it, a fresh reading shows at least the gauge floor
 *  (GAUGE_ROOM_FLOOR_PERCENT) left, and a measured burn, if any, leaves it room until its reset. The most % left wins.
 *  Unlike a cover, a move needs no conversion of points: after it the work is the target's own. */
export function moveTargetFor(heldId: string, accounts: AccountFacts[], levels: ReadonlyMap<string, CapacityLevel>, blockers: ReadonlyMap<string, AccountBlocker>, now: number): MoveTarget | null {
  let best: MoveTarget | null = null
  for (const o of accounts) {
    if (o.id === heldId || blockers.has(o.id)) continue
    const level = levels.get(o.id)
    if (level !== 'normal' && level !== 'watch') continue
    if (o.weekLeftPercent === null || o.weekLeftPercent < GAUGE_ROOM_FLOOR_PERCENT || !freshReading(o, now)) continue
    const burn = burnOf(o)
    const reset = resetOf(o, now)
    if (burn && reset !== null && reset > now && !(burn.pctPerHour * ((reset - now) / H) < o.weekLeftPercent)) continue
    const words = burn ? `has ${o.weekLeftPercent} % of its week left, ${rateWords(burn)}` : `has ${o.weekLeftPercent} % of its week left on a fresh reading (${unmeasuredWords(o)}, so its gauge counts)`
    if (!best || o.weekLeftPercent > best.weekLeftPercent) best = { id: o.id, label: o.label, weekLeftPercent: o.weekLeftPercent, level, measured: !!burn, words }
  }
  return best
}

/** 594: the refusal's one-step fix: name the account with room and the move that puts a card in front of the founder. */
export function moveFixWords(t: MoveTarget, ownerPaneId: string | null): string {
  const pane = ownerPaneId ? JSON.stringify(ownerPaneId) : '"<the owner\'s pane id>"'
  return `To start it now, move the lane's owner to ${t.label}: it ${t.words}, and its own lanes are not held. One step: workspace.agents.switchAccount({ paneId: ${pane}, account: ${JSON.stringify(t.id)}, when: "idle" }) puts one move card in front of the founder; create the lane again once the owner has moved.`
}
