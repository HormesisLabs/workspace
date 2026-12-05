/** 313 (founder 3 Oct, again on release265: "a project moves on the map by itself"). The ONE write point for project positions.
 *
 *  Every replacement of the map's layout document goes through `guardProjectWrite` (useHomeLayout's `writeLayout`; the guard
 *  test `project-position.guard.test.ts` fails on any other assignment). It compares each project header anchor before and
 *  after the write and applies the founder's map rules (FOUNDER-BACKLOG; 266c rulings):
 *  - a project the human acted on (`subjects` of a user-drag / user-arrange / user-resize / user-undo / user-cancel) may go
 *    anywhere;
 *  - any other HAND-PLACED project keeps its x; its y may only grow (`grow-push`: something above grew into it); anything
 *    else is refused — the project and its whole subtree are put back by the refused amount — and logged as
 *    `[layout] blocked auto-move`;
 *  - an automatic project may move; every such move is logged as `[layout] auto-move`.
 *  Why a write point and not only the engine: any write materialises where the render DRAWS everything (`applyToHomeLayout`
 *  stores saved + drift for every item), so a render-time push or slide of an unrelated project became its saved anchor at
 *  the next write of anything (caught in the founder's storage, 3 Oct 19:40: HormesisWorkspace's anchor +69 px sideways,
 *  flush against BirdBite, with no gesture on it). The guard is what makes "never sideways" hold whatever a future path does.
 *  `observeDrawnMoves` journals what the map DRAWS between two renders (render-time moves are not writes). */
import { HOME_LAYOUT_LIMIT, type HomeLayout, type Point } from '../home-layout'
import type { GeometryDocument } from './geometry-document'
import type { HomeMapModel } from '../home-map-model'
import { strictProjects } from './group-slots'

export type LayoutWriteCause =
  | 'user-drag' | 'user-arrange' | 'user-resize' | 'user-undo' | 'user-cancel' | 'user-add-agent'
  | 'membership' | 'fresh-layout' | 'render'
/** Why one project moved, in the journal: a human cause, a push from a neighbour that grew, a newcomer's placement, or an
 *  automatic cause (the write's own cause). */
export type ProjectMoveCause = LayoutWriteCause | 'grow-push' | 'new-project-placement' | 'materialize'
export interface LayoutWrite {
  cause: LayoutWriteCause
  /** What triggered the write, in words (the undo message, "membership: 3 regrouped", "boot"…). */
  event: string
  /** Project header keys the human acted on (the dragged / arranged / resized ones and what holds them), or every project. */
  subjects?: ReadonlySet<string> | 'all'
  /** 368 (founder, 8 Oct: "I moved one project and another moved on its own"): a project drag. No project outside `subjects`
   *  moves in this write — hand-placed or automatic, sideways or down: the whole move is refused (subtree included) and
   *  journaled as a `ruleBreak`. Saving a project where it is already DRAWN (`drawn`, the writer's last render: a drop
   *  materialises settled drift) is not a move. The drop no longer pushes (the dragged project lands clear); this keeps any
   *  path from bringing the push back. */
  only?: true
}
/** `blocked`: the refused part of a write (put back). `ruleBreak`: a DRAWN move of a hand-placed project sideways or up (a
 *  render path the guard cannot reach; it should never happen, and the journal says so). */
/** `kind` (313 r2): what moved — the project header (default), one of its groups (`group` names it), or a saved size
 *  (`from`/`to`/`blocked` are width × height then). */
/** `runaway` (355): drawn beyond the world bound every saved coordinate is clamped to (`HOME_LAYOUT_LIMIT`). release268
 *  drew projects ratcheting ×1.6 per agent arrival/departure up to y ≈ 1e9 with nothing saying so until Home crashed. */
export interface ProjectMove { project: string; from: Point; to: Point; cause: ProjectMoveCause; event: string; blocked?: { x: number; y: number }; ruleBreak?: true; runaway?: true; kind?: 'group' | 'size'; group?: string }

