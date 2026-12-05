import { useEffect, useMemo, useState } from 'react'
import { registerView, type ViewPaneProps } from './registry'
import { deltaOf, formatHeadline, formatSecondary, latestRevision, localDay, type Report, type ReportBucket, type ReportRevision } from '../../shared/reports'
import { useReportList, useReportsState } from '../stores/reports'
import { MonitorBody, ReportCard, ReportRow, timeOf } from '../components/reports/ReportCard'
import { ArrivalControl } from '../components/reports/ArrivalControl'
import { REPORTS_SCOPE_EVENT } from '../components/reports/open-reports'
import '../components/reports/reports.css'

/**
 * The Reports view (lane 338; mock §3): one reusable tab. A project switcher
 * (All projects · each project that has reports) and a day switcher; the
 * digest row (one tile per project); Today as cards; earlier days as rows; the
 * selected report's detail on the right. Everything is read from the reports
 * store; history beyond the pushed summary is fetched on demand.
 */


const dayOfRev = (r: ReportRevision) => localDay(new Date(r.at))
const shiftDay = (day: string, by: number) => {
  const [y, m, d] = day.split('-').map(Number)
  return localDay(new Date(y, m - 1, d + by, 12))
}
const dayLabel = (day: string, today: string) => {
  if (day === today) return 'Today'
  if (day === shiftDay(today, -1)) return 'Yesterday'
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d, 12).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
}

/** The report as it stood on `day`: its newest revision dated that day or earlier within that day's bucket. */
export function revisionOn(report: Report, day: string): { bucket: ReportBucket; rev: ReportRevision } | null {
  for (let i = report.buckets.length - 1; i >= 0; i--) {
    const b = report.buckets[i]
    const revs = b.revisions.filter((r) => dayOfRev(r) <= day)
    const rev = revs[revs.length - 1]
    if (rev && dayOfRev(rev) === day) return { bucket: b, rev }
    if (rev && dayOfRev(rev) < day) return null
  }
  return null
}

/** A report trimmed to what it looked like on `day`, so the card shows that day's revision. */
function asOf(report: Report, day: string): Report | null {
  const hit = revisionOn(report, day)
  if (!hit) return null
  const idx = report.buckets.indexOf(hit.bucket)
  const bucket = { ...hit.bucket, revisions: hit.bucket.revisions.filter((r) => dayOfRev(r) <= day) }
  return { ...report, buckets: [...report.buckets.slice(0, idx), bucket] }
}

