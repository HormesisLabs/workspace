import { homeContainers } from './home-containers'
import { homeCompress } from './home-compress'
import { captureGeometry, matchesGeometry, readGeometry, restoreGeometry, type GeometryDocument } from './home/geometry-document'
import { anchoredCardX, anchorWidth, contentBox, inlineSelectionModel, savedCardWidth } from './home-traffic'
import { besidePartners, pairsOutOfPlace } from './home/pair-cells'
import type { homeMapModel, HomeMapNode } from './home-map-model'
import { settleHome } from './home-layout-settle'
import { separateContainers, storedGeometryFits } from './home/container-invariants'
import { SHARED_ROW_H, SLOT_GAP, compactCell, SLOT_DIM_MAX, assignCells, cardHeightOf, slotCell, slotCellWidth, slotGroupOf } from './home/group-slots'

export const HOME_LAYOUT_KEY = 'hw.home.layout.v1'
export const HOME_CAMERA_KEY = 'hw.home.camera.v1'
export function saveCamera(view: Viewport): void {
  try { localStorage.setItem(HOME_CAMERA_KEY, JSON.stringify(view)) } catch { /* camera persistence is best effort */ }
}
export const MAX_LAYOUT_ITEMS = 2000
const LIMIT = 1_000_000
/** 355: the world bound every saved coordinate is clamped to; a project DRAWN beyond it is journaled as a runaway. */
export const HOME_LAYOUT_LIMIT = LIMIT
export type Point = { x: number; y: number }
export type Viewport = Point & { zoom: number }
/** `seq`: arrival order of an anchor created after the layout existed (unset = there from the start, the oldest). A newer
 *  automatic anchor yields to an older one, so an arrival never displaces what was already on the map (L2c). */
/** `w`: the width the card was drawn at when this anchor (its centre) was saved; see the anchor contract at `anchoredCardX`
 *  (home-traffic.ts). Unset = legacy (founder ≤ 219); 0 = placed before it was drawn. Never rewritten on load (C1). */
/** `pushed` (235c r4): moved aside by a scoped Reset to make room. The render holds it where it was put, like `manual`, but it
 *  is not a pin: an explicit Arrange may re-pack it, and a drag or resize makes it a normal manual anchor. Written with `manual: false`. */
type Entry = Point & { parents: string[]; manual?: boolean; pushed?: true; detailHeight?: number; seq?: number; w?: number; arrival?: 1; projection?: Point & { scope: string; disclosure?: string; source?: Point } }
/** How a container relates to its content: `fit-content` sizes it to its visible children (the
 * default); `content-to-container` keeps its saved bounds and reflows children into them. */
export type FitMode = 'fit-content' | 'content-to-container'
export const FIT_MODES: readonly FitMode[] = ['fit-content', 'content-to-container']
/** `frozen` (transient, never saved): a move session is in progress — draw the saved anchors as they are, no settling (§13). */
/** A saved size. `pinned`: the human sized it (a resize, "Fit content to container") — it holds whatever the content does;
 *  unpinned (an arrangement's hug) it holds only while the content still fits it (GAPS 23). Derived from `fit` on read. */
export type SavedSize = { width: number; height: number; pinned?: boolean }
/** 331 (founder 5 Oct, "things must not change that much"): a group's fixed SLOT, set by Arrange: `cols` cards wide, `rows`
 *  rows tall. A group with a slot draws at most cols × rows cards (the rest fold into its "+N more" chip) in a box of exactly
 *  that size, so arrivals, departures, sleep and wake change what is inside it, never its size or its project's. */
/** 331: a group's slot. r3: `cells`, the card layout keys by cell index (home/group-slots assignCells). */
export type GroupSlot = { cols: number; rows: number; cellW?: number; cells?: Array<string | null>; /** 707: compact rows under the cells of a Leads box (the leads and Secretaries beyond the cells). */ compact?: number }
export type HomeLayout = { version: 1; positions: Record<string, Entry>; viewport?: Viewport; sizes?: Record<string, SavedSize>; fit?: Record<string, FitMode>; slots?: Record<string, GroupSlot>; frozen?: boolean; geometry?: GeometryDocument }
type Model = ReturnType<typeof homeMapModel>
export const emptyLayout = (): HomeLayout => ({ version: 1, positions: Object.create(null) })
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= LIMIT
const point = (v: any): v is Point => !!v && finite(v.x) && finite(v.y)
const keyOK = (v: unknown): v is string => typeof v === 'string' && v.length <= 1024 && /^(node|header):/.test(v)
const layoutKeys = new WeakMap<HomeMapNode, string>()
const computeNodeLayoutKey = (n: HomeMapNode) => n.kind === 'group' ? headerLayoutKey('group', n.group!.key) : n.kind === 'agent' && !n.agent?.paneId ? `ephemeral:${n.id}` : `node:${JSON.stringify(n.kind === 'agent' ? ['pane', n.agent!.paneId] : n.kind === 'node' && n.run ? ['run-node', n.run.runId, n.id.slice(n.run.runId.length + 1)] : [n.kind, n.id])}`
/** Cached per node object: a model's nodes are immutable, and the map asks for this key hundreds of times per
 *  render (a zoom sweep on the founder's layout spent 290 ms in the JSON.stringify alone). */
