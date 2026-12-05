/**
 * 606: when a low account refills, in the human's local clock: "refills in 4 h (19:00)".
 * `resetsAt` is the weekly reset in epoch ms (the gauge's weekResetsAt, headroom's resetsAt).
 * Empty when unknown. Pure; local time is the machine's, which is the human's.
 */
export function refillText(resetsAt: number | null | undefined, now: number = Date.now()): string {
  if (!resetsAt || !Number.isFinite(resetsAt)) return ''
  const ms = resetsAt - now
  if (ms <= 0) return 'refills now'
  const at = new Date(resetsAt)
  const clock = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  if (ms < 3_600_000) return `refills in ${Math.max(1, Math.round(ms / 60_000))} min (${clock})`
  if (ms < 24 * 3_600_000) return `refills in ${Math.round(ms / 3_600_000)} h (${clock})`
  return `refills ${at.toLocaleDateString(undefined, { weekday: 'short' })} ${clock}`
}

/** "MAX2 has 5 % of its week left · refills in 4 h (19:00)": the low-credit question's title, for one agent
 *  or a batch, in the dialog and in the Retry-all toast alike (606). */
export function lowCreditTitle(label: string, percentLeft: number, resetsAt: number | null | undefined, now: number = Date.now()): string {
  const refill = refillText(resetsAt, now)
  return `${label} has ${percentLeft} % of its week left${refill ? ` · ${refill}` : ''}`
}