function ReportsView({ state, visible }: ViewPaneProps) {
  const initial = typeof state?.projectId === 'string' ? state.projectId : null
  const [projectId, setProjectId] = useState<string | null>(initial)
  const today = localDay(new Date())
  const [day, setDay] = useState(today)
  const [selected, setSelected] = useState<string | null>(null)
  const all = useReportList(null)
  const { rules, loaded } = useReportsState()

  useEffect(() => {
    const on = (e: Event) => { const p = (e as CustomEvent<{ projectId?: string | null }>).detail?.projectId; setProjectId(p ?? null); setDay(localDay(new Date())) }
    window.addEventListener(REPORTS_SCOPE_EVENT, on)
    return () => window.removeEventListener(REPORTS_SCOPE_EVENT, on)
  }, [])

  const projects = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of all) if (!m.has(r.projectId)) m.set(r.projectId, r.projectName ?? 'Project')
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [all])
  const scoped = useMemo(() => all.filter((r) => !projectId || r.projectId === projectId), [all, projectId])
  const onDay = useMemo(() => scoped.map((r) => asOf(r, day)).filter((r): r is Report => !!r)
    .sort((a, b) => latestRevision(b.buckets[b.buckets.length - 1]).at.localeCompare(latestRevision(a.buckets[a.buckets.length - 1]).at)), [scoped, day])
  const earlier = useMemo(() => {
    const out: Array<{ day: string; items: Array<{ report: Report; rev: ReportRevision }> }> = []
    for (let i = 1; i <= 6; i++) {
      const d = shiftDay(day, -i)
      const items = scoped.map((r) => { const h = revisionOn(r, d); return h ? { report: r, rev: h.rev } : null }).filter((x): x is { report: Report; rev: ReportRevision } => !!x)
      if (items.length) out.push({ day: d, items })
    }
    return out
  }, [scoped, day])

  const sel = (selected && onDay.find((r) => r.id === selected)) || onDay[0] || null
  // Opening a card marks it seen (only while this tab is visible).
  useEffect(() => {
    if (!visible || !sel || day !== today || sel.lastRev <= sel.seenRev) return
    void window.workspace.reports?.seen(sel.id)
  }, [visible, sel?.id, sel?.lastRev, day, today]) // eslint-disable-line react-hooks/exhaustive-deps

  const digest = useMemo(() => {
    const m = new Map<string, Report[]>()
    for (const r of onDay) m.set(r.projectId, [...(m.get(r.projectId) ?? []), r])
    return [...m.entries()]
  }, [onDay])

  return (
    <div className="rp-view-box">
    <div className="rp-view">
      <div className="rp-main">
        <div className="rp-top">
          <h2>Reports</h2>
          <div className="rp-seg" role="group" aria-label="Project">
            <button type="button" aria-pressed={!projectId} onClick={() => setProjectId(null)}>All projects</button>
            {projects.map(([id, name]) => <button key={id} type="button" aria-pressed={projectId === id} onClick={() => setProjectId(id)}>{name}</button>)}
          </div>
          <span className="rp-day">
            <button type="button" aria-label="Previous day" onClick={() => setDay(shiftDay(day, -1))}>‹</button>
            {dayLabel(day, today)}{day !== today ? '' : `, ${new Date().toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`}
            <button type="button" aria-label="Next day" disabled={day >= today} onClick={() => setDay(shiftDay(day, 1))}>›</button>
          </span>
        </div>

        {loaded && all.length === 0 ? (
          <div className="rp-empty">
            No reports yet. Lead and monitoring agents publish them with <code>workspace.reports.publish</code>: one headline (a number or a short text), a severity, and an optional line, table or sparkline. A daily report updates in place; only bad news, or good news above the threshold you set, slides in.
          </div>
        ) : (
          <>
            {!projectId && digest.length > 1 && (
              <div className="rp-digest">
                {digest.map(([pid, reps]) => (
                  <button key={pid} type="button" className="rp-dg" onClick={() => setProjectId(pid)}>
                    <span className="rp-dg-h">{reps[0].projectName ?? 'Project'}<span className="rp-cnt">{reps.length} report{reps.length === 1 ? '' : 's'}</span></span>
                    {reps.slice(0, 3).map((r) => {
                      const rev = latestRevision(r.buckets[r.buckets.length - 1])
                      return <span key={r.id} className="rp-dg-l" data-sev={rev.severity}><span className="rp-dot" /><span className="rp-dg-t"><b>{formatHeadline(rev.headline)}</b> {rev.secondary ? formatSecondary(rev.secondary) : rev.title}</span></span>
                    })}
                  </button>
                ))}
              </div>
            )}
            <div className="rp-band">{dayLabel(day, today)}</div>
            {onDay.length ? (
              <div className="rp-feed">
                {onDay.map((r) => <ReportCard key={r.id} report={r} selected={sel?.id === r.id} onSelect={() => setSelected(r.id)} />)}
              </div>
            ) : <div className="rp-pop-empty">Nothing published {day === today ? 'yet today' : 'that day'}.</div>}
            {earlier.map((g) => (
              <div key={g.day} className="rp-rows">
                <div className="rp-band">{dayLabel(g.day, today)}</div>
                {g.items.map(({ report, rev }) => <ReportRow key={report.id} report={report} rev={rev} onClick={() => { setDay(g.day); setSelected(report.id) }} />)}
              </div>
            ))}
          </>
        )}
      </div>
      {sel ? <ReportDetail report={sel} rules={rules} /> : <aside className="rp-detail" />}
    </div>
    </div>
  )
}

