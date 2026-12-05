/** 368: the Arrange slot rule as it was before 368 (release285 `chooseSlots`, verbatim): a slot sized to the group's 7-day peak,
 *  a slot for every all-asleep group, one reserved cell per project. Arrange no longer produces such a layout, but every map
 *  arranged before 368 is one until its next Arrange, and it must behave exactly as before: the 331 suites build theirs with
 *  this. Test fixture only (not imported by the app). */
import type { HomeLayout } from '../home-layout'
import type { HomeMapModel, HomeMapNode } from '../home-map-model'
import { CARD_BASE_W } from './card-width'
import { isReserve, keptCells, reserveKey, slotCellWidth, SLOT_CELL_MAX, type SlotWithCell } from './group-slots'
/** The pre-A2 slot rule (331 to 357), verbatim: two columns, at most 2 × 3 cards (2 × 12 in Leads). A2 lifted the cap. */
function slotFor(peak: number, leadership: boolean, widest: number): SlotWithCell {
  const n = Math.max(1, Math.round(peak)), cols = n <= 1 ? 1 : 2
  const rows = Math.max(1, Math.min(leadership ? 12 : 3, Math.ceil((leadership ? n : Math.min(n, 6)) / cols)))
  return { cols, rows, cellW: Math.round(Math.min(SLOT_CELL_MAX, Math.max(CARD_BASE_W.lead, widest))) }
}
const groupKey = (key: string) => `header:${JSON.stringify(['group', key])}`

/** Every group in `model` (drawn, or kept for its sleepers) with the slot an Arrange gives it. A group that already has a
 *  slot keeps it unless its peak or its widest card no longer fits (an Arrange is the one moment a slot may change). */
/** `held(groupHeaderKey, projectHeaderKey)`: an Inspector pin or lock on the group or its project. Arrange leaves such a
 *  container's size and interior as they are (§4.1), so its groups keep the slot they had (or stay without one). */
export function chooseSlots331(model: HomeMapModel, layout: Pick<HomeLayout, 'slots'>, peakOf: (groupKey: string) => number, widthOf: (n: HomeMapNode) => number, held: (group: string, project: string) => boolean = () => false): Record<string, SlotWithCell> {
  const out: Record<string, SlotWithCell> = {}
  const members = new Map<string, HomeMapNode[]>()
  for (const n of model.nodes) if (n.kind === 'agent') { const k = `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`; members.set(k, [...(members.get(k) ?? []), n]) }
  for (const g of model.groups) {
    if (g.kind === 'project') {
      // 331 r2: every project with a group keeps one reserved cell (a 1 × 1 slot, drawn only when used) for a group that has no
      // slot yet. r3 (Codex verdict P2-5, PM ruling 6 Oct: no exception): a one-group project reserves its next cell too, so its
      // second group never grows it (the cost, measured on his map: Orbit 218 → 394 px, AudioPolis 330 → 506 after Arrange).
      if (!model.groups.some(v => v.kind === 'group' && v.projectKey === g.key && !isReserve(v.key))) continue
      const k = groupKey(reserveKey(g.key)), had = layout.slots?.[k]
      if (held(k, `header:${JSON.stringify(['project', g.key])}`)) { if (had) out[k] = { cols: had.cols, rows: had.rows, cellW: slotCellWidth(had) }; continue }
      out[k] = had ? { cols: had.cols, rows: had.rows, cellW: slotCellWidth(had), ...keptCells(had, had.cols * had.rows) } : { cols: 1, rows: 1, cellW: CARD_BASE_W.lead }
      continue
    }
    if (g.kind !== 'group' || g.collapsed || isReserve(g.key)) continue
    if (held(groupKey(g.key), `header:${JSON.stringify(['project', g.projectKey ?? g.key.split('::')[0]])}`)) { const had = layout.slots?.[groupKey(g.key)]; if (had) out[groupKey(g.key)] = { cols: had.cols, rows: had.rows, cellW: slotCellWidth(had), ...keptCells(had, had.cols * had.rows) }; continue }
    const list = members.get(g.key) ?? [], drawn = list.length + (g.overflow?.n ?? 0)
    const next = slotFor(Math.max(drawn, peakOf(g.key)), !!g.leadership, Math.max(0, ...list.map(widthOf)))
    // r3 (the agent's ruling, 6 Oct): Arrange is where adjacency is enforced, so its occupancy starts empty and the cards are laid in
    // model order (partner, then pair; `assignCells`). A held group keeps its interior, cells included (above).
    const key = groupKey(g.key), had = layout.slots?.[key]
    out[key] = had && had.cols * had.rows >= next.cols * next.rows && slotCellWidth(had) >= next.cellW ? { cols: had.cols, rows: had.rows, cellW: slotCellWidth(had) } : next
  }
  return out
}


/** For a suite that presses Arrange in the real map: `beforeEach(arrangeBefore368)`. Restored after each test. */
import { afterEach } from 'vitest'
import { arrangeSeam } from './group-slots'
export const arrangeBefore368 = () => { arrangeSeam.before368 = (model, layout, widthOf, held) => chooseSlots331(model, layout, () => 0, widthOf, held) }
afterEach(() => { delete arrangeSeam.before368 })
