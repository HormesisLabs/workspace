/** Canonical world geometry. Only layout edits, disclosure gestures and membership
 * invalidate this snapshot; camera, activity, selection and polling never do. */
import type { HomeContainer } from '../home-containers'
import { headerLayoutKey, nodeLayoutKey, type HomeLayout } from '../home-layout'
import type { HomeMapModel, HomeMapNode } from '../home-map-model'
import { anchoredCardX, anchorWidth, type Rect } from '../home-traffic'
import { compactProjects, strictProjects } from './group-slots'

type Anchor = { x: number; y: number; width?: number; detailHeight?: number; holdSize?: { width: number; height: number }; heldArrival?: boolean }
export interface GeometryDocument {
  version: 1
  /** 245-r2: after an explicit edit, collisions exclude unpainted card reserve. Kept across membership changes;
   * older documents retain their exact rest positions until edited. This is geometry, never a manual/pushed flag. */
  paintedCollisions?: true
  edits: string
  membership: string
  disclosure: string
  nodes: Record<string, Anchor>
  groups: Record<string, Anchor>
  regions: Record<string, Rect>
  containers: HomeContainer[]
  /** 216c: what DEPARTED since the last explicit write, as it was last drawn (card anchors; group / project boxes). Settle
   *  keeps these extents so a departure never pulls a saved container up. Carried forward from capture to capture; an
   *  explicit write (Arrange, a drag, a resize) drops them, and a key that returns stops being a ghost. Never drawn. */
  ghosts?: { nodes: Record<string, Anchor>; containers: Record<string, Rect & { kind: string; projectKey: string }>; headers: Record<string, Anchor> }
  /** 313 r2 (PM, 3 Oct: a project grows only to fit, and never shrinks unless Arrange is pressed): each project's box as last
   *  drawn, by project header key: its right and bottom edges measured from the header anchor (r3: from the box's own top they fed back — a pushed project's box kept a stale top and its floor grew by every push). Settle draws a project at least this big (`floorSize`); an Arrange of the project drops it. */
  floors?: Record<string, { width: number; height: number; above?: number; before?: number }>
  width: number
  height: number
}
export const sizeSignature = (sizes: HomeLayout['sizes']) => JSON.stringify(Object.entries(sizes ?? {}).map(([k, s]) => [k, s.width, s.height]))
export const editSignature = (layout: HomeLayout) => JSON.stringify([
  Object.entries(layout.positions).sort(([a], [b]) => a.localeCompare(b)).map(([k, p]) => [k, p.x, p.y, p.parents, p.manual, p.detailHeight, p.seq, p.projection && [p.projection.x, p.projection.y, p.projection.scope, p.projection.disclosure, p.projection.source?.x, p.projection.source?.y], ...(p.pushed ? [1] : [])]),
  Object.entries(layout.sizes ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, s]) => [k, s.width, s.height]),
  Object.entries(layout.fit ?? {}).sort(([a], [b]) => a.localeCompare(b)),
  // 331: a slot changes the boxes and which cards are drawn (its cell width too, r2); absent (no slots yet) the signature is
  // the one 330 wrote.
  ...(layout.slots && Object.keys(layout.slots).length ? [Object.entries(layout.slots).sort(([a], [b]) => a.localeCompare(b)).map(([k, s]) => [k, s.cols, s.rows, s.cellW ?? null])] : []),
])
export function membershipSignature(model: HomeMapModel): string {
  const full = model.expandedLayout ?? model
  // Work/role/PTY session ids are deliberately absent. Reconnect is not an arrival.
  return JSON.stringify(full.nodes.filter(n => n.kind !== 'group').map(n => [nodeLayoutKey(n), n.projectKey, n.agent?.group ?? '', n.parentCard ?? '']).sort((a, b) => String(a[0]).localeCompare(String(b[0]))))
}
export function matchesGeometry(model: HomeMapModel, layout: HomeLayout): boolean {
  const g = layout.geometry
  // 368b r5 (the agent REVIEW b4 P1-1): …and the picture has every group the map draws now. The membership signature counts
  // cards; a group that returns with all its members asleep adds none, so the picture of its ABSENCE was restored and its
  // box (slot, ghost and anchor all kept) never came back.
  const drawnGroups = () => model.groups.every(h => h.kind !== 'group' || !!g!.groups[headerLayoutKey('group', h.key)])
  return !!g && !layout.frozen && g.edits === editSignature(layout) && g.membership === membershipSignature(model) && drawnGroups() && !model.groups.some(h => h.kind === 'group' && !h.collapsed && g.containers.find(c => c.key === headerLayoutKey(h.kind, h.key))?.sizeKey.endsWith(':collapsed'))
}
export function captureGeometry(model: HomeMapModel, raw: HomeMapModel, layout: HomeLayout, containers: HomeContainer[]): GeometryDocument {
  // 368: a project arranged under 368 keeps its left edge as well (`before`); any other project's floor is as it was.
  const compact = strictProjects(layout)
  return {
    ...carriedGhosts(layout.geometry, model, containers, layout.positions),
    ...(layout.geometry?.paintedCollisions ? { paintedCollisions: true as const } : {}),
    version: 1, edits: editSignature(layout), membership: membershipSignature(raw), disclosure: raw.layoutDisclosure ?? '',
    // 209 r3 (anchor contract, `anchoredCardX`): a card's drawn centre is stored with the width it was drawn at.
    nodes: Object.fromEntries(model.nodes.map(n => { const w = anchorWidth(n); return [nodeLayoutKey(n), { x: n.x, y: n.y, ...(w === undefined ? {} : { width: w }), ...(n.detailHeight == null ? {} : { detailHeight: n.detailHeight }), ...(n.heldArrival ? { heldArrival: true } : {}) }] })),
    groups: Object.fromEntries(model.groups.map(g => [headerLayoutKey(g.kind, g.key), { x: g.x ?? 0, y: g.y, ...(g.width == null ? {} : { width: g.width }), ...(g.holdSize ? { holdSize: g.holdSize } : {}) }])),
    regions: Object.fromEntries(model.regions.map(r => [r.key, { left: r.left, top: r.top, right: r.right, bottom: r.bottom }])),
    containers, width: model.width, height: model.height,
    // 368b r2 (the agent, REVIEW b1 P1-2): a HELD project that is not on the map now keeps its floor (it was rebuilt from the
    // drawn projects only, so one that left and came back was drawn at its content: 22 px narrower, 692 px shorter). Kept
    // while the layout still knows the project; an Arrange of it drops it, as for any floor.
    floors: Object.fromEntries([...Object.entries(layout.geometry?.floors ?? {}).filter(([key]) => layout.positions[key] && !containers.some(c => c.key === key) && compact(projectIdOf(key))), ...containers.filter(c => c.kind === 'project').flatMap(c => { const h = model.groups.find(g => g.kind === 'project' && headerLayoutKey('project', g.key) === c.key); return h ? [[c.key, { width: c.right - (h.x ?? 0), height: c.bottom - h.y, above: h.y - c.top, ...(compact(h.key) ? { before: (h.x ?? 0) - c.left } : {}) }] as const] : [] })]),
  }
}
const projectIdOf = (key: string): string => { try { return String(JSON.parse(key.slice('header:'.length))[1]) } catch { return '' } }
/** 329 (audit 325-layout 2): at most this many DEPARTED ghosts of each kind are carried, the most recent departures (folded
 *  ones are held room, 319, and are never dropped by the limit). Unbounded, lane churn grew the document ~290 B per
 *  departure until `readGeometry` (2 000 entries) or the save budget dropped it. */
