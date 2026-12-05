/** Actual provider observation, distinct from a reset inferred from its clock. All times are milliseconds. */
export interface CapacityGauge {
  observedAt: number | null
  stale: boolean
  weekResetsAt: number | null
  fiveHourResetsAt: number | null
  weekResetSince: number | null
  fiveHourResetSince: number | null
  attemptedAt: number | null
  error: string | null
}

export const CAPACITY_STALE_MS = 3600_000
type Reading = { at: number; sevenDayUsed: number | null; fiveHourUsed: number | null; sevenDayResetsAt?: number | null; fiveHourResetsAt?: number | null }

/** The idle `/usage` read's own timeout (`accounts/idle-usage.ts`): a slow CLI on a loaded host, not a sign-in problem. */
export const USAGE_READ_TIMED_OUT = 'Usage read timed out'

export function capacityGauge(reading: Reading | null, now: number, failure?: { attemptedAt: number; error: string | null } | null): {
  gauge: CapacityGauge; weekLeftPercent: number | null; fiveHourLeftPercent: number | null
} {
  const observedAt = reading?.at ?? null
  const error = failure?.error && (observedAt === null || failure.attemptedAt >= observedAt) ? failure.error : null
  const weekResetsAt = reading?.sevenDayResetsAt ?? null
  const fiveHourResetsAt = reading?.fiveHourResetsAt ?? null
  const weekResetSince = reading?.sevenDayUsed != null && weekResetsAt !== null && weekResetsAt <= now ? weekResetsAt : null
  const fiveHourResetSince = reading?.fiveHourUsed != null && fiveHourResetsAt !== null && fiveHourResetsAt <= now ? fiveHourResetsAt : null
  const left = (used: number | null | undefined, reset: number | null) => used == null ? null : reset !== null ? 100 : Math.max(0, Math.min(100, Math.round(100 - used)))
  return {
    gauge: { observedAt, stale: observedAt === null || now - observedAt > CAPACITY_STALE_MS, weekResetsAt, fiveHourResetsAt, weekResetSince, fiveHourResetSince, attemptedAt: failure?.attemptedAt ?? null, error },
    weekLeftPercent: left(reading?.sevenDayUsed, weekResetSince),
    fiveHourLeftPercent: left(reading?.fiveHourUsed, fiveHourResetSince),
  }
}

export function gaugeAge(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 60) return `${minutes} m ago`
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ${minutes % 60} m ago`
  return `${Math.floor(minutes / 1440)} d ${Math.floor(minutes % 1440 / 60)} h ago`
}

export function capacityGaugeText(gauge: CapacityGauge, now: number, includeResets = true): string {
  const asOf = gauge.observedAt === null ? 'unknown' : `as of ${gaugeAge(gauge.observedAt, now)}`
  const parts = [asOf + (gauge.observedAt !== null && (gauge.stale || now - gauge.observedAt > CAPACITY_STALE_MS) ? ' · out of date' : '')]
  if (gauge.error) parts.push("couldn’t refresh")
  if (includeResets && gauge.weekResetSince !== null) parts.push(`week reset since ${gaugeAge(gauge.weekResetSince, now)}`)
  if (includeResets && gauge.fiveHourResetSince !== null) parts.push(`5-hour reset since ${gaugeAge(gauge.fiveHourResetSince, now)}`)
  return parts.join(' · ')
}
