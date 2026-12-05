/** 331 (founder 5 Oct on release268: "the BirdBite project just moved again as new agents appeared … groups should always be
 *  visible … we need a proper way so things don't change that much"). A group's SLOT: a fixed box, set by an explicit Arrange,
 *  that holds at most `cols × rows` cards. Arrivals, departures, sleep and wake change what is inside a slot, never its size,
 *  so they never change a project's size and never push a neighbour.
 *
 *  Measured on his storage (tmp/next191/331-stable-map): BirdBite's 1,174 px drop was its own hidden all-asleep groups coming
 *  back at stale saved anchors (Research at y 2,477) — BirdBite grew from 1,133 to 8,690 px tall into HormesisWorkspace's
 *  column. A replay of one day of his fleet: 4 project moves and 55 project size changes under release268's rules, 0 and 0
 *  with slots.
 *
 *  Geometry, relative to the group header anchor (g.x, g.y), in the shape home-containers draws a group:
 *  box   left g.x + 16, top g.y − 8; the header strip, then the cards from top + GROUP_HEAD;
 *  cells `cellW` wide, SLOT_ROW tall (a lead card plus the card gap), SLOT_GAP apart. */
import type { GroupSlot, HomeLayout } from '../home-layout'
import { isSecretaryRole, type LeadIdentityLike } from '../../../shared/lead-membership'
// A leaf module (home-layout and home-containers import it): type-only imports from home-layout, no runtime cycle.
/** A2 (358, founder's pick on card b251fca3, "no arbitrary limits"): a slot has no fixed cap. Its shape follows its card count
 *  (`slotShape`) and the room on the map is the only thing that shrinks it (`fitSlotsToRoom`). SLOT_DIM_MAX bounds a saved slot
 *  read back from storage (corrupt data), never what Arrange gives a group. */
export const SLOT_DIM_MAX = 1000
/** The aspect (width / height) a slot's box is shaped to when its project shares the map: about square. It keeps 331's two
 *  columns up to twelve cards and widens past that (13 → 3 × 5, 30 → 4 × 8), so a project's groups mostly share one width and
 *  pack densely into its landscape band. At 1.6 (the project's own target) a 7-card group took three columns (806 px) beside
 *  540 px ones, and the only dense packing left was a column (A2 triage, 684 fleet: a 806 × 2116 project, map aspect .83). */
export const SLOT_ASPECT = 1
const groupKey = (key: string) => `header:${JSON.stringify(['group', key])}`
import type { HomeMapHeader, HomeMapModel, HomeMapNode } from '../home-map-model'
import { CARD_BASE_H, CARD_BASE_W } from './card-width'
import { isLeadCard } from './lead-card'
import { TREE_GAPS } from '../home-tree-metrics'

/** Header strip plus the card pad: where the first row of cards starts below the box's top (= home-compress GROUP_HEAD). */
export const SLOT_HEAD = 44 + TREE_GAPS.cardPad
export const SLOT_GAP = TREE_GAPS.cardGap
export const SLOT_ROW = CARD_BASE_H.lead + SLOT_GAP
/** The widest a cell is made at Arrange: a longer name is drawn truncated in its cell (the box never widens for it). */
export const SLOT_CELL_MAX = 360
export type SlotWithCell = GroupSlot & { cellW: number }