const PROJECT = 'header:["project",'
/** Below this a coordinate did not move (float noise of a re-settle). */
const STILL = 0.01
export const isProjectKey = (key: string) => key.startsWith(PROJECT)
const projectId = (key: string) => { try { return String(JSON.parse(key.slice('header:'.length))[1]) } catch { return key } }
/** Hand-placed: the human placed it (`manual: true`, as 266c's separateContainers reads it). Not a Reset's `pushed` neighbour
 *  (`manual: false`: an Arrange may re-pack it), and not one Re-arrange all released (its flag is dropped). */
export const handPlacedProject = (layout: Pick<HomeLayout, 'positions'>, key: string) => layout.positions[key]?.manual === true
/** 458 (PM ruling, founder 22 Oct: "Arranging still sucks"): what an Arrange keeps where it stands. A project the human dragged
 *  or nudged in THIS session of the app, or one pinned (the Inspector pin, shown on its frame). `manual` alone is history: it
 *  persists with every saved layout, so a drag from weeks ago held its project for every Arrange since (the 800 px band). The
 *  set lives as long as the renderer (an app restart clears it), shared by every Home view; Undo does not take a drag out. */
const sessionPlaced = new Set<string>()
export function placedThisSession(keys: Iterable<string>): void { for (const key of keys) sessionPlaced.add(key) }
export const placedInSession = (key: string) => sessionPlaced.has(key)
/** 458: `layout` with the `manual` flag dropped from every project an Arrange does not keep (`keeps`): it is re-packed like
 *  any automatic project and drawn as one from then on (as Re-arrange all releases what it re-flows). Same layout when none. */
export function releasedPlacements(layout: HomeLayout, keeps: (key: string) => boolean): HomeLayout {
  // r3 (founder on card v2: "even projects should be more properly packed"): groups and cards too, not only projects.
  const stale = Object.keys(layout.positions).filter(key => layout.positions[key]?.manual === true && !keeps(key))
  if (!stale.length) return layout
  const positions = { ...layout.positions }
  for (const key of stale) { const { manual: _manual, ...rest } = positions[key]; positions[key] = { ...rest, manual: false } }
  return { ...layout, positions }
}
/** Test hook: a new app session. */
export const __resetSessionPlacements = () => sessionPlaced.clear()
const human = (cause: LayoutWriteCause) => cause.startsWith('user-')
const round = (p: Point): Point => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 })

/** The journal sink: the renderer console, which main pipes into main.log (`(renderer) [layout] …`). Tests swap it. */
let sink: (line: string) => void = line => console.info(line)
export const setLayoutJournalSink = (next: (line: string) => void) => { const prev = sink; sink = next; return prev }
/** 335 r5: a journal line that is not a project move (a card anchor's one-time pair-up), to the same sink. */
export const journalLine = (line: string) => sink(line)
/** `layer`: `saved` — the anchor a write stores; `drawn` — where the render draws it (a render-time move, nothing written). */
export function journal(moves: readonly ProjectMove[], titleOf?: (projectId: string) => string | undefined, layer: 'saved' | 'drawn' = 'saved') {
  for (const m of moves) {
    const title = titleOf?.(m.project)
    sink(`[layout] ${m.blocked ? 'blocked auto-move' : 'auto-move'} ${JSON.stringify({ project: m.project, ...(title ? { title } : {}), ...(m.kind ? { kind: m.kind, key: m.group } : {}), layer, from: round(m.from), to: round(m.to), cause: m.cause, event: m.event, ...(m.blocked ? { refused: round(m.blocked) } : {}), ...(m.ruleBreak ? { ruleBreak: true } : {}), ...(m.runaway ? { runaway: true } : {}) })}`)
  }
}

/** The guarded write: `next` as it may be written, and every automatic project move it makes (allowed or blocked).
 *  313 r2 (PM, 3 Oct 20:00): group anchors and container sizes pass the same point (`guardContainers`, below). */
