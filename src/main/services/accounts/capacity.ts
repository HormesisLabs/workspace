/**
 * Subscription capacity, estimated (docs/PLAN-CAPACITY.md, R5a).
 *
 * The provider shows a fraction of the week used, never the budget behind it.
 * The budget follows from what the fleet spent while the fraction moved:
 * regress Δ usedPercent (the 7-day window) on the weighted tokens the
 * account's agents consumed in the same interval, through the origin — a
 * zero-token interval moves the gauge by nothing. The slope k is % per token;
 * the effective budget is 100/k with a band from the slope's standard error.
 *
 * Tokens are weighted by the provider's relative prices (TOKEN_WEIGHTS): the
 * gauge is closer to spend than to raw count. Everything here is pure; the
 * host attributes samples and messages to an account by fingerprint.
 */

export const TOKEN_WEIGHTS = { freshIn: 1, cacheWrite: 1.25, cacheRead: 0.1, out: 5 } as const

export interface CapacitySample {
  at: number
  /** 0–100 used of the 7-day window. */
  sevenDayUsed: number
  fiveHourUsed: number | null
  /** Unix epoch ms when the 7-day window resets, when the reading carried it. */
  sevenDayResetsAt?: number | null
  fiveHourResetsAt?: number | null
}

export interface TokenEvent {
  at: number
  /** Weighted tokens (weightedTokens()). */
  tokens: number
}

export function weightedTokens(c: { freshIn: number; cacheWrite: number; cacheRead: number; out: number }): number {
  return c.freshIn * TOKEN_WEIGHTS.freshIn + c.cacheWrite * TOKEN_WEIGHTS.cacheWrite + c.cacheRead * TOKEN_WEIGHTS.cacheRead + c.out * TOKEN_WEIGHTS.out
}

export interface RegressionInterval {
  from: number
  to: number
  deltaPercent: number
  tokens: number
}

export type Confidence = 'none' | 'low' | 'medium' | 'high'

export interface BudgetEstimate {
  intervals: number
  /** Weighted tokens per 1 % of the week; null until there is enough signal. */
  tokensPerPercent: number | null
  /** 100 × tokensPerPercent: the effective weekly budget in weighted tokens. */
  budgetTokens: number | null
  /** 95 % band on the budget; `high` null when the slope's lower bound touches zero. */
  budgetLow: number | null
  budgetHigh: number | null
  /** Fit quality of the through-origin regression (0–1). */
  r2: number | null
  confidence: Confidence
}

export interface BurnRate {
  /** % of the week per hour over the last window; null without two samples. */
  pctPerHour: number | null
  tokensPerMinute: number | null
  windowMinutes: number
}

export interface CapacityEstimate {
  samples: number
  latest: CapacitySample | null
  budget: BudgetEstimate
  burn15: BurnRate
  burn60: BurnRate
  /** When the 7-day window reaches 100 % at the 60-minute burn; null when not burning or unknown. */
  wallAt: number | null
  /** The 5-hour window: when it fills at the 60-minute burn, or null when it resets first / unknown. */
  fiveHourFillsAt: number | null
  /** Weighted tokens left in the week at the estimated budget. */
  tokensLeft: number | null
  /** The 5-hour window's budget by the same model (a cross-check that resets often). */
  budget5h: BudgetEstimate
  /** The estimates checked against the last known reset of each window. */
  checks: ResetCheck[]
}

/** A drop this large in the 7-day used % is a reset (or another account); a smaller one is
 *  reading noise — two sessions on the same account report a few points apart. */
export const RESET_DROP_PERCENT = 25
/** The 5-hour gauge is read from one session at a time far more often and resets every few hours: a smaller drop is a reset. */
export const FIVE_HOUR_RESET_DROP_PERCENT = 10
/** Regression intervals are at least this long: the gauge moves in ~1 % steps, so 5-minute
 *  deltas are mostly quantisation noise; 30 minutes carries real signal. */
export const INTERVAL_MIN_MS = 30 * 60_000

export type WindowKind = 'week' | 'fiveHour'
const usedOf = (s: CapacitySample, w: WindowKind): number | null => (w === 'week' ? s.sevenDayUsed : s.fiveHourUsed)
const resetOf = (s: CapacitySample, w: WindowKind): number | null | undefined => (w === 'week' ? s.sevenDayResetsAt : s.fiveHourResetsAt)

/** The samples of one window (weekly by default; the 5-hour one for the cross-check), monotone: small dips are
 *  held at the previous high; a reset (a large drop, or a new reset stamp) starts a new run. The run's samples
 *  carry the window's used % in `sevenDayUsed` so the regression is the same code for both windows. */
