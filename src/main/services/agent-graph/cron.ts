/**
 * Five-field cron: `minute hour day-of-month month day-of-week`.
 *
 * Written rather than depended on: the whole matcher is a page, the semantics
 * people rely on are small (`*`, lists, ranges, steps, `* / N` without the
 * spaces), and owning it
 * means a schedule that misfires is debuggable here instead of inside a
 * dependency. Deliberately NOT supported: seconds, `L`/`W`/`#`, names for
 * months/days. A graph author who needs those has outgrown a cron string.
 *
 * Day-of-month and day-of-week follow the classic rule: when BOTH are
 * restricted, a time matches if EITHER does (so `0 9 1 * 1` is "the 1st, and
 * every Monday"). That is what every cron since Vixie does and what an author
 * copying an expression from elsewhere expects.
 */

export interface CronSpec {
  minute: Set<number>
  hour: Set<number>
  dom: Set<number>
  month: Set<number>
  dow: Set<number>
  /** Whether the author restricted these — drives the either/or rule. */
  domAny: boolean
  dowAny: boolean
}

const RANGES: Array<[keyof Omit<CronSpec, 'domAny' | 'dowAny'>, number, number]> = [
  ['minute', 0, 59],
  ['hour', 0, 23],
  ['dom', 1, 31],
  ['month', 1, 12],
  ['dow', 0, 7], // 7 = Sunday, folded onto 0 below
]

function parseField(field: string, lo: number, hi: number, label: string): Set<number> {
  const out = new Set<number>()
  for (const part of field.split(',')) {
    const m = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/)
    if (!m) throw new Error(`${label}: cannot parse "${part}"`)
    const [, base, stepRaw] = m
    const step = stepRaw ? Number(stepRaw) : 1
    if (!(step >= 1)) throw new Error(`${label}: step must be ≥ 1 in "${part}"`)
    let start: number
    let end: number
    if (base === '*') {
      start = lo
      end = hi
    } else if (base.includes('-')) {
      const [a, b] = base.split('-').map(Number)
      start = a
      end = b
    } else {
      start = Number(base)
      // `5/15` means "starting at 5, every 15" — a bare value with a step
      // ranges to the top; without a step it is just the one value.
      end = stepRaw ? hi : start
    }
    if (start < lo || end > hi || start > end) {
      throw new Error(`${label}: "${part}" is outside ${lo}-${hi}`)
    }
    for (let v = start; v <= end; v += step) out.add(v)
  }
  return out
}

export function parseCron(expr: string): CronSpec {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) {
    throw new Error(`expected 5 fields (minute hour day month weekday), got ${fields.length}`)
  }
  const spec = {} as CronSpec
  RANGES.forEach(([key, lo, hi], i) => {
    spec[key] = parseField(fields[i], lo, hi, key)
  })
  // Sunday may be written as 0 or 7.
  if (spec.dow.has(7)) {
    spec.dow.delete(7)
    spec.dow.add(0)
  }
  spec.domAny = fields[2] === '*'
  spec.dowAny = fields[4] === '*'
  return spec
}

/** Does this wall-clock minute satisfy the spec? Seconds are ignored. */
export function cronMatches(spec: CronSpec, at: Date): boolean {
  if (!spec.minute.has(at.getMinutes())) return false
  if (!spec.hour.has(at.getHours())) return false
  if (!spec.month.has(at.getMonth() + 1)) return false
  const domOk = spec.dom.has(at.getDate())
  const dowOk = spec.dow.has(at.getDay())
  if (spec.domAny && spec.dowAny) return true
  if (spec.domAny) return dowOk
  if (spec.dowAny) return domOk
  return domOk || dowOk
}

/** Truncate to the minute — the unit a cron tick is keyed on. */
export function minuteKey(at: Date): number {
  return Math.floor(at.getTime() / 60_000)
}