/** `drawn` (368): where the writer last drew each project header, for an `only` write. */
export function guardProjectWrite(before: HomeLayout, next: HomeLayout, write: LayoutWrite, drawn?: DrawnProjects): { layout: HomeLayout; moves: ProjectMove[] } {
  const projects = guardProjects(before, next, write, drawn)
  const containers = guardContainers(before, projects.layout, write)
  return { layout: containers.layout, moves: [...projects.moves, ...containers.moves] }
}
const GROUP = 'header:["group",'
export const isGroupKey = (key: string) => key.startsWith(GROUP)
/** The project header key a group header key belongs to. */
const projectOfGroup = (key: string) => { try { return `header:${JSON.stringify(['project', String(JSON.parse(key.slice('header:'.length))[1]).split('::')[0]])}` } catch { return '' } }
/** 313 r2 · groups and sizes. A container the write did not act on (its project is not a subject of a human write):
 *  - a hand-placed GROUP keeps its x and never goes up (its cards follow it back), as a hand-placed project;
 *  - a saved SIZE (a project's or a group's box) never changes: only the human sizes a box (a resize, Fit, Arrange).
 *  The refused part is put back and journaled as `[layout] blocked auto-move` with `kind: group | size`. A project's DRAWN
 *  box never shrinks without Arrange either: that is its size floor (settle, `geometry.floors`), not a saved size. */
function guardContainers(before: HomeLayout, next: HomeLayout, write: LayoutWrite): { layout: HomeLayout; moves: ProjectMove[] } {
  const moves: ProjectMove[] = []
  // The first arrangement of an empty map sizes everything (nothing was there to keep).
  const acted = (projectKey: string) => write.cause === 'fresh-layout' || human(write.cause) && (write.subjects === 'all' || !!write.subjects?.has(projectKey))
  let positions: HomeLayout['positions'] | undefined
  for (const [key, b] of Object.entries(next.positions)) {
    if (!isGroupKey(key)) continue
    const a = before.positions[key], project = projectOfGroup(key)
    if (!a || a.manual !== true || acted(project)) continue
    const dx = b.x - a.x, dy = b.y - a.y
    // Its project moved by the same amount (an allowed grow-push, or a refused move already put back): it is carried, not moved.
    const pa = before.positions[project], pb = (positions ?? next.positions)[project]
    const carried = pa && pb ? { x: pb.x - pa.x, y: pb.y - pa.y } : { x: 0, y: 0 }
    const refused = { x: Math.abs(dx - carried.x) < STILL ? 0 : dx - carried.x, y: dy - carried.y > -STILL ? 0 : dy - carried.y }
    if (!refused.x && !refused.y) continue
    moves.push({ project: projectId(project), group: key, from: a, to: { x: b.x - refused.x, y: b.y - refused.y }, cause: human(write.cause) ? 'materialize' : write.cause, event: write.event, blocked: refused, kind: 'group' })
    positions ??= { ...next.positions }
    for (const [k, e] of Object.entries(next.positions)) if (k === key || e.parents[1] === key) positions[k] = { ...e, x: e.x - refused.x, y: e.y - refused.y }
  }
  let sizes: HomeLayout['sizes'] | undefined
  const keys = new Set([...Object.keys(before.sizes ?? {}), ...Object.keys(next.sizes ?? {})])
  for (const sizeKey of keys) {
    const a = before.sizes?.[sizeKey], b = next.sizes?.[sizeKey]
    if (a && b && Math.abs(a.width - b.width) < STILL && Math.abs(a.height - b.height) < STILL) continue
    if (!a && !b) continue
    const key = sizeKey.replace(/:(expanded|collapsed)$/, ''), project = isProjectKey(key) ? key : projectOfGroup(key)
    if (acted(project)) continue
    moves.push({ project: projectId(project), group: key, from: { x: a?.width ?? 0, y: a?.height ?? 0 }, to: { x: a?.width ?? 0, y: a?.height ?? 0 }, cause: write.cause, event: write.event, blocked: { x: (b?.width ?? 0) - (a?.width ?? 0), y: (b?.height ?? 0) - (a?.height ?? 0) }, kind: 'size' })
    sizes ??= { ...next.sizes }
    if (a) sizes[sizeKey] = a; else delete sizes[sizeKey]
  }
  return { layout: positions || sizes ? { ...next, ...(positions ? { positions } : {}), ...(sizes ? { sizes } : {}) } : next, moves }
}
/** 368: below this a saved anchor is where the project is drawn (float noise between the tree and the drawn model). */
const AT_DRAWN = .5
function guardProjects(before: HomeLayout, next: HomeLayout, write: LayoutWrite, drawn?: DrawnProjects): { layout: HomeLayout; moves: ProjectMove[] } {
  const moves: ProjectMove[] = []
  let positions: HomeLayout['positions'] | undefined
  const subject = (key: string) => human(write.cause) && (write.subjects === 'all' || !!write.subjects?.has(key))
  for (const [key, b] of Object.entries(next.positions)) {
    if (!isProjectKey(key)) continue
    const a = before.positions[key]
    if (!a) { if (!subject(key)) moves.push({ project: projectId(key), from: { x: b.x, y: b.y }, to: { x: b.x, y: b.y }, cause: 'new-project-placement', event: write.event }); continue }
    const dx = b.x - a.x, dy = b.y - a.y
    if (Math.abs(dx) < STILL && Math.abs(dy) < STILL) continue
    if (subject(key)) continue
    const cause: ProjectMoveCause = human(write.cause) ? 'materialize' : write.cause
    const at = drawn?.get(key)
    if (write.only && !(at && Math.abs(b.x - at.x) < AT_DRAWN && Math.abs(b.y - at.y) < AT_DRAWN)) {
      moves.push({ project: projectId(key), from: a, to: a, cause, event: write.event, blocked: { x: dx, y: dy }, ruleBreak: true })
      positions ??= { ...next.positions }
      for (const [k, e] of Object.entries(next.positions)) if (k === key || e.parents[0] === key) positions[k] = { ...e, x: e.x - dx, y: e.y - dy }
      continue
    }
    if (!handPlacedProject(before, key)) { moves.push({ project: projectId(key), from: a, to: b, cause, event: write.event }); continue }
    // Hand-placed: x never changes; y only grows (a neighbour above grew into it). The rest is refused, subtree included.
    const refused = { x: Math.abs(dx) < STILL ? 0 : dx, y: dy > -STILL ? 0 : dy }
    if (dy >= STILL) moves.push({ project: projectId(key), from: a, to: { x: a.x, y: b.y }, cause: 'grow-push', event: write.event })
    if (!refused.x && !refused.y) continue
    moves.push({ project: projectId(key), from: a, to: { x: b.x - refused.x, y: b.y - refused.y }, cause, event: write.event, blocked: refused })
    positions ??= { ...next.positions }
    for (const [k, e] of Object.entries(next.positions)) if (k === key || e.parents[0] === key) positions[k] = { ...e, x: e.x - refused.x, y: e.y - refused.y }
  }
  return { layout: positions ? { ...next, positions } : next, moves }
}

