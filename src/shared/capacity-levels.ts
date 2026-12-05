/**
 * Capacity levels per account (docs/PLAN-CAPACITY-ALERTS.md §1): the harness
 * acts by policy; the human sees the state, not a stream of decisions.
 *
 *   normal  projected use < 90 % of what is left            → nothing
 *   watch   ≥ 90 % projected                                → rotate over-cap agents at boundaries; new agents routed by headroom
 *   tight   ≥ 100 % projected and > 2 h to the reset        → + WIP drop for the account (no new lanes), idle agents moved
 *   wall    < 2 h to a projected wall, or already at 100 %  → + new turns paused except the lead's; ONE card per account
 *
 * Pure: the numbers come from the capacity model (weighted tokens) and the
 * quota reading; nothing here reads a file.
 */

export type CapacityLevel = 'normal' | 'watch' | 'tight' | 'wall'

export interface CapacityLevelInput {
  /** Weighted tokens left in the week (capacity model); null = unknown. */
  tokensLeft: number | null
  /** Burn at the 60-minute rate, weighted tokens per hour; null = not burning / unknown. */
  tokensPerHour: number | null
  hoursToReset: number | null
  /** When the account hits 100 % at the current burn; null = not before the reset. */
  wallAt: number | null
  /** 0–100 of the week left; null = no reading. */
  weekLeftPercent: number | null
  /** Burn as % of the week per hour (60-minute rate). R5a r2: with no token budget yet (confidence none) the
   *  projection is made in percent — pctPerHour × hours-to-reset against the % left — so the level works from the
   *  first hour of readings, not after a day of regression. */
  pctPerHour?: number | null
}

export interface CapacityLevelVerdict {
  level: CapacityLevel
  /** projected use ÷ tokens left (null when either is unknown). */
  projectedShare: number | null
  hoursToWall: number | null
  why: string
}

export const LEVEL_WATCH_SHARE = 0.9
export const LEVEL_TIGHT_SHARE = 1.0
export const LEVEL_WALL_HOURS = 2
export const LEVEL_ORDER: Record<CapacityLevel, number> = { normal: 0, watch: 1, tight: 2, wall: 3 }

const pct = (x: number): string => `${Math.round(x * 100)} %`
const h = (x: number): string => `${x.toFixed(1)} h`

export function capacityLevel(a: CapacityLevelInput, now: number): CapacityLevelVerdict {
  const hoursToWall = a.wallAt !== null ? Math.max(0, (a.wallAt - now) / 3600_000) : null
  const projected = a.tokensPerHour !== null && a.hoursToReset !== null ? a.tokensPerHour * a.hoursToReset : null
  let share = projected !== null && a.tokensLeft !== null && a.tokensLeft > 0 ? projected / a.tokensLeft : projected !== null && a.tokensLeft === 0 ? Number.POSITIVE_INFINITY : null
  // No token budget yet: the same projection in percent (the gauge's own units).
  if (share === null && a.pctPerHour != null && a.pctPerHour > 0 && a.hoursToReset !== null && a.weekLeftPercent !== null) share = a.weekLeftPercent > 0 ? (a.pctPerHour * a.hoursToReset) / a.weekLeftPercent : Number.POSITIVE_INFINITY
  if (a.weekLeftPercent === 0) return { level: 'wall', projectedShare: share, hoursToWall, why: 'the week is used up (0 % left)' }
  if (hoursToWall !== null && hoursToWall < LEVEL_WALL_HOURS) return { level: 'wall', projectedShare: share, hoursToWall, why: `projected wall in ${h(hoursToWall)} at the current burn` }
  if (share === null) return { level: 'normal', projectedShare: null, hoursToWall, why: 'no burn reading yet' }
  if (share >= LEVEL_TIGHT_SHARE && a.hoursToReset !== null && a.hoursToReset > LEVEL_WALL_HOURS) return { level: 'tight', projectedShare: share, hoursToWall, why: `${pct(share)} of what is left would be used before the reset in ${h(a.hoursToReset)}` }
  if (share >= LEVEL_WATCH_SHARE) return { level: 'watch', projectedShare: share, hoursToWall, why: `${pct(share)} of what is left would be used before the reset` }
  return { level: 'normal', projectedShare: share, hoursToWall, why: `${pct(share)} of what is left projected` }
}

export function atLeast(level: CapacityLevel, floor: CapacityLevel): boolean { return LEVEL_ORDER[level] >= LEVEL_ORDER[floor] }

/** The wall card is the one decision (§1): default applies in 30 min. */
export const WALL_CARD_DEFAULT_MS = 30 * 60_000
export const WALL_CARD_NOW_MS = 30 * 60_000
export const WALL_LET_FINISH = 'Let the running lanes finish'
export const WALL_PAUSE_NOW = 'Pause now'
/** 450: the default pick when no lane runs on the account (its agents wait for the reset either way). */
export const WALL_LET_WAIT = 'Let them wait for the reset'
