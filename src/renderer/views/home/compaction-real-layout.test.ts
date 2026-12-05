/** GAPS 23 cad-compaction on the founder's REAL saved layout (captured140): containers hug their content and empty
 *  bands close — on load, after a move, a resize (pinned), a collapse, an Arrange after a retire, and an arrival — and
 *  the density holds:
 *  every unpinned project ≤ 25 % void, every group ≤ 15 % (TREE.projectVoidMax / groupVoidMax), measured with
 *  `layoutVoids` (the same metric as tools/layout/arrange-score.mjs). The wires are routed from the compacted
 *  geometry: the map builds its obstacles from the painted rects of this model (home/map-geometry + trace-routing;
 *  TraceRealLayout.test.tsx asserts zero segments under paint on the same layout). */
import { describe, expect, it } from 'vitest'
import { captured140 } from '../home-captured-140.data'
import { homeContainers } from '../home-containers'
import { arrangeHomeLayout, reflowHomeContainer, homeLayoutTree, resetHomeLayout, TREE } from '../home-layout-engine'
import { headerLayoutKey, nodeLayoutKey, readLayout } from '../home-layout'
import { diff, drag, frame, mount, next, rawModel, scene, type Frame, type Scene } from '../home-layout-invariants.fixtures'
import { describeVoids, layoutVoids, type ProjectVoid } from './void-metric'

const AREA = { width: 1272, height: 845 }
const founder = (): Scene => scene({ runs: [], agents: structuredClone(captured140.agents), receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [...captured140.collapsedGroups], expandedGroups: [...captured140.expandedGroups], layoutWidth: 1272 } as never })
const voidsOf = (s: Scene, f: Frame) => layoutVoids(f.model, homeContainers(f.model, s.layout.sizes))
const pinnedProjects = (s: Scene) => new Set(Object.entries(s.layout.fit ?? {}).filter(([, mode]) => mode === 'content-to-container').map(([key]) => key))
/** The density bar, on every container the human has not pinned. */
function expectDense(s: Scene, f: Frame, when: string, allow: Record<string, number> = {}, groupSlack = 0): ProjectVoid[] {
  const voids = voidsOf(s, f), pinned = pinnedProjects(s)
  for (const p of voids) {
    if (!pinned.has(p.key)) expect(p.void, `${when}: project ${p.title} void ${(p.void * 100).toFixed(0)} %\n${describeVoids(voids)}`).toBeLessThanOrEqual(Math.max(TREE.projectVoidMax, allow[p.key] ?? 0) + 0.01)
    for (const g of p.groups) if (!pinned.has(g.key)) expect(g.void, `${when}: group ${p.title} › ${g.title} void ${(g.void * 100).toFixed(0)} %`).toBeLessThanOrEqual(TREE.groupVoidMax + groupSlack + 0.01)
  }
  return voids
}
const groupsOf = (f: Frame, projectKey: string) => f.model.groups.filter(g => g.kind === 'group' && g.projectKey === projectKey && !g.collapsed && !g.leadership)