/** Where each project header is DRAWN (its header anchor in the rendered model), by header key. 313 r4: group headers too. */
export type DrawnProjects = Map<string, Point>
export function drawnProjects(groups: ReadonlyArray<{ kind: string; key: string; x?: number; y: number }>): DrawnProjects {
  return new Map(groups.filter(g => g.kind === 'project' || g.kind === 'group').map(g => [`header:${JSON.stringify([g.kind, g.key])}`, { x: g.x ?? 0, y: g.y }]))
}
/** Render-time moves (nothing written): every project drawn somewhere else than the previous render drew it, except the ones
 *  the human just moved. A hand-placed project drawn sideways or higher is flagged `ruleBreak`. */
/** 355 r2: a runaway is flagged once per project per session (the first move past the bound says so; the ratchet's
 *  every later step would only repeat it). Bounded by the projects ever seen. */
const runawayFlagged = new Set<string>()
const flagRunaway = (key: string) => { if (runawayFlagged.has(key)) return false; runawayFlagged.add(key); return true }
/** Test hook. */
export const __resetRunawayFlags = () => runawayFlagged.clear()
export function observeDrawnMoves(previous: DrawnProjects | undefined, now: DrawnProjects, layout: Pick<HomeLayout, 'positions'>, event: string, exempt: ReadonlySet<string> | 'all' = new Set()): ProjectMove[] {
  if (!previous || exempt === 'all') return []
  const out: ProjectMove[] = []
  for (const [key, b] of now) {
    const a = previous.get(key)
    if (!a || exempt.has(key)) continue
    if (isGroupKey(key)) { const m = drawnGroupMove(previous, now, layout, key, a, b, event, exempt); if (m) out.push(m); continue }
    const dx = b.x - a.x, dy = b.y - a.y
    if (Math.abs(dx) < STILL && Math.abs(dy) < STILL) continue
    const hand = handPlacedProject(layout, key), runaway = !(Math.abs(b.x) <= HOME_LAYOUT_LIMIT && Math.abs(b.y) <= HOME_LAYOUT_LIMIT) && flagRunaway(key)
    out.push({ project: projectId(key), from: a, to: b, cause: hand && Math.abs(dx) < STILL && dy > 0 ? 'grow-push' : 'render', event, ...(hand && (Math.abs(dx) >= STILL || dy < 0) ? { ruleBreak: true as const } : {}), ...(runaway ? { runaway: true as const } : {}) })
  }
  return out
}

