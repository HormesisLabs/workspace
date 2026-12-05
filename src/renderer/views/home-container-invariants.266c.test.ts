/** 266c (founder 1 Oct): 167.png, a card spills out of BirdBite Backend; 168.png, HW Leads covers Design. Invariants on the
 *  geometry the map DRAWS (homeCompress(arrangeHome) + homeContainers, as useHomeLayout and HomeActivityMap do): every card
 *  inside its group, every group inside its project, no two sibling groups and no two projects overlap. Replayed on his real
 *  saved layout, two things broke them (tmp/next191/266-sidebar-count/266c-probe-base.json): a saved geometry document reused
 *  after its cards' DRAWN size changed (idle chip → working card), and settle colliding on saved card widths while the map
 *  draws the live ones. Plus a seeded sequence of expands, state changes, renames, resizes, drags, arrivals and Arranges. */
import { afterEach, expect, it } from 'vitest'
import { arrangeHome, headerLayoutKey, type HomeLayout } from './home-layout'
import { homeCompress } from './home-compress'
import { arrangeHomeLayout } from './home-layout-engine'
import { agent, drag, mount, rawModel, scene, type Scene } from './home-layout-invariants.fixtures'
import { containerViolations } from './home/container-invariants'
import type { HomeAgent } from './home-map-model'

afterEach(() => localStorage.clear())
const AREA = { width: 1272, height: 845 }
/** One render as the map draws it; returns every invariant break. */
const broken = (s: Scene) => containerViolations(homeCompress(arrangeHome(rawModel(s), s.layout), s.layout).model, s.layout)
const pin = (layout: HomeLayout, key: string, width: number, height: number) => {
  layout.sizes = { ...layout.sizes, [`${key}:expanded`]: { width, height, pinned: true } }
  layout.fit = { ...layout.fit, [key]: 'content-to-container' }
}
const states = (s: Scene, state: (a: HomeAgent, i: number) => string): Scene => ({ ...s, agents: s.agents.map((a, i) => ({ ...a, state: state(a, i) })) })

it('167: a resized group settled while its cards were idle chips still holds them once they work (no card spills)', () => {
  const agents = Array.from({ length: 7 }, (_, i) => agent(`be-${i}`, 'bb', 'Backend', 'idle', { title: `Backend ${i}` }))
  let s = scene({ runs: [], agents, receipts: [] })
  s.layout = arrangeHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree' }).layout
  mount(s)
  // His BirdBite Backend: resized to 496 × 313 (a pin), smaller than seven full cards.
  pin(s.layout, headerLayoutKey('group', 'bb::Backend'), 496, 313)
  expect(broken(s), 'idle: the cards fit as chips').toEqual([])
  expect(broken(s)).toEqual([])
  // Same membership, same edits: only their state changes, so they draw full size.
  s = states(s, (_, i) => i % 2 ? 'working' : 'idle')
  expect(broken(s)).toEqual([])
  expect(broken(s), 'and the next render too').toEqual([])
})

it('168: hand-placed groups whose cards grow wider (longer names) still hold them, and never cover a sibling', () => {
  const agents = [...Array.from({ length: 3 }, (_, i) => agent(`lead-${i}`, 'hw', 'Lead', 'idle', { title: `Lead ${i}` })),
    ...Array.from({ length: 4 }, (_, i) => agent(`de-${i}`, 'hw', 'Design', 'idle', { title: `D ${i}` })),
    ...Array.from({ length: 3 }, (_, i) => agent(`te-${i}`, 'hw', 'Testing', 'idle', { title: `T ${i}` }))]
  let s = scene({ runs: [], agents, receipts: [] })
  s.layout = arrangeHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree' }).layout
  mount(s)
  // Hand-placed, as his are.
  for (const [key, e] of Object.entries(s.layout.positions)) if (key.startsWith('header:')) s.layout.positions[key] = { ...e, manual: true }
  expect(broken(s)).toEqual([])
  s = { ...s, agents: s.agents.map(a => ({ ...a, title: `${a.title} — with the much longer name a real agent carries` })) }
  expect(broken(s)).toEqual([])
  expect(broken(s)).toEqual([])
})

/** Small seeded PRNG (mulberry32): the same sequence on every run. */
function rng(seed: number) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }

it.each([1, 2, 3, 4, 5, 6])('random expand / state / rename / resize / drag / arrival / Arrange sequences keep every invariant (seed %i)', seed => {
  const r = rng(seed), pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]
  const groups = [['hw', 'Lead'], ['hw', 'Design'], ['hw', 'Testing'], ['hw', 'Frontend'], ['bb', 'Lead'], ['bb', 'Backend'], ['bb', 'Ops']] as const
  let n = 0
  const make = (p: string, g: string) => agent(`a-${seed}-${n++}`, p, g, pick(['idle', 'idle', 'working', 'awaiting']), { title: `Agent ${n}` })
  let s = scene({ runs: [], agents: groups.flatMap(([p, g]) => Array.from({ length: 1 + Math.floor(r() * 3) }, () => make(p, g))), receipts: [] })
  s.layout = arrangeHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree' }).layout
  let f = mount(s)
  const ops: Array<[string, () => void]> = [
    ['expand', () => { const [p, g] = pick(groups); s = { ...s, agents: [...s.agents, ...Array.from({ length: 2 + Math.floor(r() * 5) }, () => make(p, g))] } }],
    ['state', () => { s = states(s, a => r() < .3 ? pick(['idle', 'working', 'awaiting', 'blocked']) : a.state) }],
    ['rename', () => { s = { ...s, agents: s.agents.map(a => r() < .3 ? { ...a, title: `${a.title}${' wide'.repeat(1 + Math.floor(r() * 8))}` } : a) } }],
    ['resize', () => { const [p, g] = pick(groups); pin(s.layout, headerLayoutKey('group', `${p}::${g === 'Lead' ? '@leadership' : g}`), 240 + r() * 400, 120 + r() * 300) }],
    ['drag', () => { const [p, g] = pick(groups); s = drag(s, f.model, headerLayoutKey('group', `${p}::${g === 'Lead' ? '@leadership' : g}`), { x: (r() - .5) * 600, y: (r() - .5) * 600 }) }],
    ['leave', () => { if (s.agents.length > 4) s = { ...s, agents: s.agents.filter(() => r() > .15) } }],
    ['arrange', () => { s.layout = arrangeHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree' }).layout }],
  ]
  const log: string[] = []
  for (let step = 0; step < 24; step++) {
    const [name, op] = pick(ops); op(); log.push(name)
    const first = broken(s), second = broken(s)
    expect(first, `after ${log.join(' → ')}`).toEqual([])
    expect(second, `next render after ${log.join(' → ')}`).toEqual([])
    f = mount(s)
  }
})
