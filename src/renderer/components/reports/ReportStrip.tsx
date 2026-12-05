import { useEffect, useRef, useState } from 'react'
import { FEATURES } from '../../../shared/feature-flags'
import { formatHeadline, formatSecondary, latestRevision, localDay } from '../../../shared/reports'
import { useReportList, useStripHighlights } from '../../stores/reports'
import { ReportRow } from './ReportCard'
import { openReports } from './open-reports'
import './reports.css'

/**
 * The status-bar highlight (lane 338 §3): today's top good headlines plus any
 * open bad one, right after the latest-notice line. Still (no scroll, no
 * animation); whole items wrap out of sight when the bar is short of room.
 * A click opens today's digest above the bar.
 */
export function ReportStrip() {
  const { good, bad, more } = useStripHighlights()
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  if (!FEATURES.reports || good.length + bad.length + more === 0) return null
  return (
    <>
      <button
        ref={btn}
        type="button"
        className="rp-strip"
        data-testid="statusbar-reports"
        aria-expanded={open}
        aria-label="Today's report highlights"
        onClick={() => setOpen((v) => !v)}
      >
        {bad.map((h) => (
          // 453: a headline cut to fit the bar reads whole on hover (and in the digest).
          <span key={h.reportId} className="rp-strip-item" data-sev="bad" title={`${h.projectName} · ${formatHeadline(h.revision.headline)}`}><span className="rp-dot" /><span className="rp-p">{h.projectName}</span><span className="rp-strip-t">{formatHeadline(h.revision.headline)}</span></span>
        ))}
        {good.map((h) => (
          <span key={h.reportId} className="rp-strip-item" title={`${h.projectName} · ${formatHeadline(h.revision.headline)}${h.revision.secondary ? ` ${formatSecondary(h.revision.secondary)}` : ''}`}><span className="rp-tri" aria-hidden /><span className="rp-p">{h.projectName}</span><span className="rp-strip-t"><b>{formatHeadline(h.revision.headline)}</b>{h.revision.secondary ? ` ${formatSecondary(h.revision.secondary)}` : ''}</span></span>
        ))}
        {more > 0 && <span className="rp-strip-item rp-p">+{more}</span>}
      </button>
      {open && <DigestPopover anchor={btn.current} onClose={() => setOpen(false)} />}
    </>
  )
}

function DigestPopover({ anchor, onClose }: { anchor: HTMLElement | null; onClose(): void }) {
  const today = localDay(new Date())
  const reports = useReportList(null).filter((r) => {
    const b = r.buckets[r.buckets.length - 1]
    return b && localDay(new Date(latestRevision(b).at)) === today
  })
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !anchor?.contains(e.target as Node)) onClose() }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey) }
  }, [anchor, onClose])
  const rect = anchor?.getBoundingClientRect()
  const left = rect ? Math.max(10, Math.min(rect.left, window.innerWidth - 470)) : 10
  const bottom = rect ? window.innerHeight - rect.top + 6 : 40
  return (
    <div ref={ref} className="rp-pop" role="dialog" aria-label="Today's reports" style={{ left, bottom }}>
      <div className="rp-pop-h"><b>Today</b>{reports.length} report{reports.length === 1 ? '' : 's'}<button type="button" onClick={() => { openReports(null); onClose() }}>Open Reports →</button></div>
      {reports.length ? reports.slice(0, 8).map((r) => (
        <ReportRow key={r.id} report={r} rev={latestRevision(r.buckets[r.buckets.length - 1])} onClick={() => { openReports(r.projectId); onClose() }} />
      )) : <div className="rp-pop-empty">Nothing yet today.</div>}
    </div>
  )
}