export const slotCellWidth = (slot: GroupSlot): number => slot.cellW ?? CARD_BASE_W.lead
/** 707: the height of a Leads box's compact rows (the leads and Secretaries beyond its cells), each SHARED_ROW_H plus a gap. */
export const compactHeight = (slot: Pick<GroupSlot, 'compact'>): number => (slot.compact ?? 0) * (SHARED_ROW_H + SLOT_GAP)
/** The slot's box for a group header anchored at (x, y). */
export function slotBox(x: number, y: number, slot: GroupSlot): { left: number; top: number; right: number; bottom: number } {
  const w = slotCellWidth(slot), left = x + 16, top = y - 8
  return { left, top, right: left + 2 * TREE_GAPS.cardPad + slot.cols * w + (slot.cols - 1) * SLOT_GAP, bottom: top + SLOT_HEAD + slot.rows * SLOT_ROW - SLOT_GAP + compactHeight(slot) + TREE_GAPS.cardPad }
}
/** 707: centre of compact row cell `e` (reading order, `cols` to a row) of a Leads box, under its cells. */
export function compactCell(x: number, y: number, slot: GroupSlot, e: number): { x: number; y: number } {
  const w = slotCellWidth(slot), b = slotBox(x, y, slot), col = e % slot.cols, row = Math.floor(e / slot.cols)
  return { x: b.left + TREE_GAPS.cardPad + col * (w + SLOT_GAP) + w / 2, y: b.top + SLOT_HEAD + slot.rows * SLOT_ROW + row * (SHARED_ROW_H + SLOT_GAP) + SHARED_ROW_H / 2 }
}
/** Centre of cell `i` (row-major) of a slot whose header is anchored at (x, y), for a card `h` tall (top-aligned in its row). */
export function slotCell(x: number, y: number, slot: GroupSlot, i: number, h: number): { x: number; y: number } {
  const w = slotCellWidth(slot), b = slotBox(x, y, slot), col = i % slot.cols, row = Math.floor(i / slot.cols)
  return { x: b.left + TREE_GAPS.cardPad + col * (w + SLOT_GAP) + w / 2, y: b.top + SLOT_HEAD + row * SLOT_ROW + h / 2 }
}
/** 335 r6 (R5-F2, at the 331 seam): the same lead-versus-agent rule as the renderer (`isLeadCard`): a pair in Leads is agent-sized. */
export const cardHeightOf = (n: HomeMapNode): number => n.cardSlotHeight ?? (isLeadCard(n) ? CARD_BASE_H.lead : CARD_BASE_H.worker)

/** 331 r2: a slot resized by hand: the box the pointer (or the keyboard) asked for, snapped to whole cells. r3: the cards keep
 *  their cells (those past the new capacity are dropped and take a free cell again). */
export function resizedSlot(slot: GroupSlot, width: number, height: number, _leadership = false): SlotWithCell {
  const w = slotCellWidth(slot)
  // A2: the box the person asks for, in whole cells (it was capped at 2 × 3, 2 × 12 for Leads).
  const cols = Math.max(1, Math.min(SLOT_DIM_MAX, Math.round((width - 2 * TREE_GAPS.cardPad + SLOT_GAP) / (w + SLOT_GAP))))
  const rows = Math.max(1, Math.min(SLOT_DIM_MAX, Math.round((height - SLOT_HEAD - TREE_GAPS.cardPad + SLOT_GAP) / SLOT_ROW)))
  return { cols, rows, cellW: w, ...keptCells(slot, cols * rows) }
}

/** 331 r3 (the agent's ruling, 6 Oct): which members a full slot draws. The most urgent first (`rank`, ties in model order), and a
 *  pair FOLLOWS ITS PARTNER: drawn right after it when it is drawn (ahead of every other member), folded with it into the chip
 *  when it is not, so a pair is never drawn without its partner and never displaces the main lead. `partner`: a pair's pane →
 *  its partner (335 r4 `placePairs().partner`); a pair whose partner is not in this group ranks by `rank` alone. */
export function slotKeep<A extends { paneId?: string }>(agents: readonly A[], cap: number, rank: (a: A) => number, partner: ReadonlyMap<string, { paneId?: string }>): Set<A> {
  const here = new Set(agents.map(a => a.paneId))
  const raw = (a: A) => { const p = a.paneId ? partner.get(a.paneId)?.paneId : undefined; return p && p !== a.paneId && here.has(p) ? p : undefined }
  // A partner is never itself a pair (335); a record saying so is ignored rather than dropping both.
  const partnerHere = (a: A) => { const p = raw(a); return p && !agents.some(b => b.paneId === p && raw(b)) ? p : undefined }
  const order: A[] = []
  for (const { a } of agents.map((a, i) => ({ a, i })).filter(e => !partnerHere(e.a)).sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i))
    order.push(a, ...agents.filter(p => partnerHere(p) === a.paneId))
  return new Set(order.slice(0, cap))
}

