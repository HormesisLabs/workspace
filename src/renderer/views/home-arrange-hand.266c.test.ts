/** 266c r4 (PM rulings on VERDICT-266c-r3), on his real layout anonymised (home-captured-266c.data.ts), with the hook's options:
 *  F1: a leads group HUGS its cards after Re-arrange all and after Arrange (no 56-440 px of stored band).
 *  F2: a refitted hand-placed project never gets wider than its old rect (it grows only downward), so every hand-placed project
 *      header keeps its x on the first Arrange (0603: d6b7148f was pushed +349 px right by its refitted neighbour).
 *  F3: the toast measures a group's column relative to its project.
 *  Hand-placed project keys are `header:["project",…]` (the r2 probe tested `header:project` and so never checked them). */
import { expect, it } from 'vitest'
import { arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from './home-layout'
import { homeCompress } from './home-compress'
import { homeContainers } from './home-containers'
import { arrangeHomeLayout, autoArrange, rearrangeAllHomeLayout, type LayoutItem, type LayoutRect } from './home-layout-engine'
import { separateContainers } from './home/container-invariants'
import { agent, mount, rawModel, scene, type Scene } from './home-layout-invariants.fixtures'
import { arrangeHandSuffix } from './home/hand-placed'
import { captured266c } from './home-captured-266c.data'

const AREA = { width: 1272, height: 845 }
const PROJECT = 'header:["project"'
function founder(state: (i: number) => string): Scene {
  const { layout, membership, projects } = captured266c
  const agents = membership.map(([key, project, group], i) => agent(JSON.parse(key.slice('node:'.length))[1], project, (layout.positions[key]?.parents ?? []).some(p => p.includes('::@leadership')) ? 'Lead' : group || null, state(i), { title: `Agent ${i}`, projectName: projects[project] ?? project }))
  return scene({ runs: [], agents, receipts: [], options: { layoutWidth: 1272 }, layout: readLayout(JSON.stringify(layout)) })
}
const render = (s: Scene) => homeCompress(arrangeHome(rawModel(s), s.layout), s.layout).model
const drawn = (s: Scene) => new Map(homeContainers(render(s), s.layout.sizes).map(c => [c.key, c]))
const arrange = (s: Scene) => arrangeHomeLayout(rawModel(s), s.layout, AREA, { pinned: k => s.layout.positions[k]?.manual === true, held: () => false, mode: 'tree' }).layout
const rearrangeAll = (s: Scene) => rearrangeAllHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree', pinned: () => false }).layout
const STATES = [['idle', () => 'idle'], ['mixed', (i: number) => i % 3 ? 'idle' : 'working'], ['working', () => 'working']] as const

// 458 (PM ruling, Codex F5): a width is never an implicit constraint, so a refitted project may now re-pack wider (it was capped
// at its old rect); its place still holds.
it.each(STATES)('his layout (%s): the first Arrange keeps every hand-placed project header\'s x', (_name, state) => {
  const s = founder(state); mount(s)
  const heads = (sc: Scene) => new Map(render(sc).groups.map(g => [headerLayoutKey(g.kind, g.key), g.x ?? 0]))
  const before = structuredClone(s.layout), boxes = drawn(s), head0 = heads(s)
  // Hand-placed projects the map draws (the trimmed fixture keeps saved anchors of projects with no visible pane too).
  const hand = Object.keys(before.positions).filter(k => k.startsWith(PROJECT) && before.positions[k].manual === true && boxes.has(k))
  expect(hand.length, 'the fixture draws hand-placed projects (keyed header:["project",…])').toBeGreaterThan(2)
  s.layout = arrange(s); mount(s)
  const head1 = heads(s)
  for (const k of hand) {
    const e = before.positions[k], a = s.layout.positions[k]
    expect(Math.abs(a.x - e.x), `${k} saved x`).toBeLessThanOrEqual(.5)
    expect(Math.abs(head1.get(k)! - head0.get(k)!), `${k} drawn header x (what the founder sees)`).toBeLessThanOrEqual(.5)
    expect(a.y, `${k} moves only down`).toBeGreaterThanOrEqual(e.y - .5)
  }
})

/** A group drawn wider than the same model with no stored sizes (its cards plus padding). */
const slack = (s: Scene) => {
  const m = render(s), fresh = new Map(homeContainers(homeCompress({ ...m, containerGeometry: undefined }, s.layout).model, {}).map(c => [c.key, c]))
  return homeContainers(m, s.layout.sizes).filter(c => c.kind === 'group' && !c.sizeKey.endsWith(':collapsed')).flatMap(c => {
    const f = fresh.get(c.key)
    return f && (c.right - c.left) - (f.right - f.left) > 1 ? [`${c.key} drawn ${Math.round(c.right - c.left)} wide around ${Math.round(f.right - f.left)} of cards`] : []
  })
}

it.each(STATES)('his layout (%s): after Re-arrange all, and after an Arrange, every group (leads included) fits its cards', (_name, state) => {
  const s = founder(state); mount(s)
  s.layout = rearrangeAll(s); mount(s)
  expect(slack(s)).toEqual([])
  s.layout = arrange(s); mount(s)
  expect(slack(s)).toEqual([])
})

it('F3: a group carried with its pushed project kept its column; one moved within its project was moved aside', () => {
  const P = 'header:["project","p"]', G = 'header:["group","p::Ops"]', H = 'header:["group","p::Docs"]'
  const before = { positions: { [P]: { x: 0, y: 0, parents: [], manual: true }, [G]: { x: 20, y: 60, parents: [P], manual: true }, [H]: { x: 400, y: 60, parents: [P], manual: true } } } as unknown as HomeLayout
  const after = { positions: { [P]: { x: 0, y: 200, parents: [], manual: true }, [G]: { x: 20, y: 260, parents: [P], manual: true }, [H]: { x: 520, y: 260, parents: [P], manual: true } } } as unknown as HomeLayout
  expect(arrangeHandSuffix(before, after)).toBe(' · 1 hand-placed group kept in its column · 1 hand-placed group moved aside to make room · 1 hand-placed project moved to make room (Re-arrange all re-flows them)')
  const sideways = { positions: { ...after.positions, [P]: { x: 300, y: 0, parents: [], manual: true }, [G]: { x: 320, y: 60, parents: [P], manual: true }, [H]: { x: 700, y: 60, parents: [P], manual: true } } } as unknown as HomeLayout
  expect(arrangeHandSuffix(before, sideways)).toBe(' · 2 hand-placed groups kept in their columns · 1 hand-placed project moved to make room (Re-arrange all re-flows them)')
})

// ---------------------------------------------------------------------------------------------------------------------------
// The mechanisms behind F2, each on its own (engine trees and the drawn map), so each has a test that fails without it.

const rect = (left: number, top: number, w: number, h: number): LayoutRect => ({ left, top, right: left + w, bottom: top + h })
const card = (k: string, x: number, y: number): LayoutItem => ({ key: `node:["pane","${k}"]`, kind: 'agent', rect: rect(x, y, 224, 88), anchor: { x: x + 112, y: y + 44 }, pinned: true, hand: true })
/** A hand-placed group: its old (drawn) rect and the cards in it, stacked in one column as the human left them. */
const handGroup = (p: string, name: string, left: number, top: number, w: number, cards: number): LayoutItem => {
  const members = Array.from({ length: cards }, (_, i) => card(`${p}-${name}-${i}`, left + 8, top + 44 + i * 96))
  return { key: headerLayoutKey('group', `${p}::${name}`), kind: 'group', rect: rect(left, top, w, 52 + cards * 96), head: rect(left + 8, top + 8, w - 16, 36), anchor: { x: left + 8, y: top + 8 }, pinned: true, hand: true, children: members }
}
const handProject = (p: string, left: number, top: number, w: number, kids: LayoutItem[]): LayoutItem => {
  const bottom = Math.max(...kids.map(k => k.rect.bottom)) + 12
  return { key: headerLayoutKey('project', p), kind: 'project', rect: rect(left, top, w, bottom - top), head: rect(left + 12, top + 12, Math.min(w - 24, 400), 26), anchor: { x: left + 12, y: top + 12 }, pinned: true, hand: true, children: kids }
}
const REFIT = { mode: 'tree' as const, held: () => false }

it('458 (Codex F5): a refitted hand-placed group re-packs its cards to its own shape: its old narrow width is no constraint', () => {
  // A narrow column of 8 cards (placed by hand, never sized): 266c r4 capped it at 240, a 264 × 3050 column on his map.
  const g = handGroup('p', 'Design', 12, 50, 240, 8), p = handProject('p', 0, 0, 264, [g])
  const out = autoArrange({ items: [p] }, AREA, REFIT).placements
  expect(out[g.key].rect.right - out[g.key].rect.left).toBeGreaterThan(240 + .5)
  expect(out[p.key].rect.left, 'its place holds').toBe(p.rect.left)
})

it('at the root a hand-placed project a refitted neighbour grew into moves DOWN, never sideways, even when right is shorter', () => {
  // A: a wide hand-sized group holding 12 cards in one row's worth of width; capped at its old width it can only grow down.
  const a = handProject('a', 0, 0, 1000, [{ ...handGroup('a', 'Ops', 12, 50, 976, 12), rect: rect(12, 50, 976, 150) }])
  a.rect = rect(0, 0, 1000, 212)
  // B: below A and well to the right, so clearing A sideways (to A's right) is shorter than clearing it downward.
  const b = handProject('b', 700, 260, 300, [handGroup('b', 'Docs', 712, 310, 276, 1)])
  const out = autoArrange({ items: [a, b] }, AREA, REFIT).placements
  expect(out[a.key].rect.bottom, 'fixture: A grew down into B').toBeGreaterThan(260)
  expect(out[b.key].dx, 'B keeps its x').toBeCloseTo(0, 6)
  expect(out[b.key].rect.top).toBeGreaterThanOrEqual(out[a.key].rect.bottom)
})

it('drawn: an overlap with a hand-placed project is cleared by moving it DOWN, never sideways (render separation)', () => {
  const s = founder(() => 'idle'); mount(s)
  // Without the stored geometry document (which returns stored boxes verbatim): the boxes follow what moved.
  const model = { ...render(s), containerGeometry: undefined }, projects = homeContainers(model, s.layout.sizes).filter(c => c.kind === 'project').sort((x, y) => x.top - y.top || x.left - y.left)
  // Two drawn projects; the lower-right one is moved onto the upper-left one's right edge (a small sideways overlap).
  const [up, low] = [projects[0], projects.find(c => c !== projects[0] && c.left > projects[0].left)!]
  const dx = up.right - 40 - low.left, dy = up.top + 20 - low.top
  const moved = { ...model, nodes: model.nodes.map(n => n.projectKey === low.projectKey ? { ...n, x: n.x + dx, y: n.y + dy } : n), groups: model.groups.map(g => (g.kind === 'project' ? g.key : g.projectKey) === low.projectKey ? { ...g, x: (g.x ?? 0) + dx, y: g.y + dy } : g) }
  const layout = { ...s.layout, positions: { ...s.layout.positions, [low.key]: { ...s.layout.positions[low.key], manual: true } } }
  const before = homeContainers(moved, layout.sizes).find(c => c.key === low.key)!
  const after = homeContainers(separateContainers(moved, layout).model, layout.sizes).find(c => c.key === low.key)!
  expect(after.left, 'keeps its x').toBeCloseTo(before.left, 6)
  expect(after.top).toBeGreaterThan(before.top)
})