function ReportDetail({ report, rules }: { report: Report; rules: ReturnType<typeof useReportsState>['rules'] }) {
  const bucket = report.buckets[report.buckets.length - 1]
  const rev = latestRevision(bucket)
  const d = deltaOf(report, bucket.key)
  const bars = report.buckets.slice(-14).map((b) => latestRevision(b).headline.value).filter((v): v is number => typeof v === 'number')
  const max = Math.max(1, ...bars)
  const tables = useMonitorTables(report, rev)
  return (
    <aside className="rp-detail" aria-label={`${rev.title} detail`}>
      <div className="rp-detail-meta"><span>{report.projectName ?? ''} · {report.name}</span><span>updated {timeOf(rev.at)}</span></div>
      <h3>{rev.title}</h3>
      <div>
        {rev.headline.text
          ? <div className="rp-big text">{rev.headline.text}</div>
          : <div className="rp-big">{rev.headline.value?.toLocaleString('en-US')}{rev.headline.unit && <small>{rev.headline.unit}</small>}</div>}
        {(rev.secondary || rev.line) && <div className="rp-second">{rev.secondary && <b>{formatSecondary(rev.secondary)}</b>}{rev.secondary && rev.line ? ' · ' : ''}{rev.line}</div>}
      </div>
      {!rev.headline.text && (
        <div className="rp-vs">
          <div>This {report.period === 'none' ? 'value' : report.period}<b>{rev.headline.value?.toLocaleString('en-US') ?? '—'}</b></div>
          <div>Previous<b>{d.prevValue?.toLocaleString('en-US') ?? '—'}</b></div>
          <div>7-period avg<b>{d.mean7 !== null ? d.mean7.toFixed(1) : '—'}</b></div>
        </div>
      )}
      {bars.length > 1 && (
        <>
          <div className="rp-sub">Last {bars.length} periods</div>
          <div className="rp-bars">{bars.map((v, i) => <i key={i} data-k={i === bars.length - 1 ? 'now' : i === bars.length - 2 ? 'prev' : undefined} style={{ height: `${Math.max(3, (v / max) * 100)}%` }} />)}</div>
        </>
      )}
      {rev.table && rev.table.length > 0 && (
        <table className="rp-table"><tbody>{rev.table.map(([k, v], i) => <tr key={i}><td>{k}</td><td>{typeof v === 'number' ? v.toLocaleString('en-US') : v}</td></tr>)}</tbody></table>
      )}
      {rev.monitor && <MonitorBody report={report} rev={rev} max={Infinity} />}
      {tables.map((t, ti) => (
        <div key={ti} className="rp-dtable-wrap">
          <div className="rp-sub">{t.title} ({t.rows.length})</div>
          <table className="rp-dtable">
            <thead><tr>{t.columns.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
            <tbody>{t.rows.map((row, i) => <tr key={i}>{row.map((c, j) => <td key={j} data-num={typeof c === 'number' || undefined}>{c === null ? '—' : typeof c === 'number' ? c.toLocaleString('en-US') : c}</td>)}</tr>)}</tbody>
          </table>
        </div>
      ))}
      <div className="rp-sub">{rev.monitor ? 'Changes' : 'Updates'} this {report.period === 'none' ? 'report' : report.period}</div>
      <div className="rp-revs">
        {[...bucket.revisions].reverse().slice(0, 8).map((r) => (
          <div key={`${r.rev}-${r.at}`}><span>{timeOf(r.at)}</span><span><b>{formatHeadline(r.headline)}</b>{r.secondary ? ` · ${formatSecondary(r.secondary)}` : ''}</span><span>{ARRIVAL_WORD[r.arrival]}</span></div>
        ))}
      </div>
      <div className="rp-sub">Arrival</div>
      <ArrivalControl projectId={report.projectId} name={report.name} severity={rev.severity} rules={rules} unit={rev.headline.unit} period={report.period} />
      <div className="rp-btns">
        {report.owner !== 'released' && !report.owner.startsWith('monitor:') && (
          <button type="button" className="rp-btn ghost" title={`Owned by ${report.owner}. Let the next agent that publishes "${report.name}" take it over.`} onClick={() => void window.workspace.reports?.release(report.id)}>Let another agent update this</button>
        )}
      </div>
    </aside>
  )
}

/** Monitor tables never travel in the push; the detail fetches the full report once per revision it shows. */
function useMonitorTables(report: Report, rev: ReportRevision): NonNullable<NonNullable<ReportRevision['monitor']>['tables']> {
  const [tables, setTables] = useState<NonNullable<NonNullable<ReportRevision['monitor']>['tables']>>([])
  useEffect(() => {
    if (!rev.monitor) { setTables([]); return }
    let live = true
    void window.workspace.reports?.get(report.id).then((r) => {
      if (!live || !r.report) return
      const b = r.report.buckets[r.report.buckets.length - 1]
      setTables(b ? latestRevision(b).monitor?.tables ?? [] : [])
    })
    return () => { live = false }
  }, [report.id, rev.rev, rev.monitor])
  return tables
}

const ARRIVAL_WORD: Record<ReportRevision['arrival'], string> = {
  card: 'arrival card', 'reports-only': 'silent', hidden: 'hidden', 'held-typing': 'held (typing)', 'suppressed-ask': 'in Needs you', 'not-eligible': 'silent',
}

registerView({ kind: 'reports', displayName: 'Reports', component: ReportsView, initialState: () => ({ projectId: null }) })