/** 683 r3 (Lena: the saved one-cell box keeps its size): a Leads slot of ONE cell that holds a Secretary paired with a lead
 *  draws that lead and the Secretary inside the cell, stacked, each as one compact row (`SHARED_ROW_H`). The pane → 0 (lead,
 *  top) or 1 (Secretary, below) it seats; undefined for any other slot. Nothing else is exempt from the fold or the cap. */
export const SHARED_ROW_H = 36
export function sharedLeadCell<A extends { paneId?: string; agentIdentity?: LeadIdentityLike | null }>(slot: GroupSlot, agents: readonly A[], leadPane: string): Map<string, 0 | 1> | undefined {
  if (slot.cols * slot.rows !== 1) return undefined
  const sec = agents.find(a => a.paneId && a.paneId !== leadPane && isSecretaryRole(a.agentIdentity))
  return sec?.paneId && agents.some(a => a.paneId === leadPane) ? new Map([[leadPane, 0], [sec.paneId, 1]]) : undefined
}

/** 331 r3 (Codex verdict P1-1: cards re-indexed from zero on every render, so a departure compacted the slot). A slot's
 *  OCCUPANCY: which card holds which cell (`slot.cells`, card layout keys by cell index, saved in the layout). A card on the
 *  map keeps its cell; a departure or a fold leaves its cell empty (nothing moves up or sideways); a new occupant takes the
 *  first free cell in reading order, a hole first. `drawn`: the cards the model draws in this slot, in model order (it already
 *  capped a full slot). `chip`: the last cell is the "+N more" chip's (a full slot other than Leads), so no card may hold it.
 *  `after` (the 335 r5 seam: a pair's card key → its partner's; the agent's ruling 6 Oct, stability first, adjacency where it is
 *  free): an ARRIVING pair takes its partner's right cell on the same row if free, else its left cell if free, else the first
 *  free cell. A card already in a cell keeps it (nothing moves on its own); Arrange is where adjacency is enforced (its
 *  occupancy starts empty, `chooseSlots`, so the cards are laid in model order: partner, then pair). */
export function assignCells(slot: GroupSlot, drawn: readonly string[], chip = false, after?: ReadonlyMap<string, string>): Array<string | null> {
  const cap = Math.max(0, slot.cols * slot.rows - (chip ? 1 : 0)), here = new Set(drawn)
  const out: Array<string | null> = Array.from({ length: cap }, (_, i) => { const k = slot.cells?.[i]; return k && here.has(k) ? k : null })
  const free = (i: number) => i >= 0 && i < cap && out[i] === null
  const beside = (k: string) => {
    const p = after?.get(k), j = p ? out.indexOf(p) : -1, col = j % slot.cols
    return j < 0 ? -1 : col < slot.cols - 1 && free(j + 1) ? j + 1 : col > 0 && free(j - 1) ? j - 1 : -1
  }
  const placed = new Set(out)
  for (const k of drawn) { if (placed.has(k)) continue; const b = beside(k), i = b >= 0 ? b : out.indexOf(null); if (i < 0) break; out[i] = k; placed.add(k) }
  return out
}
/** The saved occupancy trimmed to `cap` cells (a resize, or an Arrange of a held group, keeps its cards where they are). */
export const keptCells = (slot: GroupSlot, cap: number): Pick<GroupSlot, 'cells'> => { const c = slot.cells?.slice(0, cap); return c?.some(Boolean) ? { cells: c } : {} }
/** The slot group key a card is drawn in (`project::group`, Leadership as `@leadership`). */
export const slotGroupOf = (n: HomeMapNode): string => `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`
/** The box of a `cols` × `rows` slot of `cellW` cells (what `slotBox` draws). */
export const slotSize = (cols: number, rows: number, cellW: number): { width: number; height: number } =>
  ({ width: 2 * TREE_GAPS.cardPad + cols * cellW + (cols - 1) * SLOT_GAP, height: SLOT_HEAD + rows * SLOT_ROW - SLOT_GAP + TREE_GAPS.cardPad })
