import { chooseSlots331 } from './legacy-slots.331.fixture'
/** 331 r3, the model and the document (the Codex verdict on r2): slot occupancy (P1-1), the one-group project's reserved cell
 *  (P2-5, PM ruling: no exception), and the main lead as main names it (335 r4 `HomeAgent.mainLead`). */
import { describe, expect, it } from 'vitest'
import { arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from '../home-layout'
import { homeCompress } from '../home-compress'
import { homeContainers } from '../home-containers'
import { arrangeHomeLayout, layoutWriteChanges, reconcileHomeMembership, withSlotOccupancy } from '../home-layout-engine'
import { NOW, agent, rawModel, scene, type Scene } from '../home-layout-invariants.fixtures'
import { mainLeadOf, type HomeAgent, type HomeMapModel } from '../home-map-model'
import { cardWidthOf, isLeadCard } from '../home-traffic'
import { drawnProjects, growPushed, guardProjectWrite } from './project-position'
import { assignCells, releaseStaleGroups, reserveKey, resizedSlot, slotKeep, slotLookup } from './group-slots'

const P = (id: string) => headerLayoutKey('project', id)
const G = (id: string) => headerLayoutKey('group', id)
const N = (id: string) => `node:${JSON.stringify(['pane', id])}`
const team = (project: string, group: string, n: number, state = 'idle', from = 0): HomeAgent[] => Array.from({ length: n }, (_, i) => agent(`${project}-${group}-${from + i}`, project, group, state))
function model(s: Scene, all = false): HomeMapModel {
  s.options = { ...s.options, foldedGroups: [], allFoldedGroups: all, slotOf: slotLookup(s.layout) }
  const m = rawModel(s)
  return m.capped?.length ? { ...m, folded: new Set(m.capped) } : m
}
function render(s: Scene) {
  const raw = model(s)
  const write = (next: HomeLayout, cause: 'membership' | 'render') => { s.layout = guardProjectWrite(s.layout, next, { cause, event: 'test' }).layout }
  const reconciled = reconcileHomeMembership(raw, s.layout); if (reconciled !== s.layout) write(reconciled, 'membership')
  const m = homeCompress(arrangeHome(raw, s.layout), s.layout).model
  const pushed = growPushed(s.layout, drawnProjects(m.groups)); if (pushed) write(pushed, 'render')
  return { model: m, boxes: new Map(homeContainers(m, s.layout.sizes).map(c => [c.key, c])) }
}
const mount = (s: Scene) => { render(s); return render(s) }
const widthOf = (n: HomeMapModel['nodes'][number]) => cardWidthOf({ ...n, cellWidth: undefined }, isLeadCard(n))
const giveSlots = (s: Scene) => {
  const drawn = new Set(model(s).groups.filter(g => g.kind === 'group').map(g => G(g.key)))
  s.layout = releaseStaleGroups({ ...s.layout, slots: chooseSlots331(model(s, true), s.layout, () => 0, widthOf) }, drawn, s.layout.slots)
  const arranged = arrangeHomeLayout(model(s, true), s.layout, { width: 1440, height: 900 }, { mode: 'tree', pinned: k => s.layout.positions[k]?.manual === true, held: () => false }).layout
  // As useHomeLayout's Arrange: the occupancy under the new slots is saved in the same write (`occupied`).
  const next = withSlotOccupancy(model({ ...s, layout: arranged }), arranged)
  s.layout = guardProjectWrite(s.layout, next, { cause: 'user-arrange', event: 'Arranged', subjects: 'all' }).layout
}
const box = (b: { left: number; top: number; right: number; bottom: number }) => [b.left, b.top, b.right, b.bottom].map(Math.round).join()
const at = (m: HomeMapModel, id: string) => { const n = m.nodes.find(v => v.agent?.paneId === id)!; return `${Math.round(n.x)},${Math.round(n.y)}` }

describe('P1-1: assignCells', () => {
  const slot = { cols: 2, rows: 2 }
  it('a card keeps its saved cell; a departure leaves a hole; the first arrival takes the first hole', () => {
    expect(assignCells(slot, ['a', 'b', 'c'])).toEqual(['a', 'b', 'c', null])
    expect(assignCells({ ...slot, cells: ['a', 'b', 'c', null] }, ['b', 'c'])).toEqual([null, 'b', 'c', null])
    expect(assignCells({ ...slot, cells: [null, 'b', 'c', null] }, ['b', 'c', 'd'])).toEqual(['d', 'b', 'c', null])
    expect(assignCells({ ...slot, cells: ['d', 'b', 'c', null] }, ['d', 'b', 'c', 'e'])).toEqual(['d', 'b', 'c', 'e'])
  })
  it('a full slot leaves its last cell to the chip: a card saved there moves to a free cell', () => {
    expect(assignCells({ ...slot, cells: [null, 'b', 'c', 'd'] }, ['b', 'c', 'd'], true)).toEqual(['d', 'b', 'c'])
  })
  it("an arriving pair sits beside its partner when that is free: right, else left, else the first free cell; nobody moves for it (Lena's ruling, 6 Oct)", () => {
    const pairs = new Map([['pair', 'big']])
    expect(assignCells({ ...slot, cells: ['big', null, null, null] }, ['big', 'pair'], false, pairs)).toEqual(['big', 'pair', null, null])
    expect(assignCells({ ...slot, cells: [null, 'x', 'big', null] }, ['x', 'big', 'pair'], false, pairs), 'right, past an earlier hole').toEqual([null, 'x', 'big', 'pair'])
    expect(assignCells({ ...slot, cells: [null, 'x', null, 'big'] }, ['x', 'big', 'pair'], false, pairs), 'last column: left, past an earlier hole').toEqual([null, 'x', 'pair', 'big'])
    expect(assignCells({ ...slot, cells: ['big', 'x', null, null] }, ['big', 'x', 'pair'], false, pairs), 'right held, no left: the first free').toEqual(['big', 'x', 'pair', null])
    expect(assignCells({ ...slot, cells: [null, 'big', null, null] }, ['big', 'pair'], false, pairs), 'last column: left').toEqual(['pair', 'big', null, null])
    expect(assignCells({ ...slot, cells: ['x', 'big', null, null] }, ['x', 'big', 'pair'], false, pairs), 'last column, left held: the first free').toEqual(['x', 'big', 'pair', null])
    expect(assignCells({ ...slot, cells: ['big', null, 'pair', null] }, ['big', 'pair'], false, pairs), 'a seated pair keeps its cell').toEqual(['big', null, 'pair', null])
    expect(assignCells(slot, ['big', 'pair', 'ops'], false, pairs), 'Arrange (no cells): partner, then pair').toEqual(['big', 'pair', 'ops', null])
  })
  it('a resize keeps the cards that still fit where they are', () => {
    expect(resizedSlot({ cols: 2, rows: 2, cellW: 258, cells: ['a', null, 'c', 'd'] }, 0, 0)).toMatchObject({ cols: 1, rows: 1, cells: ['a'] })
  })
})

describe('P1-1: the occupancy is part of the layout', () => {
  it('the membership pass saves it once, a render at rest leaves the layout object as it was, and it survives a restart', () => {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 3, 'working'), ...team('alpha', 'Ops', 1)] })
    mount(s); giveSlots(s); mount(s)
    expect(s.layout.slots?.[G('alpha::Dev')]?.cells).toEqual([N('alpha-Dev-0'), N('alpha-Dev-1'), N('alpha-Dev-2'), null])
    const rest = s.layout
    expect(withSlotOccupancy(model(s), rest), 'nothing changed: the same object (no write)').toBe(rest)
    s.agents = s.agents.filter(a => a.paneId !== 'alpha-Dev-0')
    const kept = at(mount(s).model, 'alpha-Dev-2')
    expect(s.layout.slots?.[G('alpha::Dev')]?.cells).toEqual([null, N('alpha-Dev-1'), N('alpha-Dev-2'), null])
    s.layout = readLayout(JSON.stringify(s.layout))
    expect(s.layout.slots?.[G('alpha::Dev')]?.cells, 'read back').toEqual([null, N('alpha-Dev-1'), N('alpha-Dev-2'), null])
    expect(at(mount(s).model, 'alpha-Dev-2'), 'drawn in the same cell after the restart').toBe(kept)
  })
  it('a slotted card is drawn at its cell, at the cell width, on every render: the render after a membership change and the ones that reuse the stored geometry agree', () => {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 3, 'working'), ...team('alpha', 'Ops', 1)] })
    mount(s); giveSlots(s)
    const rest = render(s).model, k = at(rest, 'alpha-Dev-1')
    expect(rest.nodes.find(n => n.agent?.paneId === 'alpha-Dev-1')?.cellWidth, 'restored at the cell width').toBe(s.layout.slots![G('alpha::Dev')].cellW)
    s.agents = s.agents.filter(a => a.paneId !== 'alpha-Dev-0')
    expect([at(render(s).model, 'alpha-Dev-1'), at(render(s).model, 'alpha-Dev-1')], 'the membership render, then the restored one').toEqual([k, k])
  })
  it('Arrange lays the cards afresh in model order (the one place cells change for adjacency): a hole left by a departure closes', () => {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 3, 'working'), ...team('alpha', 'Ops', 1)] })
    mount(s); giveSlots(s); mount(s)
    s.agents = s.agents.filter(a => a.paneId !== 'alpha-Dev-0'); mount(s)
    expect(s.layout.slots?.[G('alpha::Dev')]?.cells).toEqual([null, N('alpha-Dev-1'), N('alpha-Dev-2'), null])
    giveSlots(s); mount(s)
    expect(s.layout.slots?.[G('alpha::Dev')]?.cells?.filter(Boolean)).toEqual([N('alpha-Dev-1'), N('alpha-Dev-2')])
    expect(s.layout.slots?.[G('alpha::Dev')]?.cells?.[0]).toBe(N('alpha-Dev-1'))
  })
  it('a changed occupancy is a write; a second Arrange keeps the cells (no write)', () => {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 3, 'working'), ...team('alpha', 'Ops', 1)] })
    mount(s); giveSlots(s); mount(s)
    const k = G('alpha::Dev'), was = s.layout.slots![k]
    expect(layoutWriteChanges(s.layout, { ...s.layout, slots: { ...s.layout.slots, [k]: { ...was, cells: [null, ...was.cells!.slice(1)] } } })).toBe(true)
    const before = s.layout
    giveSlots(s)
    expect(s.layout.slots?.[k]?.cells).toEqual(was.cells)
    expect(layoutWriteChanges(before, s.layout), 'the second Arrange changes nothing').toBe(false)
  })
})

