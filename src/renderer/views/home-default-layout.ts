import type { HomeMapNode, HomeMapHeader, HomeMapRegion } from './home-map-model'
import { contentBox, type Rect } from './home-traffic'

/** Compact defaults only. The persisted arrangement layer retains every placed anchor
 * across subsequent status, membership, selection and size changes. */
export function compactHomeDefault<T extends { nodes: HomeMapNode[]; groups: HomeMapHeader[]; regions: HomeMapRegion[]; width: number; height: number }>(model: T, availableWidth = 1440): T {
  const nodes = model.nodes.map(n => ({ ...n })), groups = model.groups.map(g => ({ ...g }))
  let shelfX = 16, shelfY = 16, shelfHeight = 0, width = 0, height = 0
  for (const project of groups.filter(g => g.kind === 'project')) {
    const members = nodes.filter(n => n.projectKey === project.key)
    const leaders = members.filter(n => n.kind === 'agent' && n.lead?.roles.some(r => r.kind === 'lead-group' || r.kind === 'coordinator'))
    const columns = 2, tileWidth = columns * 300 + 40
    if (shelfX > 16 && shelfX + tileWidth + 16 > Math.max(672, availableWidth)) { shelfX = 16; shelfY += shelfHeight + 64; shelfHeight = 0 }
    const x = shelfX, y = shelfY
    project.x = x; project.y = y + 34; project.width = tileWidth
    const leadership = groups.find(g => g.kind === 'group' && g.key === `${project.key}::@leadership`)
    if (leadership) { leadership.x = x; leadership.y = y + 50; leadership.width = tileWidth }
    leaders.forEach((n, i) => { n.x = x + 150 + i % columns * 300; n.y = y + 136 + Math.floor(i / columns) * 116; n.leadership = true })
    const runTop = y + (leaders.length ? 136 + Math.ceil(leaders.length / columns) * 116 : 100)
    let bottom = runTop
    const placed = new Set<string>()
    const placeRun = (card: HomeMapNode, colX: number, top: number): number => {
      if (placed.has(card.id)) return top
      placed.add(card.id); card.x = colX + 30; card.y = top + 70
      // Compact card contains progress. Long outcome text remains in the inspector.
      // Keep recorded outcome data for the inspector; no floating strip in the compact canvas.
      let next = top + 168
      for (const child of members.filter(n => n.parentCard === card.id)) next = placeRun(child, colX + Math.min(12, (child.depth ?? 1) * 6), next)
      const workers = members.filter(n => n.kind === 'node' && n.run?.runId === card.run?.runId)
      const workerColumns = members.filter(n => n.kind === 'run').length === 1 ? 2 : 1
      const workerRow = 144
      const rows = [...new Set(workers.map(n => n.y))].sort((a, b) => a - b)
      const slots = workers.map((worker, i) => ({ worker, row: workerColumns === 1 ? i : rows.indexOf(worker.y), col: workerColumns === 1 ? 0 : workers.filter(n => n.y === worker.y).indexOf(worker) }))
      slots.forEach(({ worker, row, col }) => { worker.x = colX + 125 + col * 300; worker.y = next + 54 + row * workerRow })
      next += (workerColumns === 1 ? workers.length : rows.length) * workerRow
      return next
    }
    const topRuns = members.filter(n => n.kind === 'run' && !members.some(p => p.id === n.parentCard))
    const ownedBottom = Array(columns).fill(runTop) as number[]
    leaders.forEach((lead, i) => {
      const owned = topRuns.filter(n => n.coordinator?.paneId === lead.agent?.paneId)
      let top = ownedBottom[i % columns]
      for (const card of owned) top = placeRun(card, x + 25 + i % columns * 300, top)
      ownedBottom[i % columns] = top
      bottom = Math.max(bottom, top)
    })
    const independent = topRuns.filter(n => !placed.has(n.id))
    const columnBottom = Array(columns).fill(bottom) as number[]
    independent.forEach((card, i) => { const col = i % columns; columnBottom[col] = placeRun(card, x + 25 + col * 300, columnBottom[col]) })
    bottom = Math.max(bottom, ...columnBottom)
    const others = members.filter(n => n.kind === 'agent' && !n.leadership)
    const headers = groups.filter(g => g.kind === 'group' && g.projectKey === project.key && !g.leadership)
    for (const header of headers) {
      header.x = x; header.y = bottom + 20; header.width = tileWidth
      const container = members.find(n => n.kind === 'group' && n.group?.key === header.key)
      if (container) { container.x = header.x!; container.y = header.y; container.group = header }
      const peers = others.filter(n => (n.agent?.group?.trim() || 'Ungrouped') === header.title)
      const rowHeight = 144
      peers.forEach((n, i) => { n.x = x + 150 + i % columns * 300; n.y = bottom + 100 + Math.floor(i / columns) * rowHeight })
      bottom += header.collapsed ? 96 : 70 + Math.ceil(peers.length / columns) * rowHeight
    }
    // Account for the actual shapes (run cards are not centred worker avatars).
    // Deep nested/expanded content may widen its tile before packing the next project.
    const boxes = members.map(contentBox)
    const tileHeight = Math.max(160, bottom - y + 30, ...boxes.map(b => b.bottom - y + 16))
    const measuredWidth = Math.max(tileWidth, ...boxes.map(b => b.right - x + 16))
    const leftOverflow = Math.max(0, x + 8 - Math.min(x + 8, ...boxes.map(b => b.left - 8)))
    for (const n of members) n.x += leftOverflow
    const packedWidth = measuredWidth + leftOverflow
    if (x > 16 && x + packedWidth + 16 > Math.max(672, availableWidth)) {
      const dx = 16 - x, dy = shelfHeight + 64
      for (const n of members) { n.x += dx; n.y += dy }
      for (const g of groups.filter(g => g === project || g.projectKey === project.key)) { g.x = (g.x ?? 0) + dx; g.y += dy }
      shelfX = 16; shelfY += dy; shelfHeight = 0
    }
    project.width = packedWidth
    project.bottom = shelfY + tileHeight
    width = Math.max(width, shelfX + packedWidth + 16); height = Math.max(height, shelfY + tileHeight + 16)
    shelfX += packedWidth + 64; shelfHeight = Math.max(shelfHeight, tileHeight)
  }
  const regions = model.regions.map(r => {
    const card = nodes.find(n => n.id === r.key)!
    const belongs = (n: HomeMapNode): boolean => { if (n.id === card.id || n.run?.runId === card.run?.runId) return true; let p = nodes.find(v => v.id === n.parentCard); for (let h = 0; p && h < 12; h++) { if (p.id === card.id) return true; p = nodes.find(v => v.id === p!.parentCard) }; return false }
    const children = nodes.filter(belongs)
    const boxes = children.map(contentBox)
    return { ...r, left: Math.min(...boxes.map(b => b.left)) - 6, right: Math.max(...boxes.map(b => b.right)) + 6, top: Math.min(...boxes.map(b => b.top)) - 6, bottom: Math.max(...boxes.map(b => b.bottom)) + 6 }
  })
  // Bounds are recomputed by the absolute-arrangement layer after applying anchors.
  return { ...model, nodes, groups, regions, width: Math.max(640, width), height: Math.max(260, height) }
}

