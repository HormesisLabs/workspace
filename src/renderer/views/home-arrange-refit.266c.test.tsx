/** 266c (founder on release255: "auto arrange left the project containers huge, vertically; there's so much room in them").
 *  His saved map had every HormesisWorkspace container placed by hand and the project and Testing group RESIZED while all their
 *  agents were drawn (a resize pins the whole box: fit `content-to-container`). Once quiet agents folded, the boxes kept that
 *  size, and Arrange carried every hand-placed container as a rigid block, so nothing shrank (HW 1716×10472, Testing 1864 tall
 *  for 2 cards; replay of his real layout in tmp/next191/266c-container-height). Arrange now REFITS what only a hand placement
 *  holds: it stays where it is, its groups close up in their columns (x and order kept), and every frame hugs its visible
 *  content. An Inspector pin still holds its box. Real hook, real render; a second Arrange writes nothing (235). */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { publishHomeConstraints } from './home/constraints-store'
import { __resetSessionPlacements, placedThisSession } from './home/project-position'
import { HOME_LAYOUT_KEY, headerLayoutKey, loadLayout, nodeLayoutKey } from './home-layout'
import { arrangeHomeLayout } from './home-layout-engine'
import { agent, drag, mount, overlaps, rawModel, scene, type Frame, type Scene } from './home-layout-invariants.fixtures'
import type { Rect } from './home-traffic'
import { useHomeLayout } from './useHomeLayout'

afterEach(() => { cleanup(); localStorage.clear(); publishHomeConstraints({ locked: [], pinned: [] }); __resetSessionPlacements() })
const AREA = { width: 1272, height: 845 }
const HW = headerLayoutKey('project', 'hw'), group = (g: string) => headerLayoutKey('group', `hw::${g}`)
const rectOf = (f: Frame, key: string): Rect => f.rects.get(key.startsWith('header:["project"') ? `project:${key}` : `group:${key}`)!
const h = (r: Rect) => r.bottom - r.top

/** HW: leads, then Testing / Design / Frontend / Research, every header hand-placed; Research dragged far below (where it sat
 *  under the agents that have since folded); the project and Testing resized tall (pinned sizes, as a resize writes them). */
function founderShape(): Scene {
  const agents = [['Lead', 2], ['Testing', 2], ['Design', 2], ['Frontend', 1], ['Research', 2]].flatMap(([g, n]) => Array.from({ length: n as number }, (_, i) => agent(`hw-${String(g).toLowerCase()}-${i}`, 'hw', g as string, 'idle')))
  agents.push(agent('bb-ops-0', 'birdbite', 'Ops'), agent('bb-ops-1', 'birdbite', 'Ops', 'idle'))
  let s = scene({ runs: [], agents, receipts: [], options: { layoutWidth: 1272 } })
  s.layout = arrangeHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree' }).layout
  let f = mount(s)
  s = drag(s, f.model, group('Research'), { x: 0, y: 1500 }); f = mount(s)
  // BirdBite well clear on the right, so nothing a refit grows can touch HW (that case is the root rule's: see the founder replay).
  s = drag(s, f.model, headerLayoutKey('project', 'birdbite'), { x: 1500, y: 0 }); f = mount(s)
  for (const [key, e] of Object.entries(s.layout.positions)) if (key.startsWith('header:')) s.layout.positions[key] = { ...e, manual: true }
  const hw = rectOf(f, HW), testing = rectOf(f, group('Testing')), design = rectOf(f, group('Design'))
  s.layout.sizes = { ...s.layout.sizes, [`${HW}:expanded`]: { width: hw.right - hw.left, height: 6000 }, [`${group('Testing')}:expanded`]: { width: testing.right - testing.left, height: 1800 }, [`${group('Design')}:expanded`]: { width: design.right - design.left, height: 900 } }
  s.layout.fit = { ...s.layout.fit, [HW]: 'content-to-container', [group('Testing')]: 'content-to-container', [group('Design')]: 'content-to-container' }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
  s.layout = loadLayout()
  // 458: Arrange keeps a project the human placed in this session (an older `manual` flag alone no longer holds it).
  placedThisSession([HW, ...['Testing', 'Design', 'Frontend', 'Research'].map(group)])
  return s
}
const hand = ['Testing', 'Design', 'Frontend', 'Research'].map(group)
function arrange(s: Scene) {
  const before = mount(s), raw = rawModel(s), { result } = renderHook(() => useHomeLayout(raw, true))
  const click = () => { const id = result.current.lastAction?.id; act(() => result.current.autoArrange(AREA)); return id !== result.current.lastAction?.id }
  const wrote = click(), after = mount({ ...s, layout: loadLayout() }), again = click()
  return { before, after, wrote, again }
}
const cardsIn = (f: Frame, g: string) => f.model.nodes.filter(n => n.kind === 'agent' && n.agent?.group === g && n.projectKey === 'hw').map(n => f.rects.get(`agent:${nodeLayoutKey(n)}`)!).filter(Boolean)