export const nodeLayoutKey = (n: HomeMapNode): string => {
  let k = layoutKeys.get(n)
  if (k === undefined) { k = computeNodeLayoutKey(n); layoutKeys.set(n, k) }
  return k
}
const headerKeys = new Map<string, string>()
/** Cached per (kind, key) like `nodeLayoutKey`: the map asks for it inside per-container lookups, and the JSON.stringify
 *  alone was the top self time of a render at founder scale (228: 133 ms over one pan, 308 ms over 8 ticks at 500 agents). */
export const headerLayoutKey = (kind: string, key: string): string => {
  const id = `${kind}\u0000${key}`
  let k = headerKeys.get(id)
  if (k === undefined) { k = `header:${JSON.stringify([kind, key])}`; if (headerKeys.size >= HEADER_KEYS_MAX) headerKeys.clear(); headerKeys.set(id, k) }
  return k
}
export const HEADER_KEYS_MAX = 50_000
/** 355 test hook. */
export const __headerKeysSize = () => headerKeys.size
export function readLayout(raw: string | null): HomeLayout {
  const result = emptyLayout()
  if (!raw || raw.length > 2_000_000) return result
  try {
    const data = JSON.parse(raw)
    if (data?.version !== 1 || !data.positions || typeof data.positions !== 'object' || Array.isArray(data.positions)) return result
    for (const [key, value] of Object.entries(data.positions).slice(0, MAX_LAYOUT_ITEMS)) {
      const v = value as Entry
      if (keyOK(key) && point(v) && Array.isArray(v.parents)) result.positions[key] = { x: v.x, y: v.y, ...(finite(v.detailHeight) && v.detailHeight >= 0 && v.detailHeight <= 32 ? { detailHeight: v.detailHeight } : {}), parents: v.parents.filter(keyOK).slice(0, 16), ...(typeof v.manual === 'boolean' ? { manual: v.manual } : {}), ...(v.pushed === true ? { pushed: true as const } : {}), ...(Number.isSafeInteger(v.seq) && v.seq! > 0 ? { seq: v.seq } : {}), ...(finite(v.w) && v.w >= 0 ? { w: v.w } : {}), ...(v.arrival === 1 ? { arrival: 1 as const } : {}), ...(point(v.projection) && typeof v.projection?.scope === 'string' && v.projection.scope.length <= 32 ? { projection: { x: v.projection.x, y: v.projection.y, scope: v.projection.scope, ...(typeof v.projection.disclosure === 'string' && v.projection.disclosure.length <= 32 ? { disclosure: v.projection.disclosure } : {}), ...(point(v.projection.source) ? { source: { x:v.projection.source.x,y:v.projection.source.y } } : {}) } } : {}) }
    }
    if (data.sizes && typeof data.sizes === 'object' && !Array.isArray(data.sizes)) {
      result.sizes = Object.create(null)
      for (const [key, value] of Object.entries(data.sizes).slice(0, MAX_LAYOUT_ITEMS)) {
        const v = value as { width: number; height: number }
        if (keyOK(key) && v && finite(v.width) && finite(v.height) && v.width >= 40 && v.height >= 32) result.sizes![key] = { width: v.width, height: v.height }
      }
    }
    // GAPS 23: a container's saved size is a PIN when the human sized it (fit `content-to-container`); a size an
    // arrangement stored (the tree's hug) is a hint that holds only while it still fits the content (home-containers).
    if (data.fit && typeof data.fit === 'object' && !Array.isArray(data.fit)) {
      result.fit = Object.create(null)
      for (const [key, value] of Object.entries(data.fit).slice(0, MAX_LAYOUT_ITEMS)) if (keyOK(key) && FIT_MODES.includes(value as FitMode)) result.fit![key] = value as FitMode
    }
    if (result.sizes && result.fit) for (const key of Object.keys(result.sizes)) if (key.startsWith('header:') && result.fit[key.replace(/:(expanded|collapsed)$/, '')] === 'content-to-container') result.sizes[key].pinned = true
    if (data.slots && typeof data.slots === 'object' && !Array.isArray(data.slots)) {
      result.slots = Object.create(null)
      for (const [key, value] of Object.entries(data.slots).slice(0, MAX_LAYOUT_ITEMS)) {
        const v = value as GroupSlot
        if (keyOK(key) && key.startsWith('header:["group",') && v && Number.isInteger(v.cols) && Number.isInteger(v.rows) && v.cols >= 1 && v.cols <= SLOT_DIM_MAX && v.rows >= 1 && v.rows <= SLOT_DIM_MAX) {
          const cells = Array.isArray(v.cells) ? v.cells.slice(0, v.cols * v.rows).map(c => typeof c === 'string' && keyOK(c) && c.startsWith('node:') ? c : null) : undefined
          result.slots![key] = { cols: v.cols, rows: v.rows, ...(finite(v.cellW) && v.cellW >= 200 && v.cellW <= 400 ? { cellW: v.cellW } : {}), ...(cells?.some(Boolean) ? { cells } : {}), ...(Number.isInteger(v.compact) && v.compact! >= 1 && v.compact! <= 1000 ? { compact: v.compact } : {}) }
        }
      }
    }
    result.geometry = readGeometry(data.geometry)
    if (point(data.viewport) && finite(data.viewport.zoom) && data.viewport.zoom >= .1 && data.viewport.zoom <= 3) result.viewport = { x: data.viewport.x, y: data.viewport.y, zoom: data.viewport.zoom }
  } catch { /* Invalid or future data falls back to the authored layout. */ }
  return result
}
export function loadLayout(): HomeLayout {
  try {
    const layout = readLayout(localStorage.getItem(HOME_LAYOUT_KEY))
    try {
      const camera = JSON.parse(localStorage.getItem(HOME_CAMERA_KEY) ?? 'null')
      const zoom = camera?.zoom
      if (point(camera) && finite(zoom) && zoom >= .1 && zoom <= 3) layout.viewport = { x: camera.x, y: camera.y, zoom }
    } catch { /* A damaged camera must not discard the saved document. */ }
    return layout
  } catch { return emptyLayout() }
}
export function saveLayout(layout: HomeLayout): boolean { return persistLayout(layout).ok }
/** 329: a checked write. Storage that refuses the whole document (QuotaExceededError) still gets the anchors — the
 *  founder's placements — without the derived geometry (the next launch re-settles from them). `geometryDropped`: saved,
 *  but without the geometry (over the 1.9 MB budget, or refused with it). */
