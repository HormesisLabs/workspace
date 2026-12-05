import type { ClaudePlanUsageQuota } from '../../../shared/claude-plan-usage'
import { refillText } from '../../../shared/refill-text'

/**
 * How much of an account is left, and when a move onto it needs the human's
 * explicit OK (founder, 2026-09-17 incident on 158: seven agents were queued
 * onto an account at 100 % of its week because the card named directories,
 * not accounts, and nothing looked at the quota).
 *
 * The reading is the provider's own (`rate_limits` from the statusline), the
 * freshest one among the sessions on the account. Unknown or stale quota is
 * reported as unknown — never guessed — and does not block a move on its own:
 * the human sees "quota unknown" instead of a number. Pure.
 */

/** Below this much of the week left, a move onto the account is refused
 *  unless the human confirms with the number in front of them. */
export const LOW_QUOTA_PERCENT = 10

export interface AccountHeadroom {
  /** 0–100 of the weekly window left; null = unknown. */
  weekLeftPercent: number | null
  /** 0–100 of the 5-hour window left; null = unknown. */
  fiveHourLeftPercent: number | null
  /** Unix epoch ms when the weekly window resets; null = unknown. */
  resetsAt: number | null
  /** Provider reset for a known five-hour window; used-up readings block until it. */
  fiveHourResetsAt?: number | null
  stale: boolean
  observedAt: number | null
}

export const UNKNOWN_HEADROOM: AccountHeadroom = { weekLeftPercent: null, fiveHourLeftPercent: null, resetsAt: null, stale: false, observedAt: null }

export function headroomOf(q: Pick<ClaudePlanUsageQuota, 'windows' | 'stale' | 'observedAt'> | null | undefined): AccountHeadroom {
  if (!q || !q.windows.length) return UNKNOWN_HEADROOM
  const week = q.windows.find((w) => w.kind === 'seven_day' && !w.expired) ?? null
  const five = q.windows.find((w) => w.kind === 'five_hour' && !w.expired) ?? null
  const left = (used: number) => Math.max(0, Math.min(100, Math.round(100 - used)))
  return {
    weekLeftPercent: week ? left(week.usedPercent) : null,
    fiveHourLeftPercent: five ? left(five.usedPercent) : null,
    resetsAt: week?.resetsAt ? week.resetsAt * 1000 : null,
    ...(five?.resetsAt ? { fiveHourResetsAt: five.resetsAt * 1000 } : {}),
    stale: q.stale,
    observedAt: q.observedAt,
  }
}

/** "95 % left" / "quota unknown" — the same words everywhere a target is named. */
export function headroomText(h: AccountHeadroom | null | undefined): string {
  if (!h || h.weekLeftPercent === null) return 'quota unknown'
  return `${h.weekLeftPercent} % left${h.stale ? ' (old reading)' : ''}`
}

/** Short reset day for a gauge: "resets Fri" / "resets in 3 h" / "". */
export function resetText(resetsAt: number | null, now: number = Date.now()): string {
  if (!resetsAt) return ''
  const ms = resetsAt - now
  if (ms <= 0) return 'resets now'
  if (ms < 36 * 3600_000) { const h = Math.max(1, Math.round(ms / 3600_000)); return `resets in ${h} h` }
  return `resets ${new Date(resetsAt).toLocaleDateString(undefined, { weekday: 'short' })}`
}

/** `resetsAt`: the weekly reset (epoch ms) the refusal names, so every surface can say when it refills (606). */
export type LowQuotaVerdict = { ok: true } | { ok: false; percentLeft: number; resetsAt: number | null; error: string }

/**
 * The gate: an account with fewer than LOW_QUOTA_PERCENT of its week left is
 * refused as a move target unless `confirm` repeats the number the human was
 * shown (±1, readings move between the dialog and the click). Unknown quota
 * passes with no gate — it is not a "0 %".
 */
export function lowQuotaVerdict(h: AccountHeadroom | null | undefined, label: string, confirm?: number | null): LowQuotaVerdict {
  if (h && !h.stale && (h.weekLeftPercent === 0 || h.fiveHourLeftPercent === 0)) {
    const resetsAt = h.weekLeftPercent === 0 ? h.resetsAt : h.fiveHourResetsAt ?? null
    const refill = refillText(resetsAt)
    return { ok: false, percentLeft: 0, resetsAt, error: `"${label}" has 0 % capacity left${refill ? `, ${refill}` : ''}; choose another account or wait for its reset.` }
  }
  const left = h?.weekLeftPercent ?? null
  if (left === null || left >= LOW_QUOTA_PERCENT) return { ok: true }
  if (typeof confirm === 'number' && Number.isFinite(confirm) && Math.abs(confirm - left) <= 1) return { ok: true }
  const resetsAt = h?.resetsAt ?? null
  const refill = refillText(resetsAt)
  return { ok: false, percentLeft: left, resetsAt, error: `"${label}" has only ${left} % of its week left${refill ? `, ${refill}` : ''}; agents moved there will stall. Confirm the move with that number to do it anyway.` }
}