/** A2 (358, A1 finding 1: a 30-card group drew 7 cards and "+24 more" on a three-quarters empty view): the shape of a slot for
 *  `n` cards, the columns whose box is nearest `aspect` (log distance; a tie takes fewer columns). Two columns from two cards
 *  (331's rule, kept: 2 × 1 to 2 × 6 for 2 to 12 cards at SLOT_ASPECT), more past that (13 → 3 × 5, 30 → 4 × 8).
 *  A column count that adds no row back is skipped (it would only add empty cells). */
export function slotShape(n: number, cellW: number, aspect = SLOT_ASPECT): { cols: number; rows: number } {
  if (n <= 1) return { cols: 1, rows: 1 }
  let best = { cols: 2, rows: Math.ceil(n / 2), d: Infinity }
  for (let cols = 2; cols <= n; cols++) {
    const rows = Math.ceil(n / cols)
    if (cols > 2 && rows === Math.ceil(n / (cols - 1))) continue
    const { width, height } = slotSize(cols, rows, cellW), d = Math.abs(Math.log(width / height / aspect))
    if (d < best.d - 1e-9) best = { cols, rows, d }
    else if (width / height > aspect) break
  }
  return { cols: best.cols, rows: best.rows }
}
/** The slot Arrange gives a group: room for every card it draws (`peak`), shaped by `slotShape` (no cap: A2, founder's rule of
 *  no fixed count caps; only the map's room shrinks a slot, `fitSlotsToRoom`); a leadership group fits every lead (leads never
 *  fold). One card wide while it has had one card. `cellW`: its widest card now, within [the lead card's width, SLOT_CELL_MAX]. */
export function slotFor(peak: number, _leadership: boolean, widest: number, aspect = SLOT_ASPECT): SlotWithCell {
  const n = Math.max(1, Math.round(peak)), cellW = Math.round(Math.min(SLOT_CELL_MAX, Math.max(CARD_BASE_W.lead, widest)))
  return { ...slotShape(n, cellW, aspect), cellW }
}
/** Arrange's readable floor (= ARRANGE_READABLE_ZOOM, home-camera): the room a map has is its visible area at this zoom. */
export const SLOT_ROOM_ZOOM = .4
/** How much of the room an arrangement's boxes can fill (the project void target, 25 %, and the gaps between them). */
const ROOM_FILL = .7
/** A2 r3: the rooms an Arrange tries, as a share of the visible map at the floor, when the full slots do not fit it (`toRoom`,
 *  useHomeLayout): each step fits the slots tighter, until the packing reads at the floor. */
export const ROOM_SQUEEZE = [1, .85, .7, .55, .4] as const
/** A2 (358): "+N more" only when even the room does not hold every card. `room` is the visible map in world units at the readable
 *  floor (the visible px ÷ SLOT_ROOM_ZOOM). While the slots' boxes (each with its group gap, one header strip and padding per
 *  project) need more than ROOM_FILL of it, the tallest worker slot gives up one row (most cards first on a tie; Leads never:
 *  leads never fold). A shrunk slot draws its most urgent cards and pages the rest ("+N"). A measurement, never a count cap:
 *  on a large screen nothing shrinks, on a small one the biggest group shrinks first. Returns a new record. */