export type LayoutPersist = { ok: true; bytes: number; geometryDropped?: true } | { ok: false; bytes: number; error: string }
export function persistLayout(layout: HomeLayout): LayoutPersist {
  let text = ''
  try {
    const bounded = readLayout(JSON.stringify({ version: 1, positions: {}, viewport: layout.viewport }))
    let bytes = JSON.stringify(bounded).length
    for (const [key, value] of Object.entries(layout.sizes ?? {}).slice(0, MAX_LAYOUT_ITEMS)) {
      const entry = JSON.stringify({ version: 1, positions: {}, sizes: { [key]: value } })
      if (bytes + entry.length > 1_900_000) break
      const sizes = readLayout(entry).sizes
      if (sizes && Object.keys(sizes).length) { bounded.sizes ??= Object.create(null); Object.assign(bounded.sizes!, sizes); bytes += entry.length }
    }
    for (const [key, value] of Object.entries(layout.fit ?? {}).slice(0, MAX_LAYOUT_ITEMS)) {
      const entry = JSON.stringify({ version: 1, positions: {}, fit: { [key]: value } })
      if (bytes + entry.length > 1_900_000) break
      const fit = readLayout(entry).fit
      if (fit && Object.keys(fit).length) { bounded.fit ??= Object.create(null); Object.assign(bounded.fit!, fit); bytes += entry.length }
    }
    for (const [key, value] of Object.entries(layout.slots ?? {}).slice(0, MAX_LAYOUT_ITEMS)) {
      const entry = JSON.stringify({ version: 1, positions: {}, slots: { [key]: value } })
      if (bytes + entry.length > 1_900_000) break
      const slots = readLayout(entry).slots
      if (slots && Object.keys(slots).length) { bounded.slots ??= Object.create(null); Object.assign(bounded.slots!, slots); bytes += entry.length }
    }
    for (const [key, value] of Object.entries(layout.positions).slice(0, MAX_LAYOUT_ITEMS)) {
      const entry = JSON.stringify({ version: 1, positions: { [key]: value } })
      if (bytes + entry.length > 1_900_000) break
      Object.assign(bounded.positions, readLayout(entry).positions); bytes += entry.length
    }
    const fits = !!layout.geometry && JSON.stringify(layout.geometry).length + bytes < 1_900_000
    if (fits) bounded.geometry = layout.geometry
    text = JSON.stringify(bounded)
    try { localStorage.setItem(HOME_LAYOUT_KEY, text) } catch (err) {
      if (!fits) throw err
      bounded.geometry = undefined; text = JSON.stringify(bounded); localStorage.setItem(HOME_LAYOUT_KEY, text)
      return { ok: true, bytes: text.length, geometryDropped: true }
    }
    return layout.geometry && !fits ? { ok: true, bytes: text.length, geometryDropped: true } : { ok: true, bytes: text.length }
  } catch (err) { return { ok: false, bytes: text.length, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) } }
}

