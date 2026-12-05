/**
 * Quota-aware default for NEW agents (founder, 158 follow-up): a new agent goes
 * to the signed-in account with the most of its week left, not to a default
 * that happens to be nearly empty. Pure: accounts in, the chosen one out.
 *
 * Conservative on purpose — the chosen default wins unless another account
 * is clearly better: at least ROUTE_MARGIN points more of the week left, or
 * the default is under the < 10 % line (LOW_QUOTA_PERCENT) and another is not.
 * Unknown quota never routes anywhere (it is not "0 %"), and two directories
 * of one account are one candidate (the caller passes one per account).
 */
import type { RerouteBlocker } from '../../../shared/accounts'
import { CAPACITY_STALE_MS } from '../../../shared/capacity-gauge'
import { FABLE_CAP_PERCENT, type FableShare } from '../../../shared/fable-share'
import { LOW_QUOTA_PERCENT } from './account-headroom'

export const ROUTE_MARGIN = 20

export interface RouteCandidate {
  id: string
  /** 0–100 of the week left; null = unknown. */
  weekLeftPercent: number | null
  /** Signed in and able to take work. */
  usable: boolean
  /** R5c: weighted tokens left in the week at the estimated budget (capacity), null = no estimate. */
  tokensLeft?: number | null
  /** R5c: when the week hits 100 % at the current burn; null = not burning / resets first / unknown. */
  wallAt?: number | null
  /** 518 (review r1): why the account cannot take work now, as words after its id ("has 0 % of its five-hour window
   *  left"), from its live blockers (routing-host `blockerOf`); absent or null = nothing blocks it. New-agent routing and
   *  placeOffExhausted both read it. `code` names the blocker for a rerouted pane's placement line (Lena, 28 Oct). */
  blocked?: { code: BlockedCode; words: string } | null
}

/** A live blocker's code; a signed-out or low-week pin is read from `usable` / `weekLeftPercent` instead. */
export type BlockedCode = Exclude<RerouteBlocker['kind'], 'low-week' | 'signed-out'>

/** R5c margins: route by REMAINING BUDGET when both sides have an estimate (the percentage of two
 *  different plans is not comparable); a wall within WALL_ROUTE_MS on the default routes away. */
export const BUDGET_RATIO = 1.5
export const WALL_ROUTE_MS = 2 * 3600_000

