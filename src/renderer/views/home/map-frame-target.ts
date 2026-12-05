/**
 * P-V1: what a `workspace.layout.frame` request points at, on the map as it is drawn now. Pure, so the ambiguity and
 * not-found answers are tested without a map. The map passes in its own nodes, containers and Needs-you items.
 *
 * A subject is the thing the camera frames AND the thing the spotlight keeps lit: its box, plus the node ids whose
 * traces stay lit (one card, or every card inside a group / project).
 */
import type { FrameRequest, FrameResult, FrameSubjectKind } from '../../../shared/map-frame'
import type { Box } from '../home-camera'

export interface TargetNode { id: string; kind?: string; projectKey?: string; groupKey?: string; paneId?: string; runId?: string }
export interface TargetContainer extends Box {
  key: string; kind: 'project' | 'group' | 'run'; projectKey: string; title: string; groupKey?: string
  /** Every name a group answers to, the one its header SHOWS first: a leadership group is keyed `@leadership` and
   *  drawn as "Leads", Ungrouped is drawn as "Other agents". A caller names what it sees on screen. */
  names?: string[]
}
export interface TargetHuman { judgeCardId?: string; paneId?: string; runId?: string; groupKey?: string; projectKey: string }
/** An agent on the map without a card of its own (folded into a collapsed group). */
export interface TargetAgent { paneId: string; projectKey: string; groupKey: string }

export interface FrameTarget { kind: FrameSubjectKind; key: string; box?: Box; nodeIds: string[] }
type Miss = Extract<FrameResult, { ok: false }>

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const groupName = (groupKey: string, projectKey: string) => groupKey.startsWith(`${projectKey}::`) ? groupKey.slice(projectKey.length + 2) : groupKey

export function resolveFrameTarget(request: FrameRequest, map: {
  nodes: readonly TargetNode[]; containers: readonly TargetContainer[]; human: readonly TargetHuman[]; agents: readonly TargetAgent[]
  boxOf: (id: string) => Box | undefined
}): FrameTarget | Miss {
  const nodeTarget = (n: TargetNode, kind: FrameSubjectKind, key: string): FrameTarget | undefined => { const box = map.boxOf(n.id); return box ? { kind, key, box, nodeIds: [n.id] } : undefined }
  const containerTarget = (c: TargetContainer): FrameTarget => ({
    kind: c.kind === 'project' ? 'project' : c.kind === 'group' ? 'group' : 'run', key: c.kind === 'group' ? c.groupKey ?? c.key : c.kind === 'project' ? c.projectKey : c.key,
    box: { left: c.left, top: c.top, right: c.right, bottom: c.bottom },
    nodeIds: map.nodes.filter(n => n.kind !== 'group' && (c.kind === 'project' ? n.projectKey === c.projectKey : c.kind === 'group' ? n.groupKey === c.groupKey : false)).map(n => n.id),
  })
  const groupContainer = (groupKey: string) => map.containers.find(c => c.kind === 'group' && c.groupKey === groupKey)
  const projectContainer = (projectKey: string) => map.containers.find(c => c.kind === 'project' && c.projectKey === projectKey)
  const byPane = (paneId: string): FrameTarget | undefined => {
    const n = map.nodes.find(v => v.paneId === paneId && v.kind !== 'group')
    if (n) return nodeTarget(n, 'agent', paneId)
    // Folded into a collapsed group: the group's header is the card that represents it.
    const a = map.agents.find(v => v.paneId === paneId), g = a && groupContainer(a.groupKey)
    return g ? { ...containerTarget(g), kind: 'agent', key: paneId } : undefined
  }

  if (request.cardId) {
    const h = map.human.find(v => v.judgeCardId === request.cardId)
    if (!h) return { ok: false, status: 404, error: `no Needs-you item for card ${request.cardId} is on the map (decided already, or not posted)` }
    const run = h.runId ? map.nodes.find(n => n.kind === 'run' && n.runId === h.runId) : undefined
    const group = h.groupKey ? groupContainer(h.groupKey) : undefined, project = projectContainer(h.projectKey)
    const hit = (h.paneId ? byPane(h.paneId) : undefined) ?? (run ? nodeTarget(run, 'run', h.runId!) : undefined) ?? (group ? containerTarget(group) : undefined) ?? (project ? containerTarget(project) : undefined)
    return hit ?? { ok: false, status: 404, error: `card ${request.cardId} has no card on the map to frame` }
  }
  if (request.paneId) return byPane(request.paneId) ?? { ok: false, status: 404, error: `pane ${request.paneId} is not on the map` }
  if (request.group) {
    const groups = map.containers.filter(c => c.kind === 'group' && [...(c.names ?? []), c.title, groupName(c.groupKey ?? '', c.projectKey), c.groupKey ?? ''].some(name => same(name, request.group!)))
    const inProject = request.projectId ? groups.filter(c => c.projectKey === request.projectId) : groups
    if (!inProject.length) return { ok: false, status: 404, error: request.projectId ? `no group "${request.group}" in project ${request.projectId}` : `no group "${request.group}" on the map` }
    if (inProject.length > 1) {
      // Across projects: name the projects. Within one project (a tab group called "Leads" beside the leadership group,
      // which is also drawn as "Leads"): name the groups' keys, which `group` accepts as they are.
      const projects = [...new Set(inProject.map(c => c.projectKey))]
      if (projects.length > 1) return { ok: false, status: 409, error: `group "${request.group}" is in ${projects.length} projects; pass projectId`, candidates: projects }
      const keys = inProject.map(c => c.groupKey ?? c.key)
      return { ok: false, status: 409, error: `${keys.length} groups in ${projects[0]} answer to "${request.group}"; pass group as one of their keys`, candidates: keys }
    }
    return containerTarget(inProject[0])
  }
  if (request.projectId) {
    const c = projectContainer(request.projectId) ?? (() => { const named = map.containers.filter(v => v.kind === 'project' && same(v.title, request.projectId!)); return named.length === 1 ? named[0] : undefined })()
    return c ? containerTarget(c) : { ok: false, status: 404, error: `project ${request.projectId} is not on the map` }
  }
  return { kind: 'map', key: '*', nodeIds: [] }
}