/** Every container a node sits in, outermost first, by recorded membership: project, group, then run ancestry. */
/** `byId` lets a per-render caller index the nodes once instead of scanning them on every hop. */
export function containersOf(n: HomeMapNode, model: Model, byId: (id: string | undefined) => HomeMapNode | undefined = id => model.nodes.find(c => c.id === id)): string[] {
  const result = [headerLayoutKey('project', n.projectKey ?? '')]
  if (n.kind === 'agent') result.push(headerLayoutKey('group', `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`))
  let card = n.kind === 'node' ? model.nodes.find(c => c.kind === 'run' && c.run?.runId === n.run?.runId) : byId(n.parentCard)
  for (let hops = 0; card && hops < 12; hops++) { result.push(nodeLayoutKey(card)); card = byId(card.parentCard) }
  return result
}
/** Retain absolute world coordinates even when the relevance model reorders or hides work, then settle what is
 * displayed so containers never overlap or hold blank space (`settleHome`; saved anchors are not rewritten). */
export function arrangeHome(model: Model, layout: HomeLayout): Model {
  // 209 r4: a restored model carries each saved card's width too, so the display pack (`homeCompress`) keeps its slots.
  if (matchesGeometry(model, layout)) {
    // 331 r3: a slotted card is restored at its cell's width, as `arrangeSaved` drew it (else it sits half a width off its cell).
    const m = restoreGeometry(slotWidths(model), layout.geometry!, layout.sizes), restored = { ...m, nodes: m.nodes.map(n => { const e = layout.positions[nodeLayoutKey(n)]; return e && !n.slotted ? { ...n, savedWidth: savedCardWidth(n, e.w) } : n }) }
    // 266c: reused only while what is drawn NOW still fits its stored boxes (a card's drawn size follows live state the
    // document doesn't key on: idle chip vs working card, its name's width); otherwise the map settles again.
    // 335 r5: and only while every pair is drawn in its partner's next cell (a document stored before r5 settles once).
    if (storedGeometryFits(restored, layout, layout.geometry!.containers) && !pairsOutOfPlace(restored.nodes)) return restored
  }
  const raw = { ...model, containerGeometry: undefined }
  // 245-r3: rendering only reads the convention recorded by an explicit write. Membership and
  // disclosure also change the edit signature; neither is authority to migrate an old document.
  const paintedCollisions = layout.geometry?.paintedCollisions === true
  // 335 r5: settle can move a partner (a header clamp, a push): its pair is placed beside it again where it lands.
  const s0 = settleHome(arrangeSaved(raw, layout), layout, paintedCollisions), settled = layout.frozen ? s0 : { ...s0, nodes: besidePartners(s0.nodes) }
  // A drag's frozen intermediate model is not a new persisted document.
  if (layout.frozen) return settled
  // 266c: settle collides on SAVED card slots; the boxes the map DRAWS must never overlap either (the drop above is
  // left to the drag's own push while frozen).
  const arranged = separateContainers(settled, layout).model
  const containers = homeContainers(homeCompress(arranged, layout).model, layout.sizes)
  layout.geometry = captureGeometry(arranged, raw, layout, containers)
  if (paintedCollisions) layout.geometry.paintedCollisions = true
  return restoreGeometry(arranged, layout.geometry, layout.sizes)
}
/** 331: the cards of a group with a slot take its cell's width. */
function slotWidths(model: Model): Model {
  const widths = new Map(model.groups.filter(g => g.kind === 'group' && g.slot && !g.collapsed).map(g => [g.key, slotCellWidth(g.slot!)]))
  if (!widths.size) return model
  return { ...model, nodes: model.nodes.map(n => { const w = n.kind === 'agent' ? widths.get(slotGroupOf(n)) : undefined; return w ? { ...n, cellWidth: w, savedWidth: w, slotted: true } : n }) }
}
/** 209 r3: a saved card is drawn so its saved TOP-LEFT holds whatever its width does now (`anchoredCardX`). */
const leftAnchored = (n: HomeMapNode, { w, ...entry }: Entry): Omit<Entry, 'w'> & { savedWidth?: number } => ({ ...entry, x: anchoredCardX(n, entry.x, w), savedWidth: savedCardWidth(n, w) })
/** The saved arrangement before settling: where each anchor is recorded, not where it is drawn. */
/** 331 r3: each slotted group's occupancy (group key → card layout keys by cell index) for this model: the saved cells, with
 *  this render's arrivals in free cells and its departures gone (`assignCells`). Only a group with its OWN slot keeps cells
 *  (the reserved cell's borrower is one group in one cell). The membership pass saves it when it changes (home-layout-engine
 *  `withSlotOccupancy`), so the next render and a restart draw the same cards in the same cells. */
/** A2 (358, A1 finding 5): an explicit Arrange seats a worker group's cards most urgent first (`cardUrgency`): Needs you, working,
 *  waiting, idle, asleep; a pair right after its partner. Only Arrange passes it (its occupancy starts empty); a membership pass
 *  keeps every card in its cell (§30.14: status churn never moves a card). */
