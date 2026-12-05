import type { AccountCapacity } from './accounts'
import { CODEX_USAGE_STALE_MS } from './codex-usage'

type Credits = NonNullable<AccountCapacity['credits']>
/** Unit is credits, verbatim from rollout rate_limits.credits; no currency or expiry is supplied. */
export function creditsText(credits: Credits | undefined): string | null {
  if (!credits) return null
  if (credits.unlimited === true) return 'Credits: unlimited'
  if (credits.balance !== null && Number.isFinite(credits.balance) && credits.balance >= 0) return `Credits: ${credits.balance.toLocaleString('en-US', { maximumFractionDigits: 20 })}`
  return credits.hasCredits === true ? 'Credits available' : credits.hasCredits === false ? 'Credits: none' : null
}
export function hasUsableCredits(credits: Credits | undefined): boolean {
  return !!credits && (credits.unlimited === true || (credits.hasCredits === true && (credits.balance === null || credits.balance > 0)))
}
export function capacityHasCredits(a: AccountCapacity, now: number): boolean {
  const at = a.gauge?.observedAt
  return a.provider === 'codex' && hasUsableCredits(a.credits) && !!a.gauge && !a.gauge.stale && at != null && at <= now && now - at <= CODEX_USAGE_STALE_MS
}
export function runningOnCredits(a: AccountCapacity, now: number): boolean {
  return capacityHasCredits(a, now) && (a.weekLeftPercent === 0 || a.fiveHourLeftPercent === 0)
}
export function codexCapacitySummary(a: AccountCapacity, now: number): string {
  return [a.label, a.weekLeftPercent !== null ? `week ${a.weekLeftPercent} % left` : null, creditsText(a.credits), runningOnCredits(a, now) ? 'running on credits' : null].filter(Boolean).join(' · ')
}
