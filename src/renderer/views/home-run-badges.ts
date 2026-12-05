import { comparableRuns, nodeWorkState, runCoordinator, stageOrder, type WorkState } from './home-overview-model'
import { runActivity, type GraphRunView } from './graph-model'

/**
 * Runs off the Home map (BRIEF Addendum 12). A run is never a card or a container:
 * its progress rides as a badge on the card of the agent that owns it, and its
 * node agents stay in their own groups with a small run glyph.
 *
 * Pure: which runs may appear, who hosts each badge, and the §3.9 run-card data
 * the pop-out draws (human title, owner, mini pipeline, time vs usual).
 */

/** No progress for this long and a run is stale: sidebar Graphs and the viewer only. */
export const STALE_RUN_MS = 12 * 3_600_000

/** Mini-pipeline step states (GUIDELINES §3.9 / §18.2 work-item squares). */
export type RunStepState = 'pending' | 'running' | 'verify' | 'passed' | 'failed' | 'held' | 'waiting'
export interface RunStep { id: string; name: string; state: RunStepState; /** Reviewer step (checks another). */ checks?: string }
export interface RunBadgeModel {
  runId: string
  /** Human title: never the raw graph id when a readable one can be made. */
  title: string
  graph: string
  projectKey: string
  steps: RunStep[]
  /** Steps held for a person (native permission, sign-off). */
  needsYou: number
  /** Steps waiting on another agent's answer. */
  waiting: number
  running: number
  startedAt?: number
  elapsedMs?: number
  /** Median duration of the last 5 comparable completed runs. */
  usualMs?: number
  owner?: { paneId?: string; title: string }
  hostPaneId: string
}
export interface RunGlyph { runId: string; nodeId: string; graph: string; title: string }

const archived = (r: GraphRunView) => !!(r as GraphRunView & { archivedAt?: number; archived?: boolean }).archivedAt || !!(r as GraphRunView & { archived?: boolean }).archived

/** The latest recorded sign of progress: start, events, prompts, reports, or a fresh live observation of work. */
export function runLastProgress(run: GraphRunView, now: number): number {
  let at = run.startedAt ?? 0
  for (const e of run.events ?? []) at = Math.max(at, e.at)
  for (const n of Object.values(run.nodes)) at = Math.max(at, n.promptAt ?? 0, n.reportAt ?? 0)
  const live = runActivity(run, now)
  if (live.fresh && (live.working.length || live.waiting.length)) at = Math.max(at, run.activityCheckedAt ?? 0)
  return at
}

/** On the map only while in progress: not finished, stopped, interrupted, archived, or stale. */
export function runOnMap(run: GraphRunView, now: number): boolean {
  if (run.finished || run.interrupted || archived(run)) return false
  return now - runLastProgress(run, now) <= STALE_RUN_MS
}

/** `prod-daily-report` → "Daily report". Underscores and hyphens become spaces, sentence case. */
export function runTitle(run: Pick<GraphRunView, 'graph'> & { title?: string }): string {
  const own = run.title?.trim()
  if (own) return own
  const words = run.graph.replace(/^(prod|dev|test)[-_]/i, '').replace(/[-_]+/g, ' ').trim()
  return words ? words[0].toUpperCase() + words.slice(1) : run.graph
}

const STEP: Record<WorkState, RunStepState> = {
  pending: 'pending', working: 'running', monitoring: 'running', review: 'verify', accepted: 'passed', 'needs-you': 'held',
  waiting: 'waiting', failed: 'failed', idle: 'running', unknown: 'running',
}

export function runSteps(run: GraphRunView, now: number): RunStep[] {
  const fresh = runActivity(run, now).fresh
  return stageOrder(run).map(id => {
    const node = run.nodes[id]
    // A recorded agent prompt (awaiting/blocked) holds the step for a person even before a fresh live read.
    const recordedHold = !fresh && ['awaiting', 'blocked'].includes(node.agentState ?? '') && node.state !== 'passed' && node.state !== 'failed'
    const state = recordedHold ? 'held' : STEP[nodeWorkState(node, fresh)]
    return { id, name: id.replace(/_/g, ' '), state, ...(run.verifies[id] ? { checks: run.verifies[id].replace(/_/g, ' ') } : {}) }
  })
}

const median = (xs: number[]) => { const s = xs.toSorted((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : undefined }

/** The pane that owns a run: its recorded coordinator, else (a subgraph whose supervising node has no pane) its parent run's owner. */
export function runHostPane(run: GraphRunView, runs: GraphRunView[]): string | undefined {
  let current: GraphRunView | undefined = run
  for (let hops = 0; current && hops < 16; hops++) {
    const pane = runCoordinator(current, runs)?.paneId
    if (pane) return pane
    current = current.parentRunId ? runs.find(r => r.runId === current!.parentRunId) : undefined
  }
  return undefined
}

export function runBadge(run: GraphRunView, runs: GraphRunView[], now: number, hostPaneId: string): RunBadgeModel {
  const steps = runSteps(run, now)
  const count = (s: RunStepState) => steps.filter(x => x.state === s).length
  const coordinator = runCoordinator(run, runs)
  const history = comparableRuns(run, runs).filter(r => r.startedAt && r.finished).toSorted((a, b) => b.finished!.at - a.finished!.at).slice(0, 5)
  return {
    runId: run.runId, title: runTitle(run), graph: run.graph, projectKey: run.domainId ?? run.root, steps,
    needsYou: count('held'), waiting: count('waiting'), running: count('running') + count('verify'),
    startedAt: run.startedAt, elapsedMs: run.startedAt ? Math.max(0, now - run.startedAt) : undefined,
    usualMs: median(history.map(r => r.finished!.at - r.startedAt!)),
    owner: coordinator ? { paneId: coordinator.paneId, title: coordinator.title } : undefined, hostPaneId,
  }
}

/** Every on-map run as a badge on its host pane (needs-you first, then newest), plus a glyph for each node pane. */
export function homeRunBadges(runs: GraphRunView[], now: number): { byHost: Map<string, RunBadgeModel[]>; glyphs: Map<string, RunGlyph>; onMap: GraphRunView[] } {
  const onMap = runs.filter(r => runOnMap(r, now))
  const byHost = new Map<string, RunBadgeModel[]>()
  const glyphs = new Map<string, RunGlyph>()
  for (const run of onMap) {
    for (const [nodeId, node] of Object.entries(run.nodes)) if (node.paneId && !glyphs.has(node.paneId)) glyphs.set(node.paneId, { runId: run.runId, nodeId, graph: run.graph, title: runTitle(run) })
    const host = runHostPane(run, runs)
    if (!host) continue
    byHost.set(host, [...(byHost.get(host) ?? []), runBadge(run, runs, now, host)])
  }
  for (const list of byHost.values()) list.sort((a, b) => Number(b.needsYou > 0) - Number(a.needsYou > 0) || (b.startedAt ?? 0) - (a.startedAt ?? 0) || a.runId.localeCompare(b.runId))
  return { byHost, glyphs, onMap }
}

/** `16 min`, `2 h 5 min`, `<1 min`. */
export function durationShort(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 1) return '<1 min'
  if (minutes < 60) return `${minutes} min`
  const h = Math.floor(minutes / 60), m = minutes % 60
  return m ? `${h} h ${m} min` : `${h} h`
}

export const STEP_LABEL: Record<RunStepState, string> = {
  pending: 'Not started', running: 'Running', verify: 'Being checked', passed: 'Passed', failed: 'Failed', held: 'Needs you', waiting: 'Waiting on an agent',
}