/** 313 r4 (VERDICT-r3): a HAND-PLACED group drawn somewhere else than its project carried it to (the project's own drawn move
 *  is subtracted). Down is a grow-push from above; sideways or up is a `ruleBreak`. Automatic groups re-flow freely: not journaled. */
function drawnGroupMove(previous: DrawnProjects, now: DrawnProjects, layout: Pick<HomeLayout, 'positions'>, key: string, a: Point, b: Point, event: string, exempt: ReadonlySet<string>): ProjectMove | undefined {
  const project = projectOfGroup(key)
  if (layout.positions[key]?.manual !== true || exempt.has(project)) return undefined
  const pa = previous.get(project), pb = now.get(project), carried = pa && pb ? { x: pb.x - pa.x, y: pb.y - pa.y } : { x: 0, y: 0 }
  const dx = b.x - a.x - carried.x, dy = b.y - a.y - carried.y
  if (Math.abs(dx) < STILL && Math.abs(dy) < STILL) return undefined
  const rule = Math.abs(dx) >= STILL || dy < 0
  return { project: projectId(project), group: key, kind: 'group', from: a, to: b, cause: rule ? 'render' : 'grow-push', event, ...(rule ? { ruleBreak: true as const } : {}) }
}

/** The project header keys that `keys` (any layout keys: projects, groups, cards, run nodes) belong to. */
export function projectsOfKeys(layout: Pick<HomeLayout, 'positions'>, keys: Iterable<string>): Set<string> {
  const out = new Set<string>()
  for (const key of keys) {
    if (isProjectKey(key)) { out.add(key); continue }
    if (key.startsWith('header:["group",')) { try { out.add(`header:${JSON.stringify(['project', String(JSON.parse(key.slice('header:'.length))[1]).split('::')[0]])}`) } catch { /* not a group key */ } continue }
    const root = layout.positions[key]?.parents[0]
    if (root && isProjectKey(root)) out.add(root)
  }
  return out
}
/** The saved document's last drawn project headers (the boot baseline of the render-move journal). */
export const drawnProjectsOf = (geometry: GeometryDocument | undefined): DrawnProjects | undefined =>
  geometry ? new Map(Object.entries(geometry.groups).filter(([k]) => isProjectKey(k) || isGroupKey(k)).map(([k, a]) => [k, { x: a.x, y: a.y }])) : undefined
