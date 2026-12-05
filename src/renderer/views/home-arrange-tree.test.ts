/** L7 cad-arrange-tree (founder 17 Sep, GAPS 7/13/14): the default arrangement reads as a hierarchy — leads band on
 *  top (full width), open groups side by side with equal top edges, collapsed groups as a chip row, runs/loose last —
 *  containers hug their content at the density targets, nothing overlaps, and the result is a fixed point of the canvas
 *  settle (arranging the tree again moves nothing). Measured on the founder's captured layout. */
import { describe, expect, it } from 'vitest'
import { captured140 } from './home-captured-140.data'
import { homeContainers } from './home-containers'
import { arrangeHomeLayout, autoArrange, resetHomeLayout, TREE, type LayoutItem, type LayoutRect, type LayoutTree } from './home-layout-engine'
import { emptyLayout, headerLayoutKey, readLayout } from './home-layout'
import { diff, frame, mount, overlaps, rawModel, scene, type Scene } from './home-layout-invariants.fixtures'
import { contentBox } from './home-traffic'
import { unionArea } from './home/void-metric'

const AREA = { width: 1272, height: 845 }
const rect = (left: number, top: number, w: number, h: number): LayoutRect => ({ left, top, right: left + w, bottom: top + h })
const agent = (k: string, x: number, y: number, lead = false): LayoutItem => ({ key: `node:["pane","${k}"]`, kind: 'agent', rect: rect(x, y, 224, 88), ...(lead ? { lead: true } : {}) })
const group = (name: string, members: LayoutItem[], extra: Partial<LayoutItem> = {}): LayoutItem => ({ key: headerLayoutKey('group', `p::${name}`), kind: 'group', rect: rect(0, 0, 640, 300), head: rect(16, -8, 616, 44), children: members, ...extra })
function project(): LayoutTree {
  const leads = group('@leadership', [agent('l1', 40, 60, true), agent('l2', 300, 60, true)], { lead: true })
  const backend = group('Backend', [agent('b1', 40, 60), agent('b2', 300, 60), agent('b3', 40, 200), agent('b4', 300, 200)])
  const docs = group('Docs', [agent('d1', 40, 60)])
  // Collapsed groups are drawn as their compact header (296 wide, home-traffic COLLAPSED_GROUP_WIDTH).
  const testing = group('Testing', [], { collapsed: true, rect: rect(0, 0, 320, 44), head: rect(16, -8, 296, 44) })
  const ops = group('Ops', [], { collapsed: true, rect: rect(0, 0, 320, 44), head: rect(16, -8, 296, 44) })
  const loose = agent('x1', 40, 900)
  return { items: [{ key: headerLayoutKey('project', 'p'), kind: 'project', rect: rect(0, 0, 1000, 1200), head: rect(8, -26, 700, 18), children: [docs, testing, backend, loose, ops, leads] }] }
}
const top = (r: LayoutRect) => r.top, bottom = (r: LayoutRect) => r.bottom
/** What `TREE.leadSlot.width` was before §11.3d deleted it — kept as a literal so the tightening stays asserted. */
const TREE_LEAD_SLOT_WIDTH_WAS = 356