export function cardUrgency(model: Model): (n: Model['nodes'][number]) => number {
  const needing = new Set(model.needing ?? [])
  return n => { const a = n.agent, s = a?.state ?? n.state
    return a?.paneId && needing.has(a.paneId) ? 0 : s === 'working' ? 1 : s === 'awaiting' || s === 'waiting' || s === 'blocked' || s === 'monitoring' ? 2 : a?.asleep || s === 'asleep' ? 4 : 3 }
}
export function slotCells(model: Model, layout: Pick<HomeLayout, 'slots'>, urgency?: (n: Model['nodes'][number]) => number): Map<string, Array<string | null>> {
  const out = new Map<string, Array<string | null>>()
  if (!layout.slots) return out
  const drawn = new Map<string, string[]>()
  // r3: a pair's partner (335's `pairedWith`), so an arriving pair is seated beside it.
  const after = new Map<string, string>()
  for (const n of model.nodes) if (n.kind === 'agent') {
    // 707: a compact row is not in an ordinary cell: it never holds one (a Secretary arriving takes the cell it left).
    if (n.extraRow === undefined) { const k = slotGroupOf(n); drawn.set(k, [...(drawn.get(k) ?? []), nodeLayoutKey(n)]) }
    if (n.pairedWith) after.set(nodeLayoutKey(n), `node:${JSON.stringify(['pane', n.pairedWith.paneId])}`)
  }
  if (urgency) {
    const rank = new Map(model.nodes.filter(n => n.kind === 'agent').map(n => [nodeLayoutKey(n), urgency(n)]))
    for (const [group, keys] of drawn) if (!group.endsWith('::@leadership')) {
      const at = new Map(keys.map((k, i) => [k, i])), anchor = (k: string) => { const p = after.get(k); return p && at.has(p) ? p : k }
      drawn.set(group, [...keys].sort((a, b) => (rank.get(anchor(a)) ?? 3) - (rank.get(anchor(b)) ?? 3) || at.get(anchor(a))! - at.get(anchor(b))! || (anchor(a) === a ? 0 : 1) - (anchor(b) === b ? 0 : 1)))
    }
  }
  for (const g of model.groups) {
    if (g.kind !== 'group' || g.collapsed || !g.slot) continue
    const own = layout.slots[headerLayoutKey('group', g.key)]
    // 368: in a compact project the chip is in the header (no cell is kept for it), and a turned page is laid out in reading
    // order on its own (the saved cells are page 0's and stay).
    if (g.overflow?.page) { const { cells: _cells, ...bare } = own ?? g.slot; out.set(g.key, assignCells(bare, drawn.get(g.key) ?? [], false, after)); continue }
    // A2: with `urgency` (an explicit Arrange) the cards are seated anew, most urgent first; otherwise each keeps its cell.
    const slot = own ?? g.slot
    out.set(g.key, assignCells(urgency && !g.key.endsWith('::@leadership') ? (({ cells: _cells, ...bare }) => bare)(slot) : slot, drawn.get(g.key) ?? [], false, after))
  }
  return out
}
export function arrangeSaved(model: Model, layout: HomeLayout): Model {
  if (model.expandedLayout) return projectCollapsed(model, arrangeSaved(model.expandedLayout, layout), layout)
  const positions = layout.positions
  const defaults = new Map<string, Point>([...model.nodes.map(n => [nodeLayoutKey(n), { x: n.x, y: n.y }] as [string, Point]), ...model.groups.map(g => [headerLayoutKey(g.kind, g.key), { x: g.x ?? 0, y: g.y }] as [string, Point])])
  const hadPositions = Object.keys(positions).length > 0
  let seq = 0
  if (hadPositions) for (const p of Object.values(positions)) if (p.seq && p.seq > seq) seq = p.seq
  const remember = (key: string, p: Point, ancestors: string[], node: boolean, w?: number): Entry => {
    if (positions[key]) { positions[key].parents = ancestors; return positions[key] }
    // 216: `arrival` marks an anchor created after the layout existed BY THIS BUILD; settle places such a card in free space.
    const next: Entry = { x: p.x, y: p.y, parents: ancestors, manual: false, ...(w === undefined ? {} : { w }), ...(hadPositions ? { seq: seq + 1, arrival: 1 as const } : {}) }
    const anchor = [...ancestors.slice(1), ...ancestors.slice(0, 1)].find(id => positions[id] && defaults.has(id))
    if (anchor) { const original = defaults.get(anchor)!; next.x += positions[anchor].x - original.x; next.y += positions[anchor].y - original.y }
    // New arrivals get a free slot below occupied work, including currently hidden work.
    // Existing positions are never relaxed/repacked by a poll.
    if (hadPositions && node) {
      const occupied = Object.entries(positions).filter(([k]) => k.startsWith('node:')).map(([, v]) => v)
      for (let attempts = 0; attempts <= occupied.length; attempts++) {
        const hits = occupied.filter(v => Math.abs(v.x - next.x) < 400 && Math.abs(v.y - next.y) < 440)
        if (!hits.length) break
        next.y = Math.max(...hits.map(v => v.y)) + 440
      }
    }
    if (Object.keys(positions).length >= MAX_LAYOUT_ITEMS) { const retired = Object.keys(positions).find(id => !defaults.has(id)); if (retired) delete positions[retired] }
    if (Object.keys(positions).length < MAX_LAYOUT_ITEMS) { positions[key] = next; if (next.seq) seq = next.seq }
    return next
  }
  // 335 r5: a pair is drawn in its partner's next cell (`besidePartners`), not at its own saved anchor.
  let nodes = besidePartners(model.nodes.map(n => ({ ...n, ...leftAnchored(n, remember(nodeLayoutKey(n), n, containersOf(n, model), true, anchorWidth(n))) })))
  const groups = model.groups.map(g => {
    const ancestors = g.kind === 'group' ? [headerLayoutKey('project', g.projectKey ?? g.key.split('::')[0])] : []
    const own = remember(headerLayoutKey(g.kind, g.key), { x: g.x ?? 0, y: g.y }, ancestors, false)
    // 331 r2: the one group without a slot is drawn in its project's reserved cell (that cell's saved anchor, which an
    // Arrange wrote where it drew it, and which a project drag carries).
    const cell = g.kind === 'group' && g.reserveOf ? positions[headerLayoutKey('group', g.reserveOf)] : undefined
    return cell ? { ...g, ...own, x: cell.x, y: cell.y } : { ...g, ...own }
  })
  // 331: a group with a slot draws its cards in the slot's cells (the model already chose which a full slot draws): never at
  // their own saved anchors, so an arrival or a departure changes a cell, never the slot or its neighbours. r3: each card in
  // ITS cell (the saved occupancy, `slotCells`): a departure leaves a hole, nothing compacts.
  const slotted = new Map(groups.filter(g => g.kind === 'group' && g.slot && !g.collapsed).map(g => [g.key, g]))
  if (slotted.size) {
    const cells = slotCells(model, layout)
    nodes = nodes.map(n => {
      const g = n.kind === 'agent' ? slotted.get(slotGroupOf(n)) : undefined
      if (!g) return n
      const i = Math.max(0, cells.get(g.key)?.indexOf(nodeLayoutKey(n)) ?? 0)
      const cellW = slotCellWidth(g.slot!), c = slotCell(g.x ?? 0, g.y, g.slot!, i, cardHeightOf(n))
      // 683 r3: a one-cell Leads area's second card (the Secretary) sits under the first inside that cell.
      const x = n.extraRow !== undefined ? compactCell(g.x ?? 0, g.y, g.slot!, n.extraRow) : undefined
      return { ...n, x: x ? x.x : c.x, y: x ? x.y : c.y + (n.sharedCell ? SHARED_ROW_H + SLOT_GAP : 0), cellWidth: cellW, savedWidth: cellW, slotted: true }
    })
  }
  // Summary capacity is part of the saved card footprint, not a selection or
  // neighboring-drag effect. Compute it once; translation preserves it.
  nodes = inlineSelectionModel({ ...model, nodes, groups }).nodes
  for (const n of nodes) {
    const entry = positions[nodeLayoutKey(n)]
    if (entry && n.kind !== 'group') entry.detailHeight ??= n.detailHeight ?? 0
  }
  const regions = model.regions.map(r => {
    const key = nodeLayoutKey(model.nodes.find(n => n.id === r.key)!)
    const members = nodes.filter(n => nodeLayoutKey(n) === key || positions[nodeLayoutKey(n)]?.parents.includes(key))
    const boxes = members.map(contentBox)
    return { ...r, left: Math.min(...boxes.map(b => b.left)) - 6, right: Math.max(...boxes.map(b => b.right)) + 6, top: Math.min(...boxes.map(b => b.top)) - 6, bottom: Math.max(...boxes.map(b => b.bottom)) + 6 }
  })
  return { ...model, nodes, groups, regions, width: Math.max(model.width, ...nodes.map(n => n.x + 260)), height: Math.max(model.height, ...nodes.map(n => n.y + 220)) }
}
/** 235c r4: an entry becoming a manual anchor is no longer `pushed` (manual is the stronger claim). */
export const unpushed = <E extends { pushed?: true }>(e: E): E => { if (!e.pushed) return e; const { pushed: _pushed, ...rest } = e; return rest as E }
export function moveLayout(base: HomeLayout, key: string, delta: Point): HomeLayout {
  const next = { ...base, positions: { ...base.positions } }
  for (const [id, p] of Object.entries(base.positions)) if (id === key || p.parents.includes(key)) next.positions[id] = { ...(id === key ? unpushed(p) : p), manual: id === key ? true : p.manual, x: Math.max(-LIMIT, Math.min(LIMIT, p.x + delta.x)), y: Math.max(-LIMIT, Math.min(LIMIT, p.y + delta.y)) }
  return next
}

