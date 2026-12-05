import { describe, expect, it } from 'vitest'
import { captured140 } from './home-captured-140.data'
import { message, rawModel, scene } from './home-layout-invariants.fixtures'
import { readLayout, headerLayoutKey, arrangeHome } from './home-layout'
import { arrangeHomeLayout, arrangementRoutes, homeLayoutTree, PROJECT_ASPECT, resetHomeLayout, type LayoutRect } from './home-layout-engine'
import { LANE_GAP, overlappingSegments, segmentsThrough, spreadLanes } from './home-layout-graph'
import { homeContainers } from './home-containers'
import { contentBox, traceRoutes } from './home-traffic'
import { nodeLayoutKey } from './home-layout'

/**
 * §7 (founder, 16 Sep): groups inside a project fill a landscape grid — lead top-left, talkative groups
 * adjacent — and wires are circuit traces in their own lanes: never on top of each other, never under a
 * container header. Fixture: the founder's installed layout (HormesisWorkspace, 8 groups) with traffic.
 */
function founderScene(expandAll = false) {
  const agents = structuredClone(captured140.agents)
  const find = (p: string, g: string, i = 0) => agents.filter(a => a.projectId === p && a.group === g)[i]!
  const receipts = [
    message('m1', find('workspace', 'Lead'), find('workspace', 'Backend')), message('m2', find('workspace', 'Lead'), find('workspace', 'Frontend')),
    message('m3', find('workspace', 'Backend'), find('workspace', 'Testing')), message('m4', find('workspace', 'Backend', 1), find('workspace', 'Testing', 1)),
    message('m5', find('workspace', 'Frontend'), find('workspace', 'Testing', 2)), message('m6', find('workspace', 'Research'), find('workspace', 'Design')),
    message('m7', find('workspace', 'Lead', 1), find('workspace', 'Ops')), message('m8', find('birdbite', 'Lead'), find('birdbite', 'Backend')),
    message('m9', find('birdbite', 'Backend'), find('birdbite', 'Testing')), message('m10', find('workspace', 'Lead', 2), find('birdbite', 'Lead')),
  ]
  const options = expandAll
    ? { collapsedGroups: [], expandedGroups: [...new Set(agents.map(a => `${a.projectId}::${a.group}`))] }
    : { collapsedGroups: [...captured140.collapsedGroups], expandedGroups: [...captured140.expandedGroups] }
  return scene({ runs: [], agents, receipts, layout: readLayout(JSON.stringify(captured140.layout)), options: options as never })
}
const AREA = { width: 1512 - 240, height: 945 - 120 }
const aspectOf = (r: LayoutRect) => (r.right - r.left) / (r.bottom - r.top)