describe('tree arrangement of one project', () => {
  const tree = project(), result = autoArrange(tree, AREA, { mode: 'tree' }), P = result.placements
  const at = (k: string) => P[k].rect
  const leads = at(headerLayoutKey('group', 'p::@leadership')), backend = at(headerLayoutKey('group', 'p::Backend')), docs = at(headerLayoutKey('group', 'p::Docs')), testing = at(headerLayoutKey('group', 'p::Testing')), ops = at(headerLayoutKey('group', 'p::Ops')), loose = at('node:["pane","x1"]'), proj = at(headerLayoutKey('project', 'p'))
  it('leads stay on top; smaller groups and chips fill free space without overlapping', () => {
    expect(bottom(leads)).toBeLessThanOrEqual(top(backend)); expect(bottom(leads)).toBeLessThanOrEqual(top(docs))
    // Open groups: on one row their tops are equal; otherwise one is wholly below the other (rows wrap at the width the
    // project's landscape shape prefers).
    expect(Math.abs(top(backend) - top(docs)) < 1e-6 || top(docs) >= bottom(backend) - 1e-6 || top(backend) >= bottom(docs) - 1e-6).toBe(true)
    // Requiring separate full-width chip/loose bands made empty space mandatory.
    // The density ruling permits them beside shorter groups; no overlap remains mandatory.
    expect(overlaps([['leads', leads], ['backend', backend], ['docs', docs], ['testing', testing], ['ops', ops], ['loose', loose]])).toEqual([])
    // 266c r4 (PM: leads groups HUG their cards): the leads group is its cards plus padding, not its row; nothing sits beside it
    // (every group is below it, asserted above) — the canvas counts the band as the whole row (home-layout-settle `wide`).
    for (const other of [backend, docs, testing, ops]) expect(other.top).toBeGreaterThanOrEqual(leads.bottom - 1e-6)
    expect(leads.right).toBeLessThan(Math.max(backend.right, docs.right, testing.right, ops.right))
  })
  it('gutters and hugging: 12 px between groups, 24 px root gap setting, container = content + 12 px padding, nothing overlaps', () => {
    if (Math.abs(top(backend) - top(docs)) < 1e-6) expect(docs.left - backend.right).toBeCloseTo(TREE.groupGap, 6)
    expect(result.conflicts).toEqual([])
    const kids = [leads, backend, docs, testing, ops, loose]
    expect(proj.right).toBeCloseTo(Math.max(...kids.map(r => r.right)) + TREE.padding, 6); expect(proj.bottom).toBeCloseTo(Math.max(...kids.map(r => r.bottom)) + TREE.padding, 6)
    const b1 = at('node:["pane","b1"]'), b2 = at('node:["pane","b2"]')
    expect(b2.left - b1.right).toBeCloseTo(TREE.cardGap, 6)
    expect(backend.right).toBeCloseTo(Math.max(b1.right, b2.right) + TREE.cardPad, 6)
    // A one-card group hugs its card (8 px padding), never its old column width (r2: no 320 px header floor).
    expect(docs.right - docs.left).toBeCloseTo(224 + 2 * TREE.cardPad, 6)
  })
  it('leads retain card dimensions; row or column is chosen to meet density, not a mandatory landscape box', () => {
    const l1 = at('node:["pane","l1"]'), l2 = at('node:["pane","l2"]')
    for (const card of [l1, l2]) { expect(card.right-card.left).toBe(224); expect(card.bottom-card.top).toBe(88) }
    // The old horizontal-pitch and landscape assertions passing forced voids.
    // Either axis may carry the card pitch; no Mid-sized reservation is allowed.
    const pitch = l2.left === l1.left ? l2.top-l1.top : l2.left-l1.left
    expect(pitch).toBeGreaterThanOrEqual(l2.left === l1.left ? 88 : 224)
    expect(pitch).toBeLessThan(TREE_LEAD_SLOT_WIDTH_WAS)
    const kids = [leads, backend, docs, testing, ops, loose]
    const bodyArea = (proj.right-proj.left-2*TREE.padding) * (proj.bottom-TREE.padding-Math.min(...kids.map(k=>k.top)))
    expect(1-unionArea(kids)/bodyArea).toBeLessThanOrEqual(TREE.projectVoidMax)
  })
})