export function fitSlotsToRoom(given: Record<string, SlotWithCell>, room: { width: number; height: number }, projectOf: (key: string) => string, fixed: (key: string) => boolean): Record<string, SlotWithCell> {
  const slots = { ...given }
  if (!(room.width > 0 && room.height > 0)) return slots
  const keys = Object.keys(slots).filter(k => !k.includes('::@arranged"]') && !k.includes('::@reserve"]'))
  const pad = TREE_GAPS.padding, gap = TREE_GAPS.groupGap, head = 38
  const need = () => {
    const byProject = new Map<string, { area: number; widest: number }>()
    for (const k of keys) { const s = slots[k], { width, height } = slotSize(s.cols, s.rows, slotCellWidth(s)), p = byProject.get(projectOf(k)) ?? { area: 0, widest: 0 }
      byProject.set(projectOf(k), { area: p.area + (width + gap) * (height + gap), widest: Math.max(p.widest, width) }) }
    let total = 0
    for (const p of byProject.values()) total += p.area + (p.widest + 2 * pad) * (head + 2 * pad) + TREE_GAPS.rootGap * (p.widest + Math.sqrt(p.area))
    return total
  }
  // A2 r3 (Codex r2 FAIL 1): no slot wider than the room (one project with 90 cards was 6 columns, 1,640 px, in a 1,430 px room:
  // its right column was off the first frame); it gives up columns first, its other cards page in place.
  for (const k of keys) { if (fixed(k)) continue; let s = slots[k]
    while (s.cols > 1 && slotSize(s.cols, s.rows, slotCellWidth(s)).width + 2 * pad > room.width) s = { ...s, cols: s.cols - 1 }
    slots[k] = s }
  const budget = ROOM_FILL * room.width * room.height
  for (let guard = 0; guard < 10_000 && need() > budget; guard++) {
    const k = keys.filter(k => !fixed(k) && slots[k].rows > 1).sort((a, b) => slots[b].rows - slots[a].rows || slots[b].cols * slots[b].rows - slots[a].cols * slots[a].rows || (a < b ? -1 : 1))[0]
    if (!k) break
    slots[k] = { ...slots[k], rows: slots[k].rows - 1 }
  }
  return slots
}

/** Every group `model` draws, with the slot an Arrange gives it. 368 r3 (founder, 8 Oct: "I kinda liked the old arrange better
 *  though, it made things more compact"; PM ruling 8 Oct, the hybrid): Arrange packs tight. A slot is sized to what the group
 *  draws NOW (was: its 7-day peak, and never smaller than the slot it had); no project reserves a next cell (was: a 1 × 1 cell
 *  per project, a 184 px empty band under 7 of his 8 projects); `model` is the map without its all-asleep groups, so they get
 *  no slot and take no room (was: a "wakes here" slot each, 11 empty groups on his fleet). Between two Arranges nothing
 *  moves or resizes on its own (PM ruling 9 Oct, strict): a full slot keeps its box and pages through its other members in
 *  place (the "+N" in its header), and a group without a slot is given one only in free room inside its project.
 *  `held(groupHeaderKey, projectHeaderKey)`: an Inspector pin or lock on the group or its project. Arrange leaves such a
 *  container's size and interior as they are (§4.1), so its groups keep the slot they had (or stay without one). */
/** A2 (358): `fit.room`, the visible map in world units at the readable floor (`fitSlotsToRoom`); `fit.aspect`, the shape a slot
 *  takes (`slotShape`): the landscape target, or the view's own when one project has the map to itself (A1 finding 6). */