/** The triggering event of a render, in words: what changed in the model since the previous one. */
export function describeModelChange(before: HomeMapModel | undefined, now: HomeMapModel): string {
  if (!before) return 'boot (first render of the saved layout)'
  if (before === now) return 'redraw'
  const ids = (m: HomeMapModel, kind: string) => new Set(m.nodes.filter(n => n.kind === kind).map(n => n.id))
  const parts: string[] = []
  for (const kind of ['agent', 'run', 'node']) {
    const a = ids(before, kind), b = ids(now, kind)
    const added = [...b].filter(k => !a.has(k)).length, removed = [...a].filter(k => !b.has(k)).length
    if (added) parts.push(`+${added} ${kind}`)
    if (removed) parts.push(`-${removed} ${kind}`)
  }
  const projects = (m: HomeMapModel) => new Set(m.groups.filter(g => g.kind === 'project').map(g => g.key))
  const pa = projects(before), pb = projects(now)
  for (const k of pb) if (!pa.has(k)) parts.push(`project appeared ${k}`)
  for (const k of pa) if (!pb.has(k)) parts.push(`project left ${k}`)
  const folds = (m: HomeMapModel) => new Set(m.groups.filter(g => g.kind === 'group' && g.collapsed).map(g => g.key))
  const fa = folds(before), fb = folds(now)
  const collapsed = [...fb].filter(k => !fa.has(k)).length, expanded = [...fa].filter(k => !fb.has(k)).length
  if (collapsed) parts.push(`${collapsed} group(s) collapsed`)
  if (expanded) parts.push(`${expanded} group(s) expanded`)
  const groupOf = (m: HomeMapModel) => new Map(m.nodes.filter(n => n.kind === 'agent').map(n => [n.id, `${n.projectKey}::${n.agent?.group ?? ''}`]))
  const ga = groupOf(before), gb = groupOf(now)
  const regrouped = [...gb].filter(([id, g]) => ga.has(id) && ga.get(id) !== g).length
  if (regrouped) parts.push(`${regrouped} card(s) changed project/group`)
  return parts.length ? `model: ${parts.join(', ')}` : 'model: card state/size'
}
/** A hand-placed project (313 r4: or group) the render drew LOWER than its anchor (a neighbour above grew into it and pushed it down), with its
 *  x where it was: the anchor and its subtree follow it down, so when the neighbour shrinks again the gap stays (266c: only a
 *  grow pushes a neighbour down; a shrink leaves the gap). Without this the push lived in the render only and the project
 *  jumped back up on the next shrink. `undefined`: nothing to store. */
export function growPushed(layout: HomeLayout, drawn: DrawnProjects): HomeLayout | undefined {
  let positions: HomeLayout['positions'] | undefined
  // 368b: so does a HELD project that was arranged before 368 (its reserved cell; `strictProjects`). Such a map was saved
  // with projects drawn below their anchors (a neighbour above had pushed them); a held project is no longer pushed, so the
  // first time the pusher left (a whole project departing) it was drawn back at its anchor: two of the founder's projects
  // went up 442 px on his 9 Oct map (night seed 2). Its anchor follows where it is drawn, once, and then they agree.
  const strict = strictProjects(layout), idOf = (key: string) => { try { return String(JSON.parse(key.slice('header:'.length))[1]) } catch { return '' } }
  for (const [key, at] of drawn) {
    const e = layout.positions[key]
    if (!e || !isProjectKey(key) || !(handPlacedProject(layout, key) || strict(idOf(key))) || Math.abs(at.x - e.x) >= STILL || at.y - e.y < 0.5) continue
    const dy = at.y - e.y
    positions ??= { ...layout.positions }
    for (const [k, p] of Object.entries(layout.positions)) if (k === key || p.parents[0] === key) positions[k] = { ...p, y: p.y + dy }
  }
  // 313 r4: a hand-placed GROUP a grown sibling above pushed down (relative to its project) keeps that place the same way, so
  // the departure of what grew leaves the gap instead of drawing it back up (VERDICT-r3: Lanes up 104 px at a departure).
  for (const [key, at] of drawn) {
    const e = layout.positions[key]
    if (!e || !isGroupKey(key) || e.manual !== true) continue
    const project = projectOfGroup(key), pd = drawn.get(project), pe = layout.positions[project]
    const dx = at.x - e.x - (pd && pe ? pd.x - pe.x : 0), dy = at.y - e.y - (pd && pe ? pd.y - pe.y : 0)
    if (Math.abs(dx) >= STILL || dy < 0.5) continue
    positions ??= { ...layout.positions }
    for (const [k, p] of Object.entries(positions)) if (k === key || p.parents[1] === key) positions[k] = { ...p, y: p.y + dy }
  }
  return positions ? { ...layout, positions } : undefined
}
