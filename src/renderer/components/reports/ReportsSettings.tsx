import { useCallback, useEffect, useMemo, useState } from 'react'
import { FEATURES } from '../../../shared/feature-flags'
import type { MonitorListRow } from '../../../shared/monitors'
import { formatHeadline, latestRevision, type Report } from '../../../shared/reports'
import { useReportsState } from '../../stores/reports'
import { ArrivalControl } from './ArrivalControl'
import './reports.css'

/**
 * Settings → Reports (lane 338 §4): every report any agent has published,
 * grouped by project, each with the three-way arrival choice; a project row
 * sets the default for that project's reports. Precedence: report > project >
 * severity default (only bad news shows an arrival card by default).
 */
export function ReportsSettings() {
  const { byId, rules, loaded } = useReportsState()
  const groups = useMemo(() => {
    const m = new Map<string, { name: string; reports: Report[] }>()
    for (const r of byId.values()) {
      const g = m.get(r.projectId) ?? { name: r.projectName ?? 'Project', reports: [] }
      g.reports.push(r)
      m.set(r.projectId, g)
    }
    for (const g of m.values()) g.reports.sort((a, b) => a.name.localeCompare(b.name))
    return [...m.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name))
  }, [byId])
  return (
    <section className="space-y-3">
      <p className="text-xs text-[rgb(var(--fg-muted))]">
        Agents publish reports with <code>workspace.reports.publish</code>. Choose what may slide in: <b>Arrival card</b> (optionally only at or above a number), <b>Reports only</b> (the feed and the status-bar highlight), or <b>Hide</b> (feed and history only). By default only bad news shows an arrival card, and a project set to Reports only still lets bad news through.
      </p>
      {loaded && groups.length === 0 ? (
        <div className="rp-empty">No reports yet. Each report an agent publishes appears here with its own choice.</div>
      ) : (
        <table className="rp-rules">
          <thead><tr><th>Report</th><th>Arrival</th><th>Last</th></tr></thead>
          <tbody>
            {groups.map(([projectId, g]) => [
              <tr key={projectId} data-kind="project">
                <td>{g.name} · all</td>
                <td><ArrivalControl projectId={projectId} name={null} severity="info" rules={rules} /></td>
                <td />
              </tr>,
              ...g.reports.map((r) => {
                const rev = latestRevision(r.buckets[r.buckets.length - 1])
                return (
                  <tr key={r.id} data-kind="report">
                    <td>{rev.title}</td>
                    <td><ArrivalControl projectId={projectId} name={r.name} severity={rev.severity} rules={rules} unit={rev.headline.unit} period={r.period} /></td>
                    <td>{formatHeadline(rev.headline)}</td>
                  </tr>
                )
              }),
            ])}
          </tbody>
        </table>
      )}
      {FEATURES.monitors && <MonitorsList />}
    </section>
  )
}

/**
 * Settings → Reports → Monitors (lane 338 v2): every project's monitors with
 * schedule, last and next run, and the human-only controls (Pause, Run now).
 * Approval happens on the judge card; editing happens in the repo.
 */
function MonitorsList() {
  const [rows, setRows] = useState<MonitorListRow[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const load = useCallback(() => { void window.workspace.monitors?.list().then((r) => setRows(r.monitors)).catch(() => setRows([])) }, [])
  useEffect(() => { load(); const t = setInterval(load, 15_000); return () => clearInterval(t) }, [load])
  const act = async (row: MonitorListRow, kind: 'pause' | 'resume' | 'run') => {
    setBusy(row.key)
    try {
      if (kind === 'run') await window.workspace.monitors?.runNow({ projectId: row.projectId, name: row.name })
      else await window.workspace.monitors?.setPaused({ projectId: row.projectId, name: row.name, paused: kind === 'pause' })
    } finally { setBusy(null); load() }
  }
  if (!rows) return null
  return (
    <div className="space-y-2" data-testid="monitors-list">
      <div className="rp-sub">Monitors</div>
      <p className="text-xs text-[rgb(var(--fg-muted))]">Project scripts Workspace runs on a schedule, with no agent. Agents add them with <code>workspace.monitors.validate</code> and <code>submit</code>; you approve each one on its card.</p>
      {rows.length === 0 ? <div className="rp-empty">No monitors yet. A project adds one in <code>.hormesis/monitors/</code>.</div> : (
        <table className="rp-rules">
          <thead><tr><th>Monitor</th><th>Schedule</th><th>Last run</th><th>Next</th><th /></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.key} data-kind="monitor">
                <td>{m.projectName} · {m.title}{m.openIncidents > 0 && <span className="rp-mon-st" data-st="fail"> · {m.openIncidents} open</span>}</td>
                <td>{!m.valid ? <span className="rp-mon-st" data-st="fail" title={m.errors.join('\n')}>invalid</span> : m.approval !== 'approved' ? <span className="rp-mon-st">{m.approval === 'pending' ? 'awaiting your approval' : m.approval === 'changed' ? 'changed · asks again' : m.approval}</span> : m.paused ? 'paused' : m.schedule}</td>
                <td>{m.lastRun ? <span className="rp-mon-st" data-st={m.lastRun.outcome === 'ok' ? 'ok' : m.lastRun.outcome === 'warn' ? 'warn' : 'fail'}>{m.lastRun.outcome === 'run-error' ? 'FAIL' : m.lastRun.outcome.toUpperCase()} · {new Date(m.lastRun.startedAt).toTimeString().slice(0, 5)}{m.lastRun.error ? ` · ${m.lastRun.error}` : ''}</span> : '—'}</td>
                <td>{m.nextRuns[0] ?? '—'}</td>
                <td>{m.approval === 'approved' && (
                  <span className="rp-mon-act">
                    <button type="button" className="rp-btn ghost" disabled={busy === m.key || m.paused} onClick={() => void act(m, 'run')}>Run now</button>
                    <button type="button" className="rp-btn ghost" disabled={busy === m.key} onClick={() => void act(m, m.paused ? 'resume' : 'pause')}>{m.paused ? 'Resume' : 'Pause'}</button>
                  </span>
                )}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
