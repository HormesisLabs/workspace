import type { HomeAgent, homeMapModel } from './home-map-model'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { runActive, type GraphRunView } from './graph-model'
import { openRequests } from './home-overview-model'
import { headerLayoutKey } from './home-layout'

/** Bounded traversal of recorded unfinished ownership/delegation only. No title,
 * shared-project, last-message or inferred transitive-message relationships. */
export function waitingFlow(selected: string | undefined, model: ReturnType<typeof homeMapModel>, runs: GraphRunView[], agents: HomeAgent[], receipts: AgentInteraction[]) {
  const unanswered = openRequests(receipts).filter(r => r.source.paneId === model.nodes.find(n => n.id === selected)?.agent?.paneId)
  const depth = new Map<string, number>(), counts = new Map<string, number>(), edges: Array<{ from: string; to: string; depth: number }> = []
  if (!selected) return { depth, counts, edges, unanswered }
  const graph = new Map<string, Set<string>>(), paneStage = new Map<string, string>()
  const stage = (run: string, id: string) => `stage:${JSON.stringify([run, id])}`
  const pane = (id: string) => `pane:${id}`, runKey = (id: string) => `run:${id}`
  const locations = new Map<string, string>()
  for (const run of runs) for (const [id, n] of Object.entries(run.nodes)) if (n.paneId) { paneStage.set(n.paneId, stage(run.runId, id)) }
  const add = (a: string, b: string) => { if (a === b) return; if (!graph.has(a)) graph.set(a, new Set()); graph.get(a)!.add(b) }
  for (const n of model.nodes) {
    const logical = n.kind === 'run' ? runKey(n.run!.runId) : n.kind === 'node' ? stage(n.run!.runId, n.id.slice(n.run!.runId.length + 1)) : pane(n.agent?.paneId ?? n.id)
    locations.set(logical, n.id)
    if (n.agent?.paneId) locations.set(pane(n.agent.paneId), n.id)
  }
  for (const a of agents) if (a.paneId && !locations.has(pane(a.paneId))) {
    const group = model.groups.find(g => g.kind === 'group' && g.collapsed && g.projectKey === (a.projectId ?? a.projectName ?? 'Unassigned') && g.title === (a.group?.trim() || 'Ungrouped'))
    if (group) locations.set(pane(a.paneId), model.nodes.find(n => n.kind === 'group' && n.group?.key === group.key)?.id ?? headerLayoutKey('group', group.key))
  }
  for (const run of runs.filter(runActive)) {
    const rk = runKey(run.runId)
    let visibleCard = locations.get(rk), ancestor = run.parentRunId
    for (let hops = 0; !visibleCard && ancestor && hops < 16; hops++) { visibleCard = locations.get(runKey(ancestor)); ancestor = runs.find(r => r.runId === ancestor)?.parentRunId }
    if (visibleCard) locations.set(rk, visibleCard)
    if (run.parentRunId && run.parentNodeId) add(stage(run.parentRunId, run.parentNodeId), rk)
    else if (run.launchedBy?.paneId) add(paneStage.get(run.launchedBy.paneId) ?? pane(run.launchedBy.paneId), rk)
    for (const [id, n] of Object.entries(run.nodes)) {
      if (['passed', 'failed', 'cancelled', 'interrupted'].includes(n.state)) continue
      const sk = stage(run.runId, id)
      if (!locations.has(sk) && visibleCard) locations.set(sk, visibleCard)
      if (n.paneId && !locations.has(pane(n.paneId)) && visibleCard) locations.set(pane(n.paneId), visibleCard)
      add(rk, sk)
      if (n.paneId) add(sk, pane(n.paneId))
      for (const dep of run.edges[id] ?? []) if (run.nodes[dep] && !['passed', 'failed', 'cancelled'].includes(run.nodes[dep].state)) add(sk, stage(run.runId, dep))
    }
  }
  // Delivery/no reply alone does not establish current work. Unanswered receipts
  // remain separately inspectable; only recorded run ownership/dependencies form this flow.
  const primary = model.nodes.find(n => n.id === selected)
  const root = primary?.kind === 'run' ? runKey(primary.run!.runId) : primary?.kind === 'node' ? stage(primary.run!.runId, primary.id.slice(primary.run!.runId.length + 1)) : pane(primary?.agent?.paneId ?? selected)
  const queue: Array<[string, number]> = [[root, 0]], visited = new Set<string>()
  for (let index = 0; index < queue.length && index < 2000; index++) {
    const [key, level] = queue[index]
    if (visited.has(key) || level > 16) continue
    visited.add(key)
    const visible = locations.get(key)
    if (visible && visible !== selected) { depth.set(visible, Math.min(depth.get(visible) ?? Infinity, level)); if (key.startsWith('stage:')) counts.set(visible, (counts.get(visible) ?? 0) + 1) }
    for (const next of graph.get(key) ?? []) {
      const target = locations.get(next)
      if (visible && target && visible !== target && !edges.some(e => e.from === visible && e.to === target)) edges.push({ from: visible, to: target, depth: level + 1 })
      if (!visited.has(next)) queue.push([next, level + 1])
    }
  }
  return { depth, counts, edges, unanswered }
}