export const GHOST_LIMIT = 200
/** 216c: the previous document's drawn cards and containers that are no longer on the map, plus its own ghosts. */
function carriedGhosts(prev: GeometryDocument | undefined, model: HomeMapModel, containers: HomeContainer[], positions: HomeLayout['positions'] = {}): Pick<GeometryDocument, 'ghosts'> {
  if (!prev) return {}
  // 319 (replaces 266 A3): a folded card or group is carried like a departure, so the room it left is held until an explicit
  // write (Arrange, a drag, a resize) drops the ghosts: nothing is pulled into it at the next capture. Settle reads a folded
  // card's ghost as its group's held room (`foldedRoom`), not as a hole inside the group.
  const nodesHere = new Set(model.nodes.map(nodeLayoutKey)), boxesHere = new Set(containers.map(c => c.key)), headersHere = new Set(model.groups.map(g => headerLayoutKey(g.kind, g.key)))
  // Oldest first: the carried ghosts in their order, then what left since the last capture (a key that left again moves to
  // the end). Folded keys are all kept; of the departed, only the newest GHOST_LIMIT.
  const folded = model.folded ?? new Set<string>()
  const keep = <T,>(carried: Record<string, T> | undefined, drawn: Record<string, T>, here: Set<string>) => {
    const gone = [...Object.entries(carried ?? {}).filter(([k]) => !(k in drawn)), ...Object.entries(drawn)].filter(([k]) => !here.has(k))
    const departed = gone.filter(([k]) => !folded.has(k)), cut = new Set(departed.slice(0, Math.max(0, departed.length - GHOST_LIMIT)).map(([k]) => k))
    return Object.fromEntries(gone.filter(([k]) => !cut.has(k)))
  }
  // 368 (r4, verified by the agent; shipped with 368b): a ghost RIDES with what holds it. Ghosts are drawn coordinates; when their
  // project (a departed group, its header) or their group (a departed card) is drawn somewhere else in this capture than in the
  // previous one, they move by the same amount. They stayed where they were captured: a hand-placed project pushed 4,400 px
  // down (a neighbour above grew for a moment) kept its departed groups' room where it had stood, its box reached back up to
  // it, and every later settle pushed the project down again (project-position.313 seed 10: 2,340 px a render; the founder's
  // AudioPolis at y 4.4 M).
  const nowAt = new Map(model.groups.map(g => [headerLayoutKey(g.kind, g.key), { x: g.x ?? 0, y: g.y }]))
  const rode = (holder: string | undefined) => { const now = holder ? nowAt.get(holder) : undefined, was = holder ? prev.groups[holder] : undefined; return now && was && (Math.abs(now.x - was.x) > .01 || Math.abs(now.y - was.y) > .01) ? { x: now.x - was.x, y: now.y - was.y } : undefined }
  const projectOfHeader = (key: string) => { try { const [kind, id] = JSON.parse(key.slice('header:'.length)) as [string, string]; return kind === 'group' ? headerLayoutKey('project', id.split('::')[0]) : undefined } catch { return undefined } }
  const ride = <T,>(all: Record<string, T>, holderOf: (key: string, value: T) => string | undefined, move: (value: T, d: { x: number; y: number }) => T) => Object.fromEntries(Object.entries(all).map(([k, v]) => { const d = rode(holderOf(k, v)); return [k, d ? move(v, d) : v] }))
  const nodes = ride(keep(prev.ghosts?.nodes, prev.nodes, nodesHere), k => { const e = positions[k], group = e?.parents[1]; return group && nowAt.has(group) && prev.groups[group] ? group : e?.parents[0] ?? (group ? projectOfHeader(group) : undefined) }, (a, d) => ({ ...a, x: a.x + d.x, y: a.y + d.y }))
  const boxes = ride(keep(prev.ghosts?.containers, Object.fromEntries(prev.containers.filter(c => c.kind !== 'run').map(c => [c.key, { left: c.left, top: c.top, right: c.right, bottom: c.bottom, kind: c.kind, projectKey: c.projectKey }])), boxesHere), (_k, c) => c.kind === 'group' ? headerLayoutKey('project', c.projectKey) : undefined, (c, d) => ({ ...c, left: c.left + d.x, right: c.right + d.x, top: c.top + d.y, bottom: c.bottom + d.y }))
  const headers = ride(keep(prev.ghosts?.headers, prev.groups, headersHere), k => projectOfHeader(k), (a, d) => ({ ...a, x: a.x + d.x, y: a.y + d.y }))
  return Object.keys(nodes).length || Object.keys(boxes).length ? { ghosts: { nodes, containers: boxes, headers } } : {}
}
export function restoreGeometry(model: HomeMapModel, geometry: GeometryDocument, sizes: HomeLayout['sizes']): HomeMapModel {
  const groups = model.groups.map(g => ({ ...g, ...geometry.groups[headerLayoutKey(g.kind, g.key)] }))
  const node = (n: HomeMapNode) => { const { width, ...a } = geometry.nodes[nodeLayoutKey(n)] ?? {}; return a.x === undefined ? undefined : { ...a, x: anchoredCardX(n, a.x, width) } }
  return { ...model, nodes: model.nodes.map(n => ({ ...n, ...(n.kind === 'group' && n.group ? geometry.groups[headerLayoutKey('group', n.group.key)] : node(n)), ...(n.group ? { group: groups.find(g => g.key === n.group!.key) ?? n.group } : {}) })), groups,
    regions: model.regions.map(r => ({ ...r, ...geometry.regions[r.key] })), width: geometry.width, height: geometry.height,
    containerGeometry: { sizes: sizeSignature(sizes), containers: geometry.containers },
  }
}

