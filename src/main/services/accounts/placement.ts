/**
 * 511 — spread placement (founder, 26 Oct: "fan out to multiple accounts so we can get more tokens/s"). A worker an
 * agent spawns goes to the account with the most room for the next hour, balanced by the agents already busy there,
 * so concurrent work spreads across subscriptions instead of piling onto one. Pure: accounts in, picks out.
 *
 * One candidate per ACCOUNT (the caller passes the canonical profile of each identity group with the group's load
 * summed: two directories of one sign-in are one budget). Not a candidate: not signed in, blocked (a pane on it is at
 * a sign-in screen), under the < 10 % week line, a weekly wall within WALL_HORIZON_MS, or near its 5-hour wall
 * (`nearFiveHourWall`, also what the rebalance moves idle panes OFF, so a target is never a source).
 *
 * Room = the 5-hour window left (else the week's), shrunk by its own burn over the next hour (`fiveHourFillsAt`).
 * In weighted tokens when every known candidate has a 5-hour budget estimate (plan sizes differ; percentages of two
 * plans are not comparable), capped by the week's tokens left; else in percent. Pick = argmin (busy + 1) / room:
 * water-filling, so N picks with `busy` raised after each are the batch answer (`planBurst`), and the host's
 * reservations make N separate spawns land the same way. Ties: the stored default, then input order.
 *
 * Unknown or stale quota is not a number (account-headroom). With usage polling on (`probeUnknown`) an account with
 * no reading takes ONE busy agent, at the median room of the known accounts, until a reading arrives (PM Q3, 26 Oct);
 * otherwise it is no candidate.
 */
import { LOW_QUOTA_PERCENT } from './account-headroom'
import { WALL_HORIZON_MS } from './autoswitch'
import { shortTokens } from './capacity'

/** "The next few hours": the burn horizon the room is projected over. */
export const ROOM_HORIZON_MS = 3600_000
/** A 5-hour window that fills within this is near its wall: no target, and its idle spread panes may move. */
export const FIVE_HOUR_FILL_MS = 30 * 60_000

export interface PlacementAccount {
  /** The canonical profile id of the account. */
  id: string
  label: string
  /** The stored default's account (ties go to it). */
  isDefault: boolean
  signedIn: boolean
  /** Why it cannot take work now (a pane on it at a sign-in screen), or null. */
  blocked: string | null
  weekLeftPercent: number | null
  fiveHourLeftPercent: number | null
  /** The reading is old: its numbers count as unknown. */
  stale: boolean
  /** Capacity: when the 5-hour window fills at the current burn; null = not burning or unknown. */
  fiveHourFillsAt: number | null
  /** Capacity: when the week hits 100 % at the current burn; null = no wall in sight. */
  wallAt: number | null
  /** Capacity: the 5-hour budget in weighted tokens; null = no estimate. */
  budget5hTokens: number | null
  /** Capacity: weighted tokens left in the week; null = no estimate. */
  weekTokensLeft: number | null
  /** When its freshest quota reading was taken (a limit stop after it outranks its numbers: placement-host). */
  observedAt?: number | null
  /** Agents busy on it now (working, starting, queued) plus placements not yet working. */
  busy: number
}

export interface PlacementOptions {
  now: number
  /** Usage polling is on: an account with no reading may take one agent. */
  probeUnknown: boolean
}

export interface PlacementPick { id: string; why: string }

const known = (a: PlacementAccount): { fiveHour: number | null; week: number | null } =>
  a.stale ? { fiveHour: null, week: null } : { fiveHour: a.fiveHourLeftPercent, week: a.weekLeftPercent }

/** Near its 5-hour wall: under the < 10 % line, or filling within FIVE_HOUR_FILL_MS at the current burn. */
export function nearFiveHourWall(a: Pick<PlacementAccount, 'fiveHourLeftPercent' | 'fiveHourFillsAt' | 'stale'>, now: number): boolean {
  if (!a.stale && a.fiveHourLeftPercent !== null && a.fiveHourLeftPercent < LOW_QUOTA_PERCENT) return true
  return a.fiveHourFillsAt !== null && a.fiveHourFillsAt - now < FIVE_HOUR_FILL_MS
}

/** Why `a` takes no new agent, or null. Unknown quota is judged by the caller (probe rule). */
export function notACandidate(a: PlacementAccount, now: number): string | null {
  if (!a.signedIn) return 'not signed in'
  if (a.blocked) return a.blocked
  const k = known(a)
  if (k.week !== null && k.week < LOW_QUOTA_PERCENT) return `${k.week} % of its week left`
  if (a.wallAt !== null && a.wallAt - now < WALL_HORIZON_MS) return 'its weekly wall is under 2 h away'
  if (nearFiveHourWall(a, now)) return 'near its 5-hour limit'
  return null
}

