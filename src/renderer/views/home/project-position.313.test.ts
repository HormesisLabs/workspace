/** 313 (founder 3 Oct: "a project moves on the map by itself", again on release265). The project-position write point and
 *  every path that moved a hand-placed project without a gesture on it (tmp/next191/313-project-moves/AUDIT-CLAUDE.md):
 *  - the guard (home/project-position.ts): x of a hand-placed project the write did not act on never changes, y only grows;
 *  - P1 settle's sideways make-way slid a hand-placed neighbour right (render), and any later write saved it;
 *  - P9 a drag that grew a project pushed a hand-placed neighbour ALONG the drag, gap 0 (his storage, 3 Oct 19:40:
 *    HormesisWorkspace +69 px sideways, flush against BirdBite);
 *  - a render-time push down was never stored, so the project jumped back up when the pusher shrank;
 *  - and a seeded property test over arrivals, departures (mass archive of 30+ panes), collapse/expand, account moves
 *    (regroup → membership write), card-state flips, boot reloads and zoom: no hand-placed project's x ever changes and its
 *    y never goes up, drawn or saved. */
import { afterEach, describe, expect, it } from 'vitest'
import { arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from '../home-layout'
import { homeCompress } from '../home-compress'
import { homeContainers } from '../home-containers'
import { homeLayoutTree, reconcileHomeMembership, translateHomeLayout } from '../home-layout-engine'
import { agent, rawModel, scene, type Scene } from '../home-layout-invariants.fixtures'
import type { HomeAgent } from '../home-map-model'
import { resolveOverlaps } from './move-session'
import { drawnProjects, growPushed, guardProjectWrite, journal, observeDrawnMoves, projectsOfKeys, setLayoutJournalSink } from './project-position'

const P = (id: string) => headerLayoutKey('project', id)
const G = (id: string) => headerLayoutKey('group', id)
const lines: string[] = []
const restore = setLayoutJournalSink(line => lines.push(line))
afterEach(() => { lines.length = 0 })
void restore

const entry = (x: number, y: number, parents: string[] = [], manual = true) => ({ x, y, parents, manual })
const doc = (positions: HomeLayout['positions']): HomeLayout => ({ version: 1, positions })

describe('guardProjectWrite: the one write point', () => {
  const card = 'node:["pane","c1"]'
  const before = doc({ [P('a')]: entry(0, 0), [G('a::Dev')]: entry(10, 20, [P('a')]), [card]: entry(50, 80, [P('a'), G('a::Dev')], false), [P('b')]: entry(900, 0, [], false) })
  const shifted = (dx: number, dy: number, keys = [P('a'), G('a::Dev'), card]) => doc(Object.fromEntries(Object.entries(before.positions).map(([k, e]) => [k, keys.includes(k) ? { ...e, x: e.x + dx, y: e.y + dy } : e])))

  it('refuses a sideways move of a hand-placed project the write did not act on, and puts its whole subtree back', () => {
    const { layout, moves } = guardProjectWrite(before, shifted(69, 0), { cause: 'membership', event: 'membership: 1 regrouped' })
    expect(layout.positions[P('a')]).toMatchObject({ x: 0, y: 0 })
    expect(layout.positions[G('a::Dev')]).toMatchObject({ x: 10, y: 20 })
    expect(layout.positions[card]).toMatchObject({ x: 50, y: 80 })
    expect(moves).toEqual([expect.objectContaining({ project: 'a', cause: 'membership', blocked: { x: 69, y: 0 } })])
    journal(moves)
    expect(lines[0]).toMatch(/^\[layout\] blocked auto-move \{"project":"a","layer":"saved","from":\{"x":0,"y":0\},"to":\{"x":0,"y":0\},"cause":"membership","event":"membership: 1 regrouped","refused":\{"x":69,"y":0\}\}$/)
  })
  it('refuses an upward move; a downward one is a grow-push (kept, journaled)', () => {
    expect(guardProjectWrite(before, shifted(0, -40), { cause: 'render', event: 'model' }).layout.positions[P('a')].y).toBe(0)
    const down = guardProjectWrite(before, shifted(0, 40), { cause: 'render', event: 'model: +3 agent' })
    expect(down.layout.positions[P('a')]).toMatchObject({ x: 0, y: 40 })
    expect(down.moves).toEqual([expect.objectContaining({ project: 'a', cause: 'grow-push', to: { x: 0, y: 40 } })])
    // Diagonal: the down part stays, the sideways part is refused (subtree included).
    const diag = guardProjectWrite(before, shifted(69, 40), { cause: 'user-drag', event: 'Moved Card', subjects: new Set([P('b')]) })
    expect(diag.layout.positions[P('a')]).toMatchObject({ x: 0, y: 40 })
    expect(diag.layout.positions[card]).toMatchObject({ x: 50, y: 120 })
    expect(diag.moves.map(m => m.cause)).toEqual(['grow-push', 'materialize'])
  })
  it('lets the human move what they acted on, and only that', () => {
    const write = { cause: 'user-drag' as const, event: 'Moved A', subjects: projectsOfKeys(before, [card]) }
    expect(write.subjects).toEqual(new Set([P('a')]))
    expect(guardProjectWrite(before, shifted(69, -40), write)).toEqual({ layout: shifted(69, -40), moves: [] })
    expect(guardProjectWrite(before, shifted(69, -40), { cause: 'user-arrange', event: 'Arranged', subjects: 'all' }).layout).toEqual(shifted(69, -40))
    // The same move by an automatic cause, even one called 'user-…' without the project among its subjects, is refused.
    expect(guardProjectWrite(before, shifted(69, -40), { cause: 'user-resize', event: 'Resized Dev of B', subjects: new Set([P('b')]) }).layout).toEqual(before)
  })
  it('an automatic project may move; the move is journaled', () => {
    const next = doc({ ...before.positions, [P('b')]: entry(950, 30, [], false) })
    const { layout, moves } = guardProjectWrite(before, next, { cause: 'membership', event: 'membership: +1 agent' })
    expect(layout).toBe(next)
    expect(moves).toEqual([expect.objectContaining({ project: 'b', from: expect.objectContaining({ x: 900, y: 0 }), to: expect.objectContaining({ x: 950, y: 30 }), cause: 'membership' })])
  })
  it('the drawn journal flags a hand-placed project drawn sideways or higher', () => {
    const was = new Map([[P('a'), { x: 0, y: 0 }], [P('b'), { x: 900, y: 0 }]]), now = new Map([[P('a'), { x: 69, y: 0 }], [P('b'), { x: 900, y: 30 }]])
    const moves = observeDrawnMoves(was, now, before, 'model: card state/size')
    expect(moves).toEqual([expect.objectContaining({ project: 'a', cause: 'render', ruleBreak: true }), expect.objectContaining({ project: 'b', cause: 'render' })])
    expect(observeDrawnMoves(was, now, before, 'user-drag: Moved A', new Set([P('a'), P('b')]))).toEqual([])
  })
  it('growPushed stores a render push-down of a hand-placed project, subtree included', () => {
    const next = growPushed(before, new Map([[P('a'), { x: 0, y: 120 }], [P('b'), { x: 900, y: 50 }]]))!
    expect(next.positions[P('a')].y).toBe(120)
    expect(next.positions[card].y).toBe(200)
    expect(next.positions[P('b')].y).toBe(0) // automatic: the render owns it
    expect(growPushed(before, new Map([[P('a'), { x: 0, y: 0 }]]))).toBeUndefined()
  })
})

// ------------------------------------------------------------------ the render pipeline, as useHomeLayout runs it
/** One authoritative render of useHomeLayout: reconcile membership (a write), arrange + compress, the grow-push write. Each
 *  write goes through the guard exactly like `writeLayout`. Returns where each project header is drawn. */
function render(s: Scene, guarded = true) {
  const raw = rawModel(s)
  const write = (next: HomeLayout, cause: 'membership' | 'render') => { s.layout = guarded ? guardProjectWrite(s.layout, next, { cause, event: 'test' }).layout : next }
  const reconciled = reconcileHomeMembership(raw, s.layout)
  if (reconciled !== s.layout) write(reconciled, 'membership')
  const model = homeCompress(arrangeHome(raw, s.layout), s.layout).model
  const drawn = drawnProjects(model.groups)
  if (guarded) { const pushed = growPushed(s.layout, drawn); if (pushed) write(pushed, 'render') }
  return { drawn, boxes: new Map(homeContainers(model, s.layout.sizes).map(c => [c.key, c])) }
}
const mountScene = (s: Scene, guarded = true) => { render(s, guarded); return render(s, guarded) }
/** The human places `keys` by `delta` (a drag commit: a manual anchor). */
const place = (s: Scene, keys: string[], delta: { x: number; y: number }) => { s.layout = translateHomeLayout(s.layout, homeLayoutTree(rawModel(s), s.layout), keys, delta) }

const team = (project: string, group: string, n: number, state = 'idle', from = 0): HomeAgent[] => Array.from({ length: n }, (_, i) => agent(`${project}-${group}-${from + i}`, project, group, state))

describe('P1 · settle never slides a hand-placed project sideways (make-way beside a held project)', () => {
  /** Alpha (Dev + Ops) and Beta side by side, both hand-placed; then the human drags Alpha's Ops group right so Alpha grows
   *  into Beta. Alpha is `held` (its overlap exists only because of the hand-placed group). release266's settle made Beta make
   *  way SIDEWAYS (Q2=B); 313: Beta keeps its x and goes down. */
  function scenario(guarded: boolean) {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 4), ...team('alpha', 'Ops', 2), ...team('beta', 'Dev', 3)] })
    mountScene(s, guarded)
    const a0 = mountScene(s, guarded).boxes
    const alpha = a0.get(P('alpha'))!, beta = a0.get(P('beta'))!
    place(s, [P('alpha')], { x: 0, y: 0 })
    place(s, [P('beta')], { x: alpha.right + 40 - beta.left, y: alpha.top - beta.top })
    const before = mountScene(s, guarded)
    const ops = before.boxes.get(G('alpha::Ops'))!
    // Ops reaches 60 px into Beta: sliding Beta right (~108) is shorter than dropping it below Alpha, so release266 slid it.
    place(s, [G('alpha::Ops')], { x: before.boxes.get(P('beta'))!.left - ops.right + 60, y: 0 })
    return { before, after: mountScene(s, guarded), s }
  }
  it('Beta keeps its x and only moves down, drawn and saved', () => {
    const { before, after, s } = scenario(true)
    const b0 = before.drawn.get(P('beta'))!, b1 = after.drawn.get(P('beta'))!
    expect(after.boxes.get(P('alpha'))!.right, 'the dragged group grew Alpha into Beta').toBeGreaterThan(before.boxes.get(P('beta'))!.left)
    expect(b1.x).toBeCloseTo(b0.x, 3)
    expect(b1.y).toBeGreaterThanOrEqual(b0.y - .5)
    expect(s.layout.positions[P('beta')].x).toBeCloseTo(b0.x, 3)
    const a = after.boxes.get(P('alpha'))!, b = after.boxes.get(P('beta'))!
    expect(Math.min(a.right, b.right) - Math.max(a.left, b.left) <= 1 || Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) <= 1, 'no overlap').toBe(true)
  })
})