/** Validate persisted geometry as strictly as saved anchors; malformed/future data
 * falls back to a one-time migration from the legacy saved arrangement. */
export function readGeometry(value: unknown): GeometryDocument | undefined {
  const g = value as GeometryDocument | undefined
  const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1_000_000
  const text = (s: unknown): s is string => typeof s === 'string' && s.length <= 1_900_000
  const rect = (r: Rect) => r && [r.left, r.top, r.right, r.bottom].every(finite) && r.right >= r.left && r.bottom >= r.top
  const record = (v: unknown, valid: (x: any) => boolean) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length <= 2000 && Object.entries(v).every(([k, x]) => k !== '__proto__' && k !== 'constructor' && valid(x))
  const anchor = (a: Anchor) => a && finite(a.x) && finite(a.y) && (a.width == null || finite(a.width)) && (a.detailHeight == null || finite(a.detailHeight)) && (a.holdSize == null || (finite(a.holdSize.width) && finite(a.holdSize.height))) && (a.heldArrival == null || a.heldArrival === true)
  if (g && g.ghosts != null && (!record(g.ghosts.nodes, anchor) || !record(g.ghosts.headers, anchor) || !record(g.ghosts.containers, rect))) return undefined
  if (g && g.floors != null && !record(g.floors, (s: { width: number; height: number; above?: number; before?: number }) => s && finite(s.width) && finite(s.height) && (s.above === undefined || finite(s.above)) && (s.before === undefined || finite(s.before)))) return undefined
  if (!g || g.version !== 1 || !text(g.edits) || !text(g.membership) || !text(g.disclosure) || !finite(g.width) || !finite(g.height)
    || (g.paintedCollisions !== undefined && g.paintedCollisions !== true)
    || !record(g.nodes, anchor) || !record(g.groups, anchor) || !record(g.regions, rect) || !Array.isArray(g.containers) || g.containers.length > 2000
    || !g.containers.every(c => rect(c) && ['project', 'group', 'run'].includes(c.kind) && [c.key, c.sizeKey, c.title, c.projectKey].every(s => typeof s === 'string' && s.length <= 4096) && finite(c.minWidth) && finite(c.minHeight))) return undefined
  try {
    const members: unknown = JSON.parse(g.membership)
    if (!Array.isArray(members) || members.length > 2000 || !members.every(m => Array.isArray(m) && m.length === 4 && text(m[0]) && (m[1] === null || text(m[1])) && text(m[2]) && text(m[3]))) return undefined
  } catch { return undefined }
  return g
}
/** 368b (item 6 on a map arranged before 368). The app before 368b drew such a project where its settle left it: pushed
 *  down by a neighbour above, its first group 4 px under its anchor, a group pulled into the project from a stale anchor.
 *  None of that was written to the anchors; a HELD project is no longer pushed or pulled, so it was drawn at its raw anchors:
 *  on the founder's 9 Oct map HormesisWorkspace went from y 3004 to y 306, over three other projects, on the first frame.
 *  While the stored picture is current, the anchors of a held pre-368 project (its header, its groups, their cards) are set
 *  to where the picture has them, once; from then on anchors and picture agree and the project is drawn as it was saved.
 *  r3 (the agent, REVIEW b2 P1-1): done by the store when it LOADS the document (`layout-store` load), so every frame is drawn
 *  from it, the first one of a cold start included (before the map is measured or holds the writer lease). In r2 it ran in
 *  the writer's membership pass: frame 0 in Chromium still had 27 boxes away from the saved picture. */
