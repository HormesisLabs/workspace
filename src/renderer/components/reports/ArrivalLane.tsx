import { useCallback, useEffect, useRef, useState } from 'react'
import { FEATURES } from '../../../shared/feature-flags'
import { ARRIVAL_GOOD_TTL_MS, ARRIVAL_MERGE_MS, formatHeadline, formatSecondary, type ReportArrival } from '../../../shared/reports'
import { useReportsState } from '../../stores/reports'
import { ReportCard, sourceOf } from './ReportCard'
import { setReportRule } from './ArrivalControl'
import { openReports } from './open-reports'
import './reports.css'

/**
 * The quiet arrival card (lane 338 §2). Main already decided it should show
 * (rule, threshold, incident, not while typing); this only paints it:
 * one card at a time, more within 60 s merge into one; good fades after 8 s
 * (hover pauses), bad stays until clicked or ✕. Never moves focus, never dims,
 * its own fixed spot (not the toast stack). When the keyboard is in a
 * terminal it takes the top right, away from the composer.
 */

interface Shown { items: ReportArrival[]; firstAt: number }

export function ArrivalLane() {
  const [shown, setShown] = useState<Shown | null>(null)
  const [place, setPlace] = useState<'bottom' | 'top'>('bottom')
  const hover = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { byId } = useReportsState()

  const clear = useCallback(() => { if (timer.current) clearTimeout(timer.current); timer.current = null }, [])
  const dismiss = useCallback(() => { clear(); setShown(null) }, [clear])

  useEffect(() => {
    if (!FEATURES.reports) return
    const api = window.workspace?.reports
    if (!api) return
    return api.onArrival((e) => {
      const inTerminal = !!(document.activeElement && document.activeElement.closest('.xterm'))
      setPlace(inTerminal ? 'top' : 'bottom')
      setShown((cur) => (cur && Date.now() - cur.firstAt < ARRIVAL_MERGE_MS
        ? { ...cur, items: mergeArrival(cur.items, e) }
        : { items: [e], firstAt: Date.now() }))
    })
  }, [])

  // Good-only cards fade; anything bad stays until the founder acts.
  const anyBad = !!shown?.items.some((i) => i.revision.severity === 'bad')
  const arm = useCallback(() => {
    clear()
    if (!shown || anyBad) return
    timer.current = setTimeout(() => { if (!hover.current) setShown(null) }, ARRIVAL_GOOD_TTL_MS)
  }, [shown, anyBad, clear])
  useEffect(() => { arm(); return clear }, [arm, clear])

  if (!shown) return null
  const open = (projectId: string | null) => { for (const i of shown.items) void window.workspace.reports?.seen(i.reportId); openReports(projectId); dismiss() }
  const onEnter = () => { hover.current = true; clear() }
  const onLeave = () => { hover.current = false; arm() }

  if (shown.items.length > 1) {
    return (
      <div className="rp-lane" data-place={place} data-testid="report-arrival" onMouseEnter={onEnter} onMouseLeave={onLeave}>
        <article className="rp-card rp-burst" data-arrival="true" data-sev={anyBad ? 'bad' : 'good'} aria-live="polite">
          <div className="rp-head"><span className="rp-dot" /><span className="rp-title">{shown.items.length} new reports</span></div>
          <ul>
            {shown.items.map((i) => (
              <li key={i.reportId} data-sev={i.revision.severity}><span className="rp-dot" /><span>{i.projectName}</span><b>{i.event ? i.event.title : formatHeadline(i.revision.headline)}</b>{i.event ? '' : i.revision.secondary ? formatSecondary(i.revision.secondary) : i.revision.title}</li>
            ))}
          </ul>
          <div className="rp-foot"><span className="rp-src">within a minute</span><span className="rp-act"><button type="button" onClick={() => open(null)}>Open Reports</button></span></div>
          <button type="button" className="rp-x" aria-label="Dismiss" onClick={dismiss}>✕</button>
        </article>
      </div>
    )
  }

  const one = shown.items[0]
  if (one.event) {
    // A monitor event ("49 lei · Lectura lunii"): its own lines, not the report's KPI card.
    const many = one.event.lines.length > 1
    return (
      <div className="rp-lane" data-place={place} data-testid="report-arrival" onMouseEnter={onEnter} onMouseLeave={onLeave} aria-live="polite">
        <article className="rp-card rp-event" data-arrival="true" data-sev={one.revision.severity === 'bad' ? 'bad' : 'good'} aria-label={`${one.projectName ?? ''} ${one.event.title}`}>
          <div className="rp-head"><span className="rp-dot" aria-hidden /><span className="rp-proj">{one.projectName ?? 'Project'}</span><span className="rp-title">{one.event.title}</span></div>
          {many
            ? <ul className="rp-event-lines">{one.event.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            : <div className="rp-line">{one.event.lines[0]}</div>}
          <div className="rp-foot">
            <span className="rp-src">{sourceOf(one.revision).split(' · ')[0]} · just now</span>
            <span className="rp-act">
              <button type="button" onClick={() => open(one.projectId)}>Open</button>
              <button type="button" onClick={() => { void setReportRule(one.projectId, one.name, 'reports-only'); dismiss() }} title="Keep this monitor's events in Reports: no more arrival cards for it">Keep in Reports</button>
            </span>
          </div>
          <button type="button" className="rp-x" aria-label="Dismiss" onClick={() => { void window.workspace.reports?.seen(one.reportId); dismiss() }}>✕</button>
          {!anyBad && <span className="rp-timer" aria-hidden />}
        </article>
      </div>
    )
  }
  const report = byId.get(one.reportId)
  if (!report) return null
  return (
    <div className="rp-lane" data-place={place} data-testid="report-arrival" onMouseEnter={onEnter} onMouseLeave={onLeave} aria-live="polite">
      <ReportCard
        report={report}
        arrival={{
          timer: !anyBad,
          onOpen: () => open(one.projectId),
          onKeep: () => { void setReportRule(one.projectId, one.name, 'reports-only'); dismiss() },
          onDismiss: () => { void window.workspace.reports?.seen(one.reportId); dismiss() },
        }}
      />
    </div>
  )
}

/** Within the merge window: a second batch of the same monitor's events joins the first card's lines; anything else replaces that report's entry. */
export function mergeArrival(items: ReportArrival[], e: ReportArrival): ReportArrival[] {
  const same = items.find((x) => x.reportId === e.reportId)
  if (same?.event && e.event && same.event.rule === e.event.rule) {
    const lines = [...same.event.lines, ...e.event.lines]
    const eventIds = [...same.event.eventIds, ...e.event.eventIds]
    const merged: ReportArrival = { ...e, event: { ...e.event, lines, eventIds, title: `${eventIds.length} new · ${e.name}` } }
    return [...items.filter((x) => x !== same), merged]
  }
  return [...items.filter((x) => x.reportId !== e.reportId), e]
}
