import { RunMemoryChanges } from './RunMemoryChanges'
import { ThemedSelect } from '../components/shared/ThemedSelect'
import { ProviderMark, PROVIDER_NAME, toProvider } from '../components/shared/ProviderMark'
import type { ContextSnapshot } from '../../shared/memory'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'

export interface CanvasNode {
  state: string
  attempts: number
  agent?: string
  recordedState?: string
  liveSessionId?: string
  liveAgentState?: string
  agentState?: string
  paneId?: string
  lastVerdict?: string
  latestPrompt?: string
  latestReport?: string
  promptAt?: number
  reportAt?: number
  contextSnapshotId?: string
  contextSnapshotIds?: string[]
  brief?: string
  cwd?: string
  gate?: string
}
type Point = { x: number; y: number }
type Camera = Point & { zoom: number }
const WIDTH = 280
const HEIGHT = 216
const MIN_ZOOM = 0.02
const MAX_ZOOM = 2.5

/** Default to readable, top-aligned content; explicit Fit can show everything. */
export function fitGraphCamera(points: Point[], size: { width: number; height: number }, overview = false): Camera {
  const left = Math.min(...points.map(p => p.x)), top = Math.min(...points.map(p => p.y))
  const width = Math.max(...points.map(p => p.x)) + WIDTH - left
  const height = Math.max(...points.map(p => p.y)) + HEIGHT - top
  const fitted = Math.min(1.2, (size.width - 48) / width, (size.height - 48) / height)
  const zoom = Math.max(overview ? MIN_ZOOM : .9, fitted)
  return { zoom, x: Math.max(24, (size.width - width * zoom) / 2) - left * zoom, y: 24 - top * zoom }
}

export function rankNodes(nodes: Record<string, unknown>, edges: Record<string, string[]>): string[][] {
  const ranks = new Map<string, number>()
  function rank(id: string, visiting = new Set<string>()): number {
    if (ranks.has(id)) return ranks.get(id)!
    if (visiting.has(id)) return 0
    const next = new Set(visiting).add(id)
    const deps = (edges[id] ?? []).filter(d => Object.hasOwn(nodes, d))
    const value = deps.length ? Math.max(...deps.map(d => rank(d, next) + 1)) : 0
    ranks.set(id, value)
    return value
  }
  for (const id of Object.keys(nodes)) rank(id)
  const columns: string[][] = []
  for (const [id, value] of ranks) (columns[value] ??= []).push(id)
  return Array.from({ length: columns.length }, (_, i) => (columns[i] ?? []).sort())
}

export function zoomCamera(camera: Camera, factor: number, anchor: Point): Camera {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, camera.zoom * factor))
  return { zoom, x: anchor.x - (anchor.x - camera.x) * zoom / camera.zoom,
    y: anchor.y - (anchor.y - camera.y) * zoom / camera.zoom }
}

export function nodeActivity(node: CanvasNode): 'working' | 'attention' | 'passed' | 'failed' | 'waiting' {
  if (node.recordedState === 'passed') return 'passed'
  if (node.recordedState === 'failed') return 'failed'
  if (['awaiting', 'blocked'].includes(node.agentState ?? '')) return 'attention'
  if (node.state === 'running' && (!node.agentState || node.agentState === 'working')) return 'working'
  if (node.state === 'passed') return 'passed'
  if (node.state === 'failed') return 'failed'
  return 'waiting'
}

function status(node: CanvasNode): string {
  if (node.recordedState === 'passed') return 'Passed'
  if (node.recordedState === 'failed') return 'Failed'
  if (node.agentState === 'awaiting') return 'Needs your answer'
  if (node.agentState === 'blocked') return 'Needs permission'
  return ({ idle: 'Idle', starting: 'Starting', unknown: 'Activity unknown', defined: 'Ready to run', pending: 'Waiting', running: 'Working',
    interrupted: 'Interrupted', 'awaiting-verify': 'Awaiting verification', passed: 'Passed', failed: 'Failed' } as Record<string, string>)[node.state] ?? node.state
}
function color(node: CanvasNode): string {
  if (node.recordedState === 'passed') return '#82a88c'
  if (node.recordedState === 'failed') return '#bc8276'
  if (['awaiting', 'blocked'].includes(node.agentState ?? '') || node.state === 'awaiting-verify') return 'rgb(var(--accent))'
  if (node.state === 'passed') return '#82a88c'
  if (node.state === 'failed') return '#bc8276'
  return node.state === 'running' ? 'rgb(var(--accent))' : 'rgb(var(--fg-faint))'
}

