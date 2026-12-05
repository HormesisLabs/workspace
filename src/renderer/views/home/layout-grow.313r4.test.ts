/** 313 r4 (VERDICT-r3, the agent, 5 Oct): r3 moved hand-placed GROUPS on the founder's layout with no gesture. His HormesisWorkspace
 *  Testing group (hand-placed, 1 saved card + 2 old arrivals anchored far below) stands above-left of hand-placed Lanes (which
 *  holds a hand-placed card). r3 regrids the arrivals into Testing's single column, the grown box overlaps Lanes, and the
 *  project stack placed Lanes first (`firm`), so the GROWER was pushed under it: Testing's header 575 px down, Design 324 px.
 *  The rule (266c): a unit that grew in place keeps its top; what overlaps below it makes way down. A hand-placed group's
 *  header moves only down by a grow-push from above, never because it grew itself, never up. Drawn moves of hand-placed groups
 *  are journaled. */
import { afterEach, describe, expect, it } from 'vitest'
import { arrangeHome, headerLayoutKey, nodeLayoutKey, type HomeLayout } from '../home-layout'
import { homeCompress } from '../home-compress'
import { homeContainers } from '../home-containers'
import { homeLayoutTree, reconcileHomeMembership, translateHomeLayout } from '../home-layout-engine'
import { agent, rawModel, scene, type Scene } from '../home-layout-invariants.fixtures'
import type { HomeAgent } from '../home-map-model'
import { drawnProjects, growPushed, guardProjectWrite, journal, observeDrawnMoves, setLayoutJournalSink } from './project-position'

const P = (id: string) => headerLayoutKey('project', id)
const G = (id: string) => headerLayoutKey('group', id)
const lines: string[] = []
setLayoutJournalSink(line => lines.push(line))
afterEach(() => { lines.length = 0 })

function render(s: Scene) {
  const raw = rawModel(s)
  const write = (next: HomeLayout, cause: 'membership' | 'render') => { s.layout = guardProjectWrite(s.layout, next, { cause, event: 'test' }).layout }
  const reconciled = reconcileHomeMembership(raw, s.layout)
  if (reconciled !== s.layout) write(reconciled, 'membership')
  const model = homeCompress(arrangeHome(raw, s.layout), s.layout).model
  const pushed = growPushed(s.layout, drawnProjects(model.groups))
  if (pushed) write(pushed, 'render')
  return { model, boxes: new Map(homeContainers(model, s.layout.sizes).map(c => [c.key, c])) }
}
const mount = (s: Scene) => { render(s); return render(s) }
const place = (s: Scene, keys: string[], d: { x: number; y: number }) => { s.layout = translateHomeLayout(s.layout, homeLayoutTree(rawModel(s), s.layout), keys, d) }
const team = (project: string, group: string, n: number, from = 0): HomeAgent[] => Array.from({ length: n }, (_, i) => agent(`${project}-${group}-${from + i}`, project, group, 'idle'))
const header = (m: ReturnType<typeof render>, key: string) => { const g = m.model.groups.find(v => v.kind === 'group' && v.key === key)!; return { x: g.x ?? 0, y: g.y } }
const hit = (a: { left: number; top: number; right: number; bottom: number }, b: typeof a) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1