describe('P9 · the drag resolver pushes a hand-placed project down, never along the drag', () => {
  it('resolveOverlaps: a downOnly sibling is pushed down by the overlap, even when the drag goes right', () => {
    const grown = [{ left: 0, top: 0, right: 1101, bottom: 4800 }]
    const hw = { key: P('hw'), kind: 'project' as const, rect: { left: 1032, top: 1, right: 2250, bottom: 2400 } }
    // release266: along the drag (right) by the overlap — HW +69 px flush against BirdBite (his storage, 3 Oct 19:40).
    expect(resolveOverlaps(grown, [hw], undefined, ['right']).get(P('hw'))).toEqual({ x: 69, y: 0 })
    expect(resolveOverlaps(grown, [{ ...hw, downOnly: true }], undefined, ['right']).get(P('hw'))).toEqual({ x: 0, y: 4799 })
  })
})

describe('a shrink leaves the gap: a hand-placed project pushed down by a grow stays down', () => {
  it('Alpha grows into Beta below it, then shrinks: Beta stays where the grow put it', () => {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 2), ...team('beta', 'Dev', 2)] })
    const m0 = mountScene(s).boxes
    const alpha = m0.get(P('alpha'))!, beta = m0.get(P('beta'))!
    place(s, [P('alpha')], { x: 0, y: 0 })
    place(s, [P('beta')], { x: alpha.left - beta.left, y: alpha.bottom + 30 - beta.top })
    const before = mountScene(s).drawn.get(P('beta'))!
    s.agents = [...s.agents, ...team('alpha', 'Dev', 12, 'idle', 2)]
    const grown = mountScene(s).drawn.get(P('beta'))!
    expect(grown.y, 'the grow pushed Beta down').toBeGreaterThan(before.y + 1)
    expect(grown.x).toBeCloseTo(before.x, 3)
    s.agents = s.agents.filter(a => !a.paneId!.startsWith('alpha-Dev-') || Number(a.paneId!.split('-').at(-1)) < 2)
    const shrunk = mountScene(s).drawn.get(P('beta'))!
    expect(shrunk.y, 'no jump back up').toBeCloseTo(grown.y, 3)
    expect(shrunk.x).toBeCloseTo(before.x, 3)
  })
})

