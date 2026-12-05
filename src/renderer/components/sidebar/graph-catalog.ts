import { runActive, runGraphId, runLabel, activityLabel, runActivity, type GraphRunView } from '../../views/graph-model'
import type { TerminalTab } from '../../stores/terminalStore'

/**
 * The sidebar's graph catalog: one entry per workflow (library file, or a run
 * whose workflow is not in the library), with its runs, ordered for the
 * project's Graphs category.
 *
 * Pure so the grouping and ordering are tested without the tree. Archived runs
 * never reach here: `graph.status` drops them, and `workspace.graph.archived`
 * is where they are listed.
 */

export interface CatalogRun { id: string; name: string; status: string; active: boolean; needsYou: boolean; startedAt?: number; lastActivity: number }
export interface CatalogGraph { id: string; name: string; scheduled: boolean; runs: CatalogRun[]; lastActivity: number }
export interface LibraryItem { path: string; id: string; graph: { name: string; schedule?: string } | null }

/** A person must answer: a live run with an agent awaiting or blocked. */
export function runNeedsYou(run: GraphRunView): boolean {
  if (!runActive(run)) return false
  return runLabel(run) === 'Needs you' || runActivity(run).waiting.length > 0
}

/** The latest thing that happened to a run, for "sort by last activity". */
export function runLastActivity(run: Pick<GraphRunView, 'startedAt' | 'finished' | 'events'>): number {
  let at = Math.max(run.startedAt ?? 0, run.finished?.at ?? 0)
  for (const e of run.events ?? []) if (e.at > at) at = e.at
  return at
}

/** Running, scheduled or needing the human: shown before the rest. */
export function graphWantsAttention(g: CatalogGraph): boolean {
  return g.scheduled || g.runs.some(r => r.active || r.needsYou)
}

export function buildGraphCatalog(library: LibraryItem[], runs: GraphRunView[], tabs: TerminalTab[]): CatalogGraph[] {
  const catalog = new Map<string, CatalogGraph>()
  for (const entry of library) catalog.set(entry.path, { id: entry.path, name: entry.graph?.name ?? entry.id, scheduled: !!entry.graph?.schedule, runs: [], lastActivity: 0 })
  const listed = new Set<string>()
  for (const run of runs) {
    if (listed.has(run.runId)) continue
    listed.add(run.runId)
    const id = runGraphId(run)
    if (!catalog.has(id)) catalog.set(id, { id, name: run.graph, scheduled: false, runs: [], lastActivity: 0 })
    catalog.get(id)!.runs.push({ id: run.runId, name: run.graph, status: `${runLabel(run)} · ${activityLabel(run)}`, active: runActive(run), needsYou: runNeedsYou(run), startedAt: run.startedAt, lastActivity: runLastActivity(run) })
  }
  // Older tabs may predate stored graph identities. Preserve exact run access;
  // don't guess which similarly named workflow they belong to.
  for (const tab of tabs) {
    const run = tab.graphRun
    if (!run || listed.has(run.id)) continue
    listed.add(run.id)
    const id = runGraphId({ runId: run.id, graphId: run.graphId })
    if (!catalog.has(id)) catalog.set(id, { id, name: run.name, scheduled: false, runs: [], lastActivity: 0 })
    catalog.get(id)!.runs.push({ id: run.id, name: run.name, status: 'Saved terminals', active: false, needsYou: false, lastActivity: 0 })
  }
  const graphs = [...catalog.values()]
  for (const graph of graphs) {
    graph.runs.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
    graph.lastActivity = graph.runs.reduce((at, r) => Math.max(at, r.lastActivity), 0)
  }
  // Stable within a tier: last activity, then name, so a poll that changes
  // nothing moves nothing.
  return graphs.sort((a, b) =>
    Number(graphWantsAttention(b)) - Number(graphWantsAttention(a))
    || b.lastActivity - a.lastActivity
    || a.name.localeCompare(b.name)
    || a.id.localeCompare(b.id))
}

/**
 * The order to DISPLAY. While held (pointer, focus or a menu inside the
 * category) rows keep their places: a poll that brings events or a tier change
 * never moves a row under the pointer. Graphs new to the list append; removed
 * ones drop out. Released, the sorted order applies.
 */
export function heldOrder(shown: string[], sorted: CatalogGraph[], held: boolean): CatalogGraph[] {
  if (!held) return sorted
  const byId = new Map(sorted.map(g => [g.id, g]))
  const kept = shown.filter(id => byId.has(id))
  const keptSet = new Set(kept)
  return [...kept.map(id => byId.get(id)!), ...sorted.filter(g => !keptSet.has(g.id))]
}

/** What the collapsed category row must still say. */
export function graphCategorySummary(graphs: CatalogGraph[]): { running: number; needsYou: number } {
  let running = 0
  let needsYou = 0
  for (const g of graphs) for (const r of g.runs) {
    if (r.needsYou) needsYou++
    else if (r.active) running++
  }
  return { running, needsYou }
}

const storageKey = (domainId: string) => `hw.sidebar.graphs.${domainId}`
/** The human's choice for this project's category; null if never made. */
export function loadGraphsOpen(domainId: string): boolean | null {
  try {
    const raw = localStorage.getItem(storageKey(domainId))
    return raw === '1' ? true : raw === '0' ? false : null
  } catch { return null }
}
export function saveGraphsOpen(domainId: string, open: boolean): void {
  try { localStorage.setItem(storageKey(domainId), open ? '1' : '0') } catch { /* private mode / quota */ }
}