describe('§7 default group arrangement in a project', () => {
  it.each([['collapsed groups as saved', false], ['every group expanded', true]] as const)('%s: HormesisWorkspace lands in a 1.2–1.8 landscape grid, lead top-left, groups apart', (_, expand) => {
    const s = founderScene(expand), raw = rawModel(s)
    const fresh = resetHomeLayout(raw, s.layout.viewport, AREA)
    const { result } = arrangeHomeLayout(raw, fresh, AREA)
    const tree = homeLayoutTree(raw, fresh)
    const hw = tree.items.find(i => i.key === headerLayoutKey('project', 'workspace'))!
    const box = result.placements[hw.key].rect
    expect(aspectOf(box)).toBeGreaterThanOrEqual(1.2)
    expect(aspectOf(box)).toBeLessThanOrEqual(1.8)
    expect(result.conflicts).toEqual([])
    const groups = hw.children!.filter(c => !c.hidden)
    expect(groups.length).toBeGreaterThanOrEqual(7)
    const rects = groups.map(g => result.placements[g.key].rect)
    const lead = groups.find(g => g.lead)!
    expect(result.placements[lead.key].rect.left).toBe(Math.min(...rects.map(r => r.left)))
    expect(result.placements[lead.key].rect.top).toBe(Math.min(...rects.map(r => r.top)))
    // Rows before columns: at least two groups share the lead's row.
    const leadRect = result.placements[lead.key].rect
    expect(rects.filter(r => r !== leadRect && r.top < leadRect.bottom && r.bottom > leadRect.top).length).toBeGreaterThanOrEqual(1)
    expect(PROJECT_ASPECT).toBe(1.6)
  })

  it('engine routes: every wire routed, none overlapping another, none through a header', () => {
    const s = founderScene(true), raw = rawModel(s)
    const fresh = resetHomeLayout(raw, s.layout.viewport, AREA)
    const { result } = arrangeHomeLayout(raw, fresh, AREA)
    const tree = homeLayoutTree(raw, fresh)
    const { routes, unrouted } = arrangementRoutes(tree, result.placements)
    expect(unrouted).toEqual([])
    expect(routes.length).toBeGreaterThanOrEqual(8)
    const keyed = routes.map((r, i) => ({ ...r, key: `${r.from}>${r.to}#${i}` }))
    expect(overlappingSegments(keyed)).toEqual([])
    const heads = Object.values(result.placements).flatMap(p => (p.head ? [p.head] : []))
    expect(segmentsThrough(keyed, heads)).toEqual([])
    for (const r of routes) for (let i = 0; i + 1 < r.points.length; i++) expect(r.points[i].x === r.points[i + 1].x || r.points[i].y === r.points[i + 1].y, JSON.stringify(r.points)).toBe(true)
  })

  it('drawn traces (the map): the same guarantees on what HomeActivityMap draws', () => {
    const s = founderScene(true), raw = rawModel(s)
    const fresh = resetHomeLayout(raw, s.layout.viewport, AREA)
    const { layout } = arrangeHomeLayout(raw, fresh, AREA)
    const model = arrangeHome(rawModel(s), layout)
    const containers = homeContainers(model, layout.sizes)
    const edgeBox = (n: (typeof model.nodes)[number]) => { const c = containers.find(c => c.key === nodeLayoutKey(n)); return c && layout.sizes?.[c.sizeKey] ? c : contentBox(n) }
    const headers = model.groups.map(g => ({ left: (g.x ?? 0) + 20, right: (g.x ?? 0) + (g.width ?? 560) - 20, top: g.y - 26, bottom: g.y + 34 }))
    const obstacles = [...model.nodes.map(edgeBox), ...headers]
    const requests = model.links.flatMap((l, i) => { const a = model.nodes.find(n => n.id === l.from), b = model.nodes.find(n => n.id === l.to); return a && b ? [{ key: `link:${l.key ?? i}`, from: edgeBox(a), to: edgeBox(b), obstacles }] : [] })
    expect(requests.length).toBeGreaterThanOrEqual(8)
    const traces = traceRoutes(requests)
    expect(traces.size).toBe(requests.length)
    const keyed = [...traces].map(([key, r]) => ({ key, points: r.points }))
    expect(overlappingSegments(keyed)).toEqual([])
    expect(segmentsThrough(keyed, headers)).toEqual([])
  })

  // GAPS 23: the canvas compacts to the tree's metrics, and the tree is the mode the app writes (Reset, Auto-arrange);
  // the legacy grid (16 px gaps) is no longer a fixed point of the canvas, by design.
  it('a written arrangement is a fixed point: arranging again moves nothing', () => {
    const s = founderScene(true), raw = rawModel(s)
    const fresh = resetHomeLayout(raw, s.layout.viewport, AREA, { mode: 'tree' })
    const first = arrangeHomeLayout(raw, fresh, AREA, { mode: 'tree' })
    const again = arrangeHomeLayout(raw, structuredClone(first.layout), AREA, { mode: 'tree' })
    expect(Object.entries(again.result.placements).filter(([, p]) => Math.abs(p.dx) > 1e-6 || Math.abs(p.dy) > 1e-6).map(([k]) => k)).toEqual([])
  })
})

describe('spreadLanes', () => {
  const route = (key: string, points: Array<[number, number]>) => ({ key, points: points.map(([x, y]) => ({ x, y })) })
  it('gives each wire of a shared corridor its own lane, symmetric about the corridor', () => {
    const out = spreadLanes([route('a', [[0, 0], [10, 0], [10, 100], [20, 100]]), route('b', [[0, 50], [10, 50], [10, 150], [20, 150]])])
    const xs = out.map(r => r.points[1].x).sort((a, b) => a - b)
    expect(xs).toEqual([10 - LANE_GAP / 2, 10 + LANE_GAP / 2])
    expect(overlappingSegments(out)).toEqual([])
    // The neighbours stretched to meet the shifted segment: still orthogonal.
    for (const r of out) for (let i = 0; i + 1 < r.points.length; i++) expect(r.points[i].x === r.points[i + 1].x || r.points[i].y === r.points[i + 1].y).toBe(true)
  })
  it('orders lanes by where each wire turns, so wires leaving toward one side take that side', () => {
    const up = route('up', [[0, 0], [10, 0], [10, 100], [0, 100]]), down = route('down', [[30, 0], [10, 0], [10, 100], [30, 100]])
    const [a, b] = spreadLanes([up, down])
    expect(a.points[1].x).toBeLessThan(b.points[1].x)
  })
  it('leans away from a card when the room on one side is short, never cutting it', () => {
    const card = { left: 12, top: 20, right: 200, bottom: 80 }
    const wires = Array.from({ length: 5 }, (_, i) => route(`w${i}`, [[0, 10 + i], [10, 10 + i], [10, 90 + i], [0, 90 + i]]))
    const out = spreadLanes(wires, LANE_GAP, [card])
    expect(out.every(r => r.points[1].x <= 12)).toBe(true) // the card edge is the limit, never past it
    expect(overlappingSegments(out)).toEqual([])
  })
  it('leaves lone wires and non-overlapping spans alone', () => {
    const a = route('a', [[0, 0], [10, 0], [10, 50]]), b = route('b', [[0, 100], [10, 100], [10, 150]])
    expect(spreadLanes([a, b])).toEqual([a, b])
  })
})
