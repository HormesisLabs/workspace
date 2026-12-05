import { headerLayoutKey, nodeLayoutKey } from './home-layout'
import { contentBox } from './home-traffic'
import type { HomeMapModel, HomeMapNode } from './home-map-model'
import type { HomeContainer } from './home-containers'
import { polygonRegion, rectRegion, type Point, type Region } from './home/hit-model'

/** Visual selection only: never changes inspection, layout, camera or graph membership. The rings are exactly the
 *  map selection (`keys`, visible ones): there is no fallback ring on the inspected card — the map keeps the inspected
 *  card inside the map selection instead (§11c: a fallback ring survived Escape on a folded member's group). */
export function homeSelection(model: HomeMapModel, containers: HomeContainer[], keys: Set<string>, _primary?: string) {
 const visible = new Set([...model.nodes.map(nodeLayoutKey), ...containers.map(c=>c.key)])
 const selected = new Set([...keys].filter(k=>visible.has(k)))
 const frames = [...selected].flatMap(key=>{
  const node=model.nodes.find(n=>nodeLayoutKey(n)===key), container=containers.find(c=>c.key===key)
  return [...(container?[{key:`container:${key}`,itemKey:key,kind:container.kind,box:container}]:[]),...(node&&node.kind!=='group'?[{key:`card:${key}`,itemKey:key,kind:node.kind,box:contentBox(node)}]:[])]
 })
 return {keys:selected,frames}
}

// ── Selection by top-level object (GAPS item 4 / §30.4, Figma rule) ─────────────────────────────────────────────
type Box = { left: number; top: number; right: number; bottom: number }

/** The group container a member card belongs to (its own group header key), if it has one on the map. */
export function groupOf(n: HomeMapNode): string | undefined {
 if (n.kind !== 'agent' || !n.projectKey) return undefined
 return headerLayoutKey('group', `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`)
}
const projectOf = (key: string, containers: HomeContainer[]) => { const c = containers.find(c => c.key === key); return c && c.kind !== 'project' ? headerLayoutKey('project', c.projectKey) : undefined }

export interface RegionSelectOptions {
 /** ⌥: a group only partly covered gives up the member cards the region reaches (Figma's "select inside"). */
 members?: boolean
 /** ⌘: cards count only when the region holds them whole (Figma's ⌘-marquee), not when it merely touches them. */
 contain?: boolean
 /** The rect a card is PAINTED at (audit item 1: hit = paint); `undefined` = draws nothing at this stop, never selected.
  *  Defaults to the layout box. Containers are always their drawn box. */
 boxOf?: (n: HomeMapNode) => Box | undefined
}

/**
 * Region selection (marquee rectangle, lasso polygon, the viewport for ⌘A): selection is by the top-level object under
 * the region unless you go deeper. A project box fully inside selects the project (one object); partly covered, the
 * region descends to its groups: a group fully inside selects the group, not its members; a group only partly covered
 * selects nothing inside it — with ⌥ (`members`) the member cards it reaches. Cards outside any group container (loose
 * run cards) select when reached. "Reached" is touch, or with ⌘ (`contain`) whole containment.
 */
export function regionSelect(model: HomeMapModel, containers: HomeContainer[], region: Region, opts: RegionSelectOptions = {}): Set<string> {
 const out = new Set<string>()
 const reached = (b: Box) => opts.contain ? region.contains(b) : region.touches(b)
 const boxOf = opts.boxOf ?? contentBox
 const projects = containers.filter(c => c.kind === 'project'), groups = containers.filter(c => c.kind === 'group')
 const coveredProjects = new Set(projects.filter(p => region.contains(p)).map(p => { out.add(p.key); return p.key }))
 const groupsIn = new Map(groups.map(g => [g.key, g]))
 const coveredGroups = new Set<string>()
 for (const g of groups) {
  if (coveredProjects.has(headerLayoutKey('project', g.projectKey))) continue
  if (region.contains(g)) { out.add(g.key); coveredGroups.add(g.key) }
 }
 for (const n of model.nodes) {
  if (n.kind === 'group') continue
  const key = nodeLayoutKey(n), group = groupOf(n)
  if (group && groupsIn.has(group)) {
   if (coveredGroups.has(group) || coveredProjects.has(headerLayoutKey('project', groupsIn.get(group)!.projectKey))) continue
   if (!opts.members || !region.touches(groupsIn.get(group)!)) continue
   const box = boxOf(n); if (box && reached(box)) out.add(key)
   continue
  }
  if (n.projectKey && coveredProjects.has(headerLayoutKey('project', n.projectKey))) continue
  const box = boxOf(n); if (box && reached(box)) out.add(key)
 }
 return out
}

/** Marquee: the rectangle between two world points. */
export function marqueeSelect(model: HomeMapModel, containers: HomeContainer[], from: Point, to: Point, opts: RegionSelectOptions = {}): Set<string> {
 return regionSelect(model, containers, rectRegion(from, to), opts)
}

/** Lasso (the agent's tool, GAPS 11): a closed polygon of world points; the same top-level rule, containment by polygon. */
export function lassoSelect(model: HomeMapModel, containers: HomeContainer[], polygon: Point[], opts: RegionSelectOptions = {}): Set<string> {
 if (polygon.length < 3) return new Set()
 return regionSelect(model, containers, polygonRegion(polygon), opts)
}

/** A member and its own container never both: the container wins and the member is dropped (also a group inside a selected project). */
export function normalizeSelection(keys: Set<string>, model: HomeMapModel, containers: HomeContainer[]): Set<string> {
 const out = new Set(keys)
 for (const n of model.nodes) { const g = groupOf(n); const key = nodeLayoutKey(n); if (!out.has(key)) continue; if (g && out.has(g)) out.delete(key); else if (n.projectKey && out.has(headerLayoutKey('project', n.projectKey)) && n.kind !== 'group') out.delete(key) }
 for (const c of containers) { if (!out.has(c.key)) continue; const p = projectOf(c.key, containers); if (p && out.has(p)) out.delete(c.key) }
 return out
}

/** ⇧/⌘-click toggles; ⌘ on a member of a selected container drills in: the container leaves, the member enters. */
export function toggleSelection(keys: Set<string>, key: string, model: HomeMapModel, containers: HomeContainer[], drill = false): Set<string> {
 const out = new Set(keys)
 if (out.has(key)) { out.delete(key); return out }
 const node = model.nodes.find(n => nodeLayoutKey(n) === key)
 const owner = node ? groupOf(node) ?? (node.projectKey ? headerLayoutKey('project', node.projectKey) : undefined) : projectOf(key, containers)
 if (owner && out.has(owner)) { if (!drill) return out; out.delete(owner) }
 out.add(key)
 return normalizeSelection(out, model, containers)
}