/** Percent of the window left after the next hour at the current 5-hour burn; null = unknown. */
function roomPercent(a: PlacementAccount, now: number): number | null {
  const k = known(a)
  const left = k.fiveHour ?? k.week
  if (left === null) return null
  if (k.fiveHour !== null && a.fiveHourFillsAt !== null && a.fiveHourFillsAt > now) {
    return Math.max(0, left * (1 - ROOM_HORIZON_MS / (a.fiveHourFillsAt - now)))
  }
  return left
}

interface Scored { a: PlacementAccount; index: number; room: number; probe: boolean; text: string }

function candidates(accounts: PlacementAccount[], opts: PlacementOptions): Scored[] {
  const now = opts.now
  const open = accounts.map((a, index) => ({ a, index })).filter(({ a }) => notACandidate(a, now) === null)
  const pct = new Map(open.map(({ a }) => [a.id, roomPercent(a, now)]))
  const knownOnes = open.filter(({ a }) => pct.get(a.id) !== null)
  const tokens = knownOnes.length > 0 && knownOnes.every(({ a }) => a.budget5hTokens !== null && a.budget5hTokens > 0)
  const out: Scored[] = []
  for (const { a, index } of knownOnes) {
    const p = pct.get(a.id)!
    let room = p
    let text = `${Math.round(p)} % of its ${known(a).fiveHour !== null ? '5-hour window' : 'week'} left${a.fiveHourFillsAt !== null && known(a).fiveHour !== null ? ' at the current burn' : ''}`
    if (tokens) {
      room = (a.budget5hTokens! * p) / 100
      if (a.weekTokensLeft !== null) room = Math.min(room, a.weekTokensLeft)
      text = `~${shortTokens(room)} tokens of room this hour`
    }
    if (room > 0) out.push({ a, index, room, probe: false, text })
  }
  if (opts.probeUnknown) {
    const rooms = out.map((s) => s.room).sort((x, y) => x - y)
    const median = rooms.length ? rooms[Math.floor((rooms.length - 1) / 2)] : 1
    for (const { a, index } of open) {
      if (pct.get(a.id) !== null) continue
      out.push({ a, index, room: median, probe: true, text: 'no usage reading yet' })
    }
  }
  return out
}

const busyWord = (n: number): string => `${n} busy`

/**
 * N placements in one decision: each pick raises its account's load before the next. Fewer than N when the
 * candidates run out (a probe takes one agent only). Empty when no account qualifies: the caller keeps its own rule.
 */
export function planBurst(accounts: PlacementAccount[], n: number, opts: PlacementOptions): PlacementPick[] {
  const busy = new Map(accounts.map((a) => [a.id, a.busy]))
  const scored = candidates(accounts, opts)
  const picks: PlacementPick[] = []
  for (let i = 0; i < n; i++) {
    let best: Scored | null = null
    let bestScore = Infinity
    for (const s of scored) {
      const load = busy.get(s.a.id)!
      if (s.probe && load > 0) continue
      const score = (load + 1) / s.room
      const better = score < bestScore - 1e-12 ||
        (Math.abs(score - bestScore) <= 1e-12 && best !== null && ((s.a.isDefault && !best.a.isDefault) || (s.a.isDefault === best.a.isDefault && s.index < best.index)))
      if (best === null || better) { best = s; bestScore = score }
    }
    if (!best) break
    const load = busy.get(best.a.id)!
    const others = scored.filter((s) => s !== best && !(s.probe && (busy.get(s.a.id) ?? 0) > 0))
      .sort((x, y) => (busy.get(x.a.id)! + 1) / x.room - (busy.get(y.a.id)! + 1) / y.room)
    const next = others[0]
    const why = best.probe
      ? `spread: ${best.a.label} has no usage reading yet; one agent goes there to get one`
      : `spread: ${best.text}, ${busyWord(load)} here${next ? ` · ${next.a.label}: ${next.text}, ${busyWord(busy.get(next.a.id)!)}` : ''}`
    picks.push({ id: best.a.id, why })
    busy.set(best.a.id, load + 1)
  }
  return picks
}

export function pickSpread(accounts: PlacementAccount[], opts: PlacementOptions): PlacementPick | null {
  return planBurst(accounts, 1, opts)[0] ?? null
}