export function chooseSlots(model: HomeMapModel, layout: Pick<HomeLayout, 'slots'>, widthOf: (n: HomeMapNode) => number, held: (group: string, project: string) => boolean = () => false, fit: { room?: { width: number; height: number }; aspect?: number } = {}): Record<string, SlotWithCell> {
  const out: Record<string, SlotWithCell> = {}, kept = new Set<string>()
  const members = new Map<string, HomeMapNode[]>()
  for (const n of model.nodes) if (n.kind === 'agent') { const k = slotGroupOf(n); members.set(k, [...(members.get(k) ?? []), n]) }
  for (const g of model.groups) {
    // 368: every project this Arrange lays out is marked as arranged under 368 (`compactProjects`), also one that draws no
    // group now (everyone in it asleep): its groups that wake later follow the strict rules too. Not a held project: Arrange
    // leaves its interior, so it stays as it was arranged before.
    if (g.kind === 'project') {
      const mark = groupKey(arrangedKey(g.key)), cell = groupKey(reserveKey(g.key))
      if (held(mark, `header:${JSON.stringify(['project', g.key])}`)) { for (const k of [mark, cell]) { const had = layout.slots?.[k]; if (had) out[k] = { cols: had.cols, rows: had.rows, cellW: slotCellWidth(had), ...keptCells(had, had.cols * had.rows) } } continue }
      out[mark] = { cols: 1, rows: 1, cellW: CARD_BASE_W.lead }
      continue
    }
    if (g.kind !== 'group' || g.collapsed || isReserve(g.key)) continue
    const key = groupKey(g.key), had = layout.slots?.[key]
    if (held(key, `header:${JSON.stringify(['project', g.projectKey ?? g.key.split('::')[0]])}`)) { if (had) { out[key] = { cols: had.cols, rows: had.rows, cellW: slotCellWidth(had), ...keptCells(had, had.cols * had.rows) }; kept.add(key) } continue }
    const list = members.get(g.key) ?? [], drawn = list.length + (g.overflow?.n ?? 0)
    if (!drawn) continue
    // r3 (the agent's ruling, 6 Oct): Arrange is where adjacency is enforced, so its occupancy starts empty and the cards are laid in
    // model order (partner, then pair; `assignCells`). A held group keeps its interior, cells included (above).
    out[key] = slotFor(drawn, !!g.leadership, Math.max(0, ...list.map(widthOf)), fit.aspect)
    if (g.leadership) kept.add(key)
  }
  // A2 r3 (Codex r2 FAIL 1): the fitted record is the answer (it was computed and dropped, and the unfitted one returned: at
  // 900 × 800 one lead with 90 drew 6 × 15 cells, 25 cards off the first frame, no paging control).
  return fit.room ? fitSlotsToRoom(out, fit.room, k => { try { return String(JSON.parse(k.slice('header:'.length))[1]).split('::')[0] } catch { return k } }, k => kept.has(k)) : out
}

/** 331 r2: the reserved cell of a project: a hidden group key no agent can have (`@` names are the map's own). A group that
 *  has no slot yet (a new group, or one whose agents were all in the Archived tier at Arrange) is drawn in it; with two or
 *  more such groups the cell becomes the "More groups" strip (one row per group, its cards in the chip list). The project
 *  never grows for them: the next Arrange gives them slots. */
export const RESERVE = '@reserve'
export const reserveKey = (projectKey: string) => `${projectKey}::${RESERVE}`
export const isReserve = (groupKey: string) => groupKey.endsWith(`::${RESERVE}`)
/** A group key's slot from a layout, by `${projectKey}::${group}`. */
export const slotLookup = (layout: Pick<HomeLayout, 'slots'>) => (gk: string): GroupSlot | undefined => layout.slots?.[groupKey(gk)]
/** 368: a project ARRANGED UNDER 368 ("compact"): Arrange left its mark (`<project>::@arranged`, a slot key no agent can
 *  have, never drawn) and no reserved cell (every Arrange before 368 left one per project, `chooseSlots` no longer does). Only
 *  such a project follows the strict rules; one arranged before 368, or never arranged, is laid out exactly as before until
 *  the human presses Arrange. */
