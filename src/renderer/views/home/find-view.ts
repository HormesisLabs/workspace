/**
 * 477 Find on map, DESIGN-477 §1.3: the matches a full slot holds back are drawn, as a VIEW. The layout engine keeps
 * laying out (and saving: slot cells, the stored picture) the saved page; this swaps, in the drawn model only, each card
 * the Find model holds back (`found`, built with `findMatch`) into the cell of a card it evicts, top-left on top-left, and
 * carries the Find model's chip and header counts. Esc (an empty query) drops `found` and the map is the saved one again.
 * Measured before this: lifting through the layout model saved the evicted card as a ghost and the lifted one into the
 * picture on the next settle. Pure.
 */
import { contentBox } from '../home-traffic'
import { headerLayoutKey } from '../home-layout'
import type { HomeMapModel, HomeMapNode } from '../home-map-model'
import { SHARED_ROW_H } from './group-slots'
import { TREE_GAPS } from '../home-tree-metrics'

/** What the layout puts on a node (`home-layout.ts`): the drawn card keeps the evicted card's cell, never its identity. */
const CELL_FIELDS = ['cellWidth', 'savedWidth', 'slotted', 'detailHeight'] as const

const groupOf = (n: HomeMapNode) => headerLayoutKey('group', `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`)

export function withFindView(model: HomeMapModel, found: HomeMapModel | undefined): HomeMapModel {
  if (!found) return model
  const viewed = new Map(found.groups.filter(g => g.kind === 'group').map(g => [g.key, g]))
  const extra: HomeMapNode[] = [], swapped = new Map<string, HomeMapNode>(), removed = new Set<string>()
  for (const g of viewed.values()) {
    if (!g.findView) continue
    const key = headerLayoutKey('group', g.key), mine = (m: HomeMapModel) => m.nodes.filter(n => n.kind === 'agent' && groupOf(n) === key)
    const drawn = mine(model), shown = mine(found), drawnIds = new Set(drawn.map(n => n.id)), shownIds = new Set(shown.map(n => n.id))
    // Reading order of the cells the view frees; the lifted cards take them in the Find model's order (current first).
    const out = drawn.filter(n => !shownIds.has(n.id)).sort((a, b) => a.y - b.y || a.x - b.x), lifted = shown.filter(n => !drawnIds.has(n.id))
    // 683 r3b: a one-cell Leads area draws two compact rows (lead, Secretary). When Find lifts fewer cards than it evicts (one full
    // lead for the two rows), the extra evicted row goes too: nothing stays underneath the result. When it lifts the pair (the
    // Secretary was found), the second row sits under the first inside the one cell.
    out.forEach((cell, i) => { if (!lifted[i]) removed.add(cell.id) })
    lifted.slice(out.length).forEach((n, k) => {
      const at = out[0] && contentBox(out[0])
      if (!at || n.sharedCell === undefined) return
      const top = at.top + (k + 1) * (SHARED_ROW_H + TREE_GAPS.cardGap)
      const placed = { ...n } as Record<string, unknown>
      for (const f of CELL_FIELDS) { if (out[0][f] === undefined) delete placed[f]; else placed[f] = out[0][f] }
      // The saved cell's width first: the row's left edge is the lead's (r3c).
      const own = contentBox({ ...(placed as unknown as HomeMapNode), x: 0, y: 0 })
      extra.push({ ...(placed as unknown as HomeMapNode), x: at.left - own.left, y: top - own.top })
    })
    out.forEach((cell, i) => {
      const n = lifted[i]
      if (!n) return
      const at = contentBox(cell), placed = { ...n } as Record<string, unknown>
      for (const f of CELL_FIELDS) { if (cell[f] === undefined) delete placed[f]; else placed[f] = cell[f] }
      const own = contentBox({ ...(placed as unknown as HomeMapNode), x: 0, y: 0 })
      swapped.set(cell.id, { ...(placed as unknown as HomeMapNode), x: at.left - own.left, y: at.top - own.top })
    })
  }
  const groups = model.groups.map(g => {
    const v = g.kind === 'group' ? viewed.get(g.key) : undefined
    if (!v) return g
    const { overflow: _o, findView: _v, found: _f, ...rest } = g
    return { ...rest, ...(v.overflow ? { overflow: v.overflow } : g.overflow ? { overflow: g.overflow } : {}), ...(v.findView ? { findView: true } : {}), ...(v.found ? { found: v.found, foundPanes: v.foundPanes } : {}) }
  })
  const nodes = swapped.size || removed.size ? model.nodes.filter(n => !removed.has(n.id)).map(n => swapped.get(n.id) ?? n) : model.nodes
  return { ...model, nodes: extra.length ? [...nodes, ...extra] : nodes, groups, ...(found.capped ? { capped: found.capped, cappedIn: found.cappedIn } : {}) }
}
