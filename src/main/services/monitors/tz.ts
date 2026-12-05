/** Wall-clock parts of an instant in an IANA zone (Intl, never the host's local Date). */
export function zoned(ms: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number; dow: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short', hourCycle: 'h23' }).formatToParts(new Date(ms))
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'))
  return { y: Number(get('year')), mo: Number(get('month')), d: Number(get('day')), h: Number(get('hour')), mi: Number(get('minute')), dow }
}

const pad = (n: number) => String(n).padStart(2, '0')

/** "09:00" in the zone. */
export function clockIn(ms: number, tz: string): string {
  const z = zoned(ms, tz)
  return `${pad(z.h)}:${pad(z.mi)}`
}

/** The zoned calendar day of an instant (`2026-10-05`) — the report store derives week/month from it; '' for run/none. */
export function periodOfIn(ms: number, tz: string, period: 'day' | 'week' | 'month' | 'run' | 'none'): string {
  if (period === 'run' || period === 'none') return ''
  const z = zoned(ms, tz)
  return `${z.y}-${pad(z.mo)}-${pad(z.d)}`
}