export function monotone(samples: CapacitySample[], window: WindowKind = 'week'): CapacitySample[][] {
  const runs: CapacitySample[][] = []
  let run: CapacitySample[] = []
  let high = -1
  for (const raw of [...samples].sort((a, b) => a.at - b.at)) {
    const used = usedOf(raw, window)
    if (used === null) continue
    const s = window === 'week' ? raw : { ...raw, sevenDayUsed: used, sevenDayResetsAt: raw.fiveHourResetsAt }
    const prev = run[run.length - 1]
    const drop = window === 'week' ? RESET_DROP_PERCENT : FIVE_HOUR_RESET_DROP_PERCENT
    const reset = prev && (prev.sevenDayUsed - used >= drop || (resetOf(prev, 'week') && resetOf(s, 'week') && resetOf(prev, 'week') !== resetOf(s, 'week')) || (window === 'fiveHour' && prev.sevenDayUsed > used && s.at - prev.at > 5 * 3600_000))
    if (reset) { runs.push(run); run = []; high = -1 }
    high = Math.max(high, used)
    run.push({ ...s, sevenDayUsed: high })
  }
  if (run.length) runs.push(run)
  return runs
}

/** Intervals of at least INTERVAL_MIN_MS inside one weekly window, each with the tokens spent in (from, to]. */
export function buildIntervals(samples: CapacitySample[], events: TokenEvent[], minMs: number = INTERVAL_MIN_MS, window: WindowKind = 'week'): RegressionInterval[] {
  const e = [...events].sort((a, b) => a.at - b.at)
  const out: RegressionInterval[] = []
  for (const run of monotone(samples, window)) {
    let start = run[0]
    for (let i = 1; i < run.length; i++) {
      const b = run[i]
      if (b.at - start.at < minMs && i < run.length - 1) continue
      if (b.at - start.at < minMs) break
      let tokens = 0
      for (const ev of e) { if (ev.at > start.at && ev.at <= b.at) tokens += ev.tokens }
      out.push({ from: start.at, to: b.at, deltaPercent: b.sevenDayUsed - start.sevenDayUsed, tokens })
      start = b
    }
  }
  return out
}

export const BUDGET_THRESHOLDS = { minIntervals: 6, mediumIntervals: 12, highIntervals: 24, highR2: 0.6, /** band ÷ estimate */ highBand: 0.35, mediumBand: 0.8 } as const
const BOOTSTRAP = 200

/** Deterministic LCG so the band is reproducible for the same intervals (tests, and no flicker on the panel). */
function rng(seed: number): () => number { let x = seed >>> 0 || 1; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296 } }

/**
 * The budget from Δ% on tokens, through the origin. R5a r2: the gauge moves in whole percent, so a single
 * 30-minute interval is mostly quantisation; the POOLED ratio Σ Δ% ÷ Σ tokens (least squares weighted by tokens)
 * is the estimator, and the 95 % band comes from a bootstrap over intervals rather than from a residual standard
 * error that the quantisation inflates. r² is the fit of the pooled line (1 when every residual is zero).
 */
export function estimateBudget(intervals: RegressionInterval[]): BudgetEstimate {
  const used = intervals.filter((iv) => iv.tokens > 0 && iv.deltaPercent >= 0)
  const n = used.length
  const none: BudgetEstimate = { intervals: n, tokensPerPercent: null, budgetTokens: null, budgetLow: null, budgetHigh: null, r2: null, confidence: 'none' }
  if (n < BUDGET_THRESHOLDS.minIntervals) return none
  const pooled = (ivs: RegressionInterval[]): number | null => { let d = 0, t = 0; for (const iv of ivs) { d += iv.deltaPercent; t += iv.tokens } return t > 0 && d > 0 ? d / t : null }
  const k = pooled(used) // % per weighted token
  if (k === null) return none
  let sse = 0, sy = 0, syy = 0
  for (const iv of used) { const r = iv.deltaPercent - k * iv.tokens; sse += r * r; sy += iv.deltaPercent; syy += iv.deltaPercent * iv.deltaPercent }
  const ybar = sy / n, sst = syy - n * ybar * ybar
  const r2 = sst > 0 ? Math.max(0, 1 - sse / sst) : sse === 0 ? 1 : null
  // Bootstrap the pooled ratio over intervals.
  const random = rng(n * 7919 + Math.round(used[0].tokens % 1000))
  const ks: number[] = []
  for (let b = 0; b < BOOTSTRAP; b++) {
    const pick: RegressionInterval[] = []
    for (let i = 0; i < n; i++) pick.push(used[Math.floor(random() * n)])
    const kb = pooled(pick); if (kb !== null) ks.push(kb)
  }
  ks.sort((a, b) => a - b)
  const kLow = ks.length >= 20 ? ks[Math.floor(ks.length * 0.025)] : null, kHigh = ks.length >= 20 ? ks[Math.min(ks.length - 1, Math.ceil(ks.length * 0.975))] : null
  const budget = 100 / k
  const budgetLow = kHigh !== null && kHigh > 0 ? 100 / kHigh : null, budgetHigh = kLow !== null && kLow > 0 ? 100 / kLow : null
  const band = budgetLow !== null && budgetHigh !== null ? (budgetHigh - budgetLow) / budget : Number.POSITIVE_INFINITY
  const confidence: Confidence = n >= BUDGET_THRESHOLDS.highIntervals && band <= BUDGET_THRESHOLDS.highBand ? 'high' : n >= BUDGET_THRESHOLDS.mediumIntervals && band <= BUDGET_THRESHOLDS.mediumBand ? 'medium' : 'low'
  return { intervals: n, tokensPerPercent: 1 / k, budgetTokens: budget, budgetLow, budgetHigh, r2, confidence }
}

