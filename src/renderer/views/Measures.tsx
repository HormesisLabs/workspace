import { useEffect, useRef, useState } from 'react'
import type { OrgMeasuresView } from '../../shared/run-cost'
import { FEATURES } from '../../shared/feature-flags'
import { registerView, type ViewPaneProps } from './registry'
import { MeasuresCells } from './RunCost'
import './RunCost.css'

/**
 * F1b (P-V7): the org's measures, then each project's. Every number counts
 * into place when the view first shows, and moves when a run changes it (the
 * view re-reads every 30 s while its tab is visible). `focusRoot` marks one
 * project and scrolls it into view. Reads `workspace.graph.orgMeasures`, the
 * same numbers as GET /api/measures/org.
 */

export const ORG_MEASURES_REFRESH_MS = 30_000

export function OrgMeasures({ days = 28, focusRoot, visible = true }: { days?: number; focusRoot?: string; visible?: boolean }) {
  const [view, setView] = useState<OrgMeasuresView | null>(null)
  const [loaded, setLoaded] = useState(false)
  const focused = useRef<HTMLLIElement | null>(null)
  useEffect(() => {
    if (!visible) return
    let live = true
    const read = () => void window.workspace.graph.orgMeasures?.({ days })
      .then((v) => { if (live) { setView(v); setLoaded(true) } })
      .catch(() => { if (live) setLoaded(true) })
    read()
    const timer = setInterval(read, ORG_MEASURES_REFRESH_MS)
    return () => { live = false; clearInterval(timer) }
  }, [days, visible])
  const hasFocus = !!view?.projects.some((p) => p.root === focusRoot)
  useEffect(() => { if (hasFocus) focused.current?.scrollIntoView?.({ block: 'nearest' }) }, [hasFocus])

  if (!view) return <div className="org-measures">{loaded && <p className="org-measures-empty">Measures are not available.</p>}</div>
  const counted = view.projects.filter((p) => p.measures.runs > 0)
  return (
    <div className="org-measures">
      <h2 className="org-measures-title">Across the org</h2>
      {view.org.runs === 0
        ? <p className="org-measures-empty">No graph runs in the last {days} days.</p>
        : <MeasuresCells m={view.org} days={days} label="Org measures" scope={`${view.org.projects} project${view.org.projects === 1 ? '' : 's'}`} />}
      {counted.length > 0 && <ul className="org-measures-projects" aria-label="Measures by project">
        {counted.map((p) => (
          <li key={p.root} ref={p.root === focusRoot ? focused : undefined} className="org-measures-project" data-focused={p.root === focusRoot || undefined}>
            <h3 className="org-measures-project-name">{p.name}</h3>
            <MeasuresCells m={p.measures} days={days} label={`${p.name} measures`} />
          </li>
        ))}
      </ul>}
    </div>
  )
}

function MeasuresView({ state, visible }: ViewPaneProps) {
  const days = typeof state?.days === 'number' ? state.days : undefined
  const focusRoot = typeof state?.focusRoot === 'string' ? state.focusRoot : undefined
  return <OrgMeasures days={days} focusRoot={focusRoot} visible={visible} />
}

// Flag-gated like the graph viewer: the numbers come from graph runs.
if (FEATURES.agentGraphs) {
  registerView({ kind: 'measures', displayName: 'Measures', component: MeasuresView, initialState: () => ({}) })
}