export const ARRANGED = '@arranged'
export const arrangedKey = (projectKey: string) => `${projectKey}::${ARRANGED}`
const compactMemo = new WeakMap<object, ReadonlySet<string>>()
export function compactProjects(layout: Pick<HomeLayout, 'slots'>): (projectKey: string) => boolean {
  const slots = layout.slots
  if (!slots) return () => false
  let set = compactMemo.get(slots)
  if (!set) {
    const withSlot = new Set<string>(), reserved = new Set<string>()
    for (const key of Object.keys(slots)) {
      if (!key.startsWith('header:["group",')) continue
      let gk: unknown
      try { gk = JSON.parse(key.slice('header:'.length))[1] } catch { continue }
      if (typeof gk !== 'string') continue
      const project = gk.split('::')[0]
      if (isReserve(gk)) reserved.add(project); else if (gk === arrangedKey(project)) withSlot.add(project)
    }
    set = new Set([...withSlot].filter(p => !reserved.has(p)))
    compactMemo.set(slots, set)
    strictMemo.set(slots, new Set([...withSlot, ...reserved]))
  }
  const compact = set
  return projectKey => compact.has(projectKey)
}
/** 368b (items 5-7 for maps not arranged under 368): a project whose boxes are HELD: no automatic membership change moves or
 *  resizes them. Every project arranged under 368, and every project an Arrange before 368 left with its reserved cell (its
 *  groups are in slots already; what moved them was the regroup tidy and the settle's pulls, which a held project skips). */
const strictMemo = new WeakMap<object, ReadonlySet<string>>()
export function strictProjects(layout: Pick<HomeLayout, 'slots'>): (projectKey: string) => boolean {
  const slots = layout.slots
  if (!slots) return () => false
  compactProjects(layout)
  const strict = strictMemo.get(slots) ?? new Set<string>()
  return projectKey => strict.has(projectKey)
}
/** 368b r2 (the agent, REVIEW b1 P1-1): a map is HELD when its saved layout holds any project, drawn now or not. Asked of the
 *  document, never of what is on the map this frame: with the whole roster gone for a moment, a project appearing then is
 *  still born held (it was laid out loose and grew from 186 to 1,402 px as its groups arrived). */
export function heldMap(layout: Pick<HomeLayout, 'slots'>): boolean {
  if (!layout.slots) return false
  compactProjects(layout)
  return (strictMemo.get(layout.slots)?.size ?? 0) > 0
}
/** 368b: what a new group does when its held project has no free room inside. `true` (A2 r2, PM ruling 4 Dec on 358: "a new
 *  agent must be VISIBLE at once"; an Arrange leaves a packed project no hole): the project's own box grows down, else right,
 *  into EMPTY map space for it; no other box moves or resizes, the project's origin stays, and growth stops at the first
 *  obstacle (then the "+N" chip until the next Arrange, which tidies it). `false`: it always waits behind the chip. */
export const placement: { grow: boolean } = { grow: true }
/** 368 test seam: the 331 suites that press Arrange in the real map set `before368` to the pre-368 slot rule
 *  (home/legacy-slots.331.fixture), so they keep building the layouts an Arrange before 368 left: those maps exist in the
 *  field until their next Arrange and must behave exactly as before. Never set by the app. */
export const arrangeSeam: { before368?: (model: HomeMapModel, layout: Pick<HomeLayout, 'slots'>, widthOf: (n: HomeMapNode) => number, held: (group: string, project: string) => boolean) => Record<string, SlotWithCell> } = {}
export const hasSlots = (layout: Pick<HomeLayout, 'slots'>): boolean => !!layout.slots && Object.keys(layout.slots).length > 0

/** The 7-day high of cards drawn at once per group (localStorage `hw.home.group-peaks.v1`, per viewer, best effort): what
 *  sizes a slot at the next Arrange. Days are local calendar days; older days are dropped on every write. */
