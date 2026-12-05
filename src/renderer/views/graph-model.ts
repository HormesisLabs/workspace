import type { CanvasNode } from './GraphCanvas'
export interface GraphRunView {
  activityCheckedAt?: number
  root: string
  domainId?: string | null
  runId: string
  graph: string
  parentRunId?: string
  parentNodeId?: string
  /** The agent pane that called graph.run, when the workspace could identify it. */
  launchedBy?: { sessionId: string; paneId?: string; tabId?: string; projectId?: string | null; title?: string }
  children?: Array<{ runId: string; graph: string; finished?: RunFinished; interrupted?: boolean }>
  graphId?: string
  version?: string
  startedAt?: number
  params?: Record<string, string>
  interrupted?: boolean
  events?: Array<{ at: number; node?: string; kind: string; text: string }>
  nodes: Record<string, CanvasNode>
  edges: Record<string, string[]>
  verifies: Record<string, string>
  finished?: RunFinished
}
export interface RunFinished {
  ok: boolean
  at: number
  reason?: 'completed' | 'failed' | 'stopped' | 'abandoned'
}

/** Outcome label. A stopped run is not a failed run (WS-002), and a snapshot
 *  that predates `reason` says so rather than guessing which it was. */
export function outcomeLabel(finished: RunFinished): string {
  if (finished.reason === 'stopped') return 'Stopped by request'
  if (finished.reason === 'failed') return 'Failed'
  // 269: finished by the stale-run reaper; its panes were left open.
  if (finished.reason === 'abandoned') return 'Abandoned: time limit reached'
  if (finished.reason === 'completed' || finished.ok) return 'Completed'
  return 'Stopped or failed (not recorded)'
}

export function runGraphId(run: Pick<GraphRunView, 'graphId' | 'runId'>): string {
  return run.graphId ?? `legacy:${run.runId}`
}
export function runActive(run: Pick<GraphRunView, 'finished' | 'interrupted'>): boolean {
  return !run.finished && !run.interrupted
}
export function runLabel(run: GraphRunView): string {
  if (run.interrupted) return 'Interrupted after restart'
  if (run.finished) return outcomeLabel(run.finished)
  if (Object.values(run.nodes).some(n => ['awaiting', 'blocked'].includes(n.agentState ?? ''))) return 'Needs you'
  return 'Active'
}

/** Live observations never fall back to a historical graph node state. */
export function runActivity(run: GraphRunView, now = Date.now()) {
  const fresh = !!run.activityCheckedAt && now - run.activityCheckedAt < 30_000 && now >= run.activityCheckedAt
  const entries = Object.entries(run.nodes).filter(([, n]) => n.paneId)
  const working = fresh ? entries.filter(([, n]) => n.liveAgentState === 'working') : []
  const waiting = fresh ? entries.filter(([, n]) => ['awaiting', 'blocked'].includes(n.liveAgentState ?? '')) : []
  const unknown = entries.filter(([, n]) => !fresh || !n.liveAgentState).length
  return { working, waiting, unknown, fresh }
}
export function activityLabel(run: GraphRunView): string {
  const { working, waiting, unknown } = runActivity(run)
  return [working.length ? `${working.length} agent${working.length === 1 ? '' : 's'} working` : '',
    waiting.length ? `${waiting.length} waiting for you` : '',
    unknown ? `${unknown} activity unknown` : '',
  ].filter(Boolean).join(' · ') || 'No agents currently working'
}
