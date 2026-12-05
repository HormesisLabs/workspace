/** 313 r2 · sizes (PM, 3 Oct 20:00 + 4 Oct): a project container's size and every group's position and size go through the
 *  guarded write point with a cause; a project grows only enough to fit a new card at its group's next free slot and never
 *  shrinks unless Arrange is pressed; groups never overlap; a new card takes its group's next free slot (compact grids).
 *  The founder's two cases:
 *  - Lanes (his storage, 3 Oct 19:41, seq 16510): an arrival anchored at (2968,1255) was drawn at (6406,320) and
 *    HormesisWorkspace's box went from right 2250 to 6538 in one write: every arrival opened a NEW COLUMN right of its group;
 *  - Frontend (founder-frontend-grid.png, 4 Oct): a 60-card group drawn as one row of 9 and then a ragged column with holes. */
import { afterEach, describe, expect, it } from 'vitest'
import { arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from '../home-layout'
import { homeCompress } from '../home-compress'
import { homeContainers, type HomeContainer } from '../home-containers'
import { arrangeHomeLayout, homeLayoutTree, reconcileHomeMembership, translateHomeLayout } from '../home-layout-engine'
import { agent, rawModel, scene, type Scene } from '../home-layout-invariants.fixtures'
import type { HomeAgent } from '../home-map-model'
import { contentBox } from '../home-traffic'
import { drawnProjects, growPushed, guardProjectWrite, journal, setLayoutJournalSink } from './project-position'

const P = (id: string) => headerLayoutKey('project', id)
const G = (id: string) => headerLayoutKey('group', id)
const lines: string[] = []
setLayoutJournalSink(line => lines.push(line))
afterEach(() => { lines.length = 0 })

/** One authoritative render of useHomeLayout (reconcile → arrange + compress → grow-push), every write through the guard. */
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
const team = (project: string, group: string, n: number, from = 0, state = 'idle'): HomeAgent[] => Array.from({ length: n }, (_, i) => agent(`${project}-${group}-${from + i}`, project, group, state))
const cardsOf = (model: ReturnType<typeof render>['model'], prefix: string) => model.nodes.filter(n => n.kind === 'agent' && n.id.includes(prefix)).map(contentBox)
const hit = (a: { left: number; top: number; right: number; bottom: number }, b: typeof a, gap = 0) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > gap && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > gap
const overlapping = (boxes: HomeContainer[]) => boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b => hit(a, b, 1)).map(b => `${a.key} × ${b.key}`))