describe('P7 · a membership transaction (account move, regroup) never relocates a hand-placed project', () => {
  it('a pane moving from Alpha to Beta re-tidies inside both, and both headers stay where the human put them', () => {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 3), ...team('alpha', 'Ops', 2), ...team('beta', 'Dev', 3), ...team('gamma', 'Dev', 2)] })
    const m0 = mountScene(s, false).boxes
    // Hand-placed far from where a tidy would pack them.
    place(s, [P('alpha')], { x: 2000 - m0.get(P('alpha'))!.left, y: 900 - m0.get(P('alpha'))!.top })
    place(s, [P('beta')], { x: -1500 - m0.get(P('beta'))!.left, y: 2400 - m0.get(P('beta'))!.top })
    mountScene(s, false)
    const before = structuredClone(s.layout.positions)
    s.agents = s.agents.map(a => a.paneId === 'alpha-Ops-0' ? { ...a, projectId: 'beta', projectName: 'Beta' } : a)
    // The engine alone (no guard): release266 moved both by ~1200 px here.
    const next = reconcileHomeMembership(rawModel(s), s.layout)
    expect(next, 'a membership transaction ran').not.toBe(s.layout)
    for (const k of [P('alpha'), P('beta')]) {
      expect(next.positions[k].x, `${k} x`).toBeCloseTo(before[k].x, 3)
      expect(next.positions[k].y, `${k} y`).toBeCloseTo(before[k].y, 3)
    }
  })
})

