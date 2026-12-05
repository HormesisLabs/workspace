/**
 * Bridges the Home map model to the pure LOD model (lib/home-lod): one LodGroup per
 * expanded group container, members in saved reading order and stable sizing.
 * Activity remains in the rendered content, never the packing priority. Read-only: nothing here writes the layout.
 */
import { winners, type LodAgentSignals, type LodGroup, type LodMember } from '../../lib/home-lod'
import type { HomeContainer } from '../home-containers'
import { headerLayoutKey } from '../home-layout'
import { contentBox } from '../home-traffic'
import type { HomeMapModel, HomeMapNode } from '../home-map-model'

export interface LodScene {
  groups: LodGroup[]
  /** Project key → free world space above its region (to the nearest container above), Infinity when clear. */
  gapAbove: Map<string, number>
  /** Project key → its Far/Overview label winners. */
  winners: Map<string, Set<string>>
  /** Node id → relevance, for stagger order and representation. */
  relevance: Map<string, number>
  /** Lead node ids (leadership row or a lead/coordinator role). */
  leads: Set<string>
}

const isLead = (n: HomeMapNode) => (!!n.leadership && !n.pairedWith) || !!n.lead?.roles.some((r) => r.kind === 'lead-group' || r.kind === 'coordinator')

export function lodScene(
  model: HomeMapModel,
  containers: HomeContainer[],
  _now: number,
  _signals: (n: HomeMapNode) => Partial<LodAgentSignals> = () => ({}),
  /** The 141 resize squeeze per member (layout key → scale). A squeezed card is drawn scaled about its slot's top-left,
   *  so its anchor and box for LOD are the squeezed ones (L2: members paint where the group draws them). */
  squeezeOf: (n: HomeMapNode) => number | undefined = () => undefined,
  /** Explicit sizing priority; default reserves the fresh-active envelope for every agent. */
  relevanceOf: (n: HomeMapNode) => number | undefined = () => undefined,
): LodScene {
  const scores = new Map<string, number>()
  const byGroup = new Map<string, HomeMapNode[]>()
  for (const n of model.nodes) {
    if (n.kind !== 'agent') continue
    scores.set(n.id, relevanceOf(n) ?? 1)
    const key = headerLayoutKey('group', `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`)
    const list = byGroup.get(key)
    if (list) list.push(n)
    else byGroup.set(key, [n])
  }
  const groups: LodGroup[] = []
  const byProject = new Map<string, LodMember[]>()
  for (const c of containers) {
    if (c.kind !== 'group' || c.sizeKey.endsWith(':collapsed')) continue
    const nodes = (byGroup.get(c.key) ?? []).slice().sort((a, b) => a.y - b.y || a.x - b.x)
    if (!nodes.length) continue
    // The saved card box (without an open detail panel) bounds what a member may paint at Mid (L2 cad-lod-anchor).
    // `working` selects the full-content ladder, not the live status glyph. Keep it
    // constant even for explicitly sized agents whose priority falls below 1.
    const members = nodes.map((n): LodMember => {
      const box = contentBox(n), w = box.right - box.left, h = 2 * (n.y - box.top), k = squeezeOf(n) ?? 1
      return { id: n.id, x: box.left + (w / 2) * k, y: box.top + (h / 2) * k, r: scores.get(n.id) ?? 0, lead: isLead(n), working: true, w: w * k, h: h * k }
    })
    groups.push({ key: c.key, projectKey: c.projectKey, x: c.left, y: c.top, w: c.right - c.left, h: c.bottom - c.top, members })
    const all = byProject.get(c.projectKey)
    if (all) all.push(...members)
    else byProject.set(c.projectKey, [...members])
  }
  // Free space above a project's region for its title to grow into: down to the nearest DRAWN thing of
  // another project above it (its groups, or its own header strip), not that project's empty margin.
  const projects = containers.filter((c) => c.kind === 'project')
  const gapAbove = new Map<string, number>()
  for (const p of projects) {
    let gap = Infinity
    for (const o of containers) {
      if (o.projectKey === p.projectKey) continue
      const bottom = o.kind === 'project' ? o.top + 10 : o.bottom // a project's own header strip ends 10 world below its top
      if (bottom <= p.top + 0.5 && o.right > p.left && o.left < p.right + 180) gap = Math.min(gap, p.top - bottom)
    }
    gapAbove.set(p.projectKey, gap)
  }
  return { groups, gapAbove, winners: new Map([...byProject].map(([k, members]) => [k, winners(members)])), relevance: scores, leads: new Set(model.nodes.filter((n) => n.kind === 'agent' && isLead(n)).map((n) => n.id)) }
}