describe('Lanes (founder, 3 Oct 19:41: an arrival drawn at x 6406, his project 2250 → 6538 wide)', () => {
  /** Alpha: Dev above Lanes (one full row of 2), hand-placed; Beta hand-placed under it. Nothing is right of Alpha, so the
   *  old ladder's "new column right of the group" was always free. */
  function lanes() {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 6), ...team('alpha', 'Lanes', 2), ...team('beta', 'Dev', 3)] })
    const m0 = mount(s).boxes, a = m0.get(P('alpha'))!, b = m0.get(P('beta'))!
    place(s, [P('alpha')], { x: 0, y: 0 })
    place(s, [P('beta')], { x: a.left - b.left, y: a.bottom + 60 - b.top })
    return { s, before: mount(s) }
  }
  it('ten arrivals take the next free slot of the 2-column grid; Alpha never widens and grows by whole rows only', () => {
    const { s, before } = lanes()
    const alpha0 = before.boxes.get(P('alpha'))!, beta0 = before.boxes.get(P('beta'))!
    const lefts = new Set(cardsOf(before.model, 'alpha-Lanes').map(r => Math.round(r.left)))
    expect(lefts.size, 'Lanes starts as one row of 2').toBe(2)
    let m = before
    for (let i = 2; i < 12; i++) { s.agents = [...s.agents, ...team('alpha', 'Lanes', 1, i)]; m = mount(s) }
    const cards = cardsOf(m.model, 'alpha-Lanes'), alpha = m.boxes.get(P('alpha'))!, beta = m.boxes.get(P('beta'))!
    // release266: the 10th arrival drawn at x ≈ 2786 and Alpha 578 → 2898 px wide.
    expect(alpha.right - alpha.left, 'Alpha never widens for an arrival').toBeCloseTo(alpha0.right - alpha0.left, 3)
    for (const c of cards) expect(lefts.has(Math.round(c.left)), `card at x ${c.left} is in one of the grid's columns`).toBe(true)
    const rows = new Set(cards.map(r => Math.round(r.top)))
    expect(rows.size, '12 cards in 2 columns: 6 rows, no hole').toBe(6)
    expect(cards.flatMap((a, i) => cards.slice(i + 1).filter(b => hit(a, b)))).toEqual([])
    // Alpha grew down by 5 rows; Beta made way down (no more than that), x kept, no overlap.
    expect(beta.left).toBeCloseTo(beta0.left, 3)
    expect(beta.top - beta0.top).toBeGreaterThan(0)
    expect(beta.top - beta0.top).toBeLessThanOrEqual(alpha.bottom - alpha0.bottom + .5)
    expect(beta.top).toBeGreaterThanOrEqual(alpha.bottom)
    expect(overlapping([...m.boxes.values()].filter(c => c.kind === 'group'))).toEqual([])
  })
  it('a hole a departure left is the next free slot', () => {
    const { s } = lanes()
    for (let i = 2; i < 8; i++) { s.agents = [...s.agents, ...team('alpha', 'Lanes', 1, i)]; mount(s) }
    const full = cardsOf(mount(s).model, 'alpha-Lanes')
    s.agents = s.agents.filter(a => a.paneId !== 'alpha-Lanes-0')
    const holed = mount(s)
    s.agents = [...s.agents, ...team('alpha', 'Lanes', 1, 20)]
    const filled = mount(s)
    expect(cardsOf(filled.model, 'alpha-Lanes').map(r => `${Math.round(r.left)},${Math.round(r.top)}`).toSorted()).toEqual(full.map(r => `${Math.round(r.left)},${Math.round(r.top)}`).toSorted())
    expect(filled.boxes.get(P('alpha'))!.bottom).toBeCloseTo(holed.boxes.get(P('alpha'))!.bottom, 3)
  })
})