export function routeNewAgentByHeadroom(defaultId: string, candidates: RouteCandidate[], now: number = Date.now()): { id: string; reason: string | null } {
  const def = candidates.find((c) => c.id === defaultId)
  if (def?.blocked) {
    const placed = placeOffExhausted(defaultId, candidates)
    if (placed?.id) return { id: placed.id, reason: placed.reason }
    return { id: defaultId, reason: null } // Final spawn admission refuses if no account can take it.
  }
  candidates = candidates.filter(c => !c.blocked && c.weekLeftPercent !== 0)
  if (!def || def.weekLeftPercent === null) return { id: defaultId, reason: null }
  // The < 10 % floor comes first (review r2, required fix): a default under the line never receives
  // new agents while another account is above it, whatever the budget ratio says — Health shows that
  // account amber/red and auto-switch moves idle agents off it; routing onto it was the 158 complaint.
  const low = candidates.filter((c) => c.id !== defaultId && c.usable && c.weekLeftPercent !== null && c.weekLeftPercent >= LOW_QUOTA_PERCENT).sort((x, y) => y.weekLeftPercent! - x.weekLeftPercent!)[0]
  if (def.weekLeftPercent < LOW_QUOTA_PERCENT && low) return { id: low.id, reason: `the default has ${def.weekLeftPercent} % of its week left; ${low.id} has ${low.weekLeftPercent} %` }
  // R5c: by remaining budget when the default and a candidate both have one.
  if (def.tokensLeft != null) {
    let bestT: RouteCandidate | null = null
    for (const c of candidates) {
      if (c.id === defaultId || !c.usable || c.tokensLeft == null) continue
      if (!bestT || c.tokensLeft > bestT.tokensLeft!) bestT = c
    }
    if (bestT) {
      const defWallSoon = def.wallAt != null && def.wallAt - now < WALL_ROUTE_MS && !(bestT.wallAt != null && bestT.wallAt <= def.wallAt)
      if (defWallSoon) return { id: bestT.id, reason: `the default hits its wall in ${Math.max(1, Math.round((def.wallAt! - now) / 60_000))} min; ${bestT.id} has ${Math.round(bestT.tokensLeft! / 1e6)}M tokens left` }
      if (bestT.tokensLeft! >= BUDGET_RATIO * def.tokensLeft) return { id: bestT.id, reason: `${bestT.id} has ${Math.round(bestT.tokensLeft! / 1e6)}M weighted tokens left this week, the default ${Math.round(def.tokensLeft / 1e6)}M` }
      return { id: defaultId, reason: null }
    }
  }
  let best: RouteCandidate | null = null
  for (const c of candidates) {
    if (c.id === defaultId || !c.usable || c.weekLeftPercent === null) continue
    if (!best || c.weekLeftPercent > best.weekLeftPercent!) best = c
  }
  if (!best) return { id: defaultId, reason: null }
  const gain = best.weekLeftPercent! - def.weekLeftPercent
  if (def.weekLeftPercent < LOW_QUOTA_PERCENT && best.weekLeftPercent! >= LOW_QUOTA_PERCENT) return { id: best.id, reason: `the default has ${def.weekLeftPercent} % of its week left; ${best.id} has ${best.weekLeftPercent} %` }
  if (gain >= ROUTE_MARGIN) return { id: best.id, reason: `${best.id} has ${best.weekLeftPercent} % of its week left, the default ${def.weekLeftPercent} %` }
  return { id: defaultId, reason: null }
}

/** 576: what a new Fable agent is booked at, in points of the week, until a newer reading shows what it really used. About
 *  half an hour of one agent's work: 49 Fable messages moved one account's share by ~1 point on 5 Nov (one reading). */
export const FABLE_SPAWN_POINTS = 1
/** 576: resets this close are one moment: the Fable headroom decides between them. */
export const FABLE_RESET_TIE_MS = 3600_000

export interface FableCandidate extends RouteCandidate {
  fable: FableShare | null
  fiveHourLeftPercent?: number | null
  /** Points already booked on this account since its reading. */
  fableBookedPoints?: number
}

/** 576: points of the Fable share left after one more agent; below 0 means no room; null means no reading says so. A
 *  finished week says nothing, while an old reading still counts: use only grows inside a window. */
export function fableRoom(f: FableShare | null | undefined, bookedPoints: number, now: number): number | null {
  if (!f || f.fableSharePercent === null || (f.resetsAt !== null && f.resetsAt <= now)) return null
  return FABLE_CAP_PERCENT - f.fableSharePercent - bookedPoints - FABLE_SPAWN_POINTS
}

export const resetWords = (ms: number): string => { const h = Math.max(1, Math.round(ms / 3600_000)); return h < 48 ? `${h} h` : `${Math.round(h / 24)} d` }

/** 576: "use it before it resets". The account whose week resets soonest among those with room for one more Fable agent;
 *  resets within the hour go to the most Fable headroom. Only a provider reading under an hour old counts (unknown never
 *  routes, and the estimate reads low), and the account must clear every line a new agent must: not blocked, signed in,
 *  its week above the auto-switch threshold and the < 10 % line, no wall within WALL_ROUTE_MS, five-hour window not nearly
 *  full. Null when none qualifies: the usual rules decide. */