export const GROUP_PEAKS_KEY = 'hw.home.group-peaks.v1'
const PEAK_DAYS = 7
type Peaks = Record<string, Record<string, number>>
export const dayOf = (now: number): string => { const d = new Date(now); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
export function readPeaks(raw: string | null): Peaks {
  try {
    const v = raw ? JSON.parse(raw) : null
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: Peaks = {}
    for (const [k, days] of Object.entries(v).slice(0, 2000)) if (days && typeof days === 'object' && !Array.isArray(days)) {
      const kept = Object.entries(days as Record<string, unknown>).filter((e): e is [string, number] => /^\d{4}-\d{2}-\d{2}$/.test(e[0]) && typeof e[1] === 'number' && Number.isFinite(e[1]) && e[1] >= 0 && e[1] <= 1000)
      if (kept.length) out[k] = Object.fromEntries(kept)
    }
    return out
  } catch { return {} }
}
/** `counts`: cards drawn now per group key (plus a full slot's overflow). Returns the next document, or the same object when
 *  nothing rose (so callers write only on a new high). */
export function notePeaks(peaks: Peaks, counts: Readonly<Record<string, number>>, now: number): Peaks {
  const today = dayOf(now), oldest = dayOf(now - (PEAK_DAYS - 1) * 86_400_000)
  let next: Peaks | undefined
  for (const [k, n] of Object.entries(counts)) {
    if (n <= (peaks[k]?.[today] ?? 0)) continue
    next ??= Object.fromEntries(Object.entries(peaks).map(([g, days]) => [g, Object.fromEntries(Object.entries(days).filter(([d]) => d >= oldest))]))
    next[k] = { ...(next[k] ?? {}), [today]: n }
  }
  return next ?? peaks
}
export const peakOf = (peaks: Peaks, groupKey: string, now: number): number => { const oldest = dayOf(now - (PEAK_DAYS - 1) * 86_400_000); return Math.max(0, ...Object.entries(peaks[groupKey] ?? {}).filter(([d]) => d >= oldest).map(([, n]) => n)) }
export function loadPeaks(): Peaks { try { return readPeaks(localStorage.getItem(GROUP_PEAKS_KEY)) } catch { return {} } }
export function savePeaks(peaks: Peaks): void { try { localStorage.setItem(GROUP_PEAKS_KEY, JSON.stringify(peaks)) } catch { /* best effort: a slot then sizes from what is drawn at Arrange */ } }
/** Cards drawn per group in a model (a full slot's overflow included): what `notePeaks` records. */
export function drawnPerGroup(model: HomeMapModel): Record<string, number> {
  const out: Record<string, number> = {}
  for (const n of model.nodes) if (n.kind === 'agent') { const k = `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`; out[k] = (out[k] ?? 0) + 1 }
  for (const g of model.groups) if (g.kind === 'group' && g.overflow?.n) out[g.key] = (out[g.key] ?? 0) + g.overflow.n
  return out
}
export type { HomeMapHeader }

/** The first Arrange under 331 (or any Arrange that gives a group its first slot) packs groups whose saved anchor is stale:
 *  a hand-placed group that is not drawn now (it was hidden while all asleep) or sits outside its project's drawn box. Their
 *  `manual` flag is dropped so the Arrange packs them into the project; every other hand placement stays. Projects are never
 *  released here. */
export function releaseStaleGroups(layout: HomeLayout, drawnGroups: ReadonlySet<string>, hadSlots: HomeLayout['slots'] = {}): HomeLayout {
  const boxes = new Map((layout.geometry?.containers ?? []).filter(c => c.kind === 'project').map(c => [c.key, c]))
  let positions: HomeLayout['positions'] | undefined
  for (const [key, e] of Object.entries(layout.positions)) {
    if (!key.startsWith('header:["group",') || e.manual !== true || hadSlots?.[key]) continue
    const box = boxes.get(e.parents[0] ?? '')
    const stale = !drawnGroups.has(key) || !!box && (e.x + 16 < box.left - 1 || e.x + 16 > box.right + 1 || e.y - 8 < box.top - 1 || e.y - 8 > box.bottom + 1)
    if (!stale) continue
    positions ??= { ...layout.positions }
    const { manual: _manual, ...rest } = e
    positions[key] = { ...rest, manual: false }
  }
  return positions ? { ...layout, positions } : layout
}
