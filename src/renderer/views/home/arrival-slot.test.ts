/** D1 for arrivals (PM ruling for Cards D, 25 Sep): a card that joins its group from outside it (an arrival placed
 *  relative to another anchor, a card that changed group) takes the next slot of the group's last row when that row has
 *  room within the group's width, else a new row under everything, at the r4 member gap (TREE.cardGap), not 56 px under
 *  the shortest column. No card already in the group moves. */
import { describe, expect, it } from 'vitest'
import { arrangeHome, nodeLayoutKey, type HomeLayout } from '../home-layout'
import { settleHome } from '../home-layout-settle'
import { homeMapModel, type HomeMapModel } from '../home-map-model'
import { contentBox } from '../home-traffic'
import { TREE_GAPS } from '../home-tree-metrics'

const a = (paneId: string, group: string) => ({ paneId, sessionId: `s-${paneId}`, title: paneId, state: 'idle', projectId: 'hw', projectName: 'HormesisWorkspace', group })
const gap = TREE_GAPS.cardGap
const setup = (n: number) => {
  const agents = [a('lead', 'Lead'), ...Array.from({ length: n }, (_, i) => a(`b${i}`, 'Backend')), a('new', 'Backend')]
  const raw = homeMapModel([], agents as never, [], { order: Object.fromEntries(agents.map((x, i) => [x.paneId, i])) } as never)
  const layout = { version: 1, positions: {} } as HomeLayout
  const model = arrangeHome(raw, layout)
  const g = model.groups.find(v => v.kind === 'group' && v.key === 'hw::Backend')!
  // The arrival sits above its group's header, where an anchor elsewhere put it: a stray.
  const stray: HomeMapModel = { ...model, containerGeometry: undefined, nodes: model.nodes.map(v => v.agent?.paneId === 'new' ? { ...v, x: (g.x ?? 0) - 400, y: g.y - 600 } : v) }
  const settled = settleHome(stray, { ...layout, geometry: undefined })
  const at = (m: HomeMapModel, id: string) => contentBox(m.nodes.find(v => v.agent?.paneId === id)!)
  const members = Array.from({ length: n }, (_, i) => `b${i}`)
  return { model, settled, at, members, key: (id: string) => nodeLayoutKey(model.nodes.find(v => v.agent?.paneId === id)!) }
}

describe('an arrival takes its group\'s next slot at the member gap', () => {
  it('fixture: the Backend members are arranged, and the arrival starts outside its group', () => {
    const { model, at, members } = setup(3)
    expect(members.every(id => at(model, id).bottom > 0)).toBe(true)
  })

  // 313 r2 (PM, 4 Oct: compact group grids; the founder's 60-card Frontend group): the next slot is the next CELL of the
  // group's grid, aligned with the column above it (the pitch its members already use), not packed 8 px after the row's last
  // card. A new row still starts 8 px under the group, left-aligned.
  for (const n of [2, 3, 4]) it(`${n} members: the arrival takes the next cell of the group's grid, and nobody else moves`, () => {
    const { model, settled, at, members } = setup(n)
    for (const id of members) expect(at(settled, id)).toEqual(at(model, id))
    const c = at(settled, 'new'), others = members.map(id => at(settled, id))
    const sameRow = others.filter(o => Math.abs(o.top - c.top) < 1)
    if (sameRow.length) {
      expect(others.some(o => Math.abs(o.left - c.left) < 1e-6), 'aligned with a column of the grid').toBe(true)
      expect(c.left).toBeGreaterThan(Math.max(...sameRow.map(o => o.right)))
    } else {
      expect(c.top - Math.max(...others.map(o => o.bottom))).toBeCloseTo(gap, 6)
      expect(c.left).toBeCloseTo(Math.min(...others.map(o => o.left)), 6)
    }
    // It never widens the group: it fits inside the members' current width.
    expect(c.right).toBeLessThanOrEqual(Math.max(...others.map(o => o.right)) + 1e-6)
  })
})

describe('cards at rest never move (PM ruling for Cards D: stability wins)', () => {
  it("the founder's saved rows, overlapping once R-NAME widened the cards, keep the rects release209 drew", () => {
    // His AudioPolis group: two cards saved on one row at the old 224 px pitch, now 384 / 351 wide. release209 draws the
    // second one row down, 56 px under the first; this lane must not re-pack it (only an explicit Arrange may).
    const agents = [a('lead', 'Lead'), { ...a('w1', 'Backend'), title: 'Set up AudioPolis iOS audio enhancement app' }, { ...a('w2', 'Backend'), title: 'alexmorgan@Morgans-MBP:/Work/AudioPolis' }]
    const raw = homeMapModel([], agents as never, [], { order: Object.fromEntries(agents.map((x, i) => [x.paneId, i])) } as never)
    const layout = { version: 1, positions: {} } as HomeLayout
    arrangeHome(raw, layout)
    const k = (id: string) => `node:${JSON.stringify(['pane', id])}`, hdr = layout.positions['header:["group","hw::Backend"]']
    layout.positions[k('w1')] = { ...layout.positions[k('w1')], x: hdr.x + 250, y: hdr.y + 88 }
    layout.positions[k('w2')] = { ...layout.positions[k('w2')], x: hdr.x + 482, y: hdr.y + 88 }
    const m = arrangeHome(raw, { ...layout, geometry: undefined })
    const box = (id: string) => contentBox(m.nodes.find(v => v.agent?.paneId === id)!)
    expect(box('w2').top - box('w1').bottom).toBe(56)
  })
})
