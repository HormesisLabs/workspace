/** 470: evidence for a missing card, without changing layout or repairing it by Arrange. */
import type { HomeAgent, HomeMapModel, HomeMapNode } from '../home-map-model'
import type { HomeContainer } from '../home-containers'
import { nodeLayoutKey, type HomeLayout } from '../home-layout'
import type { Rect } from '../home-traffic'
import { leadMembership } from '../../../shared/lead-membership'

export interface CardVisibilityInput {
  agents: readonly HomeAgent[]
  projected: readonly HomeAgent[]
  folded: readonly HomeAgent[]
  raw: HomeMapModel
  model: HomeMapModel
  containers: readonly HomeContainer[]
  layout: HomeLayout
  viewport: Rect
  boxOf: (node: HomeMapNode) => Rect
  painted: (node: HomeMapNode) => boolean
  /** Only called for a card expected on camera. No DOM reads for folded/off-camera cards. */
  dom: (paneId: string) => 'visible' | 'missing' | 'hidden'
}
export interface CardVisibilityFailure {
  paneId: string; sessionId: string; accountProfileId?: string | null
  state: string; availability?: string; project: string; group: string
  reason: 'missing-model' | 'outside-project' | 'missing-dom' | 'hidden-dom'
  anchor: { x: number; y: number } | null
  saved: { x: number; y: number } | null
  card: Rect | null; frame: Rect; viewport: Rect
}
const intersects = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
const rect = ({ left, top, right, bottom }: Rect): Rect => ({ left, top, right, bottom })

export function cardVisibilityFailures(i: CardVisibilityInput): CardVisibilityFailure[] {
  const projects = new Map(i.containers.filter(c => c.kind === 'project').map(c => [c.projectKey, c]))
  const nodes = new Map(i.model.nodes.flatMap(n => n.agent?.paneId ? [[n.agent.paneId, n] as const] : []))
  const projected = new Map(i.projected.flatMap(a => a.paneId ? [[a.paneId, a] as const] : []))
  const folded = new Set(i.folded.map(a => a.paneId)), capped = new Set(i.raw.capped)
  const collapsed = new Set(i.raw.groups.filter(g => g.kind === 'group' && g.collapsed).map(g => g.key))
  const failures: CardVisibilityFailure[] = []
  for (const live of i.agents) {
    if (!live.paneId || live.asleep || live.pending || folded.has(live.paneId)) continue
    const a = projected.get(live.paneId) ?? live, project = a.projectId ?? a.projectName ?? 'Unassigned'
    const frame = projects.get(project)
    if (!frame || !intersects(frame, i.viewport)) continue
    const n = nodes.get(live.paneId), key = n ? nodeLayoutKey(n) : `node:${JSON.stringify(['pane', live.paneId])}`
    const group = `${project}::${n?.leadership || leadMembership({ group: a.group, agentIdentity: a.agentIdentity, spawnedBy: a.spawnedBy }) ? '@leadership' : a.group?.trim() || 'Ungrouped'}`
    // These are explicit UI disclosures, not disappearances. A missing projection with no recorded disclosure is a fault.
    if (capped.has(key) || collapsed.has(group)) continue
    const box = n ? i.boxOf(n) : null
    let reason: CardVisibilityFailure['reason'] | undefined
    if (!n) reason = 'missing-model'
    else if (!i.painted(n)) continue // intentional LOD aggregate/fade
    else if (n.x < frame.left || n.x > frame.right || n.y < frame.top || n.y > frame.bottom) reason = 'outside-project'
    else if (box && intersects(box, i.viewport)) {
      const dom = i.dom(live.paneId)
      if (dom !== 'visible') reason = dom === 'missing' ? 'missing-dom' : 'hidden-dom'
    }
    if (!reason) continue
    const saved = i.layout.positions[key] ?? i.layout.geometry?.nodes[key]
    failures.push({ paneId: live.paneId, sessionId: live.sessionId, accountProfileId: live.accountProfileId,
      state: live.state, availability: live.availability, project, group, reason,
      anchor: n ? { x: n.x, y: n.y } : null, saved: saved ? { x: saved.x, y: saved.y } : null,
      card: box ? rect(box) : null, frame: rect(frame), viewport: rect(i.viewport) })
  }
  return failures
}

/** Once per pane/reason/lifecycle change; recovery clears the latch. Coordinates remain in the first evidence record. */
export function cardVisibilityReporter(log: (line: string) => void) {
  let previous = new Set<string>()
  return (failures: readonly CardVisibilityFailure[]) => {
    const current = new Set<string>()
    for (const f of failures) {
      const key = JSON.stringify([f.paneId, f.sessionId, f.accountProfileId, f.state, f.availability, f.reason])
      current.add(key)
      if (!previous.has(key)) log(`[home-card-visibility] ${JSON.stringify(f)}`)
    }
    previous = current
  }
}