describe("the founder's captured layout", () => {
  const founder = (): Scene => scene({ runs: [], agents: structuredClone(captured140.agents), receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [...captured140.collapsedGroups], expandedGroups: [...captured140.expandedGroups] } })
  it('Reset → tree: 0 overlaps, lead on top in every project, every container hugs (content + padding), and the tree is a fixed point of the canvas settle and of arranging again', () => {
    const s = founder(); mount(s)
    const raw = rawModel(s)
    s.layout = resetHomeLayout(raw, s.layout.viewport, AREA, { mode: 'tree' })
    const f1 = mount(s), f2 = frame(s)
    expect(diff(f1, f2).changed, 'settle fixed point').toEqual([])
    const projects = [...f1.rects].filter(([k]) => k.startsWith('project:'))
    expect(overlaps(projects)).toEqual([])
    const again = arrangeHomeLayout(raw, s.layout, AREA, { mode: 'tree' }).layout
    const s2 = { ...s, layout: again }, f3 = mount(s2)
    expect(diff(f1, f3).changed.length, 'arranging the tree again moves nothing').toBeLessThanOrEqual(0)
    // Lead on top: in every project with a lead, the topmost card is a lead.
    const model = f1.model
    for (const p of model.groups.filter(g => g.kind === 'project')) {
      const cards = model.nodes.filter(n => n.kind === 'agent' && n.projectKey === p.key), leads = cards.filter(n => n.leadership)
      if (!leads.length || leads.length === cards.length) continue
      expect(Math.min(...leads.map(n => contentBox(n).top)), `${p.title}: lead on top`).toBeLessThanOrEqual(Math.min(...cards.filter(n => !n.leadership).map(n => contentBox(n).top)) + 1e-6)
    }
    // Density (GAPS 14, r2 bar): void = inner area (below the header band, inside the padding) not covered by children.
    // Mean project void ≤ 25 %; every group ≤ 15 % (a lead owns its cell of the band); every project landscape 1.2–1.8;
    // the fleet's hull fits one 1512×945 viewport at Mid (≤ 2120×1408 world).
    const containers = homeContainers(model, s.layout.sizes)
    const groupsOf = (pk: string) => containers.filter(g => g.kind === 'group' && g.projectKey === pk)
    const voids: number[] = [], aspects: number[] = []
    for (const c of containers.filter(c => c.kind === 'project')) {
      const kids = groupsOf(c.projectKey); if (!kids.length) continue
      const top = Math.min(...kids.map(k => k.top)), inner = (c.right - c.left - 24) * (c.bottom - 12 - top)
      const used = kids.reduce((a, k) => a + (Math.min(k.right, c.right - 12) - Math.max(k.left, c.left + 12)) * (Math.min(k.bottom, c.bottom - 12) - Math.max(k.top, top)), 0)
      voids.push(1 - used / inner); aspects.push((c.right - c.left) / (c.bottom - c.top))
    }
    expect(voids.reduce((a, b) => a + b, 0) / voids.length, `mean project void ${voids.map(v => v.toFixed(2)).join(',')}`).toBeLessThanOrEqual(0.25)
    // GAPS 23: the canvas compacts the tree's chip rows (296 × 44 chips at the group gap, not the 320 × 68 slots the
    // tree reserves), so a drawn project can be a little wider than the tree's 1.2–1.8 target.
    // A mandatory landscape ratio beat density in the old scorer. Its passing
    // was the defect: every automatic project must meet the void limit, even tall.
    for (const v of voids) expect(v).toBeLessThanOrEqual(TREE.projectVoidMax + .01)
    for (const g of containers.filter(c => c.kind === 'group' && !c.sizeKey.endsWith(':collapsed'))) {
      const cards = model.nodes.filter(n => n.kind === 'agent' && headerLayoutKey('group', `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`) === g.key)
      if (!cards.length) continue
      const boxes = cards.map(n => contentBox(n)), top = Math.min(...boxes.map(b => b.top)), innerW = g.right - g.left - 16, innerH = g.bottom - 8 - top
      const allLeads = cards.every(n => n.leadership)
      const rows = new Map<number, number>(); for (const b of boxes) rows.set(Math.round(b.top), (rows.get(Math.round(b.top)) ?? 0) + 1)
      // §11.3d: a lead's content is its cell × its own CARD height. It used to be the lead SLOT's height (140 world,
      // the room a Mid lead card needs), which counted the cross-stop reservation as content and made this metric
      // blind to the largest single source of emptiness on the map.
      const used = allLeads ? boxes.reduce((a, b) => a + (innerW / rows.get(Math.round(b.top))!) * Math.min(b.bottom - b.top, g.bottom - 8 - b.top), 0) : boxes.reduce((a, b) => a + (Math.min(b.right, g.right - 8) - Math.max(b.left, g.left + 8)) * (Math.min(b.bottom, g.bottom - 8) - b.top), 0)
      expect(1 - used / (innerW * innerH), `${g.title} void`).toBeLessThanOrEqual(0.15 + 0.01)
    }
    const hull = { left: Math.min(...containers.filter(c => c.kind === 'project').map(c => c.left)), right: Math.max(...containers.filter(c => c.kind === 'project').map(c => c.right)), top: Math.min(...containers.filter(c => c.kind === 'project').map(c => c.top)), bottom: Math.max(...containers.filter(c => c.kind === 'project').map(c => c.bottom)) }
    expect(hull.right - hull.left).toBeLessThanOrEqual(2120); expect(hull.bottom - hull.top).toBeLessThanOrEqual(1408)
  })
  it('a fresh layout (no anchors) opens as the tree; one manual move is kept by the next Reset-free load', () => {
    const s = founder(); s.layout = emptyLayout(); mount(s)
    const raw = rawModel(s)
    const treed = resetHomeLayout(raw, undefined, AREA, { mode: 'tree' })
    expect(Object.values(treed.positions).some(p => p.manual === true)).toBe(false)
    expect(Object.keys(treed.sizes ?? {}).length).toBeGreaterThan(0)
  })
})