/** Content-aware bounds shared by the canvas and geometry regressions. */
/** L7: a project the arrangement sized (`sizes[project:expanded]`) hugs its content — its floor is the header strip's
 *  own width, not the model's column (title fit ellipsizes beyond it). */
export const PROJECT_HEADER_MIN_WIDTH = 280
/** `slotOf` (216): the box each member counts as. Settle passes `restingSlot`, so a project's floor, like its groups', is
 *  measured on its cards' SAVED footprints: one card growing never widens the project box settle stacks, and so never
 *  pushes a saved neighbouring project (a saved container keeps its origin at rest). */
export function homeProjectRegions(model: { nodes: HomeMapNode[]; groups: HomeMapHeader[]; regions: HomeMapRegion[]; width: number }, hugs: (projectKey: string) => boolean = () => false, slotOf: (n: HomeMapNode) => Rect = contentBox) {
  const byProject = new Map<string, HomeMapNode[]>(), headersOf = new Map<string, HomeMapHeader[]>(), regionOf = new Map(model.regions.map(r => [r.key, r]))
  for (const n of model.nodes) { const list = byProject.get(n.projectKey ?? ''); if (list) list.push(n); else byProject.set(n.projectKey ?? '', [n]) }
  for (const g of model.groups) if (g.kind === 'group') { const list = headersOf.get(g.projectKey ?? ''); if (list) list.push(g); else headersOf.set(g.projectKey ?? '', [g]) }
  return model.groups.filter(g => g.kind === 'project').map(project => {
    const members = byProject.get(project.key) ?? []
    const boxes = [...members.map(slotOf), ...members.flatMap(n => regionOf.get(n.id) ?? [])]
    const headers = headersOf.get(project.key) ?? []
    const left = Math.min((project.x ?? 0) + 8, ...boxes.map(b => b.left - 8))
    // GAPS 23: a hugging project's floor is measured from its content edge, so its width does not depend on where
    // the header anchor sits inside it (the tree's re-arrangement is then a fixed point).
    const right = Math.max(hugs(project.key) ? left + PROJECT_HEADER_MIN_WIDTH : (project.x ?? 0) + (project.width ?? model.width), ...boxes.map(b => b.right + 8))
    return { key: project.key, left, width: right - left,
      top: Math.min(project.y - 26, ...boxes.map(b => b.top - 8)),
      bottom: Math.max(project.y + 60, ...boxes.map(b => b.bottom + 8), ...headers.map(g => g.y + 40)) }
  })
}
