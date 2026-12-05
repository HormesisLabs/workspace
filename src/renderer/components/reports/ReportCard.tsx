import { deltaIsBetter, deltaOf, formatHeadline, formatSecondary, latestRevision, type Report, type ReportRevision } from '../../../shared/reports'
import './reports.css'

/**
 * One report card (lane 338; mock §4): project · title · time, the headline
 * with its delta, then a sparkline, a small table or one line, then the
 * source. Severity only tints the edge and the dot (tokens in reports.css).
 */

export function timeOf(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** The headline history of a report (oldest first), or the agent's own series. */
export function seriesOf(report: Report, rev: ReportRevision): number[] {
  if (rev.series && rev.series.length > 1) return rev.series
  return report.buckets.map((b) => latestRevision(b).headline.value).filter((v): v is number => typeof v === 'number')
}

export function sparkPoints(series: readonly number[], w = 300, h = 34): string {
  if (series.length < 2) return ''
  const max = Math.max(...series), min = Math.min(0, ...series)
  const span = max - min || 1
  return series.map((v, i) => `${((i / (series.length - 1)) * w).toFixed(1)},${(h - 3 - ((v - min) / span) * (h - 8)).toFixed(1)}`).join(' ')
}

export function Sparkline({ series }: { series: readonly number[] }) {
  const pts = sparkPoints(series)
  if (!pts) return null
  return (
    <div className="rp-spark-wrap">
      <svg className="rp-spark" viewBox="0 0 300 34" preserveAspectRatio="none" aria-hidden>
        <polygon className="rp-spark-area" points={`0,34 ${pts} 300,34`} />
        <polyline className="rp-spark-line" points={pts} vectorEffect="non-scaling-stroke" />
      </svg>
      {series.length >= 2 && (
        <div className="rp-spark-axis"><span>{series.length} periods</span><span>prev {series[series.length - 2]} · now {series[series.length - 1]}</span></div>
      )}
    </div>
  )
}

export function DeltaChip({ report, bucketKey, rev }: { report: Report; bucketKey: string; rev: ReportRevision }) {
  const d = deltaOf(report, bucketKey)
  if (d.vsPrev === null || d.vsPrev === 0) return null
  const better = deltaIsBetter(d.vsPrev, rev.headline.better)
  const label = `${d.vsPrev > 0 ? '▲' : '▼'} ${Math.abs(d.vsPrev).toLocaleString('en-US')}`
  return (
    <span className="rp-delta" data-dir={better ? 'better' : 'worse'} title={`vs previous ${report.period === 'none' ? 'value' : report.period}: ${d.prevValue}${d.mean7 !== null ? ` · 7-period mean ${d.mean7.toFixed(1)}` : ''}`}>
      {label}<span className="rp-delta-vs">vs prev</span>
    </span>
  )
}

type Kpi = NonNullable<ReportRevision['monitor']>['kpis'][number]

/** A monitor KPI's history: its value at the end of each bucket (oldest first), by stable key. */
export function kpiSeries(report: Report, key: string): number[] {
  const out: number[] = []
  for (const b of report.buckets) {
    const v = latestRevision(b).monitor?.kpis.find((k) => k.key === key)?.value
    if (typeof v === 'number') out.push(v)
  }
  return out
}

/** One KPI tile: label, value, change vs the previous period (coloured by better/worse), a 14-period line. Workspace computes all of it from its own history. */
export function KpiTile({ report, kpi }: { report: Report; kpi: Kpi }) {
  const series = typeof kpi.value === 'number' ? kpiSeries(report, kpi.key).slice(-14) : []
  const prev = series.length > 1 ? series[series.length - 2] : null
  const diff = typeof kpi.value === 'number' && prev !== null ? kpi.value - prev : null
  const better = diff === null || diff === 0 ? null : deltaIsBetter(diff, kpi.better)
  const pts = sparkPoints(series, 100, 16)
  return (
    <div className="rp-tile" title={kpi.hint}>
      <span className="rp-tile-l">{kpi.label}</span>
      <span className="rp-tile-v">{typeof kpi.value === 'number' ? kpi.value.toLocaleString('en-US') : kpi.value}{kpi.unit && <small>{kpi.unit}</small>}</span>
      <span className="rp-tile-d" data-dir={better === null ? undefined : better ? 'better' : 'worse'}>{diff === null ? '\u00a0' : diff === 0 ? '= prev' : `${diff > 0 ? '▲' : '▼'} ${Math.abs(diff).toLocaleString('en-US')} vs prev`}</span>
      {pts ? <svg className="rp-tile-spark" viewBox="0 0 100 16" preserveAspectRatio="none" aria-hidden><polyline points={pts} vectorEffect="non-scaling-stroke" /></svg> : <span className="rp-tile-spark" />}
    </div>
  )
}

export function MonitorBody({ report, rev, max = 3 }: { report: Report; rev: ReportRevision; max?: number }) {
  const m = rev.monitor
  if (!m) return null
  return (
    <>
      {m.kpis.length > 0 && <div className="rp-tiles">{m.kpis.slice(0, max).map((k) => <KpiTile key={k.key} report={report} kpi={k} />)}</div>}
      {m.anomalies.length > 0 && <ul className="rp-anom">{m.anomalies.slice(0, max === Infinity ? 5 : 2).map((a, i) => <li key={i}>{a}</li>)}</ul>}
    </>
  )
}

/** Footer source: who produced it and how it ran ("monitor sales · ran 2.1 s"). */
export function sourceOf(rev: ReportRevision): string {
  const m = rev.monitor
  if (!m) return rev.publisher.agentName ?? 'agent'
  const ran = `ran ${m.durationMs < 1000 ? `${m.durationMs} ms` : `${(m.durationMs / 1000).toFixed(1)} s`}`
  return `${rev.publisher.agentName ?? 'monitor'} · ${m.status === 'FAIL' ? 'FAIL · the lead is told first' : ran}${m.runs > 1 ? ` · same for ${m.runs} runs` : ''}`
}

export interface ReportCardProps {
  report: Report
  selected?: boolean
  /** The arrival variant: actions instead of the ⋯, no unread dot. */
  arrival?: { onOpen(): void; onKeep(): void; onDismiss(): void; timer?: boolean }
  onSelect?(): void
  onMenu?(e: React.MouseEvent): void
}

export function ReportCard({ report, selected, arrival, onSelect, onMenu }: ReportCardProps) {
  const bucket = report.buckets[report.buckets.length - 1]
  if (!bucket) return null
  const rev = latestRevision(bucket)
  const unread = !arrival && report.lastRev > report.seenRev
  const series = seriesOf(report, rev)
  const text = !!rev.headline.text
  const monitor = !!rev.monitor && (rev.monitor.kpis.length > 0 || rev.monitor.status === 'FAIL')
  return (
    <article
      className="rp-card"
      data-sev={rev.severity}
      data-unread={unread || undefined}
      data-arrival={arrival ? 'true' : undefined}
      aria-selected={selected || undefined}
      aria-label={`${report.projectName ?? ''} ${rev.title}: ${formatHeadline(rev.headline)}`}
      onClick={onSelect}
    >
      <div className="rp-head">
        <span className="rp-dot" aria-hidden />
        <span className="rp-proj" title={report.projectName ?? undefined}>{report.projectName ?? 'Project'}</span>
        <span className="rp-title" title={rev.title}>{rev.title}</span>
        {!arrival && <span className="rp-time">{timeOf(rev.at)}</span>}
      </div>
      {monitor ? (
        rev.monitor!.kpis.length ? <MonitorBody report={report} rev={rev} /> : <><div className="rp-metric"><span className="rp-value rp-value-text">FAIL</span></div>{rev.line && <div className="rp-line">{rev.line}</div>}</>
      ) : <>
      <div className="rp-metric">
        {text
          ? <span className="rp-value rp-value-text">{rev.headline.text}</span>
          : <span className="rp-value">{typeof rev.headline.value === 'number' ? rev.headline.value.toLocaleString('en-US') : ''}{rev.headline.unit && <small>{rev.headline.unit}</small>}</span>}
        {!text && <DeltaChip report={report} bucketKey={bucket.key} rev={rev} />}
        {rev.secondary && <span className="rp-second"><b>{formatSecondary(rev.secondary)}</b></span>}
      </div>
      {/* One body: a table, else the trend (numbers with history), else the line. The detail pane shows all of them. */}
      {rev.table && rev.table.length > 0 ? (
        <table className="rp-table"><tbody>{rev.table.map(([k, v], i) => <tr key={i}><td>{k}</td><td>{typeof v === 'number' ? v.toLocaleString('en-US') : v}</td></tr>)}</tbody></table>
      ) : !text && series.length > 1 ? (
        <Sparkline series={series.slice(-14)} />
      ) : rev.line ? (
        <div className="rp-line">{rev.line}</div>
      ) : null}
      </>}
      {rev.decisionPending && !arrival && <span className="rp-ask">Decision in Needs you</span>}
      <div className="rp-foot">
        <span className="rp-src" title={sourceOf(rev)}>{sourceOf(rev)}{arrival ? ' · just now' : ''}</span>
        {!arrival && bucket.revisions.length > 1 && <span className="rp-rev" title={`${bucket.revisions.length} updates this ${report.period}`}>↻ {bucket.revisions.length}×</span>}
        {arrival ? (
          <span className="rp-act">
            <button type="button" onClick={(e) => { e.stopPropagation(); arrival.onOpen() }}>Open</button>
            <button type="button" onClick={(e) => { e.stopPropagation(); arrival.onKeep() }} title="Keep this report in Reports: no more arrival cards for it">Keep in Reports</button>
          </span>
        ) : onMenu ? (
          <span className="rp-act"><button type="button" aria-label="Arrival settings" onClick={(e) => { e.stopPropagation(); onMenu(e) }}>⋯</button></span>
        ) : null}
      </div>
      {arrival && <button type="button" className="rp-x" aria-label="Dismiss" onClick={(e) => { e.stopPropagation(); arrival.onDismiss() }}>✕</button>}
      {arrival?.timer && <span className="rp-timer" aria-hidden />}
    </article>
  )
}

/** A compact row (Yesterday / older, the digest popover). */
export function ReportRow({ report, rev, onClick }: { report: Report; rev: ReportRevision; onClick?(): void }) {
  return (
    <button type="button" className="rp-row" data-sev={rev.severity} onClick={onClick}>
      <span className="rp-dot" aria-hidden />
      <span className="rp-row-t">{rev.title} <span>· {report.projectName ?? ''}</span></span>
      <span className="rp-row-v"><b>{formatHeadline(rev.headline)}</b>{rev.secondary ? ` · ${formatSecondary(rev.secondary)}` : ''}</span>
      <span className="rp-row-tm">{timeOf(rev.at)}</span>
    </button>
  )
}
