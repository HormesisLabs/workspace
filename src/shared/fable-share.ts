import { CAPACITY_STALE_MS } from './capacity-gauge'

/**
 * 576: how much of an account's week went on Fable.
 *
 * Anthropic (support.claude.com/en/articles/15424964): a Max plan may spend up to 50 % of its weekly limit on Fable at
 * no extra cost; past that, Fable costs usage credits or the agent switches model. There is no separate pool.
 *
 * Two sources, the first preferred:
 *  - `provider`: the `weekly_scoped` Fable row of `/usage` (accounts/idle-usage-reader.ts). It is the meter Claude Code
 *    calls the "Fable limit": 100 % means the included allowance is used up, so it is a share of the LIMIT, not of the
 *    week. 2 % there is 1 % of the week. `limitUsedPercent` keeps the provider's own number.
 *  - `estimate`: Fable weighted tokens this week over the weekly budget estimate. Never above low confidence: on 5 Nov it
 *    read about 8 times under the provider row on one account (0.13 % of the week against ~1 %), because the budget is
 *    fitted to tokens of any model and Fable uses the week faster. Display only; routing never trusts it.
 */
export const FABLE_CAP_PERCENT = 50
export const FABLE_AMBER_PERCENT = 40
export const WEEK_MS = 7 * 24 * 3600_000

export interface FableReading {
  at: number
  /** 0–100 of the Fable limit, as the provider reported it. */
  usedPercent: number
  /** Epoch ms the meter resets. */
  resetsAt: number
}

export interface FableShare {
  /** Share of the WEEK spent on Fable, 0–50 and past it; null = unknown (never 0). */
  fableSharePercent: number | null
  fableCapPercent: typeof FABLE_CAP_PERCENT
  source: 'provider' | 'estimate' | null
  confidence: 'provider' | 'low' | 'none'
  /** The provider's own number: % of the Fable limit. Null for an estimate. */
  limitUsedPercent: number | null
  observedAt: number | null
  resetsAt: number | null
  /** The provider reading is over an hour old. Use only grows inside a window, so it still bounds the share from below. */
  stale: boolean
}

const tenth = (n: number): number => Math.round(n * 10) / 10

/** When the current week began, from a reset still ahead; null without one. */
export function fableWeekStart(weekResetsAt: number | null, now: number): number | null {
  return weekResetsAt !== null && weekResetsAt > now ? weekResetsAt - WEEK_MS : null
}

export function fableShare(input: { reading: FableReading | null; estimateTokens: number | null; budgetTokens: number | null; now: number }): FableShare {
  const { reading, estimateTokens, budgetTokens, now } = input
  // A reading from a finished week says nothing about this one.
  if (reading && reading.resetsAt > now) {
    return {
      fableSharePercent: tenth(reading.usedPercent * FABLE_CAP_PERCENT / 100), fableCapPercent: FABLE_CAP_PERCENT, source: 'provider', confidence: 'provider',
      limitUsedPercent: reading.usedPercent, observedAt: reading.at, resetsAt: reading.resetsAt, stale: now - reading.at > CAPACITY_STALE_MS,
    }
  }
  const known = estimateTokens !== null && budgetTokens !== null && budgetTokens > 0
  return {
    fableSharePercent: known ? tenth(estimateTokens / budgetTokens * 100) : null, fableCapPercent: FABLE_CAP_PERCENT, source: known ? 'estimate' : null, confidence: known ? 'low' : 'none',
    limitUsedPercent: null, observedAt: null, resetsAt: null, stale: false,
  }
}

export function fableShareLevel(f: FableShare | null | undefined): 'normal' | 'amber' | 'red' {
  const share = f?.fableSharePercent ?? null
  if (share === null) return 'normal'
  return share >= FABLE_CAP_PERCENT ? 'red' : share >= FABLE_AMBER_PERCENT ? 'amber' : 'normal'
}

/** "12 %", one decimal under 10 %, a tilde on an estimate; null with no share. */
export function fablePercentText(f: FableShare | null | undefined): string | null {
  const share = f?.fableSharePercent ?? null
  if (share === null) return null
  // Down, so "50 %" appears only at the cap: 49.5 % must not read as the red line while it is still amber.
  return `${f!.source === 'estimate' ? '~' : ''}${share < 10 ? share : Math.floor(share)} %`
}

/**
 * 700: what is LEFT of the Fable allowance, shown the way Week and 5-hour show theirs.
 * One formula everywhere: left = (cap − share) / cap × 100. For a provider reading that is exactly 100 − limitUsedPercent
 * (share = limitUsed × cap / 100), so the chip, gauge, panel and hover cannot disagree. Past the cap it is 0, never negative.
 * Null = unknown or no share (never 100 %).
 */
export function fableLeftPercent(f: FableShare | null | undefined): number | null {
  const share = f?.fableSharePercent ?? null
  if (share === null) return null
  // A provider reading keeps its own fraction: 100 − limitUsed, not a rounded share converted back (99.9 used is 0.1 left).
  const left = f!.source === 'provider' && f!.limitUsedPercent !== null ? 100 - f!.limitUsedPercent : (FABLE_CAP_PERCENT - share) / FABLE_CAP_PERCENT * 100
  return Math.max(0, tenth(left))
}

/** "88 %", one decimal under 10 %, a tilde on an estimate; null with no share. Rounds to nearest, so "0 %" only at 0. */
export function fableLeftText(f: FableShare | null | undefined): string | null {
  const left = fableLeftPercent(f)
  if (left === null) return null
  const shown = left > 0 && left < 10 ? left : Math.round(left)
  return `${f!.source === 'estimate' ? '~' : ''}${shown} %`
}

/** "Fable ~88 % left"; null with no share. */
export function fableShareText(f: FableShare | null | undefined): string | null {
  const percent = fableLeftText(f)
  return percent === null ? null : `Fable ${percent} left`
}

/** Where the number comes from, for a hover or an evidence line; null with no share. */
export function fableShareDetail(f: FableShare | null | undefined): string | null {
  if (!f || f.fableSharePercent === null) return null
  if (f.source === 'provider') return `Claude’s usage report: ${fableLeftPercent(f)} % of the Fable limit left (${f.limitUsedPercent} % used)${f.stale ? ' (old reading)' : ''}. The Fable limit is Anthropic’s published ${FABLE_CAP_PERCENT} % of the week for Max plans.`
  return `Estimate from this account’s transcripts, low confidence, likely more left than the real figure. Not Anthropic’s number.`
}