describe('P2-5: a one-group project keeps a reserved cell too', () => {
  it('Arrange gives Alpha (one group) its cell; a second group then lands in it and Alpha keeps its footprint', () => {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 2, 'working'), ...team('beta', 'Ops', 1, 'working')] })
    mount(s); giveSlots(s)
    expect(s.layout.slots?.[G(reserveKey('alpha'))]).toMatchObject({ cols: 1, rows: 1 })
    const before = mount(s)
    s.agents = [...s.agents, ...team('alpha', 'New', 1, 'working')]
    const after = mount(s)
    expect(box(after.boxes.get(P('alpha'))!)).toBe(box(before.boxes.get(P('alpha'))!))
    expect(after.model.groups.find(g => g.key === 'alpha::New')).toMatchObject({ reserveOf: reserveKey('alpha') })
  })
})

describe("a pair follows its partner in a full slot (Lena's ruling, 6 Oct)", () => {
  // main, two other leads, BigLead's pair and a pair whose partner is not in the group. rank: main −1, leads by urgency, non-leads after every lead.
  const A = (paneId: string) => ({ paneId })
  const [main, big, ops, pair, stray] = ['main', 'big', 'ops', 'pair', 'stray'].map(A)
  const rankOf: Record<string, number> = { main: -1, big: 1, ops: 2, pair: 4, stray: 4 }
  const rank = (a: { paneId: string }) => rankOf[a.paneId]
  const partner = new Map([['pair', big], ['stray', A('elsewhere')]])
  const drawn = (agents: Array<{ paneId: string }>, cap: number, p = partner) => [...slotKeep(agents, cap, rank, p)].map(a => a.paneId)
  it('its partner drawn: the pair is drawn right after it, ahead of the other leads', () => {
    expect(drawn([ops, pair, big, main], 3)).toEqual(['main', 'big', 'pair'])
  })
  it('its partner folded: the pair folds with it; it never displaces the main lead', () => {
    expect(drawn([ops, pair, big, main], 1)).toEqual(['main'])
    expect(drawn([ops, pair, big, main], 2)).toEqual(['main', 'big'])
    expect(drawn([big, pair, { paneId: 'ops' }, main], 4, new Map([['pair', big]]))).toEqual(['main', 'big', 'pair', 'ops'])
  })
  it('a pair with no partner in the group ranks after every lead; a loop of partners drops nobody', () => {
    expect(drawn([stray, ops, big, main], 3)).toEqual(['main', 'big', 'ops'])
    expect(drawn([stray, ops, big, main], 4)).toEqual(['main', 'big', 'ops', 'stray'])
    expect(drawn([big, ops], 2, new Map([['big', ops], ['ops', big]]))).toEqual(['big', 'ops'])
  })
  it('in the model (no pairs on release272 alone): a full Leads slot still seats the main lead, then needs-you, then working (707: the rest are compact rows)', () => {
    const lead = (id: string, state: string, extra: Partial<HomeAgent> = {}) => ({ ...agent(id, 'alpha', 'Lead', state), ...extra })
    const s = scene({ runs: [], receipts: [], agents: [lead('l-main', 'idle', { mainLead: true }), lead('l-idle', 'idle'), lead('l-work', 'working'), ...team('alpha', 'Dev', 1)] })
    s.layout = { ...s.layout, slots: { [G('alpha::@leadership')]: { cols: 1, rows: 2 } } }
    // 707: the cells hold the main lead, then needs-you, then working; the idle lead is a compact row under them (never hidden).
    const m = model(s), leadNodes = m.nodes.filter(n => n.leadership)
    expect(leadNodes.filter(n => n.extraRow === undefined).map(n => n.agent?.paneId).sort()).toEqual(['l-main', 'l-work'])
    expect(leadNodes.filter(n => n.extraRow !== undefined).map(n => n.agent?.paneId)).toEqual(['l-idle'])
  })
})

describe("335 r4: the main lead is main's pick", () => {
  it('a lead main names (`mainLead`) wins over a more recent work clock', () => {
    const lead = (id: string, extra: Partial<HomeAgent>) => ({ ...agent(id, 'alpha', 'Lead', 'idle'), ...extra })
    expect(mainLeadOf([lead('a', { lastWorkAt: NOW }), lead('b', { lastWorkAt: NOW - 3_600_000, mainLead: true })], () => undefined)?.paneId).toBe('b')
    expect(mainLeadOf([lead('a', { lastWorkAt: NOW }), lead('b', { lastWorkAt: NOW - 3_600_000 })], () => undefined)?.paneId).toBe('a')
  })
})
