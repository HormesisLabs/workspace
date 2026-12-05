import { ACCENT_SLOT, ACCENT_RAIL, CARET_SLOT, SIDEBAR_ROW_BASE, SIDEBAR_ROW_SELECTED, SIDEBAR_ROW_IDLE } from '../../layouts/sidebarSlots'
import type { GraphSelection } from '../../stores/graphSelection'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AgentGraphIcon, ChevronRightIcon } from '../shared/Icons'
import { HomeIcon, IconRow } from '../icons/HomeIcon'
import { SidebarHoldBadges } from './SidebarBadges'
import { runGraphId, type GraphRunView } from '../../views/graph-model'
import { buildGraphCatalog, graphCategorySummary, heldOrder, loadGraphsOpen, saveGraphsOpen, type LibraryItem } from './graph-catalog'
import type { TerminalTab } from '../../stores/terminalStore'
import { useSidebarReveal, REVEAL_REQUEST_TTL_MS } from '../../lib/sidebar-reveal'

const GESTURE_HOLD_MS = 10_000

/** Workflow identities come from the library/run record, never CLI titles.
 *  Every workflow sits under one per-project Graphs category, placed after the
 *  agent groups and collapsed until the human opens it. */
export function ProjectGraphTree({ domainId, root, tabs, activeTabId, selection, open, renderTab, openHub, hubSelected = false, depth = 1 }: {
  domainId: string
  /** hr-live-2 §9 addendum: the section header's label opens (or focuses) the project's graph hub; the chevron expands. */
  openHub?: () => void
  /** The hub tab is on screen with no graph or run selected: the header is the selected row. */
  hubSelected?: boolean
  /** Tree depth of the header row (a group's depth); its workflows are one deeper. */
  depth?: number
  root: string
  selection?: GraphSelection
  tabs: TerminalTab[]
  activeTabId: string | null | undefined
  open: (runId?: string, graphId?: string) => void
  renderTab: (tab: TerminalTab) => ReactNode
}) {
  const [snapshot, setSnapshot] = useState<{ library: LibraryItem[]; runs: GraphRunView[] }>({ library: [], runs: [] })
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  // null = the human never chose for this project: collapsed, unless the
  // active tab is one of its run workers (the same fallback a workflow row has).
  const [categoryOpen, setCategoryOpen] = useState<boolean | null>(() => loadGraphsOpen(domainId))
  const [error, setError] = useState(false)
  useEffect(() => {
    if (selection?.graphId && selection.runId) {
      setExpanded(v => ({ ...v, [selection.graphId!]: true }))
      setCategoryOpen(true)
    }
  }, [selection?.graphId, selection?.runId])
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const read = async () => {
      try {
        const [lib, status] = await Promise.all([window.workspace.graph.list({ root }), window.workspace.graph.status()])
        if (!disposed) { setSnapshot({ library: lib.graphs, runs: Array.isArray(status.runs) ? (status.runs as GraphRunView[]).filter(r => r.root === root) : [] }); setError(false) }
      } catch { if (!disposed) setError(true) }
      if (!disposed) timer = setTimeout(read, 5000)
    }
    void read()
    return () => { disposed = true; clearTimeout(timer) }
  }, [root])
  // A Home selection of a run worker opens its workflow and its run, once per
  // selection. Collapsing either afterwards is the human's and sticks.
  const reveal = useSidebarReveal(s => s.request)
  useEffect(() => {
    if (!reveal?.graphRunId || Date.now() - reveal.at >= REVEAL_REQUEST_TTL_MS) return
    const tab = tabs.find(t => t.id === reveal.tabId && t.graphRun?.id === reveal.graphRunId)
    if (!tab?.graphRun) return
    const run = snapshot.runs.find(r => r.runId === reveal.graphRunId)
    const graphId = run ? runGraphId(run) : runGraphId({ runId: tab.graphRun.id, graphId: tab.graphRun.graphId })
    setExpanded(v => ({ ...v, [graphId]: true, [reveal.graphRunId!]: true }))
    // Opened for this selection only; the persisted choice stays the human's.
    setCategoryOpen(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.seq])
  // Nothing moves under the pointer (GUIDELINES §13): the displayed order is
  // held while the pointer is inside, and for up to GESTURE_HOLD_MS after focus,
  // a key or a right-click menu inside; then the new order applies.
  const [pointerInside, setPointerInside] = useState(false)
  const [gestureAt, setGestureAt] = useState<number | null>(null)
  const shownOrder = useRef<string[]>([])
  useEffect(() => {
    if (gestureAt == null) return
    const timer = setTimeout(() => setGestureAt(null), Math.max(0, gestureAt + GESTURE_HOLD_MS - Date.now()))
    return () => clearTimeout(timer)
  }, [gestureAt])
  const gesture = () => setGestureAt(Date.now())
  const sorted = buildGraphCatalog(snapshot.library, snapshot.runs, tabs)
  const catalog = heldOrder(shownOrder.current, sorted, pointerInside || gestureAt != null)
  shownOrder.current = catalog.map(g => g.id)
  const toggle = (id: string, current: boolean) => setExpanded(v => ({ ...v, [id]: !current }))
  // The header is the only way to the hub now, so it shows even before the first graph exists.
  const hasGraphs = catalog.length > 0 || error
  const summary = graphCategorySummary(catalog)
  const ownsActive = activeTabId != null && tabs.some(t => t.id === activeTabId)
  const isCategoryOpen = categoryOpen ?? ownsActive
  const holdsSelection = ownsActive || (!!selection?.graphId && catalog.some(g => g.id === selection.graphId))
  const toggleCategory = () => {
    if (!hasGraphs) return
    // The human's own expand/collapse is the moment the list may re-sort.
    shownOrder.current = sorted.map(g => g.id)
    saveGraphsOpen(domainId, !isCategoryOpen)
    setCategoryOpen(!isCategoryOpen)
  }
  const statusText = error ? 'Status unavailable' : summary.needsYou ? `${summary.needsYou} needs you` : summary.running ? `${summary.running} running` : ''
  // Same header as an agent group: chevron slot, identity slot, `Graphs (N)`,
  // then icon counts (running) and the hand badge for holds (mock board 1).
  // One line at a fixed height whatever the status.
  return <div
    onPointerEnter={() => setPointerInside(true)}
    onPointerLeave={() => setPointerInside(false)}
    onFocus={gesture}
    onKeyDown={gesture}
    onContextMenu={gesture}
  >
    <button
      onClick={() => openHub ? openHub() : toggleCategory()}
      aria-expanded={hasGraphs ? isCategoryOpen : undefined}
      aria-current={hubSelected ? 'page' : undefined}
      aria-label={`Graphs${catalog.length ? ` (${catalog.length})` : ''}${statusText ? `, ${statusText}` : ''}`}
      title={openHub ? 'Open Graphs' : 'Graphs'}
      className={`${SIDEBAR_ROW_BASE} sb-row rounded-md transition-colors ${
        hubSelected ? SIDEBAR_ROW_SELECTED
          : holdsSelection
          ? 'text-[rgb(var(--fg))] font-medium'
          : 'text-[rgb(var(--fg))]/80 hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]/70'
      }`}
    >
      <span aria-hidden="true" className={`${ACCENT_SLOT} ${hubSelected ? ACCENT_RAIL : ''}`} />
      {/* The chevron expands the workflows; the rest of the row opens the hub (same split as a project row's caret). */}
      {hasGraphs ? <span role="button" tabIndex={-1} aria-label={`${isCategoryOpen ? 'Collapse' : 'Expand'} graphs`} className={`sb-chev ${CARET_SLOT} flex items-center justify-center`}
        onClick={e => { e.stopPropagation(); toggleCategory() }}>
        <ChevronRightIcon size="xs" className={`text-[rgb(var(--fg-faint))] transition-transform duration-150 ${isCategoryOpen ? 'rotate-90' : ''}`} />
      </span> : <span className="sb-chev" aria-hidden />}
      <span className="sb-icon text-[rgb(var(--fg-muted))]">
        <HomeIcon id="graph" size={12} tone="muted" />
      </span>
      <span className="sb-label sb-type-group truncate text-left">Graphs</span>
      <span className="sb-trail">
        {error ? <span className="whitespace-nowrap text-amber-500">{statusText}</span> : <span className="sidebar-row-status" data-sidebar-status="graphs">
          <IconRow items={[{ icon: 'running', n: summary.running }]} subject="Graphs" size={12} />
          <SidebarHoldBadges projectKey={domainId} count={summary.needsYou} />
        </span>}
        {catalog.length > 0 && <span className="sb-type-count text-[rgb(var(--fg-faint))]" title={`${catalog.length} graphs`}>{catalog.length}</span>}
      </span>
    </button>
    {hasGraphs && isCategoryOpen && <div aria-label="Project workflows" className="sb-level py-0.5" style={{ ['--sb-indent' as string]: `${16 * (depth + 1)}px` }}>
    {error && <p className="text-xs text-amber-500">Graph status unavailable</p>}
    {catalog.map(graph => {
      const id = graph.id
      const ownsSelection = tabs.some(t => t.id === activeTabId && graph.runs.some(r => r.id === t.graphRun?.id))
      const isOpen = expanded[id] ?? ownsSelection
      const graphSelected = selection?.graphId === id && !selection.runId
      return <div key={id}>
        {/* §9 grid, split row: the chevron toggles, the rest opens the workflow — same columns as every sidebar row. */}
        <div className="sb-split text-[rgb(var(--fg-muted))]">
          <button aria-label={`${isOpen ? 'Collapse' : 'Expand'} workflow ${graph.name}`} onClick={() => toggle(id, isOpen)} className={`sb-chev ${CARET_SLOT}`}><ChevronRightIcon size="xs" className={`text-[rgb(var(--fg-faint))] transition-transform duration-150 ${isOpen ? 'rotate-90' : ''}`} /></button>
          <button aria-current={graphSelected ? 'page' : undefined} onClick={() => open(undefined, id)} title={id} className={`sb-main sb-type-agent ${graphSelected ? SIDEBAR_ROW_SELECTED : SIDEBAR_ROW_IDLE}`}><span aria-hidden="true" className={`${ACCENT_SLOT} ${graphSelected ? ACCENT_RAIL : ''}`} /><span className="sb-icon"><AgentGraphIcon size="sm" /></span><span title={graph.name} className="sb-label truncate">{graph.name}</span><span className="sb-trail">{graph.runs.some(r => r.active) && <IconRow items={[{ icon: 'running', n: graph.runs.filter(r => r.active).length }]} subject={graph.name} size={12} />}</span></button>
        </div>
        {isOpen && <div className="sb-level" style={{ ['--sb-indent' as string]: `${16 * (depth + 2)}px` }}>
          {graph.runs.filter(r => r.active || r.id === selection?.runId || tabs.some(t => t.graphRun?.id === r.id)).map(run => {
            const workers = tabs.filter(t => t.graphRun?.id === run.id)
            const show = expanded[run.id] ?? workers.some(t => t.id === activeTabId)
            return <div key={run.id}>
              <div className="sb-split">
                <button aria-label={`${show ? 'Collapse' : 'Expand'} agents for ${run.name}`} onClick={() => toggle(run.id, show)} className={`sb-chev ${CARET_SLOT}`}><ChevronRightIcon size="xs" className={`text-[rgb(var(--fg-faint))] transition-transform duration-150 ${show ? 'rotate-90' : ''}`} /></button>
                <button aria-current={selection?.runId === run.id ? 'page' : undefined} title={`Graph run ${run.id}`} onClick={() => open(run.id, id)} className={`sb-main sb-type-agent ${selection?.runId === run.id ? SIDEBAR_ROW_SELECTED : SIDEBAR_ROW_IDLE}`}><span aria-hidden="true" className={`${ACCENT_SLOT} ${selection?.runId === run.id ? ACCENT_RAIL : ''}`} /><span className="sb-icon" aria-hidden /><span className="sb-label truncate">Run {graph.runs.length - graph.runs.indexOf(run)}{run.startedAt ? ` · ${new Date(run.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ` · ${run.id}`} · {run.status}</span></button>
              </div>
              {show && <div className="sb-level" data-rail="none" style={{ ['--sb-indent' as string]: `${16 * (depth + 3)}px` }}>{workers.map(renderTab)}{!workers.length && <p className="text-xs text-[rgb(var(--fg-muted))]">No open terminals</p>}</div>}
            </div>
          })}

        </div>}
      </div>
    })}
    </div>}
  </div>
}