// ------------------------------------------------------------------ the property test
/** mulberry32: a seeded generator, so a failure names its seed and replays exactly. */
const rng = (seed: number) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const PROJECTS = ['alpha', 'beta', 'gamma', 'delta']
const GROUPS = ['Dev', 'Ops', 'Design']

function propertyRun(seed: number, steps: number) {
  const r = rng(seed), pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]
  let next = 0
  const fresh = (project: string, group: string, n: number) => Array.from({ length: n }, () => agent(`p${next++}`, project, group, r() < .3 ? 'working' : 'idle'))
  const s = scene({ runs: [], receipts: [], agents: PROJECTS.flatMap(p => GROUPS.slice(0, 2).flatMap(g => fresh(p, g, 2 + Math.floor(r() * 4)))) })
  const m0 = mountScene(s).boxes
  // The founder's map: every project hand-placed, two rows, tight (24–60 px apart), and a hand-placed group or two.
  const width = Math.max(...PROJECTS.map(p => m0.get(P(p))!.right - m0.get(P(p))!.left)) + 24 + Math.floor(r() * 36)
  PROJECTS.forEach((p, i) => { const b = m0.get(P(p))!; place(s, [P(p)], { x: (i % 2) * width - b.left, y: Math.floor(i / 2) * 1400 - b.top }) })
  mountScene(s)
  for (const p of PROJECTS) if (r() < .5) { const g = G(`${p}::${pick(GROUPS.slice(0, 2))}`); if (s.layout.positions[g]) place(s, [g], { x: Math.floor(r() * 400), y: 0 }) } // up to 400 px: often into the next column (a `held` project)
  let last = mountScene(s).drawn
  const x0 = new Map(PROJECTS.map(p => [P(p), last.get(P(p))!.x])), saved0 = new Map(PROJECTS.map(p => [P(p), s.layout.positions[P(p)].x]))
  const hand = PROJECTS.map(P).filter(k => s.layout.positions[k]?.manual === true)
  const log: string[] = []
  const collapsed = new Set<string>()
  for (let step = 0; step < steps; step++) {
    const kind = pick(['arrive', 'arrive', 'depart', 'archive', 'collapse', 'regroup', 'account', 'state', 'boot', 'zoom'] as const)
    const live = s.agents
    if (kind === 'arrive') s.agents = [...live, ...fresh(pick(PROJECTS), pick(GROUPS), 1 + Math.floor(r() * 6))]
    if (kind === 'depart' && live.length > 8) { const gone = new Set(Array.from({ length: 1 + Math.floor(r() * 3) }, () => pick(live).paneId)); s.agents = live.filter(a => !gone.has(a.paneId)) }
    // 310 archives many panes at once: a mass departure of 30+ (refilled first when the fleet is small).
    if (kind === 'archive') { s.agents = [...live, ...fresh(pick(PROJECTS), pick(GROUPS), 32)]; mountScene(s); const p = pick(PROJECTS); s.agents = s.agents.filter((a, i) => a.projectId !== p || i % 5 === 0) }
    if (kind === 'collapse') { const g = `${pick(PROJECTS)}::${pick(GROUPS)}`; if (collapsed.has(g)) collapsed.delete(g); else collapsed.add(g); s.options = { ...s.options, collapsedGroups: [...collapsed] } }
    if (kind === 'regroup' && live.length) { const a = pick(live); s.agents = live.map(b => b === a ? { ...b, group: pick(GROUPS) } : b) }
    // An account move / a pane moving project: the member changes project (membership transaction → a write).
    if (kind === 'account' && live.length) { const a = pick(live), p = pick(PROJECTS); s.agents = live.map(b => b === a ? { ...b, projectId: p, projectName: p[0].toUpperCase() + p.slice(1) } : b) }
    if (kind === 'state') s.agents = live.map(a => r() < .3 ? { ...a, state: a.state === 'working' ? 'idle' : 'working' } : a)
    // Boot: the saved document read back (what a restart draws first).
    if (kind === 'boot') s.layout = readLayout(JSON.stringify(s.layout))
    const now = mountScene(s).drawn
    for (const k of hand) {
      const a = last.get(k), b = now.get(k)
      if (!a || !b) continue
      if (Math.abs(b.x - x0.get(k)!) > .5) log.push(`seed ${seed} step ${step} ${kind}: ${k} drawn x ${x0.get(k)} → ${b.x}`)
      if (b.y < a.y - .5) log.push(`seed ${seed} step ${step} ${kind}: ${k} drawn y up ${a.y} → ${b.y}`)
      // 368 r4: …nor DOWN at a step where nothing arrived, left or changed group (a redraw, a state flip, a restart). Seed 10
      // on 368 r3: a project pushed 4,400 px down once kept its departed groups' room where it had stood, and was pushed
      // 2,340 px further at every later render (the founder's overnight ratchet).
      if ((kind === 'zoom' || kind === 'state' || kind === 'boot') && b.y > a.y + .5) log.push(`seed ${seed} step ${step} ${kind}: ${k} drawn y down at rest ${a.y} → ${b.y}`)
      if (Math.abs(s.layout.positions[k].x - saved0.get(k)!) > .5) log.push(`seed ${seed} step ${step} ${kind}: ${k} saved x ${saved0.get(k)} → ${s.layout.positions[k].x}`)
    }
    last = now
  }
  return log
}

describe('property: no sequence of automatic events moves a hand-placed project sideways or up', () => {
  it.each(Array.from({ length: 16 }, (_, i) => i + 1))('seed %i, 24 steps', seed => {
    expect(propertyRun(seed, 24)).toEqual([])
  }, 60_000)
})