describe('GAPS 23 on the founder layout', () => {
  it('as saved (140): groups hug their cards (the 63 % column voids are gone) and the empty bands between groups close', () => {
    const s = founder(), f = mount(s), voids = voidsOf(s, f)
    for (const p of voids) for (const g of p.groups) expect(g.void, `${p.title} › ${g.title}`).toBeLessThanOrEqual(TREE.groupVoidMax + 0.01)
    // The unpinned projects (BirdBite is pinned in this capture): HormesisWorkspace stacked six chips in one column
    // beside its leads band — a column, not a band, so it keeps ~33 %; every other project is under the bar.
    const hw = voids.find(p => p.title === 'HormesisWorkspace')!
    expect(hw.void).toBeLessThan(0.35)
    for (const p of voids) if (p.title !== 'HormesisWorkspace' && !pinnedProjects(s).has(p.key)) expect(p.void, `${p.title}`).toBeLessThanOrEqual(TREE.projectVoidMax + 0.01)
  })

  it('after Reset (tree): dense on load, and dense again after a move, a pinned resize, a collapse, an Arrange after a retire and an arrival', () => {
    const s = founder(); mount(s)
    s.layout = resetHomeLayout(rawModel(s), s.layout.viewport, AREA, { mode: 'tree' })
    const loaded = mount(s)
    expectDense(s, loaded, 'load')
    // Move: a group dragged 40 px down inside its project is where it was dropped (pointer-exact); the 40 px band the
    // human opened is theirs (manual position kept) and the bar allows exactly its share; everything automatic below
    // closes up; nothing overlaps. (Measured on its own: the chain below continues from the tree.)
    const bb = loaded.model.groups.find(g => g.kind === 'project' && g.key === 'birdbite')!
    const target = groupsOf(loaded, bb.key)[0], key = headerLayoutKey('group', target.key)
    const movedScene = drag(s, loaded.model, key, { x: 0, y: 40 }), afterMove = frame(movedScene)
    const before = loaded.rects.get(`group:${key}`)!, after = afterMove.rects.get(`group:${key}`)!
    expect([after.left, after.top]).toEqual([before.left, before.top + 40])
    const bbKey = headerLayoutKey('project', bb.key), bbBox = afterMove.rects.get(`project:${bbKey}`)!
    const loadVoid = voidsOf(s, loaded).find(p => p.key === bbKey)!.void
    expectDense(movedScene, afterMove, 'move', { [bbKey]: loadVoid + 40 * (bbBox.right - bbBox.left) / ((bbBox.right - bbBox.left) * (bbBox.bottom - bbBox.top)) + 0.01 })
    const moved = s, allow: Record<string, number> = {}
    // Collapse: the group below the collapsed one closes up; dense.
    // (A group collapsed beside a taller neighbour leaves the room it had in that row — a hole in a row is not a band,
    // and rows are the human's; the bar allows the freed room. Below the row everything closes up.)
    const other = groupsOf(loaded, bb.key).find(g => headerLayoutKey('group', g.key) !== key)!, otherKey = headerLayoutKey('group', other.key)
    const collapsed = next(moved, { options: { collapsedGroups: [...(moved.options.collapsedGroups ?? []), other.key] } }), afterCollapse = frame(collapsed)
    const chip = afterCollapse.rects.get(`collapsed:${otherKey}`)!, was = loaded.rects.get(`group:${otherKey}`)!
    expect(chip).toBeDefined()
    const area = (r: { left: number; top: number; right: number; bottom: number }) => (r.right - r.left) * (r.bottom - r.top)
    allow[bbKey] = (loadVoid + (area(was) - area(chip)) / area(bbBox)) + 0.01
    expectDense(collapsed, afterCollapse, 'collapse', allow)
    // Retire (automatic: the retire pass archives an idle tab — a passive departure). 216c, PM ruling 26 Sep 07:30 (A): the
    // room it leaves is kept until an Arrange, so no container is pulled up at rest; after an Arrange the map is dense.
    const gone = collapsed.agents.find(a => a.projectId === 'birdbite' && a.group && a.group !== 'Lead' && !collapsed.options.collapsedGroups!.includes(`${a.projectId}::${a.group}`))!
    const retired = next(collapsed, { agents: collapsed.agents.filter(a => a.paneId !== gone.paneId) }), afterRetire = frame(retired)
    expect(afterRetire.model.nodes.some(n => n.agent?.paneId === gone.paneId)).toBe(false)
    const lifted = [...afterCollapse.rects].filter(([k, r]) => /^(project|group):/.test(k) && (afterRetire.rects.get(k)?.top ?? r.top) < r.top - .5).map(([k]) => k)
    expect(lifted, 'a retire pulls no container up').toEqual([])
    retired.layout = arrangeHomeLayout(rawModel(retired), retired.layout, AREA, { mode: 'tree' }).layout
    expectDense(retired, frame(retired), 'Arrange after a retire', allow)
    // Arrival: a new agent joins that group; the group hugs it; dense.
    const arrived = next(retired, { agents: [...retired.agents, { ...gone, sessionId: 'gaps23-new', paneId: 'gaps23-new', tabId: 'gaps23-new', title: 'New agent', state: 'working' }] }), afterArrival = frame(arrived)
    const arrival = afterArrival.model.nodes.find(n => n.agent?.paneId === 'gaps23-new')!
    const gBox = afterArrival.rects.get(`group:${headerLayoutKey('group', `birdbite::${gone.group}`)}`)!
    expect(arrival.x).toBeGreaterThan(gBox.left); expect(arrival.x).toBeLessThan(gBox.right); expect(arrival.y).toBeGreaterThan(gBox.top); expect(arrival.y).toBeLessThan(gBox.bottom)
    // An arrival lands on the default grid (arrangeSaved's free slot), not on the tree's, so its group carries that
    // strip and the project the group's row until the next arrange — the bar allows exactly the arrival's own slot.
    // (Known gap, REPORT: placing an arrival on its group's own grid is the next step.)
    const slot = 224 * 88, bbArea = (bbBox.right - bbBox.left) * (bbBox.bottom - bbBox.top)
    // 209 r3, PM ruling (accepted): slack .03 → .05. The same known off-grid arrival strip now sits beside an 88-high card, not 120.
    expectDense(arrived, afterArrival, 'arrival', { ...allow, [bbKey]: (allow[bbKey] ?? TREE.projectVoidMax) + 2 * slot / bbArea }, 0.05)
    // And the tree is still a fixed point of the settle after all of it (a second frame moves nothing).
    expect(diff(afterArrival, frame(arrived)).changed).toEqual([])
    // Resize, last: the human pins the moved group 120 px wider; the pin holds (the box is exactly the request) and
    // the project it shapes is the human's now — its groups still hug.
    const tree = homeLayoutTree(rawModel(arrived), arrived.layout), item = tree.items.flatMap(i => i.children ?? []).find(i => i.key === key)!
    const resized: Scene = { ...arrived, layout: reflowHomeContainer(rawModel(arrived), arrived.layout, tree, key, { right: item.rect.right + 120, bottom: item.rect.bottom }).layout }
    const afterResize = frame(resized), box = afterResize.rects.get(`group:${key}`)!
    expect(box.right - box.left).toBeCloseTo(item.rect.right - item.rect.left + 120, 5)
    expect(resized.layout.sizes?.[`${key}:expanded`]?.pinned).toBe(true)
    for (const g of voidsOf(resized, afterResize).flatMap(p => p.groups)) if (g.key !== key) expect(g.void, `resize: group ${g.title}`).toBeLessThanOrEqual(TREE.groupVoidMax + 0.01)
    expectDense({ ...resized, layout: { ...resized.layout, fit: { ...resized.layout.fit, [bbKey]: 'content-to-container' } } }, afterResize, 'resize (BirdBite holds a pinned box)', allow)
    void nodeLayoutKey; void arrangeHomeLayout
  })
})