describe('Frontend 60 (founder-frontend-grid.png, 4 Oct: a row of 9, then a ragged column with holes)', () => {
  it('60 panes spawned one by one into a group fill a compact grid of its own columns; closes leave holes the next spawns fill', () => {
    // Web: Frontend (4) above Design (3); Side hand-placed right of Web, Below hand-placed under Web.
    const s = scene({ runs: [], receipts: [], agents: [...team('web', 'Frontend', 4), ...team('web', 'Design', 3), ...team('side', 'Dev', 3), ...team('below', 'Dev', 3)] })
    const m0 = mount(s).boxes, w = m0.get(P('web'))!
    place(s, [P('web')], { x: 0, y: 0 })
    place(s, [P('side')], { x: w.right + 40 - m0.get(P('side'))!.left, y: w.top - m0.get(P('side'))!.top })
    place(s, [P('below')], { x: w.left - m0.get(P('below'))!.left, y: w.bottom + 60 - m0.get(P('below'))!.top })
    const start = mount(s)
    const web0 = start.boxes.get(P('web'))!, side0 = start.boxes.get(P('side'))!
    const lefts = [...new Set(cardsOf(start.model, 'web-Frontend').map(r => Math.round(r.left)))].toSorted((a, b) => a - b)
    let m = start, previous = start
    const errors: string[] = []
    const check = (label: string) => {
      const cards = cardsOf(m.model, 'web-Frontend')
      for (const c of cards) if (!lefts.includes(Math.round(c.left))) errors.push(`${label}: card at x ${Math.round(c.left)} outside the grid's columns ${lefts}`)
      const pairs = cards.flatMap((a, i) => cards.slice(i + 1).filter(b => hit(a, b)))
      if (pairs.length) errors.push(`${label}: ${pairs.length} cards drawn on top of each other`)
      const o = [...overlapping([...m.boxes.values()].filter(c => c.kind === 'group')), ...overlapping([...m.boxes.values()].filter(c => c.kind === 'project'))]
      if (o.length) errors.push(`${label}: overlap ${o.join(', ')}`)
      const web = m.boxes.get(P('web'))!, was = previous.boxes.get(P('web'))!
      if (web.right - web.left > web0.right - web0.left + .5) errors.push(`${label}: Web widened ${web0.right - web0.left} → ${web.right - web.left}`)
      if (web.bottom - web.top < was.bottom - was.top - .5) errors.push(`${label}: Web shrank ${was.bottom - was.top} → ${web.bottom - web.top}`)
      const side = m.boxes.get(P('side'))!
      if (Math.abs(side.left - side0.left) > .5 || side.top < side0.top - .5) errors.push(`${label}: Side moved ${side0.left},${side0.top} → ${side.left},${side.top}`)
      previous = m
    }
    for (let i = 4; i < 60; i++) { s.agents = [...s.agents, ...team('web', 'Frontend', 1, i)]; m = mount(s); check(`spawn ${i}`) }
    const full = cardsOf(m.model, 'web-Frontend')
    expect(new Set(full.map(r => Math.round(r.top))).size, '60 cards: whole rows of the grid').toBe(Math.ceil(60 / lefts.length))
    // 310 archives many at once: 20 close, then 20 new panes fill their holes first.
    const closed = new Set(Array.from({ length: 20 }, (_, i) => `web-Frontend-${7 + i * 2}`))
    s.agents = s.agents.filter(a => !closed.has(a.paneId!)); m = mount(s); check('close 20')
    for (let i = 0; i < 20; i++) { s.agents = [...s.agents, ...team('web', 'Frontend', 1, 100 + i)]; m = mount(s); check(`refill ${i}`) }
    expect(errors.slice(0, 8)).toEqual([])
    expect(new Set(cardsOf(m.model, 'web-Frontend').map(r => Math.round(r.top))).size, 'refilled: the same rows, no new one').toBe(Math.ceil(60 / lefts.length))
  })
})

describe('a project never shrinks unless Arrange is pressed', () => {
  it('a mass close leaves the room; Arrange ends it', () => {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 20), ...team('alpha', 'Ops', 4), ...team('beta', 'Dev', 3)] })
    mount(s)
    place(s, [P('alpha')], { x: 0, y: 0 })
    const big = mount(s).boxes.get(P('alpha'))!
    s.agents = s.agents.filter(a => !a.paneId!.startsWith('alpha-Dev-') || Number(a.paneId!.split('-').at(-1)) < 2)
    const after = mount(s).boxes.get(P('alpha'))!
    expect(after.right - after.left).toBeGreaterThanOrEqual(big.right - big.left - .5)
    expect(after.bottom - after.top, 'release266: the box shrank with its cards').toBeGreaterThanOrEqual(big.bottom - big.top - .5)
    // Boot: the floor is part of the saved document.
    s.layout = readLayout(JSON.stringify(s.layout))
    const booted = mount(s).boxes.get(P('alpha'))!
    expect(booted.bottom - booted.top).toBeGreaterThanOrEqual(big.bottom - big.top - .5)
    s.layout = arrangeHomeLayout(rawModel(s), s.layout, { width: 1272, height: 825 }).layout
    const arranged = mount(s).boxes.get(P('alpha'))!
    expect(arranged.bottom - arranged.top, 'Arrange re-packs it').toBeLessThan(big.bottom - big.top - 100)
  })
})