/** Promote only explicitly dragged items to their displayed anchors. Automatic
 * descendants retain expanded anchors and manual flags: collapse remains a
 * projection, so reopening can make room for them. moveLayoutMany translates
 * the saved subtree once without applying the root's compaction to children. */
export function materializeDraggedLayout(base: HomeLayout, model: Model, keys: Set<string>): HomeLayout {
  const displayed = new Map<string, Point & { w?: number }>([
    ...model.nodes.map(n => { const w = anchorWidth(n); return [nodeLayoutKey(n), { x: n.x, y: n.y, ...(w === undefined ? {} : { w }) }] as [string, Point] }),
    ...model.groups.map(g => [headerLayoutKey(g.kind, g.key), { x: g.x ?? 0, y: g.y }] as [string, Point]),
  ])
  const next = { ...base, positions: { ...base.positions } }
  for (const key of keys) {
    const saved = base.positions[key], shown = displayed.get(key)
    if (saved && shown) { const { arrival: _arrival, ...rest } = unpushed(saved); next.positions[key] = { ...rest, ...shown, manual: true } } // drawn: with its width (w); a placed anchor is no longer an arrival (216)
  }
  return next
}

export function moveLayoutMany(base: HomeLayout, keys: Set<string>, delta: Point): HomeLayout {
  const next = { ...base, positions: { ...base.positions } }
  for (const [id, p] of Object.entries(base.positions)) if (keys.has(id) || p.parents.some(k => keys.has(k))) next.positions[id] = { ...(keys.has(id) ? unpushed(p) : p), manual: keys.has(id) ? true : p.manual, x: Math.max(-LIMIT, Math.min(LIMIT, p.x + delta.x)), y: Math.max(-LIMIT, Math.min(LIMIT, p.y + delta.y)) }
  return next
}
export function marqueeHits(nodes: HomeMapNode[], from: Point, to: Point): Set<string> {
  const left = Math.min(from.x, to.x), right = Math.max(from.x, to.x), top = Math.min(from.y, to.y), bottom = Math.max(from.y, to.y)
  return new Set(nodes.filter(n => { const box = contentBox(n); return box.right >= left && box.left <= right && box.bottom >= top && box.top <= bottom }).map(nodeLayoutKey))
}

