import type { HealthReport } from '../../../shared/workspace-health'
import { formatDuration } from './invariants'

export const COMPACT_HEALTH_COLUMNS = 'severity | invariant | age | findingId | title | actions (id: label, * = dry-run unless apply)'

/** The report for a tool result: optionally filtered, optionally one line per finding. */
export function filterHealthReport(
  report: HealthReport,
  opts: { severity?: string; invariant?: string; compact?: boolean },
  now = Date.now(),
): unknown {
  const invariants = opts.invariant ? new Set(opts.invariant.split(',').map((s) => s.trim())) : null
  // 381: `plain` is the public panel's wording, not a second copy of every text for a tool to read.
  const findings = report.findings.filter((f) =>
    (!opts.severity || f.severity === opts.severity) && (!invariants || invariants.has(f.invariant))).map(({ plain: _plain, ...f }) => f)
  const head = { status: report.status, counts: report.counts, evaluatedAt: report.evaluatedAt, dismissed: report.dismissed, sourceErrors: report.sourceErrors, ...(report.dailyDisk ? { dailyDisk: report.dailyDisk } : {}) }
  if (!opts.compact) return { ...head, findings }
  return {
    ...head,
    columns: COMPACT_HEALTH_COLUMNS,
    findings: findings.map((f) =>
      `${f.severity} | ${f.invariant} | ${formatDuration(now - f.since)} | ${f.id} | ${f.title} | ${f.actions.map((a) => `${a.id}: ${a.label}${a.mutates ? '*' : ''}${a.humanOnly ? ' (human only)' : ''}`).join(', ') || '—'}`),
  }
}
