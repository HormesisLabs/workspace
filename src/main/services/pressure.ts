// Pure pressure / health math — kept separate from the tick engine
// so it can be unit-tested without touching the database.

const DAY = 86_400_000

export interface PressureBreakdown {
  staleness: number
  deadline: number
  blocker: number
  momentum: number
  total: number
}

export type HealthStatus = 'healthy' | 'attention' | 'at_risk' | 'blocked' | 'dormant'

export interface HealthSnapshot {
  status: HealthStatus
  reasons: string[]
  taskCounts: { todo: number; in_progress: number; done: number; total: number }
  pressure: PressureBreakdown
}

export function stalenessPressure(lastSignalAt: string | null, now: number = Date.now()): number {
  if (!lastSignalAt) return 0.2 // never signaled → mild pressure
  const ageDays = (now - new Date(lastSignalAt).getTime()) / DAY
  if (ageDays < 3) return 0
  return Math.min(0.4, (ageDays - 3) * 0.02)
}

export function blockerPressure(hasBlocker: boolean): number {
  return hasBlocker ? 0.3 : 0
}

export function momentumPressure(
  recentSignals: Array<{ magnitude: number; createdAt: string }>,
  now: number = Date.now(),
): number {
  let sum = 0
  for (const s of recentSignals) {
    const ageDays = (now - new Date(s.createdAt).getTime()) / DAY
    const decay = Math.exp(-ageDays / 3) // half-life ~2 days
    sum += s.magnitude * decay
  }
  return Math.max(-0.3, Math.min(0.4, sum * 0.1))
}

export interface SnapshotInput {
  lastSignalAt: string | null
  recentSignals: Array<{ magnitude: number; type: string; createdAt: string }>
  taskCounts: { todo: number; in_progress: number; done: number; total: number }
  now?: number
}

export function computeSnapshot(input: SnapshotInput): HealthSnapshot {
  const now = input.now ?? Date.now()
  const hasBlocker = input.recentSignals.some((s) => s.type === 'blocker')

  const staleness = stalenessPressure(input.lastSignalAt, now)
  const deadline = 0 // TODO: derive once task deadlines exist
  const blocker = blockerPressure(hasBlocker)
  const momentum = momentumPressure(input.recentSignals, now)

  const total = Math.max(0, Math.min(1, staleness + deadline + blocker - Math.max(0, -momentum)))
  const pressure: PressureBreakdown = { staleness, deadline, blocker, momentum, total }

  const reasons: string[] = []
  let status: HealthStatus = 'healthy'

  if (hasBlocker) {
    status = 'blocked'
    reasons.push('Active blocker reported')
  } else if (total > 0.6) {
    status = 'at_risk'
    reasons.push('High pressure')
  } else if (total > 0.3 || input.taskCounts.in_progress > 3) {
    status = 'attention'
    if (total > 0.3) reasons.push('Moderate pressure')
    if (input.taskCounts.in_progress > 3) reasons.push(`${input.taskCounts.in_progress} tasks in progress`)
  } else if (!input.lastSignalAt || (now - new Date(input.lastSignalAt).getTime()) / DAY > 14) {
    status = 'dormant'
    reasons.push(input.lastSignalAt ? '14+ days since last signal' : 'No activity recorded')
  }

  return { status, reasons, taskCounts: input.taskCounts, pressure }
}
