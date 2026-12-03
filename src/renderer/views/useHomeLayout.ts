import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { NOTHING_TO_ARRANGE_MAP, arrangeHandSuffix, handPlaced, noticeScope, nothingMovedNotice, nothingToArrangeNotice } from './home/hand-placed'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { afterPaint } from '../lib/after-paint'
import { arrangeHome, headerLayoutKey, loadLayout, nodeLayoutKey, saveCamera, type FitMode, type HomeLayout, type Point, type Viewport } from './home-layout'
import { moveStore } from './home/move-store'
import { layoutDocument, layoutHistory, layoutStore, persistedAnchors, writerBaseline, type LayoutMount } from './home/layout-store'
import { MOVE_GAP, MOVE_THRESHOLD_PX, clearOfProjects, contentEdge, dragDirections, moveFrame, resolveOverlaps, startMove, type MoveFrame, type MoveSession } from './home/move-session'
import { PUSH_OVERDRAG_PX, planGroupResize, type GroupResizePlan } from './home/group-resize'
import { TREE_GAPS } from './home-tree-metrics'
import { applyToHomeLayout, translate, reconcileHomeMembership, withSlotOccupancy, layoutWriteChanges, markPushed, pinPushed, arrangeHomeLayout, arrangeHomeSelection, fitModeOf, rearrangeAllHomeLayout, resetHomeLayout, homeCompress, homeContainerBox, homeContainerBoxes, homeLayoutTree, reflowHomeContainer, resizeRequest, selectItems, setHomeFitMode, translateHomeLayout, type LayoutItem, type LayoutRect, type LayoutTree, type Placements, type LayoutViewport, type ResizeHandle, type ResizeLimit, type SelectionArrangeMode } from './home-layout-engine'
import type { homeMapModel, HomeMapNode, HomeMapModel } from './home-map-model'
import { homeContainers } from './home-containers'
import { editSignature } from './home/geometry-document'
import { ROOM_SQUEEZE, SLOT_GAP, SLOT_ROOM_ZOOM, SLOT_ROW, arrangeSeam, chooseSlots, heldMap, strictProjects, releaseStaleGroups, resizedSlot, slotBox, slotCellWidth } from './home/group-slots'
import { cardWidthOf, isLeadCard } from './home-traffic'
import { inScope, resetHomeScope } from './home/layout-scope'
import { drawnItemRects, placeResetInPlace } from './home/reset-in-place'
import { isLockedByConstraint, isPinnedByConstraint, reportLockedRefusal } from './home/constraints-store'
import { marqueeSelect, normalizeSelection, toggleSelection } from './home-selection'
import type { MapTool } from './home/map-tools'
import { describeModelChange, drawnProjects, drawnProjectsOf, growPushed, isProjectKey, journal, journalLine, observeDrawnMoves, placedInSession, placedThisSession, projectsOfKeys, releasedPlacements, type LayoutWrite, type LayoutWriteCause } from './home/project-position'
import { pairUp, pairUpLine } from './home/pair-up'
import { kbd } from '../lib/platform'

/** A click that arrives this soon after a moved gesture's release is that release's click. */
const CLICK_AFTER_GESTURE_MS = 400
/** 323b: a human click on an agent card that the map does not turn into a selection says why in the log (once a
 *  second at most), so "clicking does nothing" is a measurement next time, not a guess. */
let lastRefusalLog = 0
function refusedCardClick(e: React.MouseEvent, why: string): void {
  if (!e.nativeEvent.isTrusted || !(e.target as Element).closest?.('[data-home-agent]')) return
  const now = performance.now()
  if (now - lastRefusalLog < 1000) return
  lastRefusalLog = now
  console.warn(`[home] card click not a selection: ${why} (${(e.target as Element).closest('[data-layout-key]')?.getAttribute('data-layout-key') ?? '?'})`)
}

export interface HomeArrangement { readable: boolean; fitZoom: number }
/** A drag starts once the pointer travels past this many screen pixels; below it a press is a click. */
/** §13: the move session starts past this many screen px; below it a press stays a click. */
export const HOME_DRAG_SLOP = MOVE_THRESHOLD_PX
/** 323b (founder, 4 Oct: "clicking the BirdBite lead does nothing"): a press on an AGENT CARD that never travels further
 *  than this many screen px and is released within CARD_CLICK_MS is a click, even past HOME_DRAG_SLOP. A firm trackpad
 *  click drifts 3–6 px; that drift started a move whose drop snapped the card back, and the click was swallowed as the
 *  move's own (no selection, no dock, hover still fine). The micro-move is undone and the card gets its click. */
export const CARD_CLICK_SLOP_PX = 8
export const CARD_CLICK_MS = 500
/** A multi-selection drag moves in steps of this many world units (§2 "snapping to the grid"); a single item is free. */
export const HOME_SNAP = 8
/** Undo entries kept (every layout write is one). */
export const HOME_UNDO_DEPTH = 30
/** 200: the map's tool (Figma / tldraw, `home/map-tools.ts`). Select (default): a drag on empty canvas rubber-bands.
 *  Hand: every drag pans, nothing moves or selects. Add agent: a press asks the host to add an agent there.
 *  Space or the middle button always pan. */
export type HomeDragTool = MapTool
/** 203 §13 × 200: the expanded group whose BODY (below its header) holds `at` — where a dropped card joins, and where
 *  Add agent files a new one. One rule on one geometry (the layout tree), so the Add agent ghost and a drag's drop target
 *  never disagree. Leads only with `leads`: a drag never files a card into Leads; Add agent may add a lead there. */
export const groupBodyAt = (project: LayoutItem | undefined, at: Point, leads = false): LayoutItem | undefined =>
  project?.children?.find(c => c.kind === 'group' && !c.collapsed && (leads || !c.key.includes('::@leadership')) && at.x >= c.rect.left && at.x <= c.rect.right && at.y >= (c.head?.bottom ?? c.rect.top) && at.y <= c.rect.bottom)
/** 200: what Add agent finds at a world point, on the tree a drag started now would use. `blocked`: the point is on a
 *  group (its header, or collapsed) or a run, where a dropped card would not join it either. */
export interface JoinHit { project?: string; group?: string; blocked?: { key: string; why: 'header' | 'collapsed' | 'run' } }
export function joinHitAt(tree: LayoutTree, at: Point): JoinHit {
  const inRect = (r: LayoutRect) => at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom
  const project = tree.items.find(p => p.kind === 'project' && inRect(p.rect))
  if (!project) return {}
  const group = groupBodyAt(project, at, true)
  if (group) return { project: project.key, group: group.key }
  const on = project.children?.find(c => (c.kind === 'group' || c.kind === 'run') && !c.hidden && inRect(c.rect))
  return on ? { project: project.key, blocked: { key: on.key, why: on.kind === 'run' ? 'run' : on.collapsed ? 'collapsed' : 'header' } } : { project: project.key }
}
/** One undo entry: the layout before a write and what the write was, for the toast and the menu. */
/** `revert`: what the write changed outside the layout (a drop's re-parenting), undone with it. */
export interface HomeUndoEntry { before: HomeLayout; message: string; revert?: () => void; /** The selection at the write, restored with it (§30.10). */ selection?: Set<string> }
/** The last write while its toast may still show: `toast` is false for edits that have their own feedback. */
export interface HomeLastAction { id: number; message: string; toast: boolean; /** 200: a notice undo can't take back (no Undo button). */ notice?: boolean }
/** 200 (PM ruling 25 Sep): starting an agent is a real process, never an undo step; this says so after an add and on the ⌘Z after it. */
export const AGENT_STARTED_NOTICE = "Agent started — close it from its card if you didn't mean to"
/** A selection being dragged: where it started (ghost rects, world units) and how far it has moved. */
export interface HomeDragState { keys: Set<string>; delta: Point; ghost: LayoutRect[]; guides?: MoveFrame['guides']; readout?: string; target?: string }
/** A pointer event from the svg's React handler or from the gesture's window listener. */
type GesturePointer = ReactPointerEvent<SVGSVGElement> | PointerEvent
type Gesture = { pointer: number; svg: SVGSVGElement; start: Point; base: HomeLayout; original: HomeLayout; tree?: LayoutTree; inverse?: DOMMatrix; view: Viewport; key?: string; keys: Set<string>; marquee: boolean; additive: boolean; resize: boolean; handle: ResizeHandle; box?: { left: number; top: number; right: number; bottom: number }; cancel?: () => void; moved: boolean; world: Point; setCamera?: (v: Viewport) => void; request?: { right: number; bottom: number }; min?: { width: number; height: number }; corner?: { right: number; bottom: number }; detach: () => void; delta?: Point; ghost?: LayoutRect[]; session?: MoveSession; frame?: MoveFrame; target?: string; pushed?: Map<string, Point>; live?: LiveMove; contain: boolean; members?: boolean; plan?: MovePlan; groupPlan?: GroupResizePlan; alt?: boolean; expand?: boolean; pressBoxes?: { raw: ReturnType<typeof homeMapModel>; boxes: Map<string, LayoutRect> }; card?: Element; at?: number; travel?: number }

/** `onReparent`: cards dropped inside another group's body of the same project (§13 re-parenting). */
/** §30.12: a move draws with CSS offsets on the elements it already has — the map does not render until the drop.
 *  `byKey`: every keyed element (cards, headers, container rects, bands, grips), indexed once per gesture. */
interface LiveMove { byKey: Map<string, Element[]>; subtree: Map<string, Set<string>>; offset: Map<Element, string>; subjects: Set<Element>; sized: Map<Element, string>; refused?: boolean; bounce?: Point; readout?: string; guides?: string }
const LIVE_KEYED = '[data-layout-key], [data-container-key], [data-home-move]'
/** One move plan (dropMove): the live frame draws it, the drop commits it. `boxes`: every container the drop grows or
 *  pushes, where it lands; `pressBoxes`: the same containers at the press. */
/** `clearOf` (368): the projects a project drop would have overlapped; it lands beside them instead. */
type MovePlan = { layout: HomeLayout; displaced: number; delta: Point; offsets: Map<string, Point>; refused: boolean; clearOf?: string[]; boxes: Map<string, LayoutRect>; pressBoxes: Map<string, LayoutRect>; carried: Set<string> }
/** 201: how far (screen px) a collapsed group's bottom handle is pulled down before release opens the group — the same
 *  insistence a group resize asks before it pushes its cards. */
const EXPAND_DRAG_PX = PUSH_OVERDRAG_PX
/** 201: undo a live landing size (a boundary's width/height, a handle's translate); the committed attributes show. */
const clearSized = (el: Element) => { const e = el as SVGElement; if (el.classList.contains('home-container-boundary')) { e.style.width = ''; e.style.height = '' } else e.style.translate = '' }
const keyOfEl = (el: Element) => el.getAttribute('data-layout-key') ?? el.getAttribute('data-container-key') ?? el.getAttribute('data-home-move')

/** 235c r2: what the render makes of a written layout — useHomeLayout's useMemo pipeline (reconcile membership, arrangeHome,
 *  homeCompress) on a copy, with the render's own pin rule. The copy is returned as the render would leave it. */