/**
 * The estimate checked against a known reset (R5a evidence, automated): from the last observed reset of a window
 * (a run that starts near 0 %) to the latest sample, the tokens spent predict a used % at the estimated budget;
 * the gauge says what it actually is. `error` = predicted − actual, in points.
 */
export interface ResetCheck { window: WindowKind; resetAt: number; at: number; tokens: number; predictedPercent: number; actualPercent: number; error: number }
export function resetCheck(samples: CapacitySample[], events: TokenEvent[], budgetTokens: number | null, window: WindowKind): ResetCheck | null {
  if (budgetTokens === null || budgetTokens <= 0) return null
  const runs = monotone(samples, window)
  const run = runs[runs.length - 1]
  if (!run || run.length < 2 || runs.length < 2 || run[0].sevenDayUsed > 5) return null // no reset seen, or the run did not start near empty
  const from = run[0], to = run[run.length - 1]
  let tokens = 0
  for (const ev of events) if (ev.at > from.at && ev.at <= to.at) tokens += ev.tokens
  const predicted = from.sevenDayUsed + (tokens / budgetTokens) * 100
  return { window, resetAt: from.at, at: to.at, tokens, predictedPercent: predicted, actualPercent: to.sevenDayUsed, error: predicted - to.sevenDayUsed }
}

export function burnRate(samples: CapacitySample[], events: TokenEvent[], now: number, windowMinutes: number): BurnRate {
  const since = now - windowMinutes * 60_000
  const runs = monotone(samples)
  const last = runs[runs.length - 1] ?? []
  const s = last.filter((x) => x.at >= since)
  let pctPerHour: number | null = null
  // Only the current weekly window counts; across a reset the rate is unknown for this window.
  if (s.length >= 2) {
    const a = s[0], b = s[s.length - 1]
    const dt = b.at - a.at
    if (dt > 0) pctPerHour = ((b.sevenDayUsed - a.sevenDayUsed) / dt) * 3600_000
  }
  const tokens = events.filter((e) => e.at > since && e.at <= now).reduce((t, e) => t + e.tokens, 0)
  const tokensPerMinute = events.length ? tokens / windowMinutes : null
  return { pctPerHour, tokensPerMinute, windowMinutes }
}

export function estimateCapacity(samples: CapacitySample[], events: TokenEvent[], now: number): CapacityEstimate {
  const sorted = [...samples].sort((a, b) => a.at - b.at)
  const latest = sorted[sorted.length - 1] ?? null
  const budget = estimateBudget(buildIntervals(sorted, events))
  const burn15 = burnRate(sorted, events, now, 15)
  const burn60 = burnRate(sorted, events, now, 60)
  let wallAt: number | null = null
  if (latest && burn60.pctPerHour !== null && burn60.pctPerHour > 0) {
    const eta = now + ((100 - latest.sevenDayUsed) / burn60.pctPerHour) * 3600_000
    // The window resets before the wall: no wall this week.
    wallAt = latest.sevenDayResetsAt && eta > latest.sevenDayResetsAt ? null : eta
  }
  let fiveHourFillsAt: number | null = null
  if (latest && latest.fiveHourUsed !== null) {
    const s5 = sorted.filter((x) => x.at >= now - 3600_000 && x.fiveHourUsed !== null)
    if (s5.length >= 2) {
      const a = s5[0], b = s5[s5.length - 1]
      const rate = b.at > a.at && b.fiveHourUsed! >= a.fiveHourUsed! ? ((b.fiveHourUsed! - a.fiveHourUsed!) / (b.at - a.at)) * 3600_000 : 0
      if (rate > 0) {
        const eta = now + ((100 - latest.fiveHourUsed) / rate) * 3600_000
        fiveHourFillsAt = latest.fiveHourResetsAt && eta > latest.fiveHourResetsAt ? null : eta
      }
    }
  }
  const tokensLeft = latest && budget.budgetTokens !== null ? Math.max(0, ((100 - latest.sevenDayUsed) / 100) * budget.budgetTokens) : null
  // R5a r2: the same model on the 5-hour window — a budget that resets every few hours, so a known reset is common
  // and the estimate can be checked against it long before the weekly one comes round.
  const budget5h = estimateBudget(buildIntervals(sorted, events, INTERVAL_MIN_MS, 'fiveHour'))
  const checks = [resetCheck(sorted, events, budget.budgetTokens, 'week'), resetCheck(sorted, events, budget5h.budgetTokens, 'fiveHour')].filter((c): c is ResetCheck => c !== null)
  return { samples: sorted.length, latest, budget, budget5h, burn15, burn60, wallAt, fiveHourFillsAt, tokensLeft, checks }
}

