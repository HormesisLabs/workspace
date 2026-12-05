/** 266c r4 (PM ruling on VERDICT-266c-r3 F1, "(a) HUG"): an arrangement no longer widens a leads group to its project's row.
 *  Layouts saved before r4 (the founder's among them) still carry that band: the group stored as wide as the row, its leads
 *  spread over it. The resize stop / push / floor tests (194, 196, R1, §11b) are about such a band — a group drawn wider than
 *  its cards — so their fixtures rebuild it from a fresh arrangement, as the old arrange saved it. Test-only. */
import { arrangeHome, headerLayoutKey, type HomeLayout } from '../home-layout'
import { homeContainers } from '../home-containers'
import type { HomeMapModel } from '../home-map-model'
import { TREE_GAPS } from '../home-tree-metrics'

const LEGACY_BAND_WIDTH = 1188
export function legacyLeadsBand(raw: HomeMapModel, layout: HomeLayout, projectKey: string): HomeLayout {
  const out = structuredClone(layout), model = arrangeHome(raw, structuredClone(out)), cs = homeContainers(model, out.sizes)
  const key = headerLayoutKey('group', `${projectKey}::@leadership`), band = cs.find(c => c.key === key)
  if (!band) return out
  const rowRight = Math.max(...cs.filter(c => c.kind === 'group' && c.projectKey === projectKey).map(c => c.right))
  // 458 s2: at least the band the fixture documents (1188 wide, the tree arrange at 1800 × 1100 before 266c r4). A tighter Arrange
  // now packs the groups under it into fewer, narrower columns; the saved legacy band being acted on is the same as before.
  const width = Math.max(rowRight - band.left, LEGACY_BAND_WIDTH), pad = TREE_GAPS.cardPad
  out.sizes = { ...out.sizes, [`${key}:expanded`]: { width, height: band.bottom - band.top } }
  // Each lead centred in its equal cell of the band, per row (the pre-r4 spread).
  const leads = model.nodes.filter(n => n.kind === 'agent' && n.leadership && n.projectKey === projectKey)
  const rows = new Map<number, typeof leads>(); for (const n of leads) { const r = Math.round(n.y); rows.set(r, [...(rows.get(r) ?? []), n]) }
  for (const row of rows.values()) {
    const sorted = [...row].sort((a, b) => a.x - b.x), cell = (width - 2 * pad) / sorted.length
    sorted.forEach((n, i) => {
      const k = `node:${JSON.stringify(['pane', n.agent!.paneId])}`, e = out.positions[k]
      if (e) out.positions[k] = { ...e, x: e.x + band.left + pad + cell * (i + .5) - n.x }
    })
  }
  return out
}
