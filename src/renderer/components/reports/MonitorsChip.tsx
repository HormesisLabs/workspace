import { useEffect, useRef, useState } from 'react'
import { FEATURES } from '../../../shared/feature-flags'
import { formatAge } from '../../lib/format-age'
import { useMonitorsSummary } from '../../stores/reports'
import { monitorsCount, type MonitorsSummary } from './monitors-chip-model'
import { openReports } from './open-reports'
import './MonitorsChip.css'

/**
 * 453 r3 (the agent's Rulings 7 and 8): the status bar's Monitors chip — "● Monitors · 1 failing · Roboshop · DB", red
 * when one fails, amber when one warns, quiet when all pass. It has a segment of its own (statusbar-fit.ts), so a
 * failing monitor never takes the notice's room or the accounts'. Several failing monitors are one chip with a count;
 * the name is the newest failing one's, and it is the first thing the chip gives up when the bar is short of room
 * (`data-mon="min"`). The raw error a run left is never on the bar: it is in the popover, one row per monitor.
 */
export function MonitorsChip() {
  const s = useMonitorsSummary()
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  if (!FEATURES.reports || !s.entries.length) return null
  const count = monitorsCount(s)
  return (
    <>
      <button ref={btn} type="button" className="monitors-chip" data-tone={s.tone} aria-expanded={open}
        aria-label={`Monitors: ${count}${s.lead ? ` — ${s.lead.name}` : ''}`}
        title={`Monitors: ${count}${s.lead ? ` — ${s.lead.name}` : ''} · click for each monitor's last run`}
        onClick={() => setOpen((v) => !v)}>
        <span aria-hidden className="monitors-chip-dot" />
        <span className="monitors-chip-word">Monitors</span>
        <span className="monitors-chip-count">· {count}</span>
        {s.lead && <span className="monitors-chip-name">· {s.lead.name}</span>}
      </button>
      {open && <MonitorsPopover summary={s} anchor={btn.current} onClose={() => setOpen(false)} />}
    </>
  )
}

function MonitorsPopover({ summary, anchor, onClose }: { summary: MonitorsSummary; anchor: HTMLElement | null; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [now] = useState(() => Date.now())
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
    <div ref={ref} className="rp-pop monitors-pop" role="dialog" aria-label="Monitors" style={{ left, bottom }}>
      <div className="rp-pop-h"><b>Monitors</b>{monitorsCount(summary)}<button type="button" onClick={() => { openReports(null); onClose() }}>Open Reports →</button></div>
      {summary.entries.map((m) => (
        <button key={m.reportId} type="button" className="monitors-row" data-tone={m.state} onClick={() => { openReports(m.projectId); onClose() }}>
          <span aria-hidden className="monitors-chip-dot" />
          <span className="monitors-row-main">
            <span className="monitors-row-head"><b>{m.name}</b><span>{m.state === 'fail' ? 'failing' : m.state === 'warn' ? 'warning' : 'ok'} · {formatAge(now - Date.parse(m.at))}</span></span>
            {m.detail && <span className="monitors-row-detail">{m.detail}</span>}
            {m.anomalies.map((a, i) => <span key={i} className="monitors-row-detail">{a}</span>)}
          </span>
        </button>
      ))}
    </div>
  )
}