it('266c: Arrange refits hand-placed containers to their visible content where they stand; a second Arrange writes nothing', () => {
  const s = founderShape(), { before, after, wrote, again } = arrange(s)
  expect(h(rectOf(before, HW)), 'precondition: the resized project is drawn tall').toBeGreaterThan(5000)
  expect(h(rectOf(before, group('Testing'))), 'precondition: Testing is drawn at its resized height').toBeGreaterThan(1700)
  expect(wrote).toBe(true)
  const hw = rectOf(after, HW), groups = hand.map(k => [k, rectOf(after, k)] as const)
  // Every group hugs its cards (the tree's card pad + header), and the project hugs its groups (its padding).
  for (const [k, r] of groups) { const cards = cardsIn(after, JSON.parse(k.slice('header:'.length))[1].split('::')[1]); expect(r.bottom - Math.max(...cards.map(c => c.bottom)), `${k} hugs its cards`).toBeLessThanOrEqual(16) }
  expect(hw.bottom - Math.max(...[...after.rects].filter(([k]) => k.startsWith('group:') && k.includes('"hw::')).map(([, r]) => r.bottom)), 'the project hugs its groups').toBeLessThanOrEqual(24)
  expect(h(hw), 'the project is no longer the resized 6000').toBeLessThan(1200)
  // Hand placement holds: the project's header anchor, each group's x, and the groups' top-to-bottom order. (Anchors: a refitted
  // frame is drawn as any arranged one, its card pad around the header strip too.)
  const saved = loadLayout()
  expect([saved.positions[HW].x, saved.positions[HW].y].map(Math.round)).toEqual([s.layout.positions[HW].x, s.layout.positions[HW].y].map(Math.round))
  for (const k of hand) expect(Math.round(saved.positions[k].x), `${k} keeps its x`).toBe(Math.round(s.layout.positions[k].x))
  const order = (f: Frame) => [...hand].sort((a, b) => rectOf(f, a).top - rectOf(f, b).top || rectOf(f, a).left - rectOf(f, b).left)
  expect(order(after)).toEqual(order(before))
  // The room under the moved-away Research closed: it rose to its column's next free row.
  expect(rectOf(after, group('Research')).top).toBeLessThan(rectOf(before, group('Research')).top - 1000)
  expect(overlaps(groups as never)).toEqual([])
  expect(overlaps([...after.rects].filter(([k]) => k.startsWith('project:')))).toEqual([])
  // Still hand-placed (Re-arrange all is what releases hand placement), and the old fit modes are gone with the old sizes.
  for (const k of [HW, ...hand]) expect(saved.positions[k]?.manual, k).toBe(true)
  expect(saved.fit?.[HW] ?? 'fit-content').toBe('fit-content')
  expect(again, 'a second Arrange is a fixed point: no write, no undo entry').toBe(false)
})

it('266c: an Inspector pin still holds its box through Arrange (only a hand placement is refitted)', () => {
  const s = founderShape()
  publishHomeConstraints({ pinned: [`group:hw::Design`] })
  const { before, after } = arrange(s)
  const b = rectOf(before, group('Design')), a = rectOf(after, group('Design'))
  expect([a.left, a.top, a.right, a.bottom].map(Math.round), 'the pinned Design keeps its drawn box').toEqual([b.left, b.top, b.right, b.bottom].map(Math.round))
  expect(loadLayout().sizes?.[`${group('Design')}:expanded`]?.height, 'and its saved size').toBe(900)
  expect(h(rectOf(after, group('Testing'))), 'the hand-placed Testing beside it is refitted').toBeLessThan(300)
})
