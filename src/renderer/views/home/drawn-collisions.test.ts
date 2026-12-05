/** Founder 19 Sep on 172: "can't move groups/projects into empty space", "a project gets moved by moving another project".
 *  The move/push/resize planner (homeLayoutTree) measured containers on the UNCOMPRESSED model while the map draws them
 *  compressed, so collisions hit space that looks empty. Planner box must equal the drawn box. */
import { describe, expect, it } from 'vitest'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
import { homeMapModel } from '../home-map-model'
import { arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from '../home-layout'
import { homeCompress, homeContainerBox, homeLayoutTree, reflowHomeContainer, selectItems, translateHomeLayout } from '../home-layout-engine'
import { homeContainers } from '../home-containers'

const raw = homeMapModel([], captured140.agents as never, [], { now: NOW, expandedGroups: captured140.expandedGroups })
const base = () => readLayout(JSON.stringify(captured140.layout)) as HomeLayout
const drawn = (l: HomeLayout) => homeContainers(homeCompress(arrangeHome(raw, structuredClone(l)), l).model, l.sizes)
const biggestGroup = (l: HomeLayout) => drawn(l).filter(c => c.kind === 'group' && c.sizeKey.endsWith(':expanded')).sort((a, b) => (b.right - b.left) * (b.bottom - b.top) - (a.right - a.left) * (a.bottom - a.top))[0]

describe('collisions use the drawn boxes (drag / push / resize plan = what is on screen)', () => {
  it('a compressed group and its project have the same box in the move planner as on screen', () => {
    const l = base(), g = biggestGroup(l)
    const shrunk: HomeLayout = { ...l, sizes: { ...l.sizes, [g.sizeKey]: { width: (g.right - g.left) * .45, height: (g.bottom - g.top) * .45 } }, fit: { ...l.fit, [g.key]: 'content-to-container' } }
    const tree = homeLayoutTree(raw, shrunk)
    const project = headerLayoutKey('project', g.projectKey)
    for (const key of [g.key, project]) {
      const planned = selectItems(tree, [key])[0].rect, onScreen = homeContainerBox(raw, shrunk, key)!
      expect(planned, key).toEqual(onScreen)
    }
    // And the compressed group really is smaller than its content (else the test proves nothing).
    expect(homeContainerBox(raw, shrunk, g.key)!.right).toBeLessThan(g.right - 10)
  })
})

describe('after release (unfrozen settle), a drop into the space a compressed group freed stays put', () => {
  // the agent's review probe (drawn-collisions r1 FAIL): Backend shrunk to 45 %, a sibling group dropped beside its DRAWN
  // right edge. Before the fix settle separated on the uncompressed cards: Backend pushed 184 px down, or a hand-placed
  // Backend threw the dropped group 1068 px down.
  describe.each([['automatic', false], ['hand-placed', true]] as const)('compressed group %s', (_label, manual) => {
    it.each([20, 40, 80, 160])('dropped %i px right of the drawn edge: 0 push, lands where dropped, no overlap', (gap) => {
      const l = base(), g = biggestGroup(l)
      const shrunk: HomeLayout = { ...l, sizes: { ...l.sizes, [g.sizeKey]: { width: (g.right - g.left) * .45, height: (g.bottom - g.top) * .45 } }, fit: { ...l.fit, [g.key]: 'content-to-container' } }
      const gb = homeContainerBox(raw, shrunk, g.key)!
      const sib = drawn(shrunk).filter(c => c.kind === 'group' && c.projectKey === g.projectKey && c.key !== g.key && c.sizeKey.endsWith(':expanded')).sort((a, b) => (a.right - a.left) - (b.right - b.left))[0]
      const ob = homeContainerBox(raw, shrunk, sib.key)!, spot = { x: gb.right + gap, y: gb.top }
      let after = translateHomeLayout(shrunk, homeLayoutTree(raw, shrunk), [sib.key], { x: spot.x - ob.left, y: spot.y - ob.top })
      if (manual) after = { ...after, positions: { ...after.positions, [g.key]: { ...(after.positions[g.key] ?? { x: gb.left, y: gb.top }), manual: true } } }
      const released = { ...after, frozen: false }
      const ga = homeContainerBox(raw, released, g.key)!, oa = homeContainerBox(raw, released, sib.key)!
      expect([Math.round(ga.left - gb.left), Math.round(ga.top - gb.top)], 'compressed group not pushed').toEqual([0, 0])
      expect([Math.round(oa.left - spot.x), Math.round(oa.top - spot.y)], 'dropped group lands where dropped').toEqual([0, 0])
      expect(ga.left < oa.right && oa.left < ga.right && ga.top < oa.bottom && oa.top < ga.bottom, 'no overlap').toBe(false)
    })
  })
})

describe('a project resizes against its content as drawn', () => {
  it.each([['birdbite::Backend', 'width'], ['birdbite::Testing', 'height'], ['workspace::Testing', 'height']] as const)('after %s is shrunk, the project shrinks to the compressed content in %s', (groupKey, axis) => {
    const l = base(), g = drawn(l).find(c => c.key === headerLayoutKey('group', groupKey))!
    const shrunk: HomeLayout = { ...l, sizes: { ...l.sizes, [g.sizeKey]: { width: (g.right - g.left) * .45, height: (g.bottom - g.top) * .45 } }, fit: { ...l.fit, [g.key]: 'content-to-container' } }
    const project = headerLayoutKey('project', g.projectKey), pb = homeContainerBox(raw, shrunk, project)!
    const kids = drawn(shrunk).filter(c => c.kind !== 'project' && c.projectKey === g.projectKey)
    const r = reflowHomeContainer(raw, shrunk, homeLayoutTree(raw, shrunk), project, { right: pb.left + 10, bottom: pb.top + 10 })
    const size = r.layout.sizes![`${project}:expanded`]
    const reached = axis === 'width' ? pb.left + size.width : pb.top + size.height
    const content = axis === 'width' ? Math.max(...kids.map(c => c.right)) : Math.max(...kids.map(c => c.bottom))
    // The minimum is the drawn content plus the tree padding — not the group's old, uncompressed extent.
    expect(reached - content).toBeGreaterThanOrEqual(-.5)
    expect(reached - content).toBeLessThanOrEqual(24)
  })
})