export function pickFableAccount(candidates: FableCandidate[], thresholdPercent: number, now: number = Date.now()): { id: string; why: string } | null {
  const open = candidates.flatMap((c) => {
    const f = c.fable
    if (!f || f.source !== 'provider' || f.fableSharePercent === null || f.observedAt === null || f.resetsAt === null) return []
    if (now - f.observedAt > CAPACITY_STALE_MS || f.resetsAt <= now) return []
    if (!c.usable || c.blocked || c.weekLeftPercent === null || c.weekLeftPercent < LOW_QUOTA_PERCENT || c.weekLeftPercent <= 100 - thresholdPercent) return []
    if (c.wallAt != null && c.wallAt - now < WALL_ROUTE_MS) return []
    if (c.fiveHourLeftPercent != null && c.fiveHourLeftPercent < LOW_QUOTA_PERCENT) return []
    const room = fableRoom(f, c.fableBookedPoints ?? 0, now)
    return room === null || room < 0 ? [] : [{ id: c.id, room, share: f.fableSharePercent, resetsAt: f.resetsAt }]
  })
  const soonest = Math.min(...open.map((o) => o.resetsAt))
  const best = open.filter((o) => o.resetsAt - soonest < FABLE_RESET_TIE_MS).sort((x, y) => y.room - x.room)[0]
  return best ? { id: best.id, why: `Started here for Fable: this account has used ${best.share} % of its ${FABLE_CAP_PERCENT} % and its week resets in ${resetWords(best.resetsAt - now)}` } : null
}

/** Where a scheduled node starts instead of its exhausted pin (`id`), or `id: null` when no account can take it (it
 *  stays on the pin); `reason` says why, for the run's record. */
export type ExhaustedPlacement = { id: string; reason: string; blocker: RerouteBlocker; weekLeft: number } | { id: null; reason: string }

/** 518: a SCHEDULED graph node pinned to an exhausted account (nobody is there to pick another, and its brief would
 *  only park) moves to the account with the most of its week left at or above the low-quota line that is signed in
 *  and that nothing blocks. Exhausted is signed out, under the line, or blocked (review r1: a fresh 0 % five-hour window,
 *  a limit stop, a terms or sign-in screen). A pin with headroom, or an unknown reading, is kept (null); with no eligible
 *  account it stays, and `id: null` names what ruled each one out. */
export function placeOffExhausted(pinnedId: string, candidates: RouteCandidate[]): ExhaustedPlacement | null {
  const pinned = candidates.find((c) => c.id === pinnedId)
  if (!pinned) return null
  const low = (c: RouteCandidate) => c.weekLeftPercent !== null && c.weekLeftPercent < LOW_QUOTA_PERCENT
  // A signed-out pin cannot start the node whatever its quota says (recheck, the agent); its replacements stay signed in.
  const blocker: RerouteBlocker | null = !pinned.usable ? { kind: 'signed-out' } : pinned.blocked ? { kind: pinned.blocked.code } : low(pinned) ? { kind: 'low-week', weekLeft: pinned.weekLeftPercent! } : null
  if (!blocker) return null
  const why = !pinned.usable ? 'is not signed in' : pinned.blocked?.words ?? `has ${pinned.weekLeftPercent} % of its week left`
  const others = candidates.filter((c) => c.id !== pinnedId)
  const best = others
    .filter((c) => c.usable && !c.blocked && c.weekLeftPercent !== null && !low(c))
    .sort((x, y) => y.weekLeftPercent! - x.weekLeftPercent!)[0]
  if (best) return { id: best.id, reason: `${pinnedId} ${why}; ${best.id} has ${best.weekLeftPercent} % of its week left`, blocker, weekLeft: best.weekLeftPercent! }
  const out = others.map((c) => `${c.id} ${!c.usable ? 'is not signed in' : c.blocked?.words ?? (c.weekLeftPercent === null ? 'has no quota reading' : `has ${c.weekLeftPercent} % of its week left`)}`)
  return { id: null, reason: `${pinnedId} ${why}; no other account can take it${out.length ? ` (${out.join('; ')})` : ''}` }
}
