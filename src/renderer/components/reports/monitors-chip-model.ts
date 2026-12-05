import { effectiveRule, formatHeadline, latestRevision, type MonitorRevision, type Report, type ReportRules } from '../../../shared/reports'

/**
 * 453 r3 (founder on card 6c9b5531: "monitoring stuff should have proper works … and reserved space"; the agent's Ruling
 * 7): a monitor's state is not a notice. The status bar gives monitors one chip of their own — "Monitors · 1 failing"
 * and the failing monitor's name — and its popover carries each monitor's raw error. A monitor is a report whose latest
 * revision a monitor produced (`revision.monitor`, lane 338 v2); its state is that run's status. Pure.
 */

export type MonitorState = 'fail' | 'warn' | 'ok'

export interface MonitorEntry {
  reportId: string
  projectId: string
  /** "Roboshop · DB" — the project and the monitor's own title. */
  name: string
  state: MonitorState
  /** The raw words the run left: its summary, else its headline; then its anomalies. Popover only, never the bar. */
  detail: string
  anomalies: string[]
  at: string
}

export interface MonitorsSummary {
  entries: MonitorEntry[]
  failing: number
  warning: number
  /** The worst state there is (`ok` when every monitor passed). */
  tone: MonitorState
  /** The monitor the chip names: the newest failing one, else the newest warning one; null when all pass. */
  lead: MonitorEntry | null
}

const STATE: Record<MonitorRevision['status'], MonitorState> = { FAIL: 'fail', WARN: 'warn', OK: 'ok' }
const RANK: Record<MonitorState, number> = { fail: 0, warn: 1, ok: 2 }

/** True when a monitor produced this report's latest revision: the chip shows it, the report strip does not. */
export function isMonitorReport(r: Report): boolean {
  const b = r.buckets[r.buckets.length - 1]
  return !!b && !!latestRevision(b).monitor
}

export function monitorsSummary(reports: readonly Report[], rules: ReportRules): MonitorsSummary {
  const entries: MonitorEntry[] = []
  for (const r of reports) {
    const b = r.buckets[r.buckets.length - 1]
    if (!b) continue
    const rev = latestRevision(b)
    if (!rev.monitor || effectiveRule(rules, r.projectId, r.name, rev.severity).rule === 'hidden') continue
    entries.push({
      reportId: r.id, projectId: r.projectId, name: [r.projectName, rev.title || r.name].filter(Boolean).join(' · '),
      state: STATE[rev.monitor.status] ?? 'warn', detail: rev.monitor.summary || formatHeadline(rev.headline) || rev.line || '',
      anomalies: rev.monitor.anomalies.slice(0, 3), at: rev.at,
    })
  }
  entries.sort((a, b) => RANK[a.state] - RANK[b.state] || b.at.localeCompare(a.at))
  const failing = entries.filter((e) => e.state === 'fail').length, warning = entries.filter((e) => e.state === 'warn').length
  return { entries, failing, warning, tone: failing ? 'fail' : warning ? 'warn' : 'ok', lead: entries[0] && entries[0].state !== 'ok' ? entries[0] : null }
}

/** The chip's count words: "1 failing", "2 failing · 1 warning", "3 ok". */
export function monitorsCount(s: MonitorsSummary): string {
  if (!s.failing && !s.warning) return `${s.entries.length} ok`
  return [s.failing ? `${s.failing} failing` : '', s.warning ? `${s.warning} warning` : ''].filter(Boolean).join(' · ')
}
