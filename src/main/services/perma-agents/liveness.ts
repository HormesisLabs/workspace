import type { PermaLiveness } from './schema'

/**
 * Is a perma agent's output artifact on time? Pure: the caller supplies the
 * artifact's mtime (null when missing) and the clock, in LOCAL time — a
 * deadline of "08:30" means the human's 08:30.
 *
 * Two shapes:
 *  - `deadline: "HH:MM"`: by that time today the artifact must have been
 *    written today. Before the deadline nothing is late (the agent still has
 *    time); after it, an artifact from yesterday or missing is late.
 *  - `maxAgeMinutes`: the artifact must never be older than that.
 *
 * Every verdict carries an EPISODE key: the same lateness must escalate once,
 * not once a minute. A deadline episode is the day; a max-age episode is the
 * artifact's last write (a fresh write that goes stale again is a new episode).
 */

export interface LivenessVerdict {
  late: boolean
  /** Human-readable, for the escalation and the list. */
  detail: string
  /** Stable while the same lateness persists; absent when on time. */
  episode?: string
  /** When the next deadline passes (deadline mode), for the list. */
  dueAt?: number
}

const pad = (n: number) => String(n).padStart(2, '0')
export const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

function fmtAge(ms: number): string {
  const m = Math.round(ms / 60_000)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h}h${m % 60 ? ` ${m % 60}m` : ''}`
  return `${Math.floor(h / 24)}d`
}

export function evaluateLiveness(liveness: PermaLiveness, artifactMtime: number | null, now: number): LivenessVerdict {
  const nowDate = new Date(now)
  const verdicts: LivenessVerdict[] = []

  if (liveness.deadline) {
    const [hh, mm] = liveness.deadline.split(':').map(Number)
    const dueToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), hh, mm, 0, 0).getTime()
    const startOfDay = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime()
    const writtenToday = artifactMtime !== null && artifactMtime >= startOfDay
    const dueAt = now < dueToday ? dueToday : dueToday + 86_400_000
    if (now >= dueToday && !writtenToday) {
      verdicts.push({
        late: true,
        episode: `deadline:${dayKey(nowDate)}`,
        dueAt,
        detail: artifactMtime === null
          ? `${liveness.output} is missing; it was due today by ${liveness.deadline}`
          : `${liveness.output} was due today by ${liveness.deadline}; last written ${fmtAge(now - artifactMtime)} ago`,
      })
    } else {
      verdicts.push({ late: false, dueAt, detail: writtenToday ? `${liveness.output} written today` : `${liveness.output} due by ${liveness.deadline}` })
    }
  }

  if (liveness.maxAgeMinutes !== undefined) {
    const maxMs = liveness.maxAgeMinutes * 60_000
    if (artifactMtime === null) {
      verdicts.push({ late: true, episode: 'age:missing', detail: `${liveness.output} is missing (expected at most ${fmtAge(maxMs)} old)` })
    } else if (now - artifactMtime > maxMs) {
      verdicts.push({ late: true, episode: `age:${Math.floor(artifactMtime)}`, detail: `${liveness.output} is ${fmtAge(now - artifactMtime)} old (expected at most ${fmtAge(maxMs)})` })
    } else {
      verdicts.push({ late: false, detail: `${liveness.output} written ${fmtAge(now - artifactMtime)} ago` })
    }
  }

  const late = verdicts.find((v) => v.late)
  if (late) return late
  const dueAt = verdicts.find((v) => v.dueAt)?.dueAt
  return { late: false, detail: verdicts.map((v) => v.detail).join('; ') || 'no liveness check', dueAt }
}