function settleAsRendered(raw: HomeMapModel, written: HomeLayout): HomeLayout {
  const drawn = reconcileHomeMembership(raw, structuredClone(written), key => isPinnedByConstraint(key) || isLockedByConstraint(key))
  homeCompress(arrangeHome(raw, drawn), drawn)
  return drawn
}
/** 235c: settle-and-reset passes a scoped Reset may take to reach the layout the next Reset leaves unchanged. */
const RESET_SETTLE_PASSES = 4
export function useHomeLayout(raw: ReturnType<typeof homeMapModel>, ready = true, options: { membershipReady?: boolean; onReparent?: (cardKeys: string[], groupKey: string) => (() => void) | void
  /** Audit item 1 (hit = paint): the rect a card is painted at for region selection; `undefined` = draws nothing now. */
  paintedBox?: (n: HomeMapNode) => { left: number; top: number; right: number; bottom: number } | undefined
  /** 201: a collapsed group's bottom handle dragged down and released — open the group. */
  onExpandGroup?: (groupKey: string) => void
  /** 200: a primary press with the Add agent tool — the world point (the new card's centre) and the screen point. */
  onAddAgentAt?: (world: Point, screen: Point) => void
  /** 329 r2: this map is on screen (its pane's tab is active / Home is open). Undefined = visible. */
  visible?: boolean
  /** 331: the map's model with the given slots; `allFoldedGroups` draws every all-asleep group too (what Arrange sizes). */
  slotModel?: (slots: HomeLayout['slots'], allFoldedGroups?: boolean) => HomeMapModel
  /** 684: the area an explicit Arrange, Re-arrange all, Reset or tidy packs for, from the visible map area its caller passes
   *  (the map's `homeArrangeArea`: the Home view, the docked terminal's width added back). The camera still frames the visible map. */
  arrangeArea?: (visible: LayoutViewport) => LayoutViewport
  /** A2: the map's HUD bands (px) on a surface of `area`'s size, as the camera keeps them clear when it frames an Arrange
   *  (`frameArranged`'s insets); the arrangement is rated on the area left (`LayoutViewport.frame`). Taken on the arrange area,
   *  not the visible map, so the docked terminal changes nothing (684). */
  arrangeInsets?: (area: LayoutViewport) => { top: number; right: number; bottom: number; left: number } | undefined } = {}) {
  /** 329: the ONE document every mounted map draws (home/layout-store), read-only here; only the map holding the writer
   *  lease changes it, through `writeLayout`. */
  const layout = layoutDocument
  /** 313 (329 r3: the store's, one baseline for the one writer): the human's last write until the render after it has been
   *  observed, where the writer last drew each project, and the model it drew (the render-move journal's baseline). */
  const baseline = writerBaseline
  const titleOf = (id: string) => raw.groups.find(g => g.kind === 'project' && g.key === id)?.title
  const packArea = (visible: LayoutViewport): LayoutViewport => {
    const area = options.arrangeArea?.(visible) ?? visible, inset = options.arrangeInsets?.(area)
    return inset ? { ...area, frame: { width: Math.max(1, area.width - inset.left - inset.right), height: Math.max(1, area.height - inset.top - inset.bottom) } } : area
  }
  /** 329: this map in the shared store: the lease's grant or another map's write redraws it; Add agent's anchor reaches
   *  its live gesture (`gesture` / `preview` are declared below; `placed` runs only after this render). */
  const mount = useRef<LayoutMount>(undefined)
  mount.current ??= {
    visible: options.visible !== false,
    changed: () => redraw(n => n + 1),
    placed: (key, anchor) => {
      const g = gesture.current
      if (g) { g.base = { ...g.base, positions: { ...g.base.positions, [key]: anchor } }; g.original = { ...g.original, positions: { ...g.original.positions, [key]: anchor } } }
      if (preview.current) preview.current = { ...preview.current, positions: { ...preview.current.positions, [key]: anchor } }
    },
  }
  /** 313: THE write point, in the store (329 r3): every replacement of the layout document passes the project-position guard
   *  (home/project-position.ts) in `layout-store.ts` `put`; a hand-placed project the write did not act on keeps its x and
   *  never goes up, and every automatic project move is journaled. An automatic write from a map without the writer lease is
   *  refused; a `user-*` write takes the lease. The guard test (project-position.guard.test.ts) fails on any other write. */
  const writeLayout = (next: HomeLayout, write: LayoutWrite): HomeLayout => layoutStore.write(next, write, mount.current!, titleOf)
  /** 200: an agent was added since the last layout write — the next undo only repeats the notice, it takes nothing back. */
  const agentAdded = useRef(false)
  const joinTree = useRef<{ layout: HomeLayout; raw: unknown; tree: LayoutTree }>(undefined)
  /** How many anchors are on disk: an arrival's anchor is saved as soon as it is placed, so a restart (with a different
   *  first-seen order or width) redraws it where it was, never recomputes it (L2c). */
  const fresh = useRef(Object.keys(layout.current!.positions).length === 0)
  const persisted = persistedAnchors
  persisted.current ??= JSON.stringify(layout.current!.geometry ?? null)
  const [redrawn, redraw] = useState(0)
  // Before the surface is measured, draw the same arrangement without persisting anchors computed at a guessed width.
  // ONCE per model / layout change (`redrawn` bumps whenever a gesture or commit wrote layout.current), not once per
  // render: a zoom tick re-renders the map and must not re-run the engine (§30.9 — zoom never moves anything; the
  // founder's zoom sweep spent 0.9 s in arrange + settle + compress).
  /** 195: a gesture's provisional layout (a group resize held at its stop). Drawn instead of the document while it
   *  exists; never written (its own object: geometry drawn from it is its own), gone on release or cancel. The document —
   *  `layout.current` — changes only on commit, so nothing persists mid-gesture. */
  const preview = useRef<HomeLayout | undefined>(undefined)
  const gesture = useRef<Gesture | undefined>(undefined)
  /** 368: the membership pass gave a group a slot (free room in a project arranged under 368): the model, which draws only
   *  groups that have one there, is rebuilt on the next render, at once. */
  const slotsAdded = useRef(false)
  /** (Which groups have a slot: one given and one taken away in the same pass is a change too.) */
  const slotList = (l: HomeLayout) => Object.keys(l.slots ?? {}).sort().join('|')
  /** 368b (items 5-7): on a map that is already held (some project arranged), a project drawn for the FIRST time (no saved
   *  place) starts as an Arrange leaves one: each group in a slot sized to what it draws now, and the project marked
   *  (`strictProjects`). From its first frame its boxes are held like every arranged project's; it was laid out by content
   *  and grew with every arrival. A map never arranged (a first run included) is left loose until its first Arrange. */
  const born = (l: HomeLayout): HomeLayout => {
    if (!options.slotModel || arrangeSeam.before368) return l
    const strict = strictProjects(l)
    // Only on a map that is already held (its saved layout has an arranged project, on the map now or not): a map never
    // arranged stays loose until its first Arrange.
    if (!heldMap(l)) return l
    const fresh = new Set(raw.groups.filter(g => g.kind === 'project' && !strict(g.key) && !l.positions[headerLayoutKey('project', g.key)]).map(g => g.key))
    if (!fresh.size) return l
    const planned = chooseSlots(options.slotModel(undefined, false), l, n => cardWidthOf({ ...n, cellWidth: undefined }, isLeadCard(n)))
    const mine = Object.entries(planned).filter(([k]) => { try { return fresh.has(String(JSON.parse(k.slice('header:'.length))[1]).split('::')[0]) } catch { return false } })
    if (!mine.length) return l
    for (const k of fresh) bornNow.current.add(k)
    // (Planning a newborn's slots is automatic, not an edit of the picture: a picture that was current stays signed, so the
    // membership pass that follows still treats it as the authority. r5, the agent REVIEW b4 P1-2.)
    const next = { ...l, slots: { ...l.slots, ...Object.fromEntries(mine) } }
    return l.geometry && l.geometry.edits === editSignature(l) ? { ...next, geometry: { ...l.geometry, edits: editSignature(next) } } : next
  }
  /** Right after `born`, in the SAME render (r2, the agent REVIEW b1 P1-4: it ran in an effect, so the project was shown one
   *  frame at its raw first anchor and then moved: A from [20,3004] to [288,3734]): the new project is laid out as an Arrange
   *  of that project lays it out (its interior only; nothing outside it changes) and put in its place, so the first frame
   *  that shows it shows the box it keeps. True: the layout was written; this frame draws the model under its new slots. */
  const bornNow = useRef(new Set<string>())
  function layBorn(): boolean {
    if (!bornNow.current.size || !options.slotModel || preview.current || gesture.current) return false
    const projects = new Set([...bornNow.current].filter(k => raw.groups.some(g => g.kind === 'project' && g.key === k))); bornNow.current.clear()
    if (!projects.size || !layoutStore.isWriter(mount.current)) return false
    const keys = new Set([...projects].map(k => headerLayoutKey('project', k)))
    const planned = withSlots(projects), working = structuredClone(planned.base)
    arrangeHome(planned.raw, working)
    const arranged = arrangeHomeSelection(planned.raw, working, keys, 'arrange', undefined, { mode: 'tree', pinned: key => keys.has(key) ? isPinnedByConstraint(key) : pinnedOf(key), held: heldOf })
    // Held from here on, so nothing will pull it up to the others later (a loose project was closed up by the settle): it is
    // put under the lowest project now, at the map's left edge, one root gap below. (It stood at its raw first anchor, below
    // everything the map had ever drawn: 2,500 px under the founder's arranged projects.)
    const tree = homeLayoutTree(planned.raw, arranged.layout, pinnedOf), mine = tree.items.filter(i => keys.has(i.key)), rest = tree.items.filter(i => i.kind === 'project' && !keys.has(i.key))
    const top = mine.length ? Math.min(...mine.map(i => i.rect.top)) : 0, want = rest.length ? Math.max(...rest.map(i => i.rect.bottom)) + TREE_GAPS.rootGap : top
    const left = mine.length ? Math.min(...mine.map(i => i.rect.left)) : 0, wantLeft = rest.length ? Math.min(...rest.map(i => i.rect.left)) : left
    const placedAt = mine.length && (want !== top || wantLeft !== left) ? translateHomeLayout(arranged.layout, tree, keys, { x: wantLeft - left, y: want - top }) : arranged.layout
    const next = occupied(placedAt)
    // (A first layout of that project, not a membership write: the stored picture of it is replaced, not kept signed.)
    if (!layoutWriteChanges(layout.current!, next)) return false
    writeLayout(next, { cause: 'fresh-layout', event: `new project: ${[...projects].join(', ')}` })
    return true
  }
  // (A render that could not lay it out, mid-gesture: the next one does.)
  useEffect(() => { if (layBorn()) redraw(n => n + 1) })
  const reconcile = (event: string) => { const reconciled = reconcileHomeMembership(raw, born(layout.current!), key => isPinnedByConstraint(key) || isLockedByConstraint(key)); if (reconciled !== layout.current) { if (slotList(reconciled) !== slotList(layout.current!)) slotsAdded.current = true; writeLayout(reconciled, { cause: 'membership', event }) } }
  useEffect(() => { if (slotsAdded.current) { slotsAdded.current = false; redraw(n => n + 1) } })
  /** 329 r2: the human acts in this map, or it edits: it takes the writer lease, and its membership goes into the document
   *  first (as its own render would have put it there), so the edit is computed on what this map draws. */
  const claimWriter = () => { if (layoutStore.claim(mount.current!) && ready && options.membershipReady !== false) reconcile('membership: this map took the writer lease') }
  const { model, compression, anchors } = useMemo(() => {
    // 329 r2: only the writer derives into the document (membership, settled anchors, geometry); a read-only map draws a
    // copy with its own model and writes nothing.
    const authoritative = ready && options.membershipReady !== false && layoutStore.isWriter(mount.current)
    const change = describeModelChange(baseline.rawBefore, raw)
    if (authoritative) reconcile(`membership: ${change}`)
    // 368b r2: a project born in this pass is laid out and placed now, and this frame draws it under its slots.
    // r3 (the agent, REVIEW b2 P1-2): so does every pass that changed which groups have a slot. The membership write and the
    // model drawn from it are one transaction: `raw` was built before the pass, so a group that just lost its slot (a stale
    // sleeper with no room) was still drawn in it for this frame, at its stale anchor, and the project's floor kept that
    // box (LogRaven 570 → 3,606 px, two projects below it pushed 3,000 px, in every later frame).
    const laid = authoritative && layBorn()
    const drawn = authoritative && (laid || slotsAdded.current) && options.slotModel ? options.slotModel(layout.current!.slots, false) : raw
    // 335 r5 (the agent's ruling B): a pair and its partner share the higher of their two rows, once, journaled.
    if (authoritative && !preview.current) { const up = pairUp(raw, layout.current!); if (up.moves.length) { for (const m of up.moves) journalLine(pairUpLine(m)); writeLayout(up.layout, { cause: 'membership', event: `pair-up: ${up.moves.map(m => m.partnerTitle).join(', ')}` }) } }
    const activeLayout = preview.current ?? (authoritative ? layout.current! : structuredClone(layout.current!))
    // 313: the boot baseline is where the saved document last DREW each project, so a move at load is journaled too.
    if (authoritative) baseline.drawnBefore ??= drawnProjectsOf(layout.current!.geometry)
    const arranged = arrangeHome(drawn, activeLayout)
    const out = homeCompress(arranged, activeLayout)
    // 313: render-time moves (nothing written) are journaled as drawn moves, against the previous render. A gesture's own
    // provisional frames are not renders of the document; the human's last write exempts what it acted on.
    if (authoritative && !preview.current) {
      const now = drawnProjects(out.model.groups), w = baseline.lastWrite
      baseline.lastWrite = undefined
      journal(observeDrawnMoves(baseline.drawnBefore, now, layout.current!, w ? `${w.cause}: ${w.event}` : change, w ? w.subjects ?? new Set() : new Set()), titleOf, 'drawn')
      baseline.drawnBefore = now; baseline.rawBefore = raw
      // 313: a hand-placed project pushed down by a neighbour that grew keeps that place (the shrink leaves the gap).
      const pushed = growPushed(layout.current!, now)
      if (pushed) writeLayout(pushed, { cause: 'render', event: w ? `${w.cause}: ${w.event}` : change })
    }
    return { ...out, anchors: JSON.stringify(layout.current!.geometry ?? null) }
  }, [raw, ready, redrawn, options.membershipReady]) // eslint-disable-line react-hooks/exhaustive-deps
  // Window listeners outlive the render that attached them; they call this render's handlers through `latest`.
  const latest = useRef<{ move: (e: GesturePointer) => void; up: (e: GesturePointer, setCamera?: (v: Viewport) => void, cancelled?: boolean) => void }>(undefined)
  /** Native events already applied: the window listener and the svg's React handler see the same event. */
  const handled = useRef(new WeakSet<Event>())
  const [dragTool, setDragTool] = useState<HomeDragTool>('select')
  /** Space held: a plain drag pans while it is down (the marquee is the default, §2). */
  const space = useRef(false)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  /** The selection as the window listeners and `commit` see it (state is stale inside them). */
  const selectedRef = useRef(selectedKeys); selectedRef.current = selectedKeys
  const [marquee, setMarquee] = useState<{ from: Point; to: Point }>()
  const suppressClick = useRef(false)
  /** When the last moved gesture ended: only the click that its own release produces is swallowed (§14 — a
   *  middle-button pan produces none, and the flag used to eat the next real click, e.g. on a hand badge). */
  const gestureEndedAt = useRef(0)
  /** 323b: the card a drifting press just turned into a click — its double-click must still open the card. */
  const microClick = useRef<{ card: Element; at: number } | undefined>(undefined)
  const [grabbing, setGrabbing] = useState(false)
  /** Space held: every press pans (hand cursor over everything). */
  const [panMode, setPanMode] = useState(false)
  const cameraTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { if (cameraTimer.current) { clearTimeout(cameraTimer.current); if (layout.current?.viewport) saveCamera(layout.current.viewport) } }, [])
  const history = layoutHistory
  const [lastAction, setLastAction] = useState<HomeLastAction>()
  const [arrangement, setArrangement] = useState<HomeArrangement>()
  /** 266 B3: bumped by a map-wide Arrange / Re-arrange all; the map frames the result once it is drawn (Reset keeps the camera). */
  const [fitRequest, setFitRequest] = useState(0)
  /** While a resize is held at a minimum: the container and the plain-language reason per axis. */
  /** `edge`: the stop is the project's edge, not the container's minimum (the readout shows no "min" then). */
  const [resizeLimit, setResizeLimit] = useState<{ key: string; edge?: boolean } & ResizeLimit>()
  /** 194: while a group resize is held at its cards (stop) or pushing them (push): what to highlight and the ghosts. */
  /** 266 A4: why the last Arrange / Tidy of a selection changed nothing (hand-placed things inside are kept). */
  const [arrangeNotice, setArrangeNotice] = useState<{ id: number; message: string }>()
  const [groupResize, setGroupResize] = useState<{ key: string; mode: GroupResizePlan['mode']; blocking: string[]; ghosts: GroupResizePlan['ghosts']; box: GroupResizePlan['box'] }>()
  /** 201: while a collapsed group's bottom handle is pulled down past EXPAND_DRAG_PX: the strip's box, to the pointer. */
  const [expanding, setExpanding] = useState<{ key: string; box: LayoutRect }>()
  useEffect(() => {
    const inField = (e: KeyboardEvent) => e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable)
    const keydown = (e: KeyboardEvent) => {
      // 283: an Esc typed into a terminal (the dock's agent) is the agent's; the map's selection stays.
      if (e.key === 'Escape' && e.target instanceof Element && e.target.closest('.xterm')) return
      if (e.key === 'Escape') { gesture.current?.cancel?.(); gesture.current = undefined; setGrabbing(false); setResizeLimit(undefined); setSelectedKeys(new Set()); setMarquee(undefined); return }
      if (e.key === ' ' && !inField(e)) {
        // GAPS 9: Space is pan mode, exclusively. Pressed during a move, resize or marquee it cancels that to the snapshot.
        const g = gesture.current
        if (g && (g.key || g.marquee)) { g.cancel?.(); gesture.current = undefined; setGrabbing(false); setResizeLimit(undefined); setMarquee(undefined) }
        if (!space.current) { space.current = true; setPanMode(true) }
      }
    }
    const keyup = (e: KeyboardEvent) => { if (e.key === ' ') { space.current = false; setPanMode(false) } }
    const blur = () => { space.current = false; setPanMode(false) }
    window.addEventListener('keydown', keydown); window.addEventListener('keyup', keyup); window.addEventListener('blur', blur)
    return () => { window.removeEventListener('keydown', keydown); window.removeEventListener('keyup', keyup); window.removeEventListener('blur', blur) }
  }, [])
  useEffect(() => layoutStore.attach(mount.current!), [])
  useEffect(() => layoutStore.setVisible(mount.current!, options.visible !== false), [options.visible])
  /** 329: the document reaches storage only through the store's one write queue (checked, retried, reported to Health). */
  const save = () => layoutStore.save(mount.current)
  useEffect(() => {
    // 195 (verifier B): never mid-gesture — a held move or resize is provisional until the release commits it.
    // 329 r2: a read-only map (another map holds the lease) never saves what it derived.
    if (!layoutStore.isWriter(mount.current) || !ready || options.membershipReady === false || anchors === persisted.current || gesture.current?.moved) return
    persisted.current = anchors
    layoutStore.schedule()
  }, [anchors, ready, options.membershipReady]) // eslint-disable-line react-hooks/exhaustive-deps
  // 195: a map unmounted mid-gesture drops the gesture — its window listeners go with it, so a later pointer-up can never
  // commit a provisional layout from a map that is gone.
  useEffect(() => () => { const g = gesture.current; if (g) { g.detach(); gesture.current = undefined; preview.current = undefined } }, [])
  /** One layout write, and one undo entry (§2: every action pushes one). `toast` shows the Undo toast for it. */
  /** 266 B r2: a map-wide write that would change nothing drawn or saved (in memory, and in the stored document). */
  const unchanged = (next: HomeLayout) => !layoutWriteChanges(layout.current!, next, { manual: true }) && !layoutWriteChanges(loadLayout(), next, { manual: true })
  /** `cause` and `keys` (313): what the human did and the layout keys it acted on (their projects may move; 'all' = map-wide).
   *  Arrange, Tidy and Reset are explicit layout commands: neighbours making room is their ruled behaviour (235c), so they pass
   *  'all'. A drag, a resize or a fit change names what it acted on; any other hand-placed project keeps its x, never goes up. */
  /** `only` (368): no project outside `keys` may move in this write, hand-placed or not (a project drag). */
  const commit = (next: HomeLayout, action: { message: string; toast?: boolean; cause: LayoutWriteCause; keys: Iterable<string> | 'all'; only?: boolean }, before: HomeLayout = structuredClone(layout.current!)) => {
    history.current = [...history.current.slice(-(HOME_UNDO_DEPTH - 1)), { before, message: action.message, selection: new Set(selectedRef.current) }]
    agentAdded.current = false
    writeLayout(next, { cause: action.cause, event: action.message, subjects: action.keys === 'all' ? 'all' : projectsOfKeys(before, action.keys), ...(action.only ? { only: true } : {}) }); setArrangement(undefined); setArrangeNotice(undefined); setLastAction({ id: Date.now() + Math.random(), message: action.message, toast: !!action.toast }); redraw(n => n + 1); save()
  }
  /** Undo the last write: the layout it replaced comes back, the camera stays. */
  const undo = () => {
    claimWriter()
    // 200: ⌘Z right after an add would otherwise undo an older write and read as "undo the agent": it repeats the notice instead.
    if (agentAdded.current) { agentAdded.current = false; setLastAction(last => ({ id: Date.now() + Math.random(), message: last?.notice ? last.message : AGENT_STARTED_NOTICE, toast: true, notice: true })); return }
    const entry = history.current.pop()
    if (!entry) return
    entry.revert?.()
    writeLayout({ ...entry.before, viewport: layout.current!.viewport }, { cause: 'user-undo', event: `Undo ${entry.message}`, subjects: 'all' }); setArrangement(undefined); setLastAction(undefined); redraw(n => n + 1); save()
    // §30.10: undo restores the selection the write was made on, so the next gesture acts on the same things.
    if (entry.selection) setSelectedKeys(entry.selection)
  }
  /** ⇧-click toggles by top-level object; ⌘-click drills into a member of a selected container (§30.4). */
  const toggleKey = (key: string, drill = false) => setSelectedKeys(previous => toggleSelection(previous, key, model, homeContainers(model, layout.current!.sizes), drill))
  const viewport = (view: Viewport, deferred = false) => {
    layout.current!.viewport = view
    // Camera persistence never rewrites the document, including its first zoom.
    clearTimeout(cameraTimer.current)
    if (deferred) cameraTimer.current = setTimeout(() => { cameraTimer.current = undefined; saveCamera(view) }, 200)
    else saveCamera(view)
  }
  const world = (e: ReactPointerEvent<SVGSVGElement>, view: Viewport): Point => {
    const matrix = e.currentTarget.getScreenCTM?.()
    if (matrix) { const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse()); return { x: p.x, y: p.y } }
    return { x: e.clientX / view.zoom + view.x, y: e.clientY / view.zoom + view.y }
  }
  /** End a gesture exactly once: one layout write for a move or resize, none for a click; a cancel restores the original. */
  const finish = (g: Gesture, e: GesturePointer, cancelled: boolean, setCamera = g.setCamera) => {
    if (gesture.current !== g) return
    const provisional = preview.current
    gesture.current = undefined; preview.current = undefined; g.detach(); setGrabbing(false); setResizeLimit(undefined); setGroupResize(undefined); setExpanding(undefined)
    if (g.moved) { gestureEndedAt.current = performance.now(); microClick.current = undefined }
    if (g.live) { if (!cancelled && g.frame && (g.frame.delta.x !== g.frame.landing.x || g.frame.delta.y !== g.frame.landing.y)) g.live.bounce = { x: g.frame.delta.x - g.frame.landing.x, y: g.frame.delta.y - g.frame.landing.y }; g.svg.removeAttribute('data-move-refused'); moveStore.set(undefined); g.svg.classList.remove('home-moving'); for (const el of g.svg.querySelectorAll('[data-drop-target]')) el.removeAttribute('data-drop-target'); clearLive.current = g.live; if (cancelled) { clearLiveNow(); } }
    if (cancelled) { writeLayout(g.original, { cause: 'user-cancel', event: 'gesture cancelled', subjects: 'all' }); setCamera?.(g.view); redraw(n => n + 1) }
    else if (g.moved && g.marquee) { const end = g.inverse ? new DOMPoint(e.clientX, e.clientY).matrixTransform(g.inverse) : { x: e.clientX / g.view.zoom + g.view.x, y: e.clientY / g.view.zoom + g.view.y }; const hits = marqueeSelect(model, homeContainers(model, layout.current!.sizes), g.world, end, { members: g.members, contain: g.contain, boxOf: options.paintedBox }); setSelectedKeys(previous => normalizeSelection(g.additive ? new Set([...previous, ...hits]) : hits, model, homeContainers(model, layout.current!.sizes))) }
    else if (g.moved && g.key && !g.resize && g.session && g.tree) {
      const moved = dropMove(g.base, g.tree, g.session, g.delta ?? { x: 0, y: 0 }, g.target, false, pressBoxesOf(g))
      // 313: the projects the human moved: the dragged set's own and the target's. A project a card drag's growth ran into is not
      // one. 368: `only` makes the write point refuse any other project's move; 458: the neighbours the drop nudged are named.
      const projectDrag = g.session.entities.every(x => x.kind === 'project')
      // 458: the projects it nudged are moved by this drop too (`only` still refuses any other project's move).
      const nudged = projectDrag ? [...moved.carried].filter(k => isProjectKey(k) && !g.keys.has(k)) : []
      placedThisSession(g.keys)
      commit(moved.layout, { message: (g.keys.size > 1 ? `Moved ${g.keys.size} selected` : `Moved ${nameOf(g.key)}`) + (nudged.length ? ` · moved ${nudged.map(nameOf).join(', ')} to make room` : ''), toast: g.keys.size > 1 || moved.displaced > 0, cause: 'user-drag', keys: [...g.keys, ...nudged, ...(g.target ? [g.target] : [])], only: projectDrag }, g.original)
      // One undo step restores the re-parenting too.
      const revert = g.target ? options.onReparent?.(g.session.entities.map(x => x.key), g.target) : undefined
      if (revert && history.current.length) history.current[history.current.length - 1].revert = revert
    }
    // 331 r2: a group with a slot resizes by whole cells: the box the pointer asked for snaps to columns × rows on release.
    else if (g.moved && g.key && g.resize && slotted(g.key)) {
      const size = (g.groupPlan?.layout ?? provisional)?.sizes?.[`${g.key}:expanded`], next = size && slotResize(g.key, size.width, size.height)
      if (next) commit(next.layout, { message: `Resized ${nameOf(g.key)} to ${next.label}`, toast: true, cause: 'user-resize', keys: [g.key] }, g.original)
      else redraw(n => n + 1)
    }
    // 194: a group resize commits its plan once — the box at the cards (stop), or the box and the pushed members (push).
    else if (g.moved && g.key && g.resize && g.groupPlan) commit(pinPushed(g.groupPlan.layout, g.key), { message: g.groupPlan.mode === 'push' && g.groupPlan.moved ? `Resized ${nameOf(g.key)} · pushed ${g.groupPlan.moved} ${g.groupPlan.moved === 1 ? 'card' : 'cards'} in` : `Resized ${nameOf(g.key)}`, toast: g.groupPlan.mode === 'push' && g.groupPlan.moved > 0, cause: 'user-resize', keys: [g.key] }, g.original)
    // 201: a collapsed group's bottom handle pulled down opens it; a width change made on the way commits first.
    else if (g.moved && g.key && g.expand) { const w = (l?: HomeLayout) => l?.sizes?.[`${g.key}:collapsed`]?.width; if (provisional && w(provisional) !== w(g.original)) commit(pinPushed(provisional, g.key), { message: `Resized ${nameOf(g.key)}`, cause: 'user-resize', keys: [g.key] }, g.original); options.onExpandGroup?.(g.key) }
    // 235c r4: a resize makes a Reset's `pushed` container a normal manual anchor (a drag already writes it manual).
    else if (g.moved && g.key) { if (!g.resize) placedThisSession(g.keys); commit(g.resize ? pinPushed(provisional ?? layout.current!, g.key) : provisional ?? layout.current!, { message: g.resize ? `Resized ${nameOf(g.key)}` : g.keys.size > 1 ? `Moved ${g.keys.size} selected` : `Moved ${nameOf(g.key)}`, toast: !g.resize && g.keys.size > 1, cause: g.resize ? 'user-resize' : 'user-drag', keys: g.resize ? [g.key] : g.keys }, g.original) }
    else if (g.moved && layout.current?.viewport) { saveCamera(layout.current.viewport); setCamera?.(layout.current.viewport) }
    setMarquee(undefined)
  }
  /** 194 (founder 24 Sep): one frame of a GROUP resize. The drawn geometry stays at the stop (the edge rests on the
   *  cards; nothing moves or compresses mid-gesture — CAD); an overdrag of PUSH_OVERDRAG_PX screen px past the stop, or ⌥,
   *  previews the push as ghosts. Backing off below the threshold returns to the stop. False: not a group (old path). */
  const groupResizeFrame = (g: Gesture, delta: Point): boolean => {
    if (!g.key || !g.tree || !g.box || !g.key.startsWith('header:["group"')) return false
    const want = resizeRequest(g.box, g.handle, delta)
    const stop = planGroupResize(raw, g.base, g.tree, g.key, want, g.handle, false)
    if (!stop) return false
    const insist = !!g.alt || stop.overdrag * g.view.zoom >= PUSH_OVERDRAG_PX
    const plan = insist ? planGroupResize(raw, g.base, g.tree, g.key, want, g.handle, true) ?? stop : stop
    g.groupPlan = plan; g.request = { right: stop.box.right, bottom: stop.box.bottom }; g.min = plan.min
    preview.current = stop.layout
    const key = g.key, name = nameOf(key), where = raw.groups.find(v => headerLayoutKey(v.kind, v.key) === key), project = where?.projectKey ? raw.groups.find(v => v.kind === 'project' && v.key === where.projectKey)?.title : undefined
    // Never a silent stop: each held axis says why — the project's edge, the packed floor (push), or the cards (stop).
    const why = (axis: 'width' | 'height') => plan.edge[axis] ? `Edge of ${project ?? 'the project'}: move the group or resize ${project ?? 'the project'} to make room.`
      : plan.mode === 'push' ? (plan.held[axis] ? (axis === 'width' ? 'Minimum width: the header, and every card at its smallest.' : 'Minimum height: the header, and every card at its smallest. Collapse the group to go smaller.') : undefined)
      : stop.held[axis] ? `Stopped at the cards of ${name}. Keep dragging or hold ${kbd('⌥')} to push them in.` : undefined
    const limit: ResizeLimit = { ...(why('width') ? { width: why('width') } : {}), ...(why('height') ? { height: why('height') } : {}) }
    setResizeLimit(limit.width || limit.height ? { key, ...limit, ...(plan.mode === 'push' && (plan.held.width || plan.held.height) ? {} : { edge: true }) } : undefined)
    setGroupResize(stop.held.width || stop.held.height || plan.mode === 'push' ? { key, mode: plan.mode, blocking: plan.mode === 'stop' ? stop.blocking : [], ghosts: plan.ghosts, box: plan.box } : undefined)
    redraw(n => n + 1)
    return true
  }
  // ⌥ pressed or released mid-drag switches stop ↔ push at once, without waiting for the pointer to move.
  const groupResizeFrameRef = useRef(groupResizeFrame); groupResizeFrameRef.current = groupResizeFrame
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { const g = gesture.current; if (e.key !== 'Alt' || !g?.resize || !g.moved || !g.groupPlan) return; g.alt = e.type === 'keydown'; groupResizeFrameRef.current(g, g.delta ?? { x: 0, y: 0 }) }
    window.addEventListener('keydown', onKey, true); window.addEventListener('keyup', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('keyup', onKey, true) }
  }, [])
  const withDrawnRects = (session: MoveSession, drawn: Map<string, LayoutRect>, immovable: (key: string) => boolean = () => false): MoveSession => {
    const fix = <T extends { key: string; rect: { left: number; top: number; right: number; bottom: number } }>(x: T): T => { const r = drawn.get(x.key); return { ...x, ...(r ? { rect: r } : {}), ...(immovable(x.key) ? { immovable: true } : {}) } }
    const entities = session.entities.map(fix)
    return { ...session, entities, siblings: session.siblings.map(fix), bbox: { left: Math.min(...entities.map(e => e.rect.left)), top: Math.min(...entities.map(e => e.rect.top)), right: Math.max(...entities.map(e => e.rect.right)), bottom: Math.max(...entities.map(e => e.rect.bottom)) } }
  }
  /** One live frame: the moved set's elements at Δ, each pushed project's elements at its push — CSS only, no render. */
  const liveFrame = (g: Gesture) => {
    const live = g.live!, tree = g.tree!, s = g.session!, plan = g.plan!
    const subtreeOf = (key: string) => { let keys = live.subtree.get(key); if (!keys) { keys = new Set(); const walkKeys = (items: LayoutItem[]) => { for (const it of items) { keys!.add(it.key); if (it.children) walkKeys(it.children) } }; walkKeys(selectItems(tree, [key])); live.subtree.set(key, keys) } return keys }
    const next = new Map<Element, string>()
    const place = (key: string, d: Point) => { const value = `${d.x}px ${d.y}px`; for (const k of subtreeOf(key)) for (const el of live.byKey.get(k) ?? []) next.set(el, value) }
    const entityKeys = new Set(s.entities.map(e => e.key))
    // Pushed siblings and grown containers first…
    // 201: a container that only GREW keeps its content where it is: its own outline, header and handles take its new origin,
    // never its members (a project re-fitting 3 px moved every group in it). A pushed one carries its subtree.
    const own = (key: string, d: Point) => { const value = `${d.x}px ${d.y}px`; for (const el of live.byKey.get(key) ?? []) next.set(el, value) }
    for (const [key, d] of plan.offsets) if (!entityKeys.has(key)) (plan.carried.has(key) ? place : own)(key, d)
    // …then the dragged set, so an entity card inside a grown group wins its own Δ, not the group's. No transition on it.
    for (const e of s.entities) { place(e.key, plan.delta); if (!live.subjects.has(live.byKey.get(e.key)?.[0] as Element)) for (const k of subtreeOf(e.key)) for (const el of live.byKey.get(k) ?? []) if (!live.subjects.has(el)) { live.subjects.add(el); el.classList.add('home-move-subject') } }
    const refused = plan.refused
    if (refused !== !!live.refused) { live.refused = refused; if (refused) g.svg.setAttribute('data-move-refused', ''); else g.svg.removeAttribute('data-move-refused') }
    // Write only what changed. A pushed element glides (150 ms); the dragged set tracks the pointer with no transition.
    for (const [el, value] of next) if (live.offset.get(el) !== value) { const e2 = el as SVGElement; if (!live.subjects.has(el)) { if (e2.style.transition !== 'translate 150ms ease-out') e2.style.transition = 'translate 150ms ease-out' } else if (e2.style.transition) e2.style.transition = ''; e2.style.translate = value }
    for (const el of live.offset.keys()) if (!next.has(el)) { (el as SVGElement).style.translate = ''; if ((el as SVGElement).style.transition) (el as SVGElement).style.transition = '' }
    live.offset = next
    // 201: a container the drop grows is DRAWN at its landing size mid-gesture — its outline (and so the drop-target
    // highlight) and its selection handles, from the one plan the drop commits. Offsets alone kept the press size: the
    // founder's "smaller contour, sometimes outside the group". CSS only (width/height, a handle's translate), no render.
    const sized = new Map<Element, string>()
    for (const [key, r] of plan.boxes) {
      const b = plan.pressBoxes.get(key); if (!b) continue
      const dw = (r.right - r.left) - (b.right - b.left), dh = (r.bottom - r.top) - (b.bottom - b.top)
      if (Math.abs(dw) < 1e-6 && Math.abs(dh) < 1e-6) continue
      for (const el of live.byKey.get(key) ?? []) {
        if (el.classList.contains('home-container-boundary')) sized.set(el, `${r.right - r.left}px ${r.bottom - r.top}px`)
        if (el.classList.contains('home-container-grip')) for (const glyph of el.querySelectorAll('.home-container-grip-glyph')) {
          const h = glyph.getAttribute('data-handle') ?? ''
          sized.set(glyph, `${h.includes('e') ? dw : h === 'n' || h === 's' ? dw / 2 : 0}px ${h.includes('s') ? dh : h === 'e' || h === 'w' ? dh / 2 : 0}px`)
        }
      }
    }
    for (const [el, value] of sized) if (live.sized.get(el) !== value) {
      const e2 = el as SVGElement, [a, c] = value.split(' ')
      if (el.classList.contains('home-container-boundary')) { e2.style.width = a; e2.style.height = c } else e2.style.translate = value
    }
    for (const el of live.sized.keys()) if (!sized.has(el)) clearSized(el)
    live.sized = sized
    const targetEl = g.target ? (live.byKey.get(g.target) ?? []).find(el => el.classList.contains('home-container-boundary')) : undefined
    for (const el of g.svg.querySelectorAll('[data-drop-target]')) if (el !== targetEl) el.removeAttribute('data-drop-target')
    if (targetEl && !targetEl.hasAttribute('data-drop-target')) targetEl.setAttribute('data-drop-target', '')
    // The ghost re-renders only when what it shows changes (the readout rounds to whole units).
    const why = plan.refused ? 'the canvas edge' : ''
    // 368/458: a project that would overlap a PINNED one lands beside it; the readout names what it keeps clear of.
    const clearOf = plan.clearOf?.length ? ` · lands clear of ${plan.clearOf.map(nameOf).join(', ')} (pinned)` : ''
    // 458: the readout says what the drop moves (the projects it nudges along the drag).
    const nudges = s.entities.every(e => e.kind === 'project') ? [...plan.carried].filter(k => isProjectKey(k) && !entityKeys.has(k)) : []
    const moves = nudges.length ? ` · moves ${nudges.map(nameOf).join(', ')}` : ''
    const readout = (g.frame?.readout ?? '') + (why ? ` · stopped: ${why}` : '') + clearOf + moves, guides = JSON.stringify(g.frame?.guides ?? [])
    if (readout !== live.readout || guides !== live.guides || moveStore.get()?.target !== g.target) {
      live.readout = readout; live.guides = guides
      moveStore.set({ keys: g.keys, delta: g.plan?.delta ?? g.delta ?? { x: 0, y: 0 }, ghost: g.ghost ?? [], guides: g.frame?.guides, readout, target: g.target })
    }
  }
  /** The committed layout (drop) or the original (cancel) is drawn: remove the live offsets. */
  const clearLive = useRef<LiveMove | undefined>(undefined)
  const clearLiveNow = () => {
    const live = clearLive.current; if (!live) return; clearLive.current = undefined
    for (const el of live.offset.keys()) (el as SVGElement).style.translate = ''
    for (const el of live.sized.keys()) clearSized(el)
    for (const el of live.subjects) el.classList.remove('home-move-subject')
    // A drop past the edge landed at the edge: animate from where it was let go, so the bounce is seen, not a jump.
    const b = live.bounce
    if (b) for (const el of live.subjects) (el as SVGElement).animate?.([{ translate: `${b.x}px ${b.y}px` }, { translate: '0px 0px' }], { duration: 150, easing: 'ease-out' })
  }
  useLayoutEffect(clearLiveNow)
  /** §13 drop: the moved set lands exactly at base + Δ; overlapped siblings step aside minimally; both become placed. */
  /** The content edge (settle's minimum) of a parent container, by key: a card sits no further left/up than this. */
  const contentEdgeOf = (tree: LayoutTree, parentKey?: string): { minLeft?: number; minTop?: number } => {
    if (!parentKey) return {}
    const p = selectItems(tree, [parentKey])[0]
    return p ? contentEdge(p) : {}
  }
  /** 228: a move gesture's container boxes at the press — its `base` is frozen for the whole gesture, so they are computed
   *  once (per model: a poll mid-gesture re-derives them), not once per container per pointer frame. */
  const pressBoxesOf = (g: Gesture) => (g.pressBoxes?.raw === raw ? g.pressBoxes : (g.pressBoxes = { raw, boxes: homeContainerBoxes(raw, g.base) })).boxes
  const dropMove = (base: HomeLayout, tree: LayoutTree, session: MoveSession, wanted: Point, target?: string, planOnly = false, atPress?: Map<string, LayoutRect>): MovePlan => {
    // Every container box at the press, from ONE arrange of `base` (a gesture passes the set it computed once: 228).
    const pressBoxOf = (key: string) => (atPress ??= homeContainerBoxes(raw, base)).get(key)
    // 458 (PM ruling, founder 22 Oct: "I can't move the lower ones up"): a project dropped onto another lands WHERE IT WAS DROPPED
    // and the neighbours it covers make way along the drag (`displacedAt`), as cards and groups do. It reverses 368's rule
    // ("a dragged project never moves another": it landed at the nearest free spot, up to 500 px from the pointer). A pinned
    // or locked neighbour (`immovable`) still never moves: only against those does the drop land at the nearest clear spot.
    const projects = session.entities.every(x => x.kind === 'project')
    const fixedSiblings = projects ? session.siblings.filter(x => x.immovable) : []
    const clear = projects && fixedSiblings.length ? clearOfProjects(session.entities.map(x => x.rect), fixedSiblings, wanted) : undefined
    // GAPS 17 (2): the ghost is drawn AT the landing. A card entity cannot go left of / above its group's header (settle
    // enforces this at commit, so the preview must show it too, or the drop would appear to snap). A CONTAINER entity
    // (group/project) has no such floor — it moves freely and may touch its neighbours. `refused` when the clamp bites.
    const floor = session.entities.reduce((m, x) => {
      const edge = contentEdgeOf(tree, x.parent) // cards inside a group, a group inside a project — never a project (no parent)
      return { x: edge.minLeft === undefined ? m.x : Math.max(m.x, edge.minLeft - x.rect.left), y: edge.minTop === undefined ? m.y : Math.max(m.y, edge.minTop - x.rect.top) }
    }, { x: -Infinity, y: -Infinity })
    const wantD = clear?.delta ?? wanted
    let delta = { x: Math.max(wantD.x, floor.x), y: Math.max(wantD.y, floor.y) }
    const movedAt = (d: Point) => session.entities.map(x => ({ left: x.rect.left + d.x, top: x.rect.top + d.y, right: x.rect.right + d.x, bottom: x.rect.bottom + d.y }))
    // Cards and groups follow the same rule: what the drop overlaps is pushed along the drag by the overlap, never the
    // shortest way back against it (a card pushed up into the path of the rest of the selection gets stacked on it).
    // What the drop overlaps steps aside along the drag (its shortest way among the drag's directions), per parent.
    // Per parent: a card is inside its group, it does not collide with it (a mixed set of a group and a loose card).
    // 458: for projects, the pinned neighbours stand fixed with the dropped set, so a nudged one steps around them too.
    const displacedAt = (d: Point, moved: LayoutRect[]) => projects ? resolveOverlaps([...moved, ...fixedSiblings.map(x => x.rect)], session.siblings.filter(x => !x.immovable), undefined, dragDirections(d)) : new Map([...new Set(session.entities.map(x => x.parent))].flatMap(parent =>
      [...resolveOverlaps(session.entities.flatMap((x, i) => x.parent === parent ? [moved[i]] : []), session.siblings.filter(x => x.parent === parent), undefined, dragDirections(d))]))
    // 194 rule 1 (founder: "moving a lead card in the group just increases the group horizontal size"): cards dropped
    // inside their own group never resize it. The siblings they push stay inside the group's interior; a push that
    // can't, stops the dragged cards at contact (as a project push does). Only a drop past the group's edge grows it.
    const home = session.entities[0]?.parent, inGroup = !target && !projects && !!home?.startsWith('header:["group"') && session.entities.every(x => x.parent === home)
    const groupBox = inGroup ? pressBoxOf(home!) : undefined
    const interior = groupBox && { left: groupBox.left + TREE_GAPS.cardPad, top: groupBox.top, right: groupBox.right - TREE_GAPS.cardPad, bottom: groupBox.bottom - TREE_GAPS.cardPad }
    const within = (r: LayoutRect) => !!interior && r.left >= interior.left - 1e-6 && r.right <= interior.right + 1e-6 && r.top >= interior.top - 1e-6 && r.bottom <= interior.bottom + 1e-6
    const siblingRect = new Map(session.siblings.map(x => [x.key, x.rect]))
    const staysIn = (d: Point) => { const moved = movedAt(d); return [...displacedAt(d, moved)].every(([k, p]) => { const r = siblingRect.get(k); return !r || within({ left: r.left + p.x, top: r.top + p.y, right: r.right + p.x, bottom: r.bottom + p.y }) }) }
    const dropInside = !!interior && movedAt(delta).every(within)
    if (dropInside && !staysIn(delta)) {
      let lo = 0, hi = 1
      for (let i = 0; i < 16; i++) { const t = (lo + hi) / 2; if (staysIn({ x: delta.x * t, y: delta.y * t })) lo = t; else hi = t }
      delta = { x: delta.x * lo, y: delta.y * lo }
    }
    const movedRects = movedAt(delta), displaced = displacedAt(delta, movedRects)
    const placements = translate(selectItems(tree, session.entities.map(x => x.key)), delta.x, delta.y)
    // A dropped/pushed CONTAINER stays put so settle never pulls it back; a pushed CARD stays automatic so settle reflows it around
    // the manual dropped cards instead of shoving a dropped card aside (r3, §30.3). 240B: what the human dropped is manual; a
    // container the drop pushed or held is `pushed` (held by the render, not a pin for the next Arrange: 235c r4's rule).
    const isContainer = (key: string) => !!selectItems(tree, [key])[0]?.children
    const heldOf = (keys: Iterable<string>) => [...keys].filter(k => !entityKeys.has(k) && isContainer(k))
    // A pushed container carries its subtree, minus what this drop moved: a card leaving it lands where it was dropped.
    // A member already pushed by an earlier pass keeps that push on top of the carry (r3: overwriting it put the member
    // back over a selected card, and settling then stacked the selected card away — §30.3).
    const entityKeys = new Set(session.entities.map(x => x.key))
    const carry = (key: string, d: Point, into: Placements) => { for (const [k, p] of Object.entries(translate(selectItems(tree, [key]), d.x, d.y))) if (!entityKeys.has(k)) into[k] = p }
    for (const [key, d] of displaced) carry(key, d, placements)
    const placed = new Set([...session.entities.map(x => x.key), ...displaced.keys()])
    // Positions come from the tree's drawn anchors (settled drift materialised by the write), so nothing else moves on drop.
    // planOnly (per-frame preview): skip every layout write — the offsets come from `planned`/`displaced` alone (GAPS 17 perf).
    let next = planOnly ? base : markPushed(applyToHomeLayout(base, tree, placements, { sizes: 'keep' }, entityKeys), heldOf(placed))
    // Up the tree: a parent that grew (a card or group landed at its edge, or siblings were pushed out) moves its own
    // overlapped siblings along the drag, level by level, so settling finds nothing left to push after the drop.
    // Everything is planned in the press frame — boxes as drawn at the press, grown by what lands in them. (Measured through
    // settling mid-plan, an overlapped container has already been stacked away: the founder's "pops down 800 px".)
    const parentOf = new Map<string, string | undefined>()
    const index = (items: LayoutItem[], parent?: string) => { for (const item of items) { parentOf.set(item.key, parent); if (item.children) index(item.children, item.key) } }
    index(tree.items)
    const dirs = dragDirections(delta), gap = MOVE_GAP.container
    const shiftBy = (r: LayoutRect, d: Point): LayoutRect => ({ left: r.left + d.x, right: r.right + d.x, top: r.top + d.y, bottom: r.bottom + d.y })
    const boxAtPress = pressBoxOf
    /** Where a key ends up: planned (a grown container), moved (an entity), pushed, or where it was. */
    const planned = new Map<string, LayoutRect>()
    const finalRect = (item: LayoutItem): LayoutRect => {
      const p = planned.get(item.key); if (p) return p
      const at = item.children ? boxAtPress(item.key) ?? item.rect : item.rect
      const i = session.entities.findIndex(x => x.key === item.key)
      if (i >= 0) return item.children ? shiftBy(at, delta) : movedRects[i]
      const d = displaced.get(item.key)
      return d ? shiftBy(at, d) : at
    }
    const grow = (key: string): LayoutRect | undefined => {
      const box = boxAtPress(key), item = selectItems(tree, [key])[0]
      if (!box || !item) return box
      const kids = (item.children ?? []).filter(c => !c.hidden)
      // Re-parented cards count toward the group they join, not the one they leave (the membership change lands a poll later).
      const joining = target === key ? movedRects : []
      if (!kids.length && !joining.length) return box
      const now = [...kids.filter(c => !(target && entityKeys.has(c.key))).map(finalRect), ...joining]
      if (!now.length) return box
      // 201: the grown box is drawn the way the engine draws it (home-containers): the content plus the container's own
      // padding (a group's cardPad, a project's padding), out to at least the box at the press (a saved or wide size), and
      // the header's left edge. A padding measured at the press was the leads BAND's (664 px to its far end on the founder's
      // layout) and grew Leads by the whole drag while the card landed inside it.
      const pad = item.kind === 'group' ? TREE_GAPS.cardPad : TREE_GAPS.padding
      return { left: Math.min(item.head?.left ?? box.left, ...now.map(r => r.left - pad)), top: box.top, right: Math.max(box.right, ...now.map(r => r.right + pad)), bottom: Math.max(box.bottom, ...now.map(r => r.bottom + pad)) }
    }
    const cost = (m: Map<string, Point>) => [...m.values()].reduce((t, d) => t + Math.abs(d.x) + Math.abs(d.y), 0)
    let level = target ? new Set([target]) : new Set([...placed].map(k => parentOf.get(k)).filter((k): k is string => !!k))
    for (let depth = 0; level.size && depth < 4; depth++) {
      const grown = [...level].map(k => ({ key: k, parent: parentOf.get(k), rect: grow(k) })).filter((g): g is { key: string; parent: string | undefined; rect: LayoutRect } => !!g.rect)
      const around = startMove(tree.items, grown.map(g => g.key))
      if (!around || !grown.length) break
      // Parents of one selection that grew into each other (founder on 157: stacked groups, cards from both dragged): the one
      // ahead along the drag steps on by the overlap, carrying its unselected members only — the selected cards stay where
      // they were dropped. One pass per drag direction; the smaller total push wins. Only a real overlap pushes, and only
      // between siblings: a project contains its groups, it does not collide with them.
      const pass = (dir: 'right' | 'down' | 'left' | 'up') => {
        const lead = (r: LayoutRect) => dir === 'down' ? r.top : dir === 'up' ? -r.bottom : dir === 'right' ? r.left : -r.right
        const fixed: Array<LayoutRect & { parent?: string }> = [], out = new Map<string, Point>()
        for (const g of grown.toSorted((a, b) => lead(a.rect) - lead(b.rect))) {
          let r = g.rect
          for (let guard = 0; guard <= fixed.length; guard++) {
            const hits = fixed.filter(f => f.parent === g.parent && Math.min(f.right, r.right) - Math.max(f.left, r.left) > .01 && Math.min(f.bottom, r.bottom) - Math.max(f.top, r.top) > .01)
            if (!hits.length) break
            const step = dir === 'down' ? Math.max(...hits.map(f => f.bottom + gap - r.top)) : dir === 'up' ? -Math.max(...hits.map(f => r.bottom + gap - f.top)) : dir === 'right' ? Math.max(...hits.map(f => f.right + gap - r.left)) : -Math.max(...hits.map(f => r.right + gap - f.left))
            r = dir === 'down' || dir === 'up' ? { ...r, top: r.top + step, bottom: r.bottom + step } : { ...r, left: r.left + step, right: r.right + step }
          }
          if (r !== g.rect) out.set(g.key, { x: r.left - g.rect.left, y: r.top - g.rect.top })
          fixed.push({ ...r, parent: g.parent })
        }
        return out
      }
      const between = grown.length > 1 ? dirs.map(pass).sort((a, b) => cost(a) - cost(b))[0] ?? new Map<string, Point>() : new Map<string, Point>()
      for (const g of grown) { const d = between.get(g.key); planned.set(g.key, d ? shiftBy(g.rect, d) : g.rect) }
      // Siblings where they stood at the press, plus any push this drop already gave them.
      // 313: a hand-placed project that a grown parent runs into is pushed down only — it keeps its x (266c ruling); the
      // live frame draws this same plan, so the preview shows it going down too.
      const siblings = around.siblings.map(sib => { const item = selectItems(tree, [sib.key])[0]; return { ...sib, rect: item ? finalRect(item) : sib.rect, ...(sib.kind === 'project' && base.positions[sib.key]?.manual === true ? { downOnly: true } : {}) } })
      const pushed = resolveOverlaps(grown.map(g => planned.get(g.key)!), siblings, undefined, dirs)
      for (const [key, d] of between) pushed.set(key, d)
      for (const [key, d] of pushed) { if (!between.has(key)) { const item = selectItems(tree, [key])[0]; if (item) planned.set(key, shiftBy(item.children ? boxAtPress(key) ?? item.rect : item.rect, d)) } }
      // The grown parents keep their place too: settling places user-placed containers first and would otherwise push
      // an automatic one that now touches a sibling it just displaced.
      if (!planOnly) { const t = homeLayoutTree(raw, { ...next, frozen: true }); next = markPushed(applyToHomeLayout(next, t, Object.fromEntries(grown.map(g => [g.key, translate(selectItems(t, [g.key]), 0, 0)[g.key]]).filter(([, p]) => p)), { sizes: 'keep' }), heldOf(grown.map(g => g.key))) }
      if (pushed.size) {
        const more: Placements = {}
        for (const [key, d] of pushed) carry(key, d, more)
        // Placements are relative to the tree's anchors; the layout already carries this drop's own moves, so apply on top.
        if (!planOnly) next = markPushed(applyToHomeLayout(next, homeLayoutTree(raw, { ...next, frozen: true }), more, { sizes: 'keep' }), heldOf(pushed.keys()))
        for (const k of pushed.keys()) displaced.set(k, pushed.get(k)!)
      }
      // A parent that grew still has to fit among its own siblings, pushes or not.
      level = new Set([...level].map(k => parentOf.get(k)).filter((k): k is string => !!k))
    }
    // r3 (Daniel §30.3/§30.5): a group pushed as a container carries its unselected cards by the container delta, but its
    // selected cards rode the (larger) drag delta — where those two deltas differ the cards overlap, and settle would shove
    // the selected one aside. Keep every selected card fixed and step its group's other members along the drag around it.
    for (const parent of new Set(session.entities.map(x => x.parent).filter((k): k is string => !!k))) {
      const item = selectItems(tree, [parent])[0]; if (!item?.children) continue
      // Post-drop rect of a child, computed analytically (works with planOnly, no layout read): moved by the drag,
      // its accumulated displacement, or its planned box.
      const fixed = item.children.filter(c => entityKeys.has(c.key)).map(finalRect)
      const others = item.children.filter(c => !entityKeys.has(c.key) && !c.hidden).map(c => ({ key: c.key, kind: c.kind, rect: finalRect(c), parent }))
      if (!fixed.length || !others.length) continue
      const stepped = resolveOverlaps(fixed, others, undefined, dragDirections(delta))
      if (!stepped.size) continue
      const more: Placements = {}
      for (const [key, d] of stepped) { for (const k of Object.keys(translate(selectItems(tree, [key]), 0, 0))) { const prior = displaced.get(k) ?? { x: 0, y: 0 }; const total = { x: prior.x + d.x, y: prior.y + d.y }; more[k] = translate(selectItems(tree, [k]), total.x, total.y)[k]; displaced.set(k, total); const pl = planned.get(k); if (pl) planned.set(k, shiftBy(pl, d)) } }
      if (!planOnly) next = markPushed(applyToHomeLayout(next, homeLayoutTree(raw, { ...next, frozen: true }), more, { sizes: 'keep' }), heldOf(stepped.keys()))
    }
    // r6: the offset of every key from its press position — entities by the (edge-clamped) delta, pushed things by their
    // displacement, grown containers by how far their origin moved. The live frame and the commit both read this, so the
    // preview is exactly what lands (GAPS 17).
    const offsets = new Map<string, Point>()
    const put = (k: string, d: Point) => offsets.set(k, { x: d.x || 0, y: d.y || 0 })
    for (const e of session.entities) put(e.key, delta)
    for (const [k, d] of displaced) if (!offsets.has(k)) put(k, d)
    for (const [k, r] of planned) { const b = boxAtPress(k); if (b && !session.entities.some(e => e.key === k)) { const o = { x: r.left - b.left, y: r.top - b.top }; if (o.x || o.y || !offsets.has(k)) put(k, o) } }
    const { frozen: _frozen, ...out } = next
    const pressBoxes = new Map([...planned.keys()].flatMap(k => { const b = boxAtPress(k); return b ? [[k, b] as [string, LayoutRect]] : [] }))
    return { layout: out, displaced: displaced.size, delta, offsets, refused: Math.abs(delta.x - wantD.x) > .5 || Math.abs(delta.y - wantD.y) > .5, ...(clear?.clearOf.length ? { clearOf: clear.clearOf } : {}), boxes: planned, pressBoxes, carried: new Set([...session.entities.map(e => e.key), ...displaced.keys()]) }
  }
  /** §13 re-parenting target: cards only (any mix of their groups, one project), pointer inside the body of an expanded
   *  group that none of them belongs to; never Leads. */
  const dropTargetOf = (g: Gesture, at: Point): string | undefined => {
    const s = g.session
    if (!s || !g.tree || !s.entities.every(x => x.kind === 'agent')) return undefined
    const parents = new Set(s.entities.map(x => x.parent))
    if ([...parents].some(p => !p || p.includes('::@leadership'))) return undefined
    const projects = new Set([...parents].map(p => g.tree!.items.find(item => item.children?.some(c => c.key === p))?.key))
    if (projects.size !== 1) return undefined
    const project = g.tree.items.find(item => item.key === [...projects][0])
    const hit = groupBodyAt(project, at)
    // "Another container": a drop over one of the set's own groups keeps every card in its group.
    return hit && !parents.has(hit.key) ? hit.key : undefined
  }
  /** The human name of a layout key, for refusal reasons. */
  const nameOf = (key: string): string => homeContainers(model, layout.current!.sizes).find(c => c.key === key)?.title ?? raw.nodes.find(n => nodeLayoutKey(n) === key)?.title ?? 'this'
  /** Anchored for the engine: a manual position, or an Inspector pin / lock (§4.1). */
  function pinnedOf(key: string): boolean { return layout.current!.positions[key]?.manual === true || isPinnedByConstraint(key) }
  /** 331: an Arrange is the one moment a group's slot is set. Every group (an all-asleep one too) gets a slot sized for its
   *  7-day busiest moment (`group-slots`), and groups whose saved anchor went stale while hidden are packed into their project.
   *  Without `slotModel` (tests, callers without the fold) the Arrange is the release268 one. */
  /** 331 r2: a group's slot (never the reserved cell) is resized by whole cells. */
  const slotted = (key: string) => !!layout.current!.slots?.[key] && !key.endsWith('::@reserve"]')
  const slotResize = (key: string, width: number, height: number): { layout: HomeLayout; label: string } | undefined => {
    const slot = layout.current!.slots![key], next = resizedSlot(slot, width, height, key.includes('::@leadership"]'))
    if (next.cols === slot.cols && next.rows === slot.rows) return undefined
    return { layout: { ...layout.current!, slots: { ...layout.current!.slots, [key]: next } }, label: `${next.cols * next.rows} ${next.cols * next.rows === 1 ? 'card' : 'cards'} (${next.cols} × ${next.rows})` }
  }
  /** A2 r3 (Codex r2 FAIL 1; "+N more" only when the room does not hold every card): an Arrange is planned with every slot
   *  holding every card. When that packing does not fit the visible map at the readable floor (`result.readable`), the slots
   *  are fitted to a room that tightens step by step (`ROOM_SQUEEZE`) until it does: measured on the real packing, never
   *  estimated ahead of it. A map that fits costs nothing more. */
  const toRoom = <T extends { result: { readable: boolean } }>(run: (squeeze?: number) => T): T => {
    let done = run()
    for (const squeeze of ROOM_SQUEEZE) { if (done.result.readable) break; done = run(squeeze) }
    return done
  }
  /** r6: `only` (project keys): an Arrange of selected projects plans and allocates slots for those projects alone; every
   *  other project keeps its slots, anchors and manual flags as they are. */
  /** A2: `from`, the document to plan on (the first open plans on the authored defaults, not yet written). */
  /** A2 r3: `squeeze`, set only by `toRoom` when the full slots do not fit the room: the slots are fitted to the room at the
   *  readable floor scaled by it (`fitSlotsToRoom`). Unset: every slot holds every card its group draws. */
  function withSlots(only?: ReadonlySet<string>, area?: LayoutViewport, from: HomeLayout = layout.current!, byUrgency = false, squeeze?: number): { raw: HomeMapModel; base: HomeLayout } {
    if (!options.slotModel) return { raw, base: from }
    const widthOf = (n: HomeMapNode) => cardWidthOf({ ...n, cellWidth: undefined }, isLeadCard(n))
    if (arrangeSeam.before368) {
      const slots = arrangeSeam.before368(options.slotModel(from.slots, true), from, widthOf, (group, project) => heldOf(group) || heldOf(project))
      return { raw: options.slotModel(slots, true), base: releaseStaleGroups({ ...from, slots }, new Set(raw.groups.filter(g => g.kind === 'group').map(g => headerLayoutKey('group', g.key))), from.slots) }
    }
    // 368 (founder, 8 Oct: "I kinda liked the old arrange better though, it made things more compact"): planned on the map
    // without slots and without its all-asleep groups, so a slot is what the group draws now and a group nobody is awake in
    // takes no room (`chooseSlots`).
    // A2 (358, A1 findings 1 and 6): with the area Arrange packs for, each slot holds every card its group draws unless the map's
    // room at the readable floor cannot (`fitSlotsToRoom`), and a project alone on the map shapes its slots to the view.
    const plan = options.slotModel(undefined, false), lone = plan.groups.filter(g => g.kind === 'project' && plan.groups.some(h => h.kind === 'group' && h.projectKey === g.key)).length === 1
    // A2 r3 (Codex r2 FAIL 1): the room is applied only when `toRoom` measured that the full slots do not fit it (an estimate of
    // the room shrank a slot on a map that fitted at .47, and one arrival then re-laid it 266 px).
    const fit = area && area.width > 0 && area.height > 0 ? { ...(squeeze !== undefined ? { room: { width: area.width / SLOT_ROOM_ZOOM * squeeze, height: area.height / SLOT_ROOM_ZOOM * squeeze } } : {}), ...(lone ? { aspect: area.width / area.height } : {}) } : {}
    const planned = chooseSlots(plan, from, widthOf, (group, project) => heldOf(group) || heldOf(project), fit)
    const projectOfSlot = (key: string) => { try { return String(JSON.parse(key.slice('header:'.length))[1]).split('::')[0] } catch { return '' } }
    const projectOfHeader = (key: string | undefined) => { try { return key ? String(JSON.parse(key.slice('header:'.length))[1]) : '' } catch { return '' } }
    const chosen = only ? { ...Object.fromEntries(Object.entries(from.slots ?? {}).filter(([k]) => !only.has(projectOfSlot(k)))), ...Object.fromEntries(Object.entries(planned).filter(([k]) => only.has(projectOfSlot(k)))) } : planned
    // A2 (358, A1 finding 5): an explicit Arrange seats each group most urgent first before it packs, so the cards are drawn
    // where the saved cells say (`occupied` then records the same cells).
    const slots = byUrgency ? withSlotOccupancy(options.slotModel(chosen, false), { ...from, slots: chosen }, true).slots ?? chosen : chosen
    const slotted = options.slotModel(slots, false)
    const drawn = new Set(raw.groups.filter(g => g.kind === 'group').map(g => headerLayoutKey('group', g.key)))
    // A group this Arrange does not draw (everyone in it asleep) keeps no anchor, nor do its cards: when it wakes it is given a
    // place in free room (`withPlacedGroups`). Its old anchor is where an earlier Arrange drew it, now under the groups this
    // one packs there. A held (pinned or locked) project's groups keep theirs: Arrange leaves its interior.
    const kept = new Set(slotted.groups.filter(g => g.kind === 'group').map(g => headerLayoutKey('group', g.key))), cardsHere = new Set(slotted.nodes.map(nodeLayoutKey))
    const gone = (key: string, e: HomeLayout['positions'][string]) => (!only || only.has(projectOfHeader(e.parents[0]))) && !heldOf(e.parents[0] ?? '') && (key.startsWith('header:["group",') ? !kept.has(key) && !heldOf(key) : key.startsWith('node:') && !cardsHere.has(key) && !!e.parents[1]?.startsWith('header:["group",') && !kept.has(e.parents[1]))
    const positions = Object.fromEntries(Object.entries(from.positions).filter(([key, e]) => !gone(key, e)))
    const released = releaseStaleGroups({ ...from, positions, slots }, drawn, from.slots)
    if (!only) return { raw: slotted, base: released }
    return { raw: slotted, base: { ...released, positions: Object.fromEntries(Object.entries(released.positions).map(([k, e]) => [k, only.has(projectOfHeader(k.startsWith('header:["project",') ? k : e.parents[0])) ? e : positions[k] ?? e])) } }
  }
  /** 331 r3: an Arrange saves where its slotted cards sit in the same write (the drawn model under the new slots), so the next
   *  render's membership pass finds nothing to write and an Arrange stays one write. */
  function occupied(arranged: HomeLayout, byUrgency = false): HomeLayout {
    if (!options.slotModel || !arranged.slots) return arranged
    const drawnNow = options.slotModel(arranged.slots, false), next = withSlotOccupancy(drawnNow, arranged, byUrgency), g = next.geometry
    if (!g || arrangeSeam.before368) return next
    // 368: a group this Arrange no longer draws (all asleep: it had a slot, now it takes no room) is not a departure: the box
    // it was last drawn at must not become a ghost that holds its old room. An Arrange ends every ghost (216c).
    const kept = new Set(drawnNow.groups.filter(h => h.kind === 'group').map(h => headerLayoutKey('group', h.key))), isGroup = (k: string) => k.startsWith('header:["group",')
    const { ghosts: _ghosts, ...rest } = g
    return { ...next, geometry: { ...rest, containers: g.containers.filter(c => c.kind !== 'group' || kept.has(c.key)), groups: Object.fromEntries(Object.entries(g.groups).filter(([k]) => !isGroup(k) || kept.has(k))), nodes: Object.fromEntries(Object.entries(g.nodes).filter(([k]) => !!next.positions[k])) } }
  }
  /** 266c: what an explicit Arrange never refits: Inspector pins and locks (a hand placement alone is refitted in place). */
  function heldOf(key: string): boolean { return isPinnedByConstraint(key) || isLockedByConstraint(key) }
  const api = {
    /** 329 r2: a press or key anywhere in this map (HomeActivityMap's shell): it becomes the layout writer. */
    claimWriter,
    selectContainer: (key: string) => setSelectedKeys(new Set([key])),
    /** A whole set at once (hr-live-2 §6: a header count picks its N agents); `add` keeps the current selection (⌘). */
    selectKeys: (keys: Iterable<string>, add = false) => setSelectedKeys(previous => new Set(add ? [...previous, ...keys] : keys)),
    clearSelection: () => setSelectedKeys(new Set()),
    /** Keyboard resize: the same resize as dragging the grip (the engine clamps to the minimum), written once. */
    resizeContainer: (sizeKey: string, width: number, height: number, push = false) => {
      const key = sizeKey.replace(/:(expanded|collapsed)$/, '')
      if (isLockedByConstraint(key)) { reportLockedRefusal(key, nameOf(key), 'resize'); return }
      const drawn = homeContainers(homeCompress(arrangeHome(raw, structuredClone(layout.current!)), layout.current!).model, layout.current!.sizes).find(c => c.key === key)
      // 331 r2: a slot resizes by whole cells from the keyboard too (one write per step that changes a cell count).
      if (slotted(key)) {
        // A key press asks for a few px; a slot steps one whole cell in that direction (a column or a row).
        const slot = layout.current!.slots![key], b = drawn ? { w: drawn.right - drawn.left, h: drawn.bottom - drawn.top } : undefined
        const step = (want: number, now: number | undefined) => now === undefined ? 0 : want > now + .5 ? 1 : want < now - .5 ? -1 : 0
        const cell = slotBox(0, 0, { cols: 1, rows: 1, cellW: slotCellWidth(slot) })
        const next = slotResize(key, (cell.right - cell.left) + (slot.cols - 1 + step(width, b?.w)) * (slotCellWidth(slot) + SLOT_GAP), (cell.bottom - cell.top) + (slot.rows - 1 + step(height, b?.h)) * SLOT_ROW)
        if (next) commit(next.layout, { message: `Resized ${nameOf(key)} to ${next.label}`, cause: 'user-resize', keys: [key] }); return
      }
      // 194: a group stops at its cards from the keyboard too; ⌥ pushes them in. One write per step.
      const plan = drawn && planGroupResize(raw, layout.current!, homeLayoutTree(raw, layout.current!, pinnedOf), key, { left: drawn.left, top: drawn.top, right: drawn.left + width, bottom: drawn.top + height }, 'se', push)
      if (plan) { commit(pinPushed(plan.layout, key), { message: plan.mode === 'push' && plan.moved ? `Resized ${nameOf(key)} · pushed ${plan.moved} in` : `Resized ${nameOf(key)}`, cause: 'user-resize', keys: [key] }); return }
      if (drawn) commit(pinPushed(reflowHomeContainer(raw, layout.current!, homeLayoutTree(raw, layout.current!, pinnedOf), key, { right: drawn.left + width, bottom: drawn.top + height }).layout, key), { message: `Resized ${nameOf(key)}`, cause: 'user-resize', keys: [key] })
    },
    /** 200: a new agent's card goes exactly where it was added — a manual anchor, saved like a dropped card, written before
     *  the agent arrives so the arrival draws there (a saved anchor wins over a free slot; membership repacks keep manual
     *  children). Not an undo step (PM ruling 25 Sep): the agent is a real process, so undo never touches it; the card's
     *  later moves are ordinary undo steps. The notice says how to take it back (close it from its card). */
    placeNewCard: (paneId: string, at: Point, parents: string[]) => {
      const key = `node:${JSON.stringify(['pane', paneId])}`
      const anchor = { x: Math.round(at.x), y: Math.round(at.y), parents, manual: true, w: 0 } // 209 r3: not drawn yet, its centre is the drop point (`anchoredCardX`)
      // 329: into the document (user-add-agent, through the guard), every undo snapshot and every map's gesture in progress
      // (a drop or Esc keeps it), saved.
      layoutStore.place(key, anchor, mount.current!, titleOf)
      redraw(n => n + 1)
      return key
    },
    /** 200: where Add agent files a card at `at` — the drop rule (`groupBodyAt`) on the tree a drag started now would
     *  build; cached per layout write so the ghost can ask on every pointer move. */
    joinTargetAt: (at: Point): JoinHit => {
      let cached = joinTree.current
      if (!cached || cached.layout !== layout.current || cached.raw !== raw) cached = joinTree.current = { layout: layout.current!, raw, tree: homeLayoutTree(raw, layout.current!, pinnedOf) }
      return joinHitAt(cached.tree, at)
    },
    /** 200: an agent was started from the map — the notice (no Undo button), and the next undo only repeats it. */
    agentStarted: (message = AGENT_STARTED_NOTICE) => { agentAdded.current = true; setLastAction({ id: Date.now() + Math.random(), message, toast: true, notice: true }) },
    isGesturing: () => !!gesture.current, sizes: (preview.current ?? layout.current!).sizes, model, dragTool, setDragTool, selectedKeys, marquee, initialViewport: layout.current!.viewport, grabbing, panMode, viewport,
    /** ⇧/⌘-click membership (§2); `selectContainer` and clicks without a modifier replace the selection. */
    toggleSelected: toggleKey,
    /** ⌘A: every card whose content box touches the visible map area (`size` in px); containers are picked by hand. */
    selectAllInView: (view: Viewport, size: { width: number; height: number }) => setSelectedKeys(marqueeSelect(model, homeContainers(model, layout.current!.sizes), { x: view.x, y: view.y }, { x: view.x + size.width / view.zoom, y: view.y + size.height / view.zoom }, { members: true, boxOf: options.paintedBox })),
    /** Arrange (pack) or tidy the selected items; nothing outside the selection moves. One write, one undo entry. */
    arrangeSelection: (mode: SelectionArrangeMode, area?: LayoutViewport) => {
      if (!selectedKeys.size) return
      for (const key of selectedKeys) if (isLockedByConstraint(key)) { reportLockedRefusal(key, nameOf(key), 'move'); return }
      // A selected item was chosen to be arranged: its manual anchor does not hold it (an Inspector pin still does).
      // 235 r2: the tree's sizing (hug), as Auto-arrange and Reset use. Without `mode` the selection path packed legacy 'fit'
      // boxes that the tree render then re-settled, so a Tidy re-packed on the next click (verifier F, VERDICT-235).
      // 368 r6 (REVIEW-codex r5 P1): an Arrange of whole PROJECTS is an Arrange for them: slots are planned for those projects
      // on the map without slots (so a group waiting behind the project's chip gets its box), exactly as Arrange all does;
      // nothing outside the selection changes. It ran on the capped model and left the waiting groups hidden.
      const projects = options.slotModel && !arrangeSeam.before368 && [...selectedKeys].every(k => k.startsWith('header:["project",')) ? new Set([...selectedKeys].map(k => String(JSON.parse(k.slice('header:'.length))[1]))) : undefined
      const planned = projects ? withSlots(projects) : undefined, working = planned ? structuredClone(planned.base) : layout.current!
      // (New groups get their anchors first: a placement with no saved identity is ignored.)
      if (planned) arrangeHome(planned.raw, working)
      const arranged = arrangeHomeSelection(planned?.raw ?? raw, working, selectedKeys, mode, area && packArea(area), { mode: 'tree', pinned: key => selectedKeys.has(key) ? isPinnedByConstraint(key) : pinnedOf(key), held: heldOf })
      const next = planned ? occupied(arranged.layout) : arranged.layout
      const result = planned && !arranged.result.changed && layoutWriteChanges(layout.current!, next) ? { ...arranged.result, changed: true } : arranged.result
      // Nothing to do (already tight) is not a write and not an undo entry. 266 A4: it says why (hand-placed cards are kept).
      // A notice, not an action: no write, no undo entry, `lastAction` untouched (235). 430: also when nothing inside is held
      // (it is in order already): a click with no answer read as a dead menu.
      if (!result.count || !result.changed) { const message = nothingToArrangeNotice(mode, handPlaced(layout.current!, selectedKeys), noticeScope(selectedKeys, nameOf)); if (message) setArrangeNotice({ id: Date.now() + Math.random(), message }); return }
      // 425 (founder, 13 Oct: "even though I've moved stuff around I can't rearrange"): an Arrange of a selection says what it
      // did with the hand-placed things in it and names the way to re-flow them, as Arrange whole map does (266c).
      commit(next, { message: `${mode === 'arrange' ? 'Arranged' : 'Tidied'} ${result.count} selected${arrangeHandSuffix(applyToHomeLayout(layout.current!, homeLayoutTree(raw, layout.current!, pinnedOf), {}, { sizes: 'keep' }), next)}`, toast: true, cause: 'user-arrange', keys: 'all' })
    },
    /** The last write's message while its toast may show, and the undo stack's depth. */
    lastAction, arrangeNotice, dismissArrangeNotice: () => setArrangeNotice(undefined), canUndo: history.current.length > 0, undoMessage: history.current.at(-1)?.message, undo,
    /** The selection being dragged (past the slop): ghost rects at the origin and the current Δ, for the ghost layer. */
    /** A move without a session (none today) still renders its ghost through the map. Live moves use `moveStore`. */
    dragging: gesture.current?.moved && gesture.current.key && !gesture.current.resize && !gesture.current.live && gesture.current.delta ? { keys: gesture.current.keys, delta: gesture.current.delta, ghost: gesture.current.ghost ?? [] } as HomeDragState : undefined,
    /** §13 keyboard nudge: the selection moves one grid unit (⇧: ten) as one committed move, overlaps resolved like a drop. */
    nudge: (dx: number, dy: number) => {
      claimWriter()
      if (!selectedKeys.size || gesture.current) return false
      for (const key of selectedKeys) if (isLockedByConstraint(key)) { reportLockedRefusal(key, nameOf(key), 'move'); return true }
      arrangeHome(raw, layout.current!) // records any anchor not saved yet, as a press does
      const pinned = (key: string) => layout.current!.positions[key]?.manual === true || isPinnedByConstraint(key)
      const base = { ...applyToHomeLayout(layout.current!, homeLayoutTree(raw, layout.current!, pinned), {}, { sizes: 'keep' }), frozen: true }
      const drawnRects = new Map(homeContainers(homeCompress(arrangeHome(raw, structuredClone(base)), base).model, base.sizes).map(c => [c.key, { left: c.left, top: c.top, right: c.right, bottom: c.bottom }]))
      const tree = homeLayoutTree(raw, base, pinned), found = startMove(tree.items, selectedKeys), session = found && withDrawnRects(found, drawnRects, key => isPinnedByConstraint(key) || isLockedByConstraint(key))
      if (!session) return false
      const delta = { x: Math.max(dx, session.minDelta.x), y: Math.max(dy, session.minDelta.y) }
      if (!delta.x && !delta.y) return true
      const moved = dropMove(base, tree, session, delta), projectNudge = session.entities.every(x => x.kind === 'project')
      const nudged = projectNudge ? [...moved.carried].filter(k => isProjectKey(k) && !selectedKeys.has(k)) : []
      placedThisSession(selectedKeys)
      commit(moved.layout, { message: (selectedKeys.size > 1 ? `Nudged ${selectedKeys.size} selected` : `Nudged ${nameOf([...selectedKeys][0])}`) + (nudged.length ? ` · moved ${nudged.map(nameOf).join(', ')} to make room` : ''), cause: 'user-drag', keys: [...selectedKeys, ...nudged], only: projectNudge })
      return true
    },
    /** Display-only compression of cards in groups drawn smaller than their content: scale and level of detail per card key. */
    compression,
    fitMode: (key: string): FitMode => fitModeOf(layout.current!, key),
    setFitMode: (key: string, mode: FitMode) => { if (isLockedByConstraint(key)) { reportLockedRefusal(key, nameOf(key), 'fit'); return } commit(setHomeFitMode(raw, layout.current!, key, mode, pinnedOf, isLockedByConstraint), { message: `Changed fit of ${nameOf(key)}`, cause: 'user-resize', keys: [key] }) },
    isLocked: (key: string) => isLockedByConstraint(key),
    /** Auto-arrange for the visible map area (px) as `arrangeArea` widens it (684: the Home view, the docked terminal added back).
     *  One write; `undoArrange` restores the snapshot. */
    /** L7 (GAPS 13a): the tree is the default. A layout with no saved anchors (first run, or after the storage was
     *  cleared) is arranged as a tree once the map is measured — one silent write, no undo entry, nothing manual yet. */
    fresh: fresh.current && Object.values(layout.current!.positions).every(p => p.manual !== true),
    arrangeFresh: (area: LayoutViewport) => {
      // 329 r2: the writer arranges the fresh document; a read-only map draws it.
      if (area.width <= 0 || area.height <= 0 || !layoutStore.isWriter(mount.current)) return
      // In memory only: a fresh layout is recomputed for the viewport on the next load too; the first real write persists it.
      // A2 (358, A1 finding 3: a new map opened as the slot-less tree at 85–110 % from its top-left, 31 of 43 cards off-screen, and
      // the first Arrange then moved most of it): the first open IS an Arrange (slots, packing, card order) of the authored
      // defaults, framed as Arrange frames (`fitRequest`). Without a slot model (tests, callers without the fold) it is the tree.
      const base = resetHomeLayout(raw, layout.current!.viewport)
      let first = options.slotModel ? undefined : resetHomeLayout(raw, layout.current!.viewport, packArea(area), { mode: 'tree' })
      if (!first) first = occupied(toRoom(squeeze => { const { raw: arrangeRaw, base: slotted } = withSlots(undefined, packArea(area), base, true, squeeze); return arrangeHomeLayout(arrangeRaw, slotted, packArea(area), { pinned: key => isPinnedByConstraint(key), held: heldOf, mode: 'tree' }) }).layout, true)
      // (A camera saved with the document is the person's: kept. Only a map with none is framed as Arrange frames.)
      const framed = !layout.current!.viewport
      writeLayout(first, { cause: 'fresh-layout', event: 'first arrangement (no saved layout)' }); fresh.current = false; if (framed) setFitRequest(n => n + 1)
      // Persist the initialized document on the settled render, including boxes.
      persisted.current = ''
      redraw(n => n + 1); layoutStore.changed(mount.current)
    },
    autoArrange: (area: LayoutViewport) => {
      // 458 (PM ruling): Arrange keeps what the human placed in this session or pinned; an older `manual` flag is history and is
      // released, so it is packed with the rest. r3 (founder on card v2: "even projects should be more properly packed"): groups
      // and cards inside projects too, not only projects.
      const keeps = (key: string) => isPinnedByConstraint(key) || placedInSession(key)
      // A2 (358, A1 finding 2): a map arranged before is re-arranged with the least movement that still fills the view (`stay`).
      const { layout: arranged, result } = toRoom(squeeze => {
        const { raw: arrangeRaw, base: saved } = withSlots(undefined, packArea(area), undefined, true, squeeze)
        return arrangeHomeLayout(arrangeRaw, releasedPlacements(saved, keeps), packArea(area), { pinned: keeps, held: heldOf, mode: 'tree', stay: heldMap(layout.current!) })
      })
      const next = occupied(arranged, true)
      // 266 B r2 (Leo, 235): an Arrange that changes nothing is no write and no undo entry; it still frames the map. "Nothing"
      // is against the saved document too: a fresh tree default lives in memory only, so its first Arrange saves it (L7).
      // 430: and it says so, as Re-arrange all does below (it only re-framed the camera: on a framed map, nothing at all).
      if (unchanged(next)) { setArrangeNotice({ id: Date.now() + Math.random(), message: NOTHING_TO_ARRANGE_MAP }); setFitRequest(n => n + 1); return }
      // 266c r4: the toast compares what the map DREW before (saved anchors as drawn, render slides included) with the write.
      commit(next, { message: `Arranged ${raw.nodes.filter(n => n.kind !== 'group').length} items in ${raw.groups.filter(g => g.kind === 'project').length} projects${arrangeHandSuffix(releasedPlacements(applyToHomeLayout(layout.current!, homeLayoutTree(raw, layout.current!, pinnedOf), {}, { sizes: 'keep' }), keeps), next)}`, toast: true, cause: 'user-arrange', keys: 'all' })
      setArrangement({ readable: result.readable, fitZoom: result.fitZoom }); setFitRequest(n => n + 1)
    },
    /** 266 B1 (HEIGHT.md): Arrange, re-flowing hand-placed containers and cards too; only Inspector pins and locks hold.
     *  One undoable write (Undo brings the hand placement back). Already arranged that way: no write, and it says so. */
    rearrangeAll: (area: LayoutViewport) => {
      const { layout: rearranged, result } = toRoom(squeeze => {
        const { raw: arrangeRaw, base } = withSlots(undefined, packArea(area), undefined, true, squeeze)
        return rearrangeAllHomeLayout(arrangeRaw, base, packArea(area), { mode: 'tree', pinned: key => isPinnedByConstraint(key) || isLockedByConstraint(key), stay: heldMap(layout.current!) })
      })
      const next = occupied(rearranged, true)
      if (unchanged(next)) { setArrangeNotice({ id: Date.now() + Math.random(), message: 'Nothing to re-arrange: the map is already arranged.' }); setFitRequest(n => n + 1); return }
      const released = handPlaced(layout.current!), freed = released.cards + released.containers
      commit(next, { message: `Re-arranged ${raw.nodes.filter(n => n.kind !== 'group').length} items in ${raw.groups.filter(g => g.kind === 'project').length} projects${freed ? ` · ${freed} hand-placed ${freed === 1 ? 'item' : 'items'} re-flowed` : ''}`, toast: true, cause: 'user-arrange', keys: 'all' })
      setArrangement({ readable: result.readable, fitZoom: result.fitZoom }); setFitRequest(n => n + 1)
    },
    fitRequest,
    arrangement,
    resizeLimit,
    groupResize, expanding,
    /** Undo of the last write (kept under its old name for the menu and shortcuts). */
    undoArrange: undo,
    /** Reset: authored defaults for what is visible (collapsed groups are just their headers), then arranged for the
     * visible map area so the result follows the viewport's shape instead of one tall column. One write. */
    reset: (area?: LayoutViewport) => commit(resetHomeLayout(raw, layout.current!.viewport, area && packArea(area), { mode: 'tree' }), { message: 'Reset layout', toast: true, cause: 'user-arrange', keys: 'all' }),
    /** §16: Reset within the selection — the selected items and their contents go back to the authored defaults and are
     *  tidied in place; nothing outside moves and the selection stays exactly what it was. Without a selection: the map. */
    resetScope: (area?: LayoutViewport) => {
      if (!selectedKeys.size) { commit(resetHomeLayout(raw, layout.current!.viewport, area && packArea(area), { mode: 'tree' }), { message: 'Reset layout', toast: true, cause: 'user-arrange', keys: 'all' }); return }
      for (const key of selectedKeys) if (isLockedByConstraint(key)) { reportLockedRefusal(key, nameOf(key), 'move'); return }
      // 235c: the tree's sizing, as the map's Reset and Arrange use (without `mode` the tidy packed legacy 'fit' boxes that the
      // tree render re-settled, so every Reset re-packed and wrote). A reset group changes its project, which the render then
      // settles; the write is that settled result, reset again until it holds (≤ RESET_SETTLE_PASSES), so the next Reset finds
      // nothing to do. Nothing to reset (already at the defaults, as drawn) is no write.
      // Inside the selection only an Inspector pin holds an item: its manual anchors are what Reset drops (r2: pinnedOf read the
      // pre-Reset flags, so a hand-placed group stayed a rigid block with its spread-out cards — the founder's "less tidy").
      const scoped = new Set(selectedKeys), before = layout.current!
      const options = { mode: 'tree' as const, pinned: (key: string) => inScope(before, key, scoped) ? isPinnedByConstraint(key) : pinnedOf(key) }
      // Settled exactly as the render does (the useMemo above): reconcile membership, arrange, compress (r2, verifier F: arrangeHome
      // alone left 3/88 containers re-packing on the second Reset).
      // r3 (PM, option B): in place. Each reset container keeps the top-left it is drawn at; the neighbours it now overlaps move
      // aside (home/reset-in-place). Before, one that no longer fitted its slot was re-placed by the render (LogRaven y 152 → 3784).
      const settle = (l: HomeLayout) => settleAsRendered(raw, l), was = drawnItemRects(raw, settle(before), options.pinned)
      const resetOnce = (from: HomeLayout) => placeResetInPlace(raw, settle(arrangeHomeSelection(raw, resetHomeScope(from, selectedKeys), selectedKeys, 'tidy', area && packArea(area), options).layout), selectedKeys, was, options.pinned, settle)
      let next = resetOnce(layout.current!)
      for (let pass = 0; pass < RESET_SETTLE_PASSES; pass++) { const again = resetOnce(next); if (!layoutWriteChanges(next, again, { manual: true })) break; next = again }
      // 430 (235c amended, PM 13 Oct): a Reset after which everything is drawn where it was says that, and is no write and no
      // undo entry: not "Reset X" with an Undo for nothing seen. What it would only have normalised in the saved document
      // (settled coordinates) rides with the next real change.
      const now = drawnItemRects(raw, settle(next), options.pinned)
      const still = now.size === was.size && [...was].every(([key, r]) => { const n = now.get(key); return !!n && Math.abs(n.left - r.left) < .5 && Math.abs(n.top - r.top) < .5 && Math.abs(n.right - r.right) < .5 && Math.abs(n.bottom - r.bottom) < .5 })
      // Only when nothing but coordinates would be saved: a Reset that drops a placement flag (hand-placed, pushed, an arrival)
      // or a saved size, fit or slot is a real Reset even when the box stays where it is drawn (245: a collapsed arrival group).
      // (Not a difference: the hold a Reset in place puts on the very item it reset, `manual` going on for a selected key.)
      const flags = (l: HomeLayout) => JSON.stringify([Object.entries(l.positions).map(([key, { x: _x, y: _y, ...rest }]) => [key, scoped.has(key) && rest.manual === true && before.positions[key]?.manual !== true ? { ...rest, manual: before.positions[key]?.manual } : rest]).sort(([a], [b]) => String(a).localeCompare(String(b))), Object.keys(l.sizes ?? {}).sort(), l.fit ?? null, l.slots ?? null])
      if ((still && flags(before) === flags(next)) || !layoutWriteChanges(layout.current!, next, { manual: true })) { setArrangeNotice({ id: Date.now() + Math.random(), message: nothingMovedNotice(noticeScope(selectedKeys, nameOf)) }); return }
      commit(next, { message: selectedKeys.size === 1 ? `Reset ${nameOf([...selectedKeys][0])}` : `Reset ${selectedKeys.size} selected`, toast: true, cause: 'user-arrange', keys: 'all' })
    },
    /** §16: Arrange within the selection (one item: tidy its interior; several: pack them together), else the map. */
    arrangeScope: (area: LayoutViewport) => {
      if (!selectedKeys.size) { api.autoArrange(area); return }
      api.arrangeSelection(selectedKeys.size >= 2 ? 'arrange' : 'tidy', area)
    },
    /** 323: a double-click on a card opens that agent (HomeActivityMap). Only a plain double-click with the Select tool:
     *  never under Space, the Hand or Add agent tool, a modifier, a badge or action on the card, or right after a drag. */
    captureDoubleClick: (e: React.MouseEvent) => {
      if (space.current || dragTool !== 'select' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) { e.preventDefault(); e.stopPropagation(); return }
      // 323b: a double-click whose press drifted into a click opens its card; with capture it lands on the svg.
      const m = microClick.current
      if (m && performance.now() - m.at < CLICK_AFTER_GESTURE_MS && m.card.isConnected) {
        if (m.card.contains(e.target as Node)) return
        e.preventDefault(); e.stopPropagation()
        m.card.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0, detail: 2, clientX: e.clientX, clientY: e.clientY }))
        microClick.current = undefined
        return
      }
      if (performance.now() - gestureEndedAt.current < CLICK_AFTER_GESTURE_MS) { e.preventDefault(); e.stopPropagation() }
    },
    captureClick: (e: React.MouseEvent) => { if (space.current && (e.target as Element).closest('[data-layout-key], [data-home-move]')) { e.preventDefault(); e.stopPropagation(); refusedCardClick(e, `space held (pan); tool ${dragTool}`); return } /* 424-select-regress (founder on 294: "Clicking any agent doesn't select it"): only a held Space refuses a click. Under the Hand or Add agent tool a click on a card still selects it (a drag still pans; a press on empty map still places), so a tool picked by accident can never leave the map unable to select. */ if (suppressClick.current) { suppressClick.current = false; if (performance.now() - gestureEndedAt.current < CLICK_AFTER_GESTURE_MS) { e.preventDefault(); e.stopPropagation(); refusedCardClick(e, 'ended a move'); return } }; if ((e.target as Element).closest('[data-home-toggle]')) return; if ((e.target as Element).closest('button[data-home-control], [role="button"][data-home-control]') && !(e.target as Element).closest('[data-layout-group], .home-container-grab')) return /* a badge or action on a card is not a selection click (§11c) */; const key = (e.target as Element).closest('[data-layout-key]')?.getAttribute('data-layout-key'); if (key) { if (e.shiftKey || e.metaKey || e.ctrlKey) { toggleKey(key, e.metaKey || e.ctrlKey); e.preventDefault(); e.stopPropagation() } else if (e.nativeEvent.isTrusted && (e.target as Element).closest('[data-home-agent]')) afterPaint(() => setSelectedKeys(new Set([key]))) /* map-perf s3: a human click on a card paints its ring first (the map's selectNode), the selection follows in the same after-paint task */; else setSelectedKeys(new Set([key])) } },
    /** Pointer down on the map. Headers, cards and grips carry `data-layout-key`; edge bands carry `data-home-move`. */
    down: (e: ReactPointerEvent<SVGSVGElement>, view: Viewport, setCamera?: (v: Viewport) => void) => {
      // The middle button pans; any other non-primary button is not a gesture.
      const middle = e.button === 1
      if (e.button !== 0 && !middle) return
      if (gesture.current) {
        // Another pointer while one is down is ignored. The same pointer pressing again means its release was never
        // delivered (released outside the window): finish that gesture as released instead of swallowing this press.
        if (gesture.current.pointer !== e.pointerId) return
        finish(gesture.current, e, false)
      }
      const target = e.target as Element
      // Space, the middle button or the Hand tool: a pan, whatever is under the pointer — never a select, move, resize or marquee.
      const hand = dragTool === 'hand'
      const panOnly = space.current || middle || hand
      const key = panOnly ? undefined : target.closest('[data-layout-key]')?.getAttribute('data-layout-key') ?? target.closest('[data-home-move]')?.getAttribute('data-home-move') ?? undefined
      if (!panOnly && target.closest('[data-home-toggle]')) return
      if (!panOnly && (target.closest('[data-home-control]') && !key || target.closest('button') && !target.closest('[data-layout-group]'))) return
      // 200: the Add agent tool — a press is the placement, anywhere on the map; nothing moves, selects or pans.
      // 424-select-regress: a press on an agent card is that card's click (it selects), not a placement.
      if (!panOnly && dragTool === 'add-agent') { if (target.closest('[data-home-agent]')) return; e.preventDefault(); options.onAddAgentAt?.(world(e, view), { x: e.clientX, y: e.clientY }); return }
      // A locked container (Inspector) neither moves nor resizes: the press is not a gesture, and it says so.
      if (key && isLockedByConstraint(key)) { reportLockedRefusal(key, nameOf(key), target.closest('[data-home-resize]') ? 'resize' : 'move'); return }
      const resize = !!key && !!target.closest('[data-home-resize]')
      const handle = ((target.closest('[data-handle]')?.getAttribute('data-handle') ?? 'se') as ResizeHandle)
      if (resize) setSelectedKeys(new Set([key]))
      suppressClick.current = false
      claimWriter()
      arrangeHome(raw, layout.current!)
      layout.current!.viewport = view
      const svg = e.currentTarget
      const onMove = (ev: PointerEvent) => latest.current?.move(ev), onUp = (ev: PointerEvent) => latest.current?.up(ev), onCancel = (ev: PointerEvent) => latest.current?.up(ev, undefined, true)
      const detach = () => {
        window.removeEventListener('pointermove', onMove, true); window.removeEventListener('pointerup', onUp, true); window.removeEventListener('pointercancel', onCancel, true)
        svg.removeAttribute('data-home-gesture')
        try { if (svg.hasPointerCapture?.(e.pointerId)) svg.releasePointerCapture(e.pointerId) } catch { /* pointer already gone */ }
      }
      // Empty canvas: a plain drag rubber-bands (⇧/⌘ add to the selection); Space, the middle button or the pan tool pan.
      const marquee = !key && !middle && !space.current && !hand && (dragTool === 'select' || e.shiftKey || e.metaKey || e.ctrlKey)
      const g: Gesture = { pointer: e.pointerId, svg, start: { x: e.clientX, y: e.clientY }, world: world(e, view), keys: key && selectedKeys.has(key) ? selectedKeys : new Set(key ? [key] : []), marquee, additive: e.shiftKey, contain: e.metaKey || e.ctrlKey, base: structuredClone(layout.current!), original: structuredClone(layout.current!), inverse: svg.getScreenCTM?.()?.inverse(), view, key: middle ? undefined : key, resize: resize && !middle, handle, moved: false, setCamera, detach, members: e.altKey, card: !panOnly && key && !resize && !middle ? target.closest('[data-home-agent]') ?? undefined : undefined, at: performance.now(), travel: 0 }
      g.cancel = () => { gesture.current = undefined; detach(); if (g.live) { moveStore.set(undefined); g.svg.classList.remove('home-moving'); g.svg.removeAttribute('data-move-refused'); for (const el of g.svg.querySelectorAll('[data-drop-target]')) el.removeAttribute('data-drop-target'); clearLive.current = g.live; clearLiveNow() } preview.current = undefined; setGroupResize(undefined); setExpanding(undefined); setResizeLimit(undefined); writeLayout(g.original, { cause: 'user-cancel', event: 'gesture cancelled', subjects: 'all' }); setCamera?.(view); redraw(n => n + 1) }
      gesture.current = g
      // §30.4: the map takes focus on any press — explicitly, not by the browser's mousedown default, which any
      // preventDefault on the way down cancels (audit: ⌘A dead after a click on empty canvas). A press inside a
      // header button keeps that button's focus: it is inside the shell already.
      const shell = svg.closest('.home-map-shell')
      if (!(shell ?? svg).contains(document.activeElement)) svg.focus({ preventScroll: true })
      // The whole gesture is read from window listeners, so a pressed element that a poll re-renders away, or a
      // release outside the map, never strands it. No capture yet: below the slop the press stays an ordinary click.
      window.addEventListener('pointermove', onMove, true); window.addEventListener('pointerup', onUp, true); window.addEventListener('pointercancel', onCancel, true)
      // Only a real change re-renders: an unchanged set still re-runs the whole map body on press.
      if (grabbing !== (!key && !g.marquee)) setGrabbing(!key && !g.marquee)
    },
    /** One pointer frame of the active gesture, from the window listener or the svg handler (whichever sees it first). */
    move: (e: GesturePointer, setCamera?: (v: Viewport) => void) => {
      const g = gesture.current, native = 'nativeEvent' in e ? e.nativeEvent : e
      if (!g || e.pointerId !== g.pointer || handled.current.has(native)) return
      handled.current.add(native)
      setCamera ??= g.setCamera
      const travel = Math.hypot(e.clientX - g.start.x, e.clientY - g.start.y)
      if (travel > (g.travel ?? 0)) g.travel = travel
      if (!g.moved && travel <= HOME_DRAG_SLOP) return
      if (!g.moved) {
        // One engine tree per gesture, from the displayed arrangement; every frame applies to the same base.
        if (g.key && !g.resize) {
          // §13 move session: materialise where everything is drawn, then freeze — no settling, arranging or constraint
          // pass until the drop. Every frame is the same frozen base + one rigid Δ.
          const pinned = (key: string) => g.base.positions[key]?.manual === true || isPinnedByConstraint(key)
          g.tree = homeLayoutTree(raw, g.base, pinned)
          g.session = startMove(g.tree.items, g.keys)
          // Measure against what is drawn (compressed groups included), read from the painted container rects: the engine
          // tree's container bounds can differ, and a push computed on them would leave real overlaps for settling to stack.
          if (g.session) {
            const drawnRects = new Map<string, LayoutRect>()
            for (const r of g.svg.querySelectorAll('rect.home-container-boundary')) { const k = r.getAttribute('data-container-key'), x = +r.getAttribute('x')!, y = +r.getAttribute('y')!; if (k) drawnRects.set(k, { left: x, top: y, right: x + +r.getAttribute('width')!, bottom: y + +r.getAttribute('height')! }) }
            g.session = withDrawnRects(g.session, drawnRects, key => isPinnedByConstraint(key) || isLockedByConstraint(key))
            const byKey = new Map<string, Element[]>()
            // Offset each element once: a nested element with its ancestor's key (a container's hit path) rides that ancestor.
            for (const el of g.svg.querySelectorAll(LIVE_KEYED)) { const k = keyOfEl(el); if (!k) continue; const outer = el.parentElement?.closest(LIVE_KEYED); if (outer && keyOfEl(outer) === k) continue; const list = byKey.get(k); if (list) list.push(el); else byKey.set(k, [el]) }
            g.live = { byKey, subtree: new Map(), offset: new Map(), subjects: new Set(), sized: new Map() }
            g.svg.classList.add('home-moving')
          }
          g.ghost = g.session?.entities.map(i => i.rect) ?? []
        } else if (g.key) { g.tree = homeLayoutTree(raw, g.base, key => g.base.positions[key]?.manual === true || isPinnedByConstraint(key)); g.ghost = selectItems(g.tree, g.keys).map(i => i.rect) }
        // Past the slop the gesture owns the pointer. Capture on the stable <svg>: a poll can replace any pressed child.
        try { g.svg.setPointerCapture?.(g.pointer) } catch { /* the pointer is already up */ }
        g.svg.setAttribute('data-home-gesture', g.resize ? 'resize' : g.key ? 'move' : g.marquee ? 'marquee' : 'pan')
      }
      const current = g.inverse ? new DOMPoint(e.clientX, e.clientY).matrixTransform(g.inverse) : { x: e.clientX / g.view.zoom + g.view.x, y: e.clientY / g.view.zoom + g.view.y }
      g.moved = true; suppressClick.current = true; e.preventDefault()
      const pointerDelta = { x: current.x - g.world.x, y: current.y - g.world.y }
      // §13 / GAPS 17: every move snaps (grid or alignment, ⌘ = free), then ONE resolver (dropMove) places the whole map —
      // the moved set follows the pointer, everything it runs into is pushed along the drag by the overlap (chaining, every
      // level), stopping only at the canvas edge. No floors, no bounce: the ghost is drawn at exactly what will land.
      if (g.session) {
        g.frame = moveFrame(g.session, pointerDelta, { zoom: g.view.zoom, free: e.metaKey }); g.target = dropTargetOf(g, current)
      }
      let delta = g.frame ? g.frame.delta : pointerDelta
      g.delta = delta
      if (g.resize && g.key && g.tree) {
        // The drawn box when the drag began (a compressed group is smaller than its content). The handle says which
        // edges follow the pointer; the opposite edges stay put (§4: one behaviour for every handle).
        g.box ??= homeContainerBox(raw, g.base, g.key)
        g.alt = 'altKey' in e ? !!e.altKey : g.alt
        if (g.box && groupResizeFrame(g, delta)) { /* 194: a group resize stops at its cards, or pushes them when insisted */ }
        else if (g.box) {
          const want = resizeRequest(g.box, g.handle, delta)
          // Reflow is anchored at the box's top-left: ask for the wanted size there, then move the box so the
          // untouched edges land where they were. The engine clamps to the minimum; the shift uses the clamped size.
          const west = g.handle.includes('w'), north = g.handle.includes('n'), box = g.box, key = g.key, tree = g.tree
          const place = (width: number, height: number) => {
            const request = { right: box.left + width, bottom: box.top + height }
            const r = reflowHomeContainer(raw, g.base, tree, key, request)
            const got = homeContainerBox(raw, r.layout, key)
            // Every untouched edge stays: a left/top handle keeps the right/bottom edge, any other keeps the left/top one.
            // (§11b: settling can redraw a narrowed group elsewhere — it pulled Leads 80 px up under the project header —
            // so the edges the pointer isn't holding are pinned back to where the drag began.)
            const shift = got ? { x: west ? box.right - got.right : box.left - got.left, y: north ? box.bottom - got.bottom : box.top - got.top } : { x: 0, y: 0 }
            const next = shift.x || shift.y ? translateHomeLayout(r.layout, homeLayoutTree(raw, r.layout, k => r.layout.positions[k]?.manual === true || isPinnedByConstraint(k)), [key], shift) : r.layout
            return { r, request, next, drawn: homeContainerBox(raw, next, key) }
          }
          let step = place(want.right - want.left, want.bottom - want.top)
          // §11b: a left or top edge can only go as far as the layout lets the container move (settling keeps a group
          // inside its project's content edge). When the move was cut short, the size is cut to what was placed, so the
          // opposite edge stays exactly where it was and the dragged edge stops at a stated limit — never the far edge
          // moving instead.
          const edge: ResizeLimit = {}
          if (step.drawn && ((west && step.drawn.right > box.right + .5) || (north && step.drawn.bottom > box.bottom + .5))) {
            const where = raw.groups.find(v => headerLayoutKey(v.kind, v.key) === key)
            const project = where?.projectKey ? raw.groups.find(v => v.kind === 'project' && v.key === where.projectKey)?.title : undefined
            const reason = where?.kind === 'project' ? 'Another project is in the way: move it to make room.' : `Edge of ${project ?? 'the project'}: move the group or resize ${project ?? 'the project'} to make room.`
            if (west && step.drawn.right > box.right + .5) edge.width = reason
            if (north && step.drawn.bottom > box.bottom + .5) edge.height = reason
            step = place(Math.max(0, (step.drawn.right - step.drawn.left) - (west ? step.drawn.right - box.right : 0)), Math.max(0, (step.drawn.bottom - step.drawn.top) - (north ? step.drawn.bottom - box.bottom : 0)))
          }
          g.request = step.request; g.min = step.r.min
          preview.current = step.next
          // 201: a collapsed group's bottom edge is not a size — pulled down past EXPAND_DRAG_PX it opens the group on
          // release. Mid-gesture nothing reflows (CAD): the strip is drawn at its width and a ghost runs to the pointer.
          const folded = !!raw.groups.find(v => v.kind === 'group' && headerLayoutKey('group', v.key) === key)?.collapsed
          g.expand = folded && g.handle.includes('s') && delta.y * g.view.zoom >= EXPAND_DRAG_PX
          const strip = step.drawn ?? box
          setExpanding(g.expand ? { key, box: { ...strip, bottom: Math.max(strip.bottom, box.bottom + delta.y) } } : undefined)
          const limit: ResizeLimit = { ...step.r.limit, ...edge, ...(g.expand ? { height: `Release to expand ${nameOf(key)}.` } : {}) }
          const edgeOnly = (!step.r.limit?.width && !step.r.limit?.height) || !!g.expand
          setResizeLimit(limit.width || limit.height ? { key, ...limit, ...(edgeOnly ? { edge: true } : {}) } : undefined); redraw(n => n + 1)
        }
      } else if (g.marquee) { setMarquee({ from: g.world, to: current }) } else if (g.key && g.tree) {
        // Chromium delivers pointermove once per frame, so each frame is written as it arrives (writes are only the changes).
        if (g.session && g.live) {
          // The same resolver the drop uses (GAPS 17): plan the whole map, draw every offset. Preview == commit.
          const plan = dropMove(g.base, g.tree, g.session, delta, g.target, true, pressBoxesOf(g)) // planOnly: offsets only, no layout writes
          g.plan = plan; g.delta = delta = plan.delta
          liveFrame(g)
        }
        else { preview.current = translateHomeLayout(g.base, g.tree, g.keys, delta); redraw(n => n + 1) }
      } else if (setCamera) {
        const next = { ...g.view, x: g.view.x - delta.x, y: g.view.y - delta.y }
        layout.current!.viewport = next; setCamera(next)
      }
    },
    up: (e: GesturePointer, setCamera?: (v: Viewport) => void, cancelled: boolean | 'capture-lost' = false) => {
      const g = gesture.current
      if (!g || e.pointerId !== g.pointer) return
      if (cancelled === 'capture-lost') {
        // Losing capture is not a release: window listeners still see the pointer. Re-take it on the svg while dragging.
        if (!g.svg.isConnected) finish(g, e, true, setCamera)
        else if (g.moved) try { g.svg.setPointerCapture?.(g.pointer) } catch { /* the pointer is already up */ }
        return
      }
      // 323b: a card press that barely moved is a click: undo the micro-move (nothing is written), eat the native click
      // (with capture on the svg it would land on the canvas) and give the card its click — selection, dock, wake.
      if (!cancelled && g.moved && g.card?.isConnected && (g.travel ?? 0) <= CARD_CLICK_SLOP_PX && performance.now() - (g.at ?? 0) <= CARD_CLICK_MS) {
        const card = g.card
        finish(g, e, true, setCamera)
        suppressClick.current = false; gestureEndedAt.current = -Infinity
        card.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1, clientX: g.start.x, clientY: g.start.y, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey }))
        suppressClick.current = true; gestureEndedAt.current = performance.now(); microClick.current = { card, at: gestureEndedAt.current }
        return
      }
      finish(g, e, cancelled, setCamera)
    },
    /** The container being resized and the bottom-right the pointer asks for (world units), while a grip drag is active. */
    resizing: gesture.current?.resize && gesture.current.moved && gesture.current.key && gesture.current.request ? { key: gesture.current.key, handle: gesture.current.handle, min: gesture.current.min, ...gesture.current.request } : undefined,
  }
  latest.current = api
  return api
}