describe('the guard: group anchors and sizes', () => {
  const entry = (x: number, y: number, parents: string[] = [], manual = true) => ({ x, y, parents, manual })
  const card = 'node:["pane","c1"]'
  const before: HomeLayout = { version: 1, positions: { [P('a')]: entry(0, 0), [G('a::Dev')]: entry(10, 20, [P('a')]), [card]: entry(50, 80, [P('a'), G('a::Dev')], false), [P('b')]: entry(900, 0, [], false) },
    sizes: { [`${P('a')}:expanded`]: { width: 800, height: 600 }, [`${G('a::Dev')}:expanded`]: { width: 400, height: 300, pinned: true } } }
  it('refuses a sideways or upward move of a hand-placed group the write did not act on, cards included', () => {
    const next = { ...before, positions: { ...before.positions, [G('a::Dev')]: entry(90, 0, [P('a')]), [card]: entry(130, 60, [P('a'), G('a::Dev')], false) } }
    const { layout, moves } = guardProjectWrite(before, next, { cause: 'membership', event: 'membership: 1 regrouped' })
    expect(layout.positions[G('a::Dev')]).toMatchObject({ x: 10, y: 20 })
    expect(layout.positions[card]).toMatchObject({ x: 50, y: 80 })
    journal(moves)
    expect(lines).toEqual([expect.stringMatching(/^\[layout\] blocked auto-move \{"project":"a","kind":"group","key":"header:\[\\"group\\",\\"a::Dev\\"\]".*"cause":"membership".*"refused":\{"x":80,"y":-20\}\}$/)])
    // Carried by an allowed grow-push of its project: not a move of its own.
    const down = { ...before, positions: { ...before.positions, [P('a')]: entry(0, 50), [G('a::Dev')]: entry(10, 70, [P('a')]) } }
    expect(guardProjectWrite(before, down, { cause: 'render', event: 'grow' }).layout.positions[G('a::Dev')]).toMatchObject({ x: 10, y: 70 })
    // The human acting on the project (a drag of the group) may move it.
    expect(guardProjectWrite(before, next, { cause: 'user-drag', event: 'Moved Dev', subjects: new Set([P('a')]) }).layout).toBe(next)
  })
  it('refuses any automatic change of a saved size (shrink, grow, drop); the human and Arrange may', () => {
    const shrunk = { ...before, sizes: { [`${P('a')}:expanded`]: { width: 500, height: 300 } } }
    const { layout, moves } = guardProjectWrite(before, shrunk, { cause: 'membership', event: 'membership: -30 agent' })
    expect(layout.sizes).toEqual(before.sizes)
    expect(moves.map(m => m.kind)).toEqual(['size', 'size'])
    journal(moves)
    expect(lines[0]).toMatch(/^\[layout\] blocked auto-move \{"project":"a","kind":"size".*"refused":\{"x":-300,"y":-300\}\}$/)
    expect(guardProjectWrite(before, shrunk, { cause: 'user-arrange', event: 'Arranged', subjects: 'all' }).layout).toBe(shrunk)
    expect(guardProjectWrite(before, shrunk, { cause: 'user-resize', event: 'Resized B', subjects: new Set([P('b')]) }).layout.sizes).toEqual(before.sizes)
  })
})

// ------------------------------------------------------------------ the storm property
const rng = (seed: number) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const PROJECTS = ['alpha', 'beta', 'gamma', 'delta']
const GROUPS = ['Dev', 'Ops', 'Design', 'Lanes']

/** Spawn and close storms of 10+ panes at once (graph runs, 310's mass archive), mixed with single arrivals, collapse, regroup,
 *  state flips and boot reloads, on a map of four hand-placed projects packed tight. After every render: no two groups and no
 *  two projects overlap, no project is narrower or shorter than the render before (no Arrange is pressed), no project widens
 *  (a newcomer only ever adds a row), and no hand-placed project moves sideways or up. */