/** Collapse is disclosure only: every visible anchor keeps its saved (expanded) position, so
 * collapsing or expanding a group never moves sibling groups or other projects (F4). The gap a
 * collapsed group leaves is reclaimed only by an explicit Auto-arrange. Layouts saved before
 * this rule carry `projection` offsets; `legacyProjection` keeps drawing those, read-only. */
function projectCollapsed(model: Model, full: Model, layout: HomeLayout): Model {
  const reference = model.expandedLayout!
  const legacy = legacyProjection(model, layout)
  const groups = model.groups.map(g => {
    const placed = full.groups.find(v => v.key === g.key && v.kind === g.kind), original = reference.groups.find(v => v.key === g.key && v.kind === g.kind)
    const offset = legacy(headerLayoutKey(g.kind, g.key), { x: g.x ?? 0, y: g.y }, original && { x: original.x ?? 0, y: original.y })
    // 425: a collapsed group with no expanded twin (open, it would have no slot in a project arranged under 368, so the
    // expanded model does not draw it) is drawn at its own saved place (`withCollapsedPlaced` gives it one). It was drawn
    // at its raw default, outside the packed groups, with no anchor a drag or an Arrange could move.
    const own = !placed && g.kind === 'group' && g.collapsed ? layout.positions[headerLayoutKey('group', g.key)] : undefined
    return { ...g, x: (own?.x ?? placed?.x ?? g.x ?? 0) + offset.x, y: (own?.y ?? placed?.y ?? g.y) + offset.y }
  })
  const nodes = model.nodes.map(n => {
    if (n.kind === 'group') { const group = groups.find(g => g.key === n.group!.key)!; return { ...n, x: group.x ?? 0, y: group.y, group } }
    const placed = full.nodes.find(v => v.id === n.id), offset = legacy(nodeLayoutKey(n), n, reference.nodes.find(v => v.id === n.id))
    // 425: a card in a slot stays a slot card (`slotted`, its cell's width). Without them the settle took every slot card
    // for a loose one and stacked the project's groups one under another whenever ANY group key was in the collapsed list.
    return { ...n, detailHeight: placed?.detailHeight, savedWidth: placed?.savedWidth, ...(placed?.slotted ? { slotted: true, cellWidth: placed.cellWidth } : {}), x: (placed?.x ?? n.x) + offset.x, y: (placed?.y ?? n.y) + offset.y }
  })
  // A compact container yields to explicitly placed visible content. This is
  // display-only displacement; no saved child or manual anchor is rewritten.
  const fixed = (n: HomeMapNode) => {
    const entry = layout.positions[nodeLayoutKey(n)]
    const original = n.kind === 'group' ? reference.groups.find(g => g.kind === 'group' && g.key === n.group!.key) : reference.nodes.find(v => v.id === n.id)
    return entry && (entry.manual === true || entry.pushed === true || entry.manual === undefined && (!original || Math.abs(entry.x - (original.x ?? 0)) >= .01 || Math.abs(entry.y - original.y) >= .01))
  }
  const occupied = nodes.filter(fixed).map(contentBox)
  for (const n of nodes.filter(n => n.kind === 'group')) {
    if (fixed(n)) continue
    for (let attempt = 0; attempt <= occupied.length; attempt++) {
      const box = contentBox(n), hits = occupied.filter(b => box.left < b.right + 12 && box.right + 12 > b.left && box.top < b.bottom + 12 && box.bottom + 12 > b.top)
      if (!hits.length) break
      n.y += Math.max(...hits.map(b => b.bottom)) + 12 - box.top
    }
    const group = groups.find(g => g.kind === 'group' && g.key === n.group!.key)!
    group.y = n.y; n.group = group; occupied.push(contentBox(n))
  }
  const regions = model.regions.map(r => {
    const key = nodeLayoutKey(nodes.find(n => n.id === r.key)!)
    const boxes = nodes.filter(n => nodeLayoutKey(n) === key || layout.positions[nodeLayoutKey(n)]?.parents.includes(key)).map(contentBox)
    return { ...r, left: Math.min(...boxes.map(b => b.left)) - 6, right: Math.max(...boxes.map(b => b.right)) + 6, top: Math.min(...boxes.map(b => b.top)) - 6, bottom: Math.max(...boxes.map(b => b.bottom)) + 6 }
  })
  return { ...model, nodes, groups, regions, height: Math.max(model.height, ...nodes.map(n => contentBox(n).bottom + 16)), width: Math.max(model.width, ...nodes.map(n => contentBox(n).right + 16)) }
}