export function GraphCanvas({ runId, nodes, edges, verifies, agents, onActivate, title = 'Workflow', visible = true, events = [] }: {
  runId?: string
  nodes: Record<string, CanvasNode>
  edges: Record<string, string[]>
  verifies: Record<string, string>
  agents?: Record<string, string>
  onActivate?: (id: string) => void
  title?: string
  visible?: boolean
  events?: Array<{ at: number; node?: string; kind: string; text: string }>
}) {
  const surface = useRef<HTMLDivElement>(null)
  const container = useRef<HTMLElement>(null)
  const marker = useId().replace(/:/g, '')
  // Topology is stable across status polling. Do not reset a user's layout or
  // camera when an agent emits a new state.
  const topology = JSON.stringify([
    Object.keys(nodes).sort(),
    Object.keys(edges).sort().map(id => [id, [...edges[id]].sort()]),
    Object.keys(verifies).sort().map(id => [id, verifies[id]]),
  ])
  const initial = useMemo(() => {
    const positions: Record<string, Point> = Object.create(null)
    const columns = rankNodes(nodes, edges)
    const rows = Math.max(1, ...columns.map(c => c.length))
    columns.forEach((column, x) => column.forEach((id, y) => {
      positions[id] = { x: 48 + x * 380, y: 48 + (y + (rows - column.length) / 2) * 270 }
    }))
    return positions
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topology])
  const [moved, setMoved] = useState<Record<string, Point>>({})
  const positions = useMemo(() => Object.fromEntries(Object.entries(initial).map(([id, p]) => [id, moved[id] ?? p])), [initial, moved])
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 })
  const [detailTab, setDetailTab] = useState<'Activity' | 'Prompt' | 'Context' | 'Results'>('Activity')
  const [showActivity, setShowActivity] = useState(false)
  const [agentExpanded, setAgentExpanded] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  useEffect(() => { if (!selected || !visible) setAgentExpanded(false) }, [selected, visible])
  const [contextId, setContextId] = useState('')
  const [savedContext, setSavedContext] = useState<ContextSnapshot | null>(null)
  const [contextError, setContextError] = useState('')
  useEffect(() => { setContextId(selected ? nodes[selected]?.contextSnapshotId ?? '' : ''); setSavedContext(null) }, [selected, selected ? nodes[selected]?.contextSnapshotId : undefined])
  useEffect(() => {
    if (!visible || (!agentExpanded && detailTab !== 'Context') || !contextId) return
    let disposed = false
    setContextError(''); setSavedContext(null)
    window.workspace.memory.request({ action: 'getContext', params: { id: contextId } }).then((context: ContextSnapshot) => { if (!disposed) setSavedContext(context) }).catch((e: unknown) => { if (!disposed) setContextError(String(e)) })
    return () => { disposed = true }
  }, [contextId, detailTab, visible, agentExpanded])
  const [expanded, setExpanded] = useState(false)
  useEffect(() => { if (!visible) setExpanded(false) }, [visible])
  const [resetEpoch, setResetEpoch] = useState(0)
  const [inlineHeight, setInlineHeight] = useState(560)
  const [size, setSize] = useState({ width: 800, height: 380 })
  const dragged = useRef(false)
  const drag = useRef<{ pointer: number; start: Point; camera: Camera; node?: string; position?: Point } | null>(null)
  useEffect(() => {
    if (!surface.current || !container.current || typeof ResizeObserver === 'undefined') return
    const element = surface.current
    const frame = container.current
    let viewport = frame.parentElement
    while (viewport && !['auto', 'scroll'].includes(getComputedStyle(viewport).overflowY)) viewport = viewport.parentElement
    const measure = () => {
      const rect = element.getBoundingClientRect()
      if (rect.width && rect.height) setSize({ width: element.clientWidth, height: element.clientHeight })
      if (!expanded && viewport && viewport.clientHeight && viewport.getBoundingClientRect().height && rect.width) {
        // Use layout pixels so pane size and renderer zoom are both respected.
        const top = (frame.getBoundingClientRect().top - viewport.getBoundingClientRect().top) * (viewport.clientHeight / viewport.getBoundingClientRect().height) + viewport.scrollTop
        // Fill the pane below the controls. Short panes scroll the enclosing
        // view rather than squeezing the graph and inspector out of existence.
        setInlineHeight(Math.max(360, viewport.clientHeight - top - 16))
      }
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    observer.observe(frame)
    if (viewport) observer.observe(viewport)
    measure()
    return () => observer.disconnect()
  }, [expanded])
  const fit = useCallback((overview = false) => {
    const points = Object.values(positions)
    if (!points.length) return
    setCamera(fitGraphCamera(points, size, overview))
  }, [positions, size])
  // Refit only for topology/viewport changes, not a node drag or status poll.
  useEffect(() => { fit() }, [topology, size.width, size.height, resetEpoch]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const element = surface.current
    if (!element) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      setCamera(c => zoomCamera(c, Math.exp(-event.deltaY * 0.002), { x: event.clientX - rect.left, y: event.clientY - rect.top }))
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [expanded])
  const wasExpanded = useRef(false)
  useEffect(() => {
    if (visible && (expanded || wasExpanded.current)) surface.current?.focus()
    wasExpanded.current = expanded
  }, [expanded, visible])
  const zoom = (factor: number) => setCamera(c => zoomCamera(c, factor, { x: size.width / 2, y: size.height / 2 }))
  const active = selected ? nodes[selected] : undefined
  const allPoints = Object.values(positions)
  const overview = {
    x: Math.min(0, ...allPoints.map(p => p.x)) - 30,
    y: Math.min(0, ...allPoints.map(p => p.y)) - 30,
    right: Math.max(300, ...allPoints.map(p => p.x + WIDTH)) + 30,
    bottom: Math.max(180, ...allPoints.map(p => p.y + HEIGHT)) + 30,
  }
  const links = Object.entries(edges).flatMap(([to, from]) => from.filter(id => positions[id] && positions[to]).map(id => ({ from: id, to, verification: verifies[to] === id })))
  const workingNodes = Object.entries(nodes).filter(([, n]) => nodeActivity(n) === 'working')
  const passedCount = Object.values(nodes).filter(n => (n.recordedState ?? n.state) === 'passed').length
  const attentionCount = Object.values(nodes).filter(n => nodeActivity(n) === 'attention').length
  const buttonClass = 'px-2 py-1 rounded hover:bg-[rgb(var(--bg-elev))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--accent))]'
  const content = <section ref={container} style={{ height: expanded ? undefined : inlineHeight }} aria-label={`${title} canvas`} className={`${expanded ? 'fixed inset-4 z-[1000] shadow-2xl' : 'relative'} flex flex-col overflow-hidden rounded-lg border border-[rgb(var(--border))] bg-[rgb(var(--bg))]`}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); if (agentExpanded) { setAgentExpanded(false) } else if (selected || showActivity) { setSelected(null); setShowActivity(false); surface.current?.focus() } else setExpanded(false) }
    }}>
    <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[rgb(var(--border))] text-xs">
      <div aria-label="Flow progress" className="flex flex-wrap items-center gap-2 min-w-0">
        <span className="text-[rgb(var(--fg-muted))]">{passedCount}/{Object.keys(nodes).length} passed</span>
        {workingNodes.map(([id]) => <button key={id} onClick={() => setSelected(id)} className="font-medium text-[rgb(var(--accent))]">Working · {id.replace(/[_-]/g, ' ')}</button>)}
        {attentionCount > 0 && <span className="font-medium text-[rgb(var(--accent))]">{attentionCount} need you</span>}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {!!events.length && <button className={buttonClass} aria-pressed={showActivity && !active} onClick={() => { setSelected(null); setShowActivity(v => !v) }}>Run activity</button>}
        <button className={buttonClass} aria-label="Zoom out" onClick={() => zoom(1 / 1.2)}>−</button>
        <output aria-label="Canvas zoom" className="w-10 text-center tabular-nums">{Math.round(camera.zoom * 100)}%</output>
        <button className={buttonClass} aria-label="Zoom in" onClick={() => zoom(1.2)}>+</button>
        <button className={buttonClass} onClick={() => fit(true)}>Fit</button>
        <button className={buttonClass} onClick={() => { setMoved({}); setResetEpoch(v => v + 1) }}>Reset layout</button>
        <button className={buttonClass} onClick={() => setExpanded(v => !v)}>{expanded ? 'Collapse canvas' : 'Expand canvas'}</button>
      </div>
    </div>
    <PanelGroup direction="vertical" className="flex-1 min-h-0">
      <Panel id={`${marker}-graph`} order={1} defaultSize={65} minSize={30}>
      <div ref={surface} role="group" aria-label="Graph navigation" tabIndex={0}
        className="relative flex-1 min-w-0 overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[rgb(var(--accent))]"
        style={{ height: '100%', touchAction: 'none', backgroundImage: 'radial-gradient(circle, rgb(var(--border)) 1px, transparent 1px)', backgroundSize: '20px 20px', cursor: drag.current ? 'grabbing' : 'grab' }}
        onKeyDown={event => {
          if (event.target !== event.currentTarget) return
          const direction: Record<string, Point> = { ArrowLeft: { x: 40, y: 0 }, ArrowRight: { x: -40, y: 0 }, ArrowUp: { x: 0, y: 40 }, ArrowDown: { x: 0, y: -40 } }
          if (direction[event.key]) { event.preventDefault(); event.stopPropagation(); const d = direction[event.key]; setCamera(c => ({ ...c, x: c.x + d.x, y: c.y + d.y })) }
          if (event.key === '+' || event.key === '=') { event.preventDefault(); zoom(1.2) }
          if (event.key === '-') { event.preventDefault(); zoom(1 / 1.2) }
          if (event.key === '0') { event.preventDefault(); fit() }
        }}
        onPointerDown={event => {
          if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return
          event.currentTarget.setPointerCapture?.(event.pointerId)
          drag.current = { pointer: event.pointerId, start: { x: event.clientX, y: event.clientY }, camera }
        }}
        onPointerMove={event => {
          const d = drag.current
          if (!d || d.pointer !== event.pointerId) return
          const x = event.clientX - d.start.x, y = event.clientY - d.start.y
          if (Math.hypot(x, y) > 4) dragged.current = true
          if (d.node && d.position) setMoved(p => ({ ...p, [d.node!]: { x: d.position!.x + x / d.camera.zoom, y: d.position!.y + y / d.camera.zoom } }))
          else setCamera({ ...d.camera, x: d.camera.x + x, y: d.camera.y + y })
        }}
        onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }} onLostPointerCapture={() => { drag.current = null }}>
        <div data-testid="canvas-world" className="absolute inset-0 origin-top-left" style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})` }}>
          <svg className="absolute top-0 left-0 overflow-visible pointer-events-none" width="1" height="1" aria-label="Graph connections">
            <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" /></marker></defs>
            {links.map(link => {
              const a = positions[link.from], b = positions[link.to]
              const x = a.x + WIDTH, y = a.y + HEIGHT / 2, endX = b.x, endY = b.y + HEIGHT / 2
              const bend = Math.max(50, Math.abs(endX - x) / 2)
              const flowing = nodeActivity(nodes[link.to]) === 'working' && (link.verification ? ['passed', 'awaiting-verify'].includes(nodes[link.from].state) : nodes[link.from].state === 'passed')
              return <path className={flowing ? 'graph-edge-flow' : undefined} style={{ animationPlayState: visible ? 'running' : 'paused' }} key={`${link.from}:${link.to}`} data-flowing={flowing} data-edge={`${link.from}:${link.to}`} aria-label={`${link.from} → ${link.to}${link.verification ? ' verification' : ''}`}
                d={`M ${x} ${y} C ${x + bend} ${y}, ${endX - bend} ${endY}, ${endX} ${endY}`}
                fill="none" stroke={flowing || link.verification ? 'rgb(var(--accent))' : 'rgb(var(--fg-faint))'} strokeWidth={flowing ? 3 : 2} strokeDasharray={flowing ? '9 9' : link.verification ? '6 5' : undefined} markerEnd={`url(#${marker})`} />
            })}
          </svg>
          {Object.entries(nodes).map(([id, node]) => <button key={id} aria-label={`${id}: ${status(node)}`} aria-pressed={selected === id}
            data-activity={nodeActivity(node)} data-animate={visible} className="graph-activity-card absolute overflow-hidden rounded-xl text-left shadow-md border-2 bg-[rgb(var(--bg-panel))] px-4 py-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[rgb(var(--accent))]"
            style={{ left: positions[id]?.x, top: positions[id]?.y, width: WIDTH, height: HEIGHT, borderColor: selected === id || ['working', 'attention'].includes(nodeActivity(node)) ? 'rgb(var(--accent))' : nodeActivity(node) === 'passed' ? '#82a88c' : 'rgb(var(--border))', cursor: 'grab' }}
            onClick={event => { if (event.detail === 0 || !dragged.current) setSelected(id); dragged.current = false }}
            onDoubleClick={() => { if (node.paneId) onActivate?.(id) }}
            onPointerDown={event => {
              if (event.button !== 0) return
              event.stopPropagation()
              dragged.current = false
              event.currentTarget.setPointerCapture?.(event.pointerId)
              drag.current = { pointer: event.pointerId, start: { x: event.clientX, y: event.clientY }, camera, node: id, position: positions[id] }
            }}>
            <span className="flex items-center justify-between gap-2 text-xs uppercase tracking-wider text-[rgb(var(--fg-muted))]"><span>Agent</span><span aria-hidden="true" className={`graph-node-status ${visible && node.state === 'running' && (!node.agentState || node.agentState === 'working') ? 'graph-node-working' : ''}`} style={{ color: color(node) }}>●</span></span>
            <span className="block truncate mt-2 text-lg font-semibold"><ProviderMark provider={toProvider(agents?.[id] ?? node.agent)} className="pm-gap" />{id.replace(/[_-]/g, ' ')}</span>
            <span className="block mt-1 text-sm truncate" style={{ color: color(node) }}>{status(node)}{node.recordedState ? ` · Worker: ${node.agentState ?? 'unknown'}` : node.attempts ? ` · ${node.attempts} retries` : ''}</span>
            {node.latestReport && <span className="block mt-2 text-[11px] text-[rgb(var(--fg-muted))]">Last report{node.reportAt ? ` · ${new Date(node.reportAt).toLocaleTimeString()}` : ''}</span>}
            <span data-node-summary className={`${node.latestReport ? 'mt-1' : 'mt-2'} text-[15px] text-[rgb(var(--fg))]`}
              style={{ display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 3, overflow: 'hidden', overflowWrap: 'anywhere', lineHeight: '22px', maxHeight: '66px' }}>
              {(node.latestReport ?? node.latestPrompt ?? node.brief ?? 'No task description supplied.').replace(/\s+/g, ' ').slice(0, 240)}
            </span>
          </button>)}
        </div>
        {!!allPoints.length && <svg aria-label="Graph overview" role="img" className="absolute bottom-3 right-3 w-32 h-20 rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))] pointer-events-none opacity-80"
          viewBox={`${overview.x} ${overview.y} ${overview.right - overview.x} ${overview.bottom - overview.y}`}>
          {Object.entries(nodes).map(([id, node]) => <rect key={id} x={positions[id]?.x} y={positions[id]?.y} width={WIDTH} height={HEIGHT} rx="12" fill={color(node)} opacity={selected === id ? 1 : 0.55} />)}
          <rect x={-camera.x / camera.zoom} y={-camera.y / camera.zoom} width={size.width / camera.zoom} height={size.height / camera.zoom} fill="none" stroke="rgb(var(--fg))" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </svg>}
        {!Object.keys(nodes).length && <p className="absolute inset-0 grid place-items-center text-sm text-[rgb(var(--fg-muted))]">No nodes in this workflow.</p>}
      </div>
      </Panel>
      {(active || showActivity) && <>
        <PanelResizeHandle aria-orientation="horizontal" aria-label="Resize graph and details" className="h-2 shrink-0 bg-[rgb(var(--border))] hover:bg-[rgb(var(--accent))] focus-visible:bg-[rgb(var(--accent))]" />
        <Panel id={`${marker}-details`} order={2} defaultSize={22} minSize={10}>
        {/* Details sit BELOW the graph in normal flow. As an absolute overlay
            they covered the nodes they described, and the pane kept a large
            empty band underneath. agentExpanded still takes the whole frame. */}
        <aside aria-label="Node inspector" className={`${agentExpanded ? 'absolute inset-0 z-10 shadow-xl' : 'h-full'} bg-[rgb(var(--bg-panel))] p-3 overflow-auto text-xs space-y-2`}>
        {active && selected ? <>
        <div className="flex justify-between gap-2"><ThemedSelect label="Selected agent" value={selected} onChange={setSelected} className="min-w-0 max-w-[70%] font-semibold text-sm rounded p-1" options={Object.keys(nodes).map(id => ({ value: id, label: id.replaceAll('_', ' ') }))} /><div className="flex items-center gap-2"><button className={buttonClass} aria-expanded={agentExpanded} onClick={() => setAgentExpanded(v => !v)}>{agentExpanded ? 'Collapse agent' : 'Expand agent'}</button><button aria-label="Close inspector" className={buttonClass} onClick={() => { setSelected(null); setShowActivity(false) }}>×</button></div></div>
        <p style={{ color: color(active) }}>{status(active)}</p>
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-[rgb(var(--fg-muted))]"><div className="flex gap-1 min-w-0 break-words"><dt className="text-[rgb(var(--fg-muted))]">Agent:</dt><dd>{(agents?.[selected] ?? active.agent) ? <><ProviderMark provider={toProvider(agents?.[selected] ?? active.agent)} className="pm-gap" />{PROVIDER_NAME[toProvider(agents?.[selected] ?? active.agent)]}</> : 'Not specified'}</dd></div>
          {active.attempts > 0 && <div className="flex gap-1 min-w-0 break-words"><dt>Retries:</dt><dd>{active.attempts}</dd></div>}
          {!!edges[selected]?.filter(id => id !== verifies[selected]).length && <div className="flex gap-1 min-w-0 break-words"><dt>Depends on:</dt><dd>{edges[selected].filter(id => id !== verifies[selected]).join(', ')}</dd></div>}
          {verifies[selected] && <div className="flex gap-1 min-w-0 break-words"><dt className="text-[rgb(var(--fg-muted))]">Verifies:</dt><dd>{verifies[selected]}</dd></div>}</dl>
        {!agentExpanded && <nav aria-label="Node details" className="flex gap-3">{(['Activity', 'Prompt', 'Context', 'Results'] as const).map(tab => <button key={tab} aria-pressed={detailTab === tab} className={`pb-1 border-b ${detailTab === tab ? 'border-[rgb(var(--accent))] text-[rgb(var(--fg))]' : 'border-transparent text-[rgb(var(--fg-muted))]'}`} onClick={() => setDetailTab(tab)}>{tab}</button>)}</nav>}
        {(agentExpanded || detailTab === 'Activity') && <>
          {active.latestReport ? <div><h4 className="font-medium mb-1">Last agent report {active.reportAt ? `· ${new Date(active.reportAt).toLocaleTimeString()}` : ''}</h4><p className="whitespace-pre-wrap break-words">{active.latestReport}</p></div> : <p>No report received yet.</p>}
          {events.filter(e => e.node === selected && e.kind !== 'prompt').slice(-8).reverse().map((e, i) => <p key={i} className="whitespace-pre-wrap break-words">{new Date(e.at).toLocaleTimeString()} · {e.kind} · {e.text}</p>)}
        </>}
        {(agentExpanded || detailTab === 'Prompt') && <div><h4 className="font-medium">Latest instruction sent {active.promptAt ? `· ${new Date(active.promptAt).toLocaleTimeString()}` : ''}</h4><p className="whitespace-pre-wrap break-words">{active.latestPrompt ?? 'No instruction recorded yet.'}</p>{active.latestPrompt && active.latestPrompt.length >= 4000 && <p>Prompt excerpt; additional context may be omitted.</p>}
          {events.filter(e => e.node === selected && e.kind === 'prompt').slice(0, -1).reverse().map((e, i) => <details key={i}><summary>Earlier instruction · {new Date(e.at).toLocaleTimeString()}</summary><p className="whitespace-pre-wrap break-words">{e.text}</p></details>)}
        </div>}
        {(agentExpanded || detailTab === 'Context') && <div>
          {active.contextSnapshotId && <div className="mb-3 space-y-2"><h4 className="font-medium">Starting context delivered to this agent</h4><ThemedSelect label="Context snapshot" className="max-w-full rounded p-1" value={contextId} onChange={setContextId} options={(active.contextSnapshotIds ?? [active.contextSnapshotId]).map((id, index) => ({ value: id, label: `Brief ${index + 1} · ${id.slice(0, 8)}` }))} />{contextError ? <p role="alert">{contextError}</p> : savedContext ? <><p className="text-[rgb(var(--fg-muted))]">{savedContext.role.name} · role v{savedContext.role.version} · {new Date(savedContext.createdAt).toLocaleString()}</p><pre className="whitespace-pre-wrap break-words font-sans">{savedContext.text}</pre><details><summary>Omitted records · {savedContext.omitted.length}</summary>{savedContext.omitted.map(item => <p className="break-all" key={item.id}>{item.id} · {item.reason}</p>)}</details></> : <p>Loading saved context…</p>}</div>}
          <h4 className="font-medium mb-2">Base prompt</h4><p className="whitespace-pre-wrap break-words">{active.brief ?? 'Not recorded'}</p><p className="break-all mt-2">Working directory: {active.cwd || 'Project directory'}</p>{active.gate && <p className="break-all">Required check: {active.gate}</p>}</div>}
        {(agentExpanded || detailTab === 'Results') && <div>
          {active.lastVerdict && <><h4 className="font-medium">Latest verdict</h4><p className="whitespace-pre-wrap break-words">{active.lastVerdict}</p></>}
          {!agentExpanded && active.latestReport && <><h4 className="font-medium mt-2">Reported output</h4><p className="whitespace-pre-wrap break-words">{active.latestReport}</p></>}
          {!agentExpanded && !active.lastVerdict && !active.latestReport && <p className="text-[rgb(var(--fg-muted))]">{active.state === 'pending' ? 'Not started' : 'No results yet'}</p>}
        </div>}
        <RunMemoryChanges runId={runId} visible={visible && (agentExpanded || detailTab === 'Results')} />
        {active.paneId && onActivate && <button className={`${buttonClass} border border-[rgb(var(--border))] w-full`} onClick={() => onActivate(selected)}>Open agent terminal</button>}
        </> : <div><div className="flex items-center justify-between"><h3 className="font-medium">Run activity</h3><button className={buttonClass} aria-label="Close inspector" onClick={() => setShowActivity(false)}>×</button></div>{events.slice(-8).reverse().map((e, i) => <p key={i} className="break-words mt-1">{new Date(e.at).toLocaleTimeString()} · {e.node ?? 'Run'} · {e.kind}{e.kind === 'report' ? ` · ${e.text}` : ''}</p>)}</div>}
        </aside>
        </Panel>
      </>}
    </PanelGroup>
    <footer className="shrink-0 flex flex-wrap gap-x-4 gap-y-1 px-3 py-2 border-t border-[rgb(var(--border))] text-[10px] text-[rgb(var(--fg-muted))]">
      <span>— Dependency</span><span className="text-[rgb(var(--accent))]">┄ Verification</span>
    </footer>
  </section>
  return expanded && visible ? createPortal(content, document.body) : content
}