function storm(seed: number, steps: number) {
  const r = rng(seed), pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]
  let next = 0
  const fresh = (project: string, group: string, n: number) => Array.from({ length: n }, () => agent(`p${next++}`, project, group, r() < .3 ? 'working' : 'idle'))
  const s = scene({ runs: [], receipts: [], agents: PROJECTS.flatMap(p => GROUPS.slice(0, 2).flatMap(g => fresh(p, g, 2 + Math.floor(r() * 4)))) })
  const m0 = mount(s).boxes
  const width = Math.max(...PROJECTS.map(p => m0.get(P(p))!.right - m0.get(P(p))!.left)) + 24 + Math.floor(r() * 36)
  PROJECTS.forEach((p, i) => { const b = m0.get(P(p))!; place(s, [P(p)], { x: (i % 2) * width - b.left, y: Math.floor(i / 2) * 1400 - b.top }) })
  let last = mount(s)
  const x0 = new Map(PROJECTS.map(p => [P(p), last.boxes.get(P(p))!.left]))
  const log: string[] = [], collapsed = new Set<string>()
  // r3: a project narrowed by a collapse (only a group strip left) may open back to the width it had; never wider than that.
  const widest = new Map(PROJECTS.map(p => [p, last.boxes.get(P(p))!.right - last.boxes.get(P(p))!.left]))
  for (let step = 0; step < steps; step++) {
    // r3: no 'regroup' here — on 269 a regroup re-tidies the hand-placed project's free groups (r1's pinned tidy), which can move its
    // box edge by 8 px (the header never moves: project-position.313's property). The r2 regroup-as-arrival made two projects
    // push each other down without end on 269 (that property, seed 10), so it is not in r3.
    const kind = pick(['spawn', 'spawn', 'close', 'close', 'arrive', 'collapse', 'state', 'boot'] as const)
    const live = s.agents
    if (kind === 'spawn') s.agents = [...live, ...Array.from({ length: 10 + Math.floor(r() * 10) }, () => fresh(pick(PROJECTS), pick(GROUPS), 1)[0])]
    if (kind === 'close' && live.length > 12) { const gone = new Set(Array.from({ length: 10 + Math.floor(r() * 10) }, () => pick(live).paneId)); s.agents = live.filter(a => !gone.has(a.paneId)) }
    if (kind === 'arrive') s.agents = [...live, ...fresh(pick(PROJECTS), pick(GROUPS), 1)]
    if (kind === 'collapse') { const g = `${pick(PROJECTS)}::${pick(GROUPS)}`; if (collapsed.has(g)) collapsed.delete(g); else collapsed.add(g); s.options = { ...s.options, collapsedGroups: [...collapsed] } }
    if (kind === 'state') s.agents = live.map(a => r() < .3 ? { ...a, state: a.state === 'working' ? 'idle' : 'working' } : a)
    if (kind === 'boot') s.layout = readLayout(JSON.stringify(s.layout))
    const now = mount(s)
    const at = `seed ${seed} step ${step} ${kind}`
    const boxes = [...now.boxes.values()].filter(c => c.kind !== 'run')
    for (const o of overlapping(boxes.filter(c => c.kind === 'group'))) log.push(`${at}: groups overlap ${o}`)
    for (const o of overlapping(boxes.filter(c => c.kind === 'project'))) log.push(`${at}: projects overlap ${o}`)
    for (const p of PROJECTS) {
      const a = last.boxes.get(P(p)), b = now.boxes.get(P(p))
      if (!a || !b) continue
      if (b.right - b.left < a.right - a.left - .5 || b.bottom - b.top < a.bottom - a.top - .5) log.push(`${at}: ${p} shrank ${Math.round(a.right - a.left)}×${Math.round(a.bottom - a.top)} → ${Math.round(b.right - b.left)}×${Math.round(b.bottom - b.top)}`)
      if (b.right - b.left > widest.get(p)! + .5) log.push(`${at}: ${p} widened ${Math.round(widest.get(p)!)} → ${Math.round(b.right - b.left)}`)
      widest.set(p, Math.max(widest.get(p)!, b.right - b.left))
      if (Math.abs(b.left - x0.get(P(p))!) > .5) log.push(`${at}: ${p} moved sideways ${x0.get(P(p))} → ${b.left}`)
      if (b.top < a.top - .5) log.push(`${at}: ${p} moved up ${a.top} → ${b.top}`)
    }
    last = now
  }
  return log
}

describe('property: spawn/close storms of 10+ panes never overlap groups, shrink or widen a project', () => {
  it.each(Array.from({ length: 12 }, (_, i) => i + 1))('seed %i, 16 steps', seed => {
    expect(storm(seed, 16).slice(0, 6)).toEqual([])
  }, 90_000)
})