const NO_OFFSET: Point = { x: 0, y: 0 }
/** Upgrade adapter for layouts saved by the collapse projection that A5 replaced. That version drew
 * an automatic anchor at its saved (expanded) position plus a recorded `projection` offset while
 * groups were collapsed; ignoring the offset would move saved work on first load. This returns the
 * recorded offset under exactly that version's rules for when it was still drawn: the entry is
 * automatic, and it is its project's root, predates disclosure tracking, was recorded under the
 * current disclosure, or its project's compaction is unchanged since. It never creates, rewrites
 * or persists an offset; hidden expanded anchors and manual flags are untouched. Any explicit
 * write folds the drawn offset into the anchor (`settleLegacyProjection`), so this is bounded:
 * once every legacy entry has been written or its project's disclosure changes, it returns zero. */
function legacyProjection(model: Model, layout: HomeLayout) {
  const reference = model.expandedLayout!
  let hash = 2166136261
  for (const c of model.layoutDisclosure ?? '') hash = Math.imul(hash ^ c.charCodeAt(0), 16777619)
  const disclosure = String(hash >>> 0)
  const near = (a: Point, b: Point) => Math.abs(a.x - b.x) < .01 && Math.abs(a.y - b.y) < .01
  return (key: string, raw: Point, original: Point | undefined): Point => {
    const saved = layout.positions[key], p = saved?.projection
    if (!p || !original || !p.x && !p.y) return NO_OFFSET
    const auto = saved.manual === false && saved.pushed !== true || saved.manual === undefined && (p.source ? saved.x === p.source.x && saved.y === p.source.y : near(saved, original))
    if (!auto) return NO_OFFSET
    const rootKey = saved.parents[0] ?? key
    if (key === rootKey || p.disclosure === undefined || p.disclosure === disclosure) return p
    const root = model.groups.find(g => headerLayoutKey(g.kind, g.key) === rootKey), originalRoot = reference.groups.find(g => headerLayoutKey(g.kind, g.key) === rootKey)
    const rootOffset = layout.positions[rootKey]?.projection, rooted = rootOffset && root && originalRoot
    const now = { x: raw.x - original.x + (rooted ? rootOffset.x - ((root.x ?? 0) - (originalRoot.x ?? 0)) : 0), y: raw.y - original.y + (rooted ? rootOffset.y - (root.y - originalRoot.y) : 0) }
    return Math.abs(now.x - p.x) < .5 && Math.abs(now.y - p.y) < .5 ? p : NO_OFFSET
  }
}
/** An explicit write stores the drawn anchor, so a legacy offset must not be drawn a second time.
 * The metadata (scope, disclosure, source) is kept; only its offset becomes zero. */
export const settleLegacyProjection = <E extends { projection?: Point }>(entry: E): E =>
  entry.projection && (entry.projection.x || entry.projection.y) ? { ...entry, projection: { ...entry.projection, x: 0, y: 0 } } : entry
