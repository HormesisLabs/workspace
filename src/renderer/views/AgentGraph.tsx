import { openHome } from '../lib/open-home'
import { MemoryParameter } from './MemoryParameter'
import { ProjectMeasuresStrip, RunCostChip } from './RunCost'
import { ThemedSelect } from '../components/shared/ThemedSelect'
import { useGraphSelection } from '../stores/graphSelection'
import { GraphCanvas } from './GraphCanvas'
import { ProviderMark, toProvider } from '../components/shared/ProviderMark'
export { rankNodes } from './GraphCanvas'
import { GRAPH_TEMPLATES } from '../../shared/graph-templates'
import { AgentGraphIcon } from '../components/shared/Icons'
import { useCallback, useEffect, useState, useRef } from 'react'
import { registerView, type ViewPaneProps } from './registry'
import { FEATURES } from '../../shared/feature-flags'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useDomainStore } from '../stores/domainStore'
import { leaves } from '../utils/splitTree'

/**
 * The agent-graph viewer for a project: its LIBRARY on top, its RUNS below.
 *
 * Library = every `.hormesis/graphs/*.json`, each drawn as its DAG, with its
 * schedule and a Run button. So the viewer is also the launcher, and a graph
 * that has never run is still visible — before this, the only way to see a
 * graph was to have an agent start it over MCP.
 *
 * Runs = live and recent, same DAG renderer, coloured by node state. Clicking
 * a node activates its pane: every node is an ordinary tab you can watch,
 * steer or take over, not a black box inside an orchestrator.
 *
 * Read-only otherwise. The engine advances from the Stop hook in main; the
 * scheduler fires from its own minute tick. Nothing here drives either.
 *
 * Canvas layout starts from dependency ranks; users can pan, zoom, inspect
 * nodes and rearrange them without changing execution dependencies.
 */

const POLL_MS = 1500

import { runGraphId, runActive, runLabel, activityLabel, runActivity, type GraphRunView as Run, outcomeLabel } from './graph-model'
type Library = Awaited<ReturnType<typeof window.workspace.graph.list>>['graphs']
type LibraryEntry = Library[number]

export function AgentGraphView({ tabId, paneId, visible, state }: ViewPaneProps) {
  // The pane's own tab tells us which project this viewer is for.
  const tab = useTerminalStore((s) => s.tabs[tabId])
  const domainId = tab?.domainId ?? null
  const project = useDomainStore((s) => s.domains.find((d) => d.id === domainId))
  const root = project?.projectPath ?? tab?.cwd ?? null

  // A project change must discard drafts, pending actions and canvas state
  // synchronously, before a graph from the previous project can be launched.
  return <ProjectGraphView selectionKey={`${tabId}:${paneId}`} key={JSON.stringify([domainId, root])} root={root} domainId={domainId} projectName={project?.name} visible={visible} navigationAt={state?.navigationAt} requestedGraph={typeof state?.graphId === 'string' ? state.graphId : undefined} requestedRun={typeof state?.runId === 'string' ? state.runId : undefined} />
}