describe('a hand-placed group that grows keeps its place; the hand-placed group below makes way down (VERDICT-r3 shape)', () => {
  /** W: Testing (1 card) hand-placed above-left of Lanes (2 cards, one hand-placed), overlapping in x, 40 px apart. */
  function shape() {
    const s = scene({ runs: [], receipts: [], agents: [...team('w', 'Testing', 1), ...team('w', 'Lanes', 2)] })
    const m0 = mount(s), w = m0.boxes.get(P('w'))!
    place(s, [P('w')], { x: 0, y: 0 })
    const t0 = mount(s).boxes.get(G('w::Testing'))!
    place(s, [G('w::Testing')], { x: w.left + 40 - t0.left, y: w.top + 60 - t0.top })
    const t = mount(s).boxes.get(G('w::Testing'))!, l0 = mount(s).boxes.get(G('w::Lanes'))!
    place(s, [G('w::Lanes')], { x: t.left + 120 - l0.left, y: t.bottom + 40 - l0.top })
    const m = mount(s), card = m.model.nodes.find(n => n.id === 'w-Lanes-1')!
    place(s, [nodeLayoutKey(card)], { x: 0, y: 0 })
    return { s, rest: mount(s) }
  }
  it('the setup is the founder\'s: both groups and a Lanes card hand-placed, overlapping in x, Testing above', () => {
    const { s, rest } = shape()
    expect(s.layout.positions[G('w::Testing')]?.manual).toBe(true)
    expect(s.layout.positions[G('w::Lanes')]?.manual).toBe(true)
    expect(s.layout.positions[nodeLayoutKey(rest.model.nodes.find(n => n.id === 'w-Lanes-1')!)]?.manual).toBe(true)
    const t = rest.boxes.get(G('w::Testing'))!, l = rest.boxes.get(G('w::Lanes'))!
    expect(t.left < l.right && l.left < t.right && t.bottom <= l.top).toBe(true)
  })
  it('two arrivals into Testing: its header stays, Lanes makes way down; at rest, after a departure and after another arrival', () => {
    const { s, rest } = shape()
    const t0 = header(rest, 'w::Testing'), l0 = header(rest, 'w::Lanes')
    const errors: string[] = []
    let previous = rest
    const check = (label: string, m: ReturnType<typeof render>) => {
      const t = header(m, 'w::Testing'), l = header(m, 'w::Lanes'), lp = header(previous, 'w::Lanes')
      if (Math.abs(t.x - t0.x) > .5 || Math.abs(t.y - t0.y) > .5) errors.push(`${label}: Testing's header moved ${t0.x},${t0.y} → ${t.x},${t.y}`)
      if (Math.abs(l.x - l0.x) > .5) errors.push(`${label}: Lanes moved sideways ${l0.x} → ${l.x}`)
      if (l.y < lp.y - .5) errors.push(`${label}: Lanes went up ${lp.y} → ${l.y}`)
      if (l.y < l0.y - .5) errors.push(`${label}: Lanes above its hand placement ${l0.y} → ${l.y}`)
      const boxes = [...m.boxes.values()].filter(c => c.kind === 'group')
      for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) if (hit(a, b)) errors.push(`${label}: ${a.key} × ${b.key}`)
      previous = m
    }
    s.agents = [...s.agents, ...team('w', 'Testing', 2, 1)]
    check('2 arrivals', mount(s))
    check('rest', mount(s))
    s.agents = s.agents.filter(a => a.paneId !== 'w-Testing-2')
    check('1 departure', mount(s))
    s.agents = [...s.agents, ...team('w', 'Testing', 1, 9)]
    check('1 arrival', mount(s))
    check('rest again', mount(s))
    expect(errors).toEqual([])
  })
  it('a departure moves no card of the group; the next arrival takes the slot it left (no far row)', () => {
    const { s } = shape()
    s.agents = [...s.agents, ...team('w', 'Testing', 2, 1)]
    const full = mount(s), at = (m: ReturnType<typeof render>, id: string) => { const n = m.model.nodes.find(v => v.id === id)!; return `${Math.round(n.x)},${Math.round(n.y)}` }
    s.agents = s.agents.filter(a => a.paneId !== 'w-Testing-1')
    const holed = mount(s)
    expect(at(holed, 'w-Testing-0')).toBe(at(full, 'w-Testing-0'))
    expect(at(holed, 'w-Testing-2')).toBe(at(full, 'w-Testing-2'))
    s.agents = [...s.agents, ...team('w', 'Testing', 1, 9)]
    const filled = mount(s)
    expect(at(filled, 'w-Testing-9')).toBe(at(full, 'w-Testing-1'))
    expect(at(filled, 'w-Testing-2')).toBe(at(full, 'w-Testing-2'))
    s.agents = s.agents.filter(a => a.paneId !== 'w-Testing-2')
    const lower = mount(s)
    expect(at(lower, 'w-Testing-9')).toBe(at(full, 'w-Testing-1'))
  })
  it('a drawn move of a hand-placed group is journaled (kind group); one carried by its project is not', () => {
    const { s, rest } = shape()
    const was = drawnProjects(rest.model.groups)
    const moved = new Map(was), key = G('w::Lanes'), at = was.get(key)!
    moved.set(key, { x: at.x, y: at.y + 50 })
    journal(observeDrawnMoves(was, moved, s.layout, 'model: +1 agent'), undefined, 'drawn')
    expect(lines.map(l => JSON.parse(l.slice(l.indexOf('{'))))).toMatchObject([{ project: 'w', kind: 'group', key, layer: 'drawn', cause: 'grow-push', to: { y: at.y + 50 } }])
    lines.length = 0
    const up = new Map(was); up.set(key, { x: at.x + 10, y: at.y - 50 })
    journal(observeDrawnMoves(was, up, s.layout, 'model: -1 agent'), undefined, 'drawn')
    expect(lines.map(l => JSON.parse(l.slice(l.indexOf('{'))))).toMatchObject([{ kind: 'group', key, ruleBreak: true }])
    lines.length = 0
    const carried = new Map([...was].map(([k, p]) => [k, k === P('w') || k.startsWith('header:["group","w::') ? { x: p.x, y: p.y + 80 } : p]))
    journal(observeDrawnMoves(was, carried, s.layout, 'model: +1 agent'), undefined, 'drawn')
    expect(lines.filter(l => l.includes('"kind":"group"'))).toEqual([])
  })
})