/** "1.2M" / "830k" / "412" for token counts. */
export function shortTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`
  return String(Math.round(n))
}

/** "3 d 4 h" / "2 h 10 m" / "25 m". */
export function shortDuration(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000))
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60
  if (d) return `${d} d ${h} h`
  if (h) return `${h} h ${mm} m`
  return `${mm} m`
}

/** The hourly-brief line: "capacity: 61 % of the week left across 2 accounts, ~3.4 days at current burn". */
export function capacityLine(accounts: Array<{ label: string; estimate: CapacityEstimate; creditsAvailable?: boolean }>, now: number): string {
  const known = accounts.filter((a) => a.estimate.latest)
  if (!known.length) return 'capacity: no plan readings yet'
  const left = known.reduce((t, a) => t + (100 - a.estimate.latest!.sevenDayUsed), 0) / known.length
  const walls = known.filter(a => !a.creditsAvailable).map((a) => a.estimate.wallAt).filter((w): w is number => w !== null)
  const soonest = walls.length ? Math.min(...walls) : null
  const per = known.map((a) => `${a.label} ${Math.round(100 - a.estimate.latest!.sevenDayUsed)} %${a.estimate.burn60.pctPerHour ? ` · ${a.estimate.burn60.pctPerHour.toFixed(1)} %/h` : ''}${a.estimate.wallAt && !a.creditsAvailable ? ` · wall in ${shortDuration(a.estimate.wallAt - now)}` : ''}`)
  return `capacity: ${Math.round(left)} % of the week left across ${known.length} account${known.length === 1 ? '' : 's'}${soonest ? `, ~${shortDuration(soonest - now)} until the first wall at current burn` : known.some(a => a.creditsAvailable) ? ', credits available; credit exhaustion time is not reported' : ', no wall this week at current burn'} (${per.join('; ')})`
}

/** Fleet-level pressure (R5c): every account with a reading hits its wall before its reset at the
 *  current burn → `exhausting` (tighten WIP); the soonest wall within WALL_TIGHT_MS → `tight`; else `ok`. */
export const WALL_TIGHT_MS = 6 * 3600_000

export type CapacityPressure = 'ok' | 'tight' | 'exhausting' | 'unknown'

export function capacityPressure(accounts: Array<{ wallAt: number | null; weekLeftPercent: number | null; burnPctPerHour: number | null; creditsAvailable?: boolean }>, now: number): { level: CapacityPressure; soonestWallAt: number | null; reason: string } {
  const known = accounts.filter((a) => a.weekLeftPercent !== null)
  if (!known.length) return { level: 'unknown', soonestWallAt: null, reason: 'no plan readings yet' }
  const walls = known.filter(a => !a.creditsAvailable).map((a) => a.wallAt).filter((w): w is number => w !== null)
  const soonest = walls.length ? Math.min(...walls) : null
  const everyWalls = known.every((a) => !a.creditsAvailable && (a.wallAt !== null || a.weekLeftPercent === 0))
  if (everyWalls && known.length) {
    const latest = Math.max(...known.map((a) => a.wallAt ?? now))
    return { level: 'exhausting', soonestWallAt: soonest, reason: `every account hits its wall before it resets at the current burn (last one in ${shortDuration(latest - now)}); tighten WIP or add capacity` }
  }
  if (soonest !== null && soonest - now < WALL_TIGHT_MS) return { level: 'tight', soonestWallAt: soonest, reason: `an account hits its wall in ${shortDuration(soonest - now)}; new agents go to the others` }
  return { level: 'ok', soonestWallAt: soonest, reason: known.some(a => a.creditsAvailable) && !soonest ? 'Codex credits available; credit exhaustion time is not reported' : soonest ? `first wall in ${shortDuration(soonest - now)}` : 'no wall this week at current burn' }
}