function ProjectGraphView({ selectionKey, root, domainId, projectName, visible, requestedRun, requestedGraph, navigationAt }: {
  selectionKey: string; root: string | null; domainId: string | null; projectName?: string; visible: boolean; requestedRun?: string; requestedGraph?: string; navigationAt?: unknown
}) {

  const visibleNow = useRef(visible)
  visibleNow.current = visible
  const [section, setSection] = useState<'overview' | 'runs' | 'library'>('overview')
  const [selectedGraph, setSelectedGraph] = useState<string | null>(requestedGraph ?? null)
  const [query, setQuery] = useState('')
  const [historyFilter, setHistoryFilter] = useState<'all' | 'active' | 'finished'>('all')
  const [selectedRun, updateSelectedRun] = useState<string | null>(requestedRun ?? null)
  const [selectionKind, setSelectionKind] = useState<'graph' | 'run'>(requestedRun ? 'run' : 'graph')
  const setSelectedRun = (id: string | null) => { setSelectionKind(id ? 'run' : 'graph'); updateSelectedRun(id) }
  useEffect(() => {
    setSelectedRun(requestedRun ?? null)
    setSelectedGraph(requestedGraph ?? null)
    setSection('overview')
  }, [requestedRun, requestedGraph, navigationAt])
  const [library, setLibrary] = useState<Library>([])
  const [detail, setDetail] = useState<Run | null>(null)
  const [runs, setRuns] = useState<Run[]>([])
  const [loaded, setLoaded] = useState(false)
  const [starting, setStarting] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  // Param values typed for each graph, keyed by graph id then param name.
  const [paramValues, setParamValues] = useState<Record<string, Record<string, string>>>({})

  const rootRef = useRef(root)
  rootRef.current = root
  const requestRef = useRef(0)
  const load = useCallback(async () => {
    if (root !== rootRef.current) return
    const request = ++requestRef.current
    try {
      const [lib, st, full] = await Promise.all([
        root ? window.workspace.graph.list({ root }) : Promise.resolve({ graphs: [] as Library }),
        window.workspace.graph.status(),
        selectedRun ? window.workspace.graph.status({ runId: selectedRun }) : Promise.resolve(null),
      ])
      if (request !== requestRef.current || root !== rootRef.current) return
      const detailRun = full?.runs as unknown as Run | null
      setDetail(detailRun && !Array.isArray(detailRun) && detailRun.root === root ? detailRun : null)
      setLibrary(lib.graphs ?? [])
      setLoadError(null)
      const list = Array.isArray(st?.runs) ? st.runs : []
      setRuns((list as Run[]).filter(r => r && r.root === root))
    } catch (err) {
      if (request === requestRef.current && root === rootRef.current) {
        setLoadError(`Could not load project graphs: ${String(err)}`)
      }
    } finally {
      if (request === requestRef.current && root === rootRef.current) setLoaded(true)
    }
  }, [root, selectedRun])

  useEffect(() => {
    if (!visible) return
    let cancelled = false
    let id: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      await load()
      if (!cancelled) id = setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => { cancelled = true; clearTimeout(id); requestRef.current++ }
  }, [visible, load])

  const createTemplate = async (template: string) => {
    if (!root) return
    setStarting(template)
    setError(null)
    try {
      const result = await window.workspace.graph.createTemplate({ root, template })
      if (result.errors?.length) setError(result.errors.join('; '))
      await load()
    } catch (err) { setError(String(err)) }
    finally { setStarting(null) }
  }

  const run = async (entry: LibraryEntry) => {
    if (!root) return
    setStarting(entry.id)
    setError(null)
    try {
      const r = await window.workspace.graph.run({
        root,
        graph: entry.id,
        domainId,
        // Untouched fields use defaults; explicit edits, including clearing a
        // field, must be validated rather than silently restoring old work.
        params: paramValues[entry.id] ?? {},
      })
      if (r.errors?.length) setError(`${entry.id}: ${r.errors.join('; ')}`)
      await load()
      if (r.runId) { setSelectedRun(r.runId); setSelectedGraph(entry.path ?? `${root}/.hormesis/graphs/${entry.id}.json`); setSection('overview'); if (visibleNow.current) void openHome().catch(err => setError(String(err))) }
    } catch (err) {
      setError(`${entry.id}: ${String(err)}`)
    } finally {
      setStarting(null)
    }
  }

  const stop = async (runId: string) => {
    try {
      const result = await window.workspace.graph.stop({ runId })
      if (!result.stopped) setError(result.error ?? 'This run is no longer active.')
      await load()
    } catch (err) {
      setError(String(err))
    }
  }

  // Two clicks: the first arms, the second archives. No modal dialogs.
  const [archiveArmed, setArchiveArmed] = useState<string | null>(null)
  const archive = async (runIds: string[]) => {
    const key = runIds.join('|')
    if (archiveArmed !== key) { setArchiveArmed(key); return }
    setArchiveArmed(null)
    const failures: string[] = []
    for (const runId of runIds) {
      try {
        const r = await window.workspace.graph.archive({ runId, reason: 'archived from the graph viewer' })
        if (!r.ok) failures.push(`${runId}: ${r.error ?? 'refused'}`)
      } catch (err) { failures.push(`${runId}: ${String(err)}`) }
    }
    if (failures.length) setError(failures.join('; '))
    if (runIds.includes(selectedRun ?? '')) setSelectedRun(null)
    await load()
  }

  const activate = async (r: Run, node: string) => {
    const paneId = r.nodes[node]?.paneId
    if (!paneId) return
    try {
      const snapshot = await window.workspace.tabs.snapshot()
      const hit = (Object.values(snapshot.tabs) as TerminalTab[]).find(t => leaves(t.tree).some(p => p.id === paneId))
      if (hit) {
        await window.workspace.tabs.setActivePane(hit.id, paneId)
        await useTerminalStore.getState().setActiveTab(hit.domainId, hit.id)
      }
      else setError('This agent terminal has been closed.')
    } catch (err) {
      setError(`Could not open agent terminal: ${String(err)}`)
    }
  }

  const projectRuns = [...runs].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
  const catalog = new Map<string, { id: string; name: string; entry?: LibraryEntry; runs: Run[] }>()
  for (const entry of library) {
    const id = entry.path ?? `${root}/.hormesis/graphs/${entry.id}.json`
    catalog.set(id, { id, name: entry.graph?.name ?? entry.id, entry, runs: [] })
  }
  for (const r of projectRuns) {
    const id = runGraphId(r)
    if (!catalog.has(id)) catalog.set(id, { id, name: r.graph, runs: [] })
    catalog.get(id)!.runs.push(r)
  }
  const linkedRun = selectedRun ? runs.find(r => r.runId === selectedRun) : undefined
  const graphId = selectedGraph ?? (linkedRun ? runGraphId(linkedRun) : null)
  const graph = graphId ? catalog.get(graphId) : undefined
  const graphRuns = graph?.runs ?? []
  const summaryRun = graphRuns.find(r => r.runId === selectedRun)
  const currentRun = summaryRun && detail?.runId === summaryRun.runId ? { ...summaryRun, events: detail.events, children: detail.children } : summaryRun
  // Pick the initial execution once. A later poll never steals a historical
  // selection or switches the canvas when a new invocation starts.
  useEffect(() => {
    if (!selectedRun && graphRuns.length) updateSelectedRun((graphRuns.find(runActive) ?? graphRuns[0]).runId)
  }, [graphId, graphRuns.map(r => r.runId).join('|'), selectedRun])
  const openGraph = (id: string) => { setSelectedGraph(id); setSelectedRun(null); setSection('overview') }
  const activeSection = section === 'overview' && graph && graphRuns.length === 0 ? 'library' : section
  useEffect(() => {
    if (visible) useGraphSelection.getState().set(selectionKey, { graphId, runId: selectionKind === 'run' && activeSection !== 'library' ? selectedRun : null })
  }, [selectionKey, visible, graphId, selectedRun, selectionKind, activeSection])
  useEffect(() => () => useGraphSelection.getState().remove(selectionKey), [selectionKey])
  if (!loaded) return <Empty>Loading…</Empty>

  return (
    <div className="h-full overflow-auto p-4 space-y-3" style={{ scrollbarGutter: 'stable' }}>
      {!graph && <header><h1 className="text-sm font-medium">{projectName ?? 'Project'} · Graphs</h1><p className="text-xs mt-1 text-[rgb(var(--fg-muted))]">Workflows, current work, and results.</p></header>}
      {graph && <div aria-label="Graph toolbar" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
        <h1 className="sr-only">{graph.name}</h1>
        <button aria-label="All graphs" title={graph.name} className="shrink-0 p-1 text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]" onClick={() => { setSelectedGraph(null); setSelectedRun(null); setSection('overview') }}>←</button>
      <nav aria-label="Graph sections" className="flex items-center gap-3 shrink-0">
        {(['overview', 'runs', 'library'] as const).map(key => <button key={key} aria-pressed={activeSection === key} onClick={() => setSection(key)} className={`py-1 text-xs border-b-2 transition-colors ${activeSection === key ? 'border-[rgb(var(--accent))] text-[rgb(var(--fg))]' : 'border-transparent text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]'}`}>{key === 'library' ? 'Workflow' : key === 'runs' ? `Runs · ${graphRuns.length}` : 'Overview'}</button>)}
      </nav>
        {activeSection === 'overview' && graphRuns.length > 0 && <div className="contents"><label className="min-w-0 flex-1 basis-44 max-w-72"><span className="sr-only">Selected run</span>
          <ThemedSelect label="Selected run" value={currentRun?.runId ?? ''} onChange={setSelectedRun} title={currentRun?.runId} className="min-w-0 w-full max-w-72 p-1.5 rounded"
            options={[...(!currentRun ? [{ value: '', label: 'Requested run unavailable' }] : []), ...graphRuns.map((r, index) => ({ value: r.runId, label: `Run ${graphRuns.length - index} · ${runLabel(r)}` }))]} />
        </label>
          {currentRun && <details className="relative text-[rgb(var(--fg-muted))]"><summary className="cursor-pointer py-2">Run details</summary><div className="absolute right-0 top-full z-20 w-72 max-w-[80vw] max-h-64 overflow-auto p-3 rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))] shadow-lg break-words"><p className="font-medium mb-2">{graph.name}</p>{currentRun.startedAt && <p>Started · {new Date(currentRun.startedAt).toLocaleString()}</p>}<p>ID · {currentRun.runId}</p><p>Version · {currentRun.version ?? 'not recorded'}</p>{currentRun.params && <pre className="whitespace-pre-wrap break-words mt-2">{JSON.stringify(currentRun.params, null, 2)}</pre>}{(currentRun.parentRunId || !!currentRun.children?.length) && <div className="mt-3 space-y-2"><p>Related runs</p>{currentRun.parentRunId && <button className="block underline" onClick={() => { setSelectedGraph(null); setSelectedRun(currentRun.parentRunId!); setSection('overview') }}>Open supervisor run</button>}{currentRun.children?.map(child => <button className="block text-left underline break-words" key={child.runId} onClick={() => { setSelectedGraph(null); setSelectedRun(child.runId); setSection('overview') }}>{child.graph} · {child.interrupted ? 'Interrupted' : child.finished ? outcomeLabel(child.finished) : 'Active'}</button>)}</div>}</div></details>}
          {currentRun && !runActive(currentRun) && <button className="px-2 py-1 rounded text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]" title="Removes this run from the list. Its full record is kept in the archive; agents and worktrees are not touched." onClick={() => void archive([currentRun.runId])}>{archiveArmed === currentRun.runId ? 'Confirm archive' : 'Archive run'}</button>}
          {currentRun && runActive(currentRun) && <button className="px-2 py-1 rounded text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]" title="Stops further graph steps. Agents and input already submitted keep running." onClick={() => void stop(currentRun.runId)}>Stop scheduling</button>}
        </div>}
        {!graph.entry && graphRuns.some(r => !runActive(r)) && <button className="ml-auto shrink-0 px-2 py-1.5 rounded text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]" title="The workflow file is gone. Removes its finished and interrupted runs from the list; their records are kept in the archive." onClick={() => void archive(graphRuns.filter(r => !runActive(r)).map(r => r.runId))}>{archiveArmed === graphRuns.filter(r => !runActive(r)).map(r => r.runId).join('|') ? 'Confirm archive' : `Archive ${graphRuns.filter(r => !runActive(r)).length} finished run${graphRuns.filter(r => !runActive(r)).length === 1 ? '' : 's'}`}</button>}
        {graph.entry && <button className="ml-auto shrink-0 px-2 py-1.5 rounded text-[rgb(var(--accent))] hover:bg-[rgb(var(--bg-elev))]" disabled={!graph.entry.graph || starting !== null} onClick={() => activeSection === 'library' ? void run(graph.entry!) : setSection('library')}>{starting ? 'Starting…' : activeSection === 'library' ? 'Run' : 'New run'}</button>}
      </div>}
      {graph && activeSection === 'overview' && currentRun && <RunCostChip runId={currentRun.runId} refreshKey={String(currentRun.finished?.at ?? '')} />}
      {loadError && <div role="alert" className="text-sm text-red-500">{loadError}<button className="ml-2 underline" onClick={() => void load()}>Retry</button></div>}
      {!graph && !selectedRun && <>
        {root && <ProjectMeasuresStrip root={root} />}
        <input aria-label="Search graphs" placeholder="Search workflows…" value={query} onChange={e => setQuery(e.target.value)} className="p-2 w-full rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))]" />
        <div className="space-y-2">
          {query && ![...catalog.values()].some(g => g.name.toLowerCase().includes(query.toLowerCase())) && <p className="py-4 text-sm text-[rgb(var(--fg-muted))]">No workflows match “{query}”.</p>}
          {[...catalog.values()].filter(g => g.name.toLowerCase().includes(query.toLowerCase())).map(g => <button key={g.id} onClick={() => openGraph(g.id)} className="w-full text-left p-3 rounded border border-[rgb(var(--border))] hover:bg-[rgb(var(--bg-elev))]">
            <span className="font-medium"><AgentGraphIcon className="inline mr-2" />{g.name}</span>
            <span className="block text-xs text-[rgb(var(--fg-muted))] mt-1">{g.runs.length ? `${g.runs.filter(runActive).length} scheduling` : 'Not started'}{g.runs.some(r => runActive(r) && runLabel(r) === 'Needs you') ? ` · ${g.runs.filter(r => runActive(r) && runLabel(r) === 'Needs you').length} need you` : ''} · {g.runs.length} runs{!g.entry ? ' · Archived / source unavailable' : ''}</span>
            {g.runs[0] && <span className="block text-xs mt-1">Latest: {runLabel(g.runs[0])}{g.runs[0].startedAt ? ` · ${new Date(g.runs[0].startedAt).toLocaleString()}` : ''}</span>}
            {g.runs.filter(r => !runActive(r)).map(r => <span key={r.runId} className="block text-xs mt-1 text-[rgb(var(--fg-muted))]">{runLabel(r)} · {activityLabel(r)}</span>)}
            {g.entry?.graph?.schedule && <span className="block text-xs">Schedule: {g.entry.graph.schedule}</span>}
          </button>)}
        </div>
      </>}
      {selectedRun && !linkedRun && <p role="status">The requested run is unavailable. It has not been replaced with another execution.</p>}
      {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
      {(!graph || activeSection === 'library') && <>
      {!graph && <details>
        <summary className="cursor-pointer text-sm">New workflow from template</summary>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {GRAPH_TEMPLATES.map(t => <button key={t.id} disabled={!root || starting !== null}
            onClick={() => void createTemplate(t.id)}
            className="text-left rounded-lg border border-[rgb(var(--border))] p-3 hover:bg-[rgb(var(--bg-elev))] disabled:opacity-50">
            <span className="flex items-center gap-2 text-sm font-medium"><AgentGraphIcon />{t.name}</span>
            <span className="block mt-1 text-xs text-[rgb(var(--fg-muted))]">{t.description}</span>
          </button>)}
        </div>
      </details>}
      <section>

        {graph && !graph.entry ? <p className="text-xs p-3">The source workflow is unavailable. Recorded runs remain inspectable in Overview and Runs.</p> : library.length === 0 ? (
          <Empty small>
            {loadError ? 'The graph library is unavailable.' : 'Choose a template above, create a graph from a project issue, or ask an agent to design a workflow.'}
          </Empty>
        ) : (
          <div className="space-y-3">
            {(graph ? (graph.entry ? [graph.entry] : []) : []).map((g) => (
              <Card key={g.id}>
                {g.graph?.schedule && <p className="text-xs text-[rgb(var(--fg-muted))] mb-3">Schedule · {g.graph.schedule}{g.schedule.queued ? ' · queued' : ''}</p>}
                {g.graph?.params && Object.keys(g.graph.params).length > 0 && (
                  <div className="px-3 pt-2 flex flex-wrap gap-2">
                    {Object.entries(g.graph.params).map(([pname, spec]) => (
                      <label key={pname} className="flex flex-1 flex-col gap-0.5 min-w-[240px]">
                        <span className="text-[10px] font-mono text-[rgb(var(--fg-muted))]">
                          {pname === 'roleId' ? 'Context role' : pname === 'spaceId' ? 'Memory space' : pname}
                          {spec.default === undefined ? <span className="text-red-500"> *</span> : null}
                          {spec.description ? (
                            <span className="text-[rgb(var(--fg-faint))]"> — {spec.description}</span>
                          ) : null}
                        </span>
                        {pname === 'roleId' || pname === 'spaceId' ? <MemoryParameter kind={pname === 'roleId' ? 'role' : 'space'} value={paramValues[g.id]?.[pname] ?? spec.default ?? ''} onChange={value => setParamValues(pv => ({ ...pv, [g.id]: { ...(pv[g.id] ?? {}), [pname]: value } }))} /> : <textarea
                          rows={pname === 'task' ? 5 : 2}
                          className="w-full resize-y text-xs px-2 py-1.5 rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))] text-[rgb(var(--fg))] font-mono"
                          placeholder={spec.description ?? ''}
                          value={paramValues[g.id]?.[pname] ?? spec.default ?? ''}
                          onChange={(e) =>
                            setParamValues((pv) => ({ ...pv, [g.id]: { ...(pv[g.id] ?? {}), [pname]: e.target.value } }))
                          }
                        />}
                      </label>
                    ))}
                  </div>
                )}
                {g.graph ? (
                  <GraphCanvas
                    visible={visible}
                    title={g.graph.name}
                    nodes={Object.fromEntries(Object.keys(g.graph.nodes).map((id) => [id, { state: 'defined', attempts: 0, brief: g.graph!.nodes[id].brief, cwd: g.graph!.nodes[id].cwd ?? root ?? undefined, gate: g.graph!.nodes[id].gate }]))}
                    edges={g.edges}
                    verifies={g.verifies}
                    agents={Object.fromEntries(Object.entries(g.graph.nodes).map(([id, n]) => [id, n.agent]))}
                  />
                ) : (
                  <ul className="px-3 py-2 text-[11px] text-red-500 font-mono space-y-0.5">
                    {g.errors.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                )}
              </Card>
            ))}
          </div>
        )}

      </section>

      </>}
      {graph && activeSection !== 'library' && <section>


        {graphRuns.length === 0 ? (
          <Empty small>No recorded runs for this workflow.</Empty>
        ) : (
          <div className="space-y-3">
            {(currentRun ? [currentRun] : []).map((r) => {
              return (
                <Card key={r.runId}>
                  {r.interrupted && <p role="status" className="p-3 text-amber-500 text-xs">Interrupted after restart. This is the saved execution; no prompts have been replayed. Open the worker terminal to inspect it, or start a new run from Workflow.</p>}
                  {activeSection === 'runs' && <div className="space-y-2" aria-label="Run history"><div className="flex flex-wrap gap-3 mb-3 text-xs text-[rgb(var(--fg-muted))]">{(['all', 'active', 'finished'] as const).map(filter => <button key={filter} aria-pressed={historyFilter === filter} className={`px-2 py-1 rounded ${historyFilter === filter ? 'bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg))]' : 'hover:text-[rgb(var(--fg))]'}`} onClick={() => setHistoryFilter(filter)}>{filter === 'all' ? 'All runs' : filter === 'active' ? 'Active runs' : 'Finished / interrupted'}</button>)}</div>{graphRuns.filter(previous => historyFilter === 'all' || (historyFilter === 'active' ? runActive(previous) : !runActive(previous))).map(previous => <button key={previous.runId} onClick={() => { setSelectedRun(previous.runId); setSection('overview') }} aria-pressed={previous.runId === r.runId} title={previous.runId} className="block w-full text-left text-xs p-3 rounded border border-[rgb(var(--border))] hover:bg-[rgb(var(--bg-elev))] break-words">Run {graphRuns.length - graphRuns.indexOf(previous)} · {runLabel(previous)}{previous.startedAt ? ` · ${new Date(previous.startedAt).toLocaleString()}` : ''}{previous.finished && previous.startedAt ? ` · ${Math.max(0, Math.round((previous.finished.at - previous.startedAt) / 1000))}s` : ''}{previous.params?.task ? ` · ${previous.params.task.slice(0, 100)}` : ''}</button>)}</div>}
                  {activeSection !== 'runs' && <div className="space-y-2">
                  <div aria-label="Run agent activity" className="flex flex-wrap items-center gap-2 text-xs text-[rgb(var(--fg-muted))]">
                    <span>{r.finished?.ok ? 'Run completed' : runActive(r) ? 'Scheduling active' : r.interrupted ? 'Scheduling interrupted' : 'Scheduling stopped'} · {activityLabel(r)}</span>
                    {r.activityCheckedAt && <span>Checked {new Date(r.activityCheckedAt).toLocaleTimeString()}</span>}
                    <button onClick={() => void load()} className="underline">Check activity</button>
                    {[...runActivity(r).working, ...runActivity(r).waiting].map(([id]) => <button key={id} onClick={() => void activate(r, id)} className="underline"><ProviderMark provider={toProvider(r.nodes[id]?.agent)} className="pm-gap" />{id.replace(/[_-]/g, ' ')}</button>)}
                  </div>
                  <GraphCanvas runId={r.runId} events={r.events} key={r.runId} visible={visible} title={r.graph} nodes={!runActive(r) ? Object.fromEntries(Object.entries(r.nodes).map(([id, node]) => [id, { ...node, recordedState: node.state, agentState: runActivity(r).fresh ? node.liveAgentState : undefined, state: !runActivity(r).fresh || !node.liveAgentState ? 'unknown' : node.liveAgentState === 'working' ? 'running' : node.liveAgentState }])) : r.nodes} edges={r.edges ?? {}} verifies={r.verifies ?? {}} onActivate={(id) => void activate(r, id)} />
                  </div>}
                </Card>
              )
            })}
          </div>
        )}
      </section>}
    </div>
  )
}

function Card({ children }: { children: React.ReactNode }) {
  return <div>{children}</div>
}
function Empty({ children, small }: { children: React.ReactNode; small?: boolean }) {
  return (
    <div
      className={`${small ? 'py-6' : 'h-full'} flex items-center justify-center text-[11px] text-[rgb(var(--fg-faint))] text-center px-4`}
    >
      <span>{children}</span>
    </div>
  )
}

// Registration is flag-gated, not just the UI that creates these panes: this
// module is side-effect-imported unconditionally, so an ungated registerView
// would leave the kind live and a persisted leaf would mount and poll with the
// feature "off". Same trap the subagents view documents.
if (FEATURES.agentGraphs) {
  registerView({
    kind: 'agent-graph',
    displayName: 'Graphs',
    component: AgentGraphView,
    initialState: () => ({}),
  })
}
