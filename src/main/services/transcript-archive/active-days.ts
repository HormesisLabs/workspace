import { readFileSync, statSync, writeFileSync, renameSync } from 'fs'

export function localDay(now: number): string {
  const d = new Date(now)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
/** Dates only: no input contents or activity timestamps are retained. */
export class ActiveDays {
  private dates: string[] = []
  constructor(private file: string) {
    try {
      if (statSync(file).size > 16384) return
      const value = JSON.parse(readFileSync(file, 'utf8'))
      if (value.version !== 1 || !Array.isArray(value.days)) return
      this.dates = [...new Set<string>(value.days.filter((s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && localDay(new Date(s + 'T12:00:00').getTime()) === s))].sort().slice(-64)
    } catch { /* Missing/corrupt history cannot make a transcript eligible. */ }
  }
  record(now: number): void {
    const day = localDay(now)
    if (this.dates.includes(day)) return
    const next = [...this.dates, day].sort().slice(-64)
    writeFileSync(this.file + '.tmp', JSON.stringify({ version: 1, days: next }), { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.dates = next
  }
  days(): string[] { return [...this.dates] }
}
export const activeDaysSince = (mtime: number, days: readonly string[], now: number): number =>
  [...new Set(days)].filter(day => day > localDay(mtime) && day <= localDay(now)).length