export function withAnchorsAsPictured(layout: HomeLayout): HomeLayout {
  const g = layout.geometry
  if (!layout.slots || !g || g.edits !== editSignature(layout)) return layout
  const strict = strictProjects(layout), marked = compactProjects(layout)
  const idOf = (key: string) => { try { return String(JSON.parse(key.slice('header:'.length))[1]) } catch { return '' } }
  let positions: HomeLayout['positions'] | undefined
  const off = (a: { x: number; y: number }, e: { x: number; y: number }) => ({ x: a.x - e.x, y: a.y - e.y }), far = (d: { x: number; y: number }) => Math.abs(d.x) > .01 || Math.abs(d.y) > .01
  for (const [key, drawn] of Object.entries(g.groups)) {
    if (!key.startsWith('header:["project"')) continue
    const id = idOf(key), e = (positions ?? layout.positions)[key]
    if (!e || !strict(id) || marked(id)) continue
    const d = off(drawn, e)
    if (far(d)) { positions ??= { ...layout.positions }; for (const [k, p] of Object.entries(positions)) if (k === key || p.parents[0] === key) positions[k] = { ...p, x: p.x + d.x, y: p.y + d.y } }
    for (const [gk, at] of Object.entries(g.groups)) {
      if (!gk.startsWith('header:["group"') || idOf(gk).split('::')[0] !== id) continue
      const ge = (positions ?? layout.positions)[gk]
      if (!ge) continue
      const gd = off(at, ge)
      if (far(gd)) { positions ??= { ...layout.positions }; for (const [k, p] of Object.entries(positions)) if (k === gk || p.parents[1] === gk) positions[k] = { ...p, x: p.x + gd.x, y: p.y + gd.y } }
    }
  }
  if (!positions) return layout
  const next = { ...layout, positions }
  return { ...next, geometry: { ...g, edits: editSignature(next) } }
}
