/** 458 (PM ruling, Codex F5): a width is never an implicit constraint. A refitted hand-placed project may re-pack WIDER than its old
 *  rect (up to a kept project beside it on its right); its place still holds: its header never moves sideways or up, and no kept
 *  neighbour is pushed except down by one that grew down into it. What follows is the 266c r5 history this file was written for.
 *  266c r5 (PM ruling on VERDICT-266c-r4 Finding 1): a refitted hand-placed project never gets wider than its old rect, also when
 *  something changed before the Arrange. r4 capped the project and its hand-placed groups only, so a free group in it (Testing,
 *  240 × 348) re-packed into one 704 px row after a state change and a resize (verifier seed 23: 564 → 728 px), or after
 *  arrivals and a rename (seed 112: 702 → 1029 px), and pushed a neighbour. The verifier's random sequences replayed on his
 *  layout anonymised (home-captured-266c.data.ts), with the hook's options; every Arrange is audited on the DRAWN map. */
import { expect, it } from 'vitest'
import { arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from './home-layout'
import { homeCompress } from './home-compress'
import { homeContainers } from './home-containers'
import { arrangeHomeLayout, autoArrange, forgetUnsettledArrangements, rearrangeAllHomeLayout, type LayoutItem, type LayoutRect } from './home-layout-engine'
import { agent, drag, mount, rawModel, scene, type Scene } from './home-layout-invariants.fixtures'
import { captured266c } from './home-captured-266c.data'

const AREA = { width: 1272, height: 845 }
const PROJECT = 'header:["project"'
function rng(seed: number) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
function founder(state: (i: number) => string): Scene {
  const { layout, membership, projects } = captured266c
  const agents = membership.map(([key, project, group], i) => agent(JSON.parse(key.slice('node:'.length))[1], project, (layout.positions[key]?.parents ?? []).some(p => p.includes('::@leadership')) ? 'Lead' : group || null, state(i), { title: `Agent ${i}`, projectName: projects[project] ?? project }))
  return scene({ runs: [], agents, receipts: [], options: { layoutWidth: 1272 }, layout: readLayout(JSON.stringify(layout)) })
}
const render = (s: Scene) => homeCompress(arrangeHome(rawModel(s), s.layout), s.layout).model
const drawn = (s: Scene) => new Map(homeContainers(render(s), s.layout.sizes).map(c => [c.key, c]))
const heads = (s: Scene) => new Map(render(s).groups.map(g => [headerLayoutKey(g.kind, g.key), { x: g.x ?? 0, y: g.y }]))
const arrange = (s: Scene) => arrangeHomeLayout(rawModel(s), s.layout, AREA, { pinned: k => s.layout.positions[k]?.manual === true, held: () => false, mode: 'tree' }).layout
const rearrangeAll = (s: Scene) => rearrangeAllHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree', pinned: () => false }).layout

/** One Arrange, audited: every drawn hand-placed project is no wider than before, and its header neither moves sideways nor up.
 *  `pushed`: hand-placed projects whose drawn header moved although no project above them grew DOWN into them (a refit may
 *  only grow downward, PM ruling F2(a); a push by anything else, a project that widened, is what the founder must not see). */
function audited(s: Scene, where: string) {
  const before = { positions: structuredClone(s.layout.positions) } as Pick<HomeLayout, 'positions'>, b0 = drawn(s), h0 = heads(s)
  const hand = Object.keys(before.positions).filter(k => k.startsWith(PROJECT) && before.positions[k].manual === true && b0.has(k))
  s.layout = arrange(s); mount(s)
  const b1 = drawn(s), h1 = heads(s), wider: string[] = [], sideways: string[] = [], moved: string[] = []
  for (const k of hand) {
    const r0 = b0.get(k)!, r1 = b1.get(k), p = h0.get(k)!, q = h1.get(k)
    if (!r1 || !q) continue
    if ((r1.right - r1.left) > (r0.right - r0.left) + .5) wider.push(`${where}: ${k} drawn ${Math.round(r0.right - r0.left)} → ${Math.round(r1.right - r1.left)} px wide`)
    if (Math.abs(q.x - p.x) > .5 || q.y < p.y - .5) sideways.push(`${where}: ${k} header ${Math.round(p.x)},${Math.round(p.y)} → ${Math.round(q.x)},${Math.round(q.y)}`)
    if (Math.abs(q.x - p.x) > .5 || Math.abs(q.y - p.y) > .5) {
      const grewInto = [...b0].some(([o, a0]) => { const a1 = b1.get(o); return o !== k && a0.kind === 'project' && !!a1 && a1.bottom > a0.bottom + .5 && a0.bottom <= r0.top + .5 && a1.left < r0.right && r0.left < a1.right })
      if (!grewInto) moved.push(`${k} header ${Math.round(p.x)},${Math.round(p.y)} → ${Math.round(q.x)},${Math.round(q.y)}`)
    }
  }
  return { hand: hand.length, wider, sideways, moved }
}

/** The verifier's vr4 sequence generator (ops and their random draws verbatim), on the anonymised layout. */
function replay(seed: number, steps: number, onArrange: (s: Scene, where: string) => void, onStep?: (before: Map<string, { x: number; y: number }>, s: Scene, where: string) => void) {
  const r = rng(seed), pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]
  let s = founder(() => pick(['idle', 'idle', 'working', 'awaiting']))
  const groupKeys = () => rawModel(s).groups.filter(g => g.kind === 'group').map(g => g.key)
  let n = 0, f = mount(s)
  const log: string[] = []
  const ops: Array<[string, () => void]> = [
    ['state', () => { s = { ...s, agents: s.agents.map(a => r() < .4 ? { ...a, state: pick(['idle', 'working', 'awaiting', 'blocked']) } : a) } }],
    ['arrive', () => { const g = pick(groupKeys()), [p, name] = g.split('::'); const proto = s.agents.find(a => a.projectId === p); s = { ...s, agents: [...s.agents, ...Array.from({ length: 1 + Math.floor(r() * 6) }, () => agent(`v-${seed}-${n++}`, p, name === '@leadership' ? 'Lead' : name === 'Ungrouped' ? null : name, pick(['idle', 'working']), { title: `Arrival ${n}`, projectName: proto?.projectName ?? p }))] } }],
    ['rename', () => { s = { ...s, agents: s.agents.map(a => r() < .25 ? { ...a, title: `${a.title}${' longer'.repeat(1 + Math.floor(r() * 6))}` } : a) } }],
    ['resize', () => { const k = headerLayoutKey('group', pick(groupKeys())); s.layout.sizes = { ...s.layout.sizes, [`${k}:expanded`]: { width: 240 + r() * 500, height: 100 + r() * 400, pinned: true } } }],
    ['drag', () => { s = drag(s, f.model, headerLayoutKey('group', pick(groupKeys())), { x: (r() - .5) * 800, y: (r() - .5) * 800 }) }],
    ['dragProject', () => { const p = pick(rawModel(s).groups.filter(g => g.kind === 'project')); s = drag(s, f.model, headerLayoutKey('project', p.key), { x: (r() - .5) * 900, y: (r() - .5) * 900 }) }],
    ['collapse', () => { const g = pick(groupKeys()); const c = new Set(s.options.collapsedGroups ?? []); if (c.has(g)) c.delete(g); else c.add(g); s = { ...s, options: { ...s.options, collapsedGroups: [...c] } } }],
    ['leave', () => { s = { ...s, agents: s.agents.filter(() => r() > .1) } }],
    ['arrange', () => { onArrange(s, `arrange after ${log.join('>')}`); for (let c = 0; c < 2; c++) { s.layout = arrange(s); mount(s) } }],
    ['rearrangeAll', () => { for (let c = 0; c < 3; c++) { s.layout = rearrangeAll(s); mount(s) } }],
  ]
  for (let step = 0; step < steps; step++) {
    const [name, op] = pick(ops)
    const h0 = onStep && heads(s)
    op(); log.push(name)
    f = mount(s)
    if (h0) onStep!(h0, s, log.join('>'))
  }
  return s
}

// 23 and 112: the verifier's two named cases. 117, 133 and 170: one per other cause in vr4-wider (hand-placed groups packed side
// by side past the cap; a hand-placed group wider than the project's old width; a size-pinned one); 133 also pushed a hand-placed
// project kept 22 px from its neighbour. 197: a hand-kept leads group reaching out left of its project's header.
// 236 (r7, VERDICT-266c-r6 Finding 1): a refitted hand-placed project that grew down into the hand-placed one below it was slid
// 130 px sideways by the render's settle ("make way sideways" beside a held project); it keeps its x, the lower one moves down.
const SEEDS = [23, 112, 117, 133, 170, 197, 236]
it.each(SEEDS)('seed %i: after changes, every Arrange keeps each drawn hand-placed project in place and pushes no hand-placed neighbour', seed => {
  forgetUnsettledArrangements()
  const wider: string[] = [], sideways: string[] = [], pushed: string[] = []
  let audits = 0, arranges = 0
  replay(seed, 24, (s, where) => {
    const a = audited(s, where)
    arranges++; audits += a.hand
    wider.push(...a.wider); sideways.push(...a.sideways); pushed.push(...a.moved.map(k => `${where}: ${k}`))
  })
  expect(arranges, 'the sequence clicks Arrange').toBeGreaterThan(0)
  expect(audits, 'the audit found drawn hand-placed projects (keyed header:["project",…])').toBeGreaterThan(2)
  // 458: `wider` is allowed now (a width is never an implicit constraint); `sideways` and `pushed` still hold.
  void wider
  expect(sideways).toEqual([])
  expect(pushed, 'no hand-placed project is pushed, except down by a neighbour above that grew down into it').toEqual([])
}, 120_000)

// 266c r7: the drop is only for a project a refit grew DOWN into (drawn clear above it before). A project dragged onto a held one
// still makes way as the founder ruled (Q2=B, home-layout-settle): in seed 197 a project drag at step 7 moves id047 and the
// dragged id078 exactly as on release264; with the drop for any upper project, id003 and id066 fell 1573 and 2706 px.
it('seed 197: a project dragged next to hand-placed ones moves only itself (313: the hand-placed one keeps its x)', () => {
  forgetUnsettledArrangements()
  const moved: string[] = []
  replay(197, 8, () => {}, (h0, s, where) => {
    if (!where.endsWith('dragProject')) return
    for (const [k, p] of heads(s)) { const q = h0.get(k); if (k.startsWith(PROJECT) && q && Math.abs(q.x - p.x) + Math.abs(q.y - p.y) > .5) moved.push(k) }
  })
  // 313: release266 dropped the hand-placed id047 2480 px down (x kept) when id078 was dragged beside it (measured on a release266
  // copy). As seed 163 rules (r8), the dragged project makes way itself and the one it lands by does not move: only id078 moves.
  expect(moved.toSorted()).toEqual([headerLayoutKey('project', 'id078')])
})

// 266c r8 (PM ruling on VERDICT-266c-r7 F1): a human DRAG keeps Q2=B. In seed 163 the human drags id078 (24 px clear above the
// hand-placed id047) down onto it: the dragged project makes way, id047 stays put (r7 pushed it 310 px down). The drop is for growth
// only (a refit, arrivals, a rename): seed 133 keeps r7's behaviour (arrivals grow id047; it keeps its x, the ones below move down).
it('seed 163: a project the human drags onto a hand-placed one makes way itself; the one it was dropped on does not move', () => {
  forgetUnsettledArrangements()
  const drags: Array<{ where: string; moved: string[] }> = []
  replay(163, 8, () => {}, (h0, s, where) => {
    if (!where.endsWith('dragProject')) return
    drags.push({ where, moved: [...heads(s)].filter(([k, p]) => { const q = h0.get(k); return k.startsWith(PROJECT) && q && Math.abs(q.x - p.x) + Math.abs(q.y - p.y) > .5 }).map(([k]) => k) })
  })
  const last = drags.at(-1)
  expect(last?.where, 'the sequence ends on the drag').toMatch(/dragProject$/)
  expect(last!.moved, 'the dragged project moved').toContain(headerLayoutKey('project', 'id078'))
  expect(last!.moved, 'the project it was dropped on stays put').not.toContain(headerLayoutKey('project', 'id047'))
})

// ---------------------------------------------------------------------------------------------------------------------------
// The mechanism on its own (an engine tree): the cap reaches a FREE group inside a refitted hand-placed project.
const rect = (left: number, top: number, w: number, h: number): LayoutRect => ({ left, top, right: left + w, bottom: top + h })
const card = (k: string, x: number, y: number): LayoutItem => ({ key: `node:["pane","${k}"]`, kind: 'agent', rect: rect(x, y, 224, 88), anchor: { x: x + 112, y: y + 44 } })

it('458: a FREE group inside a refitted hand-placed project re-packs into its own shape; the project keeps its place', () => {
  // Testing: 8 cards in one column, not placed by hand, in a hand-placed project 264 wide. Free, it re-packs into a grid (266c r5
  // held it in the 264 column: Codex F5's 264 × 3050).
  const cards = Array.from({ length: 8 }, (_, i) => card(`t-${i}`, 20, 58 + i * 96))
  const g: LayoutItem = { key: headerLayoutKey('group', 'p::Testing'), kind: 'group', rect: rect(12, 50, 240, 52 + 8 * 96), head: rect(20, 58, 224, 36), anchor: { x: 20, y: 58 }, children: cards }
  const p: LayoutItem = { key: headerLayoutKey('project', 'p'), kind: 'project', rect: rect(0, 0, 264, g.rect.bottom + 12), head: rect(12, 12, 240, 26), anchor: { x: 12, y: 12 }, pinned: true, hand: true, children: [g] }
  const out = autoArrange({ items: [p] }, AREA, { mode: 'tree', held: () => false }).placements
  expect(out[g.key].rect.right - out[g.key].rect.left, 'its free group').toBeGreaterThan(240 + .5)
  expect(out[p.key].rect.bottom - out[p.key].rect.top, 'no longer a column').toBeLessThan(p.rect.bottom - p.rect.top)
  expect(out[p.key].dx, 'header kept').toBeCloseTo(0, 6)
})

/** A hand-placed group: its drawn rect and its cards stacked in one column as the human left them. */
const handGroup = (p: string, name: string, left: number, top: number, w: number, cards: number): LayoutItem => {
  const members = Array.from({ length: cards }, (_, i) => ({ ...card(`${p}-${name}-${i}`, left + 8, top + 44 + i * 96), pinned: true, hand: true }))
  return { key: headerLayoutKey('group', `${p}::${name}`), kind: 'group', rect: rect(left, top, w, 52 + cards * 96), head: rect(left + 8, top + 8, w - 16, 36), anchor: { x: left + 8, y: top + 8 }, pinned: true, hand: true, children: members }
}

it('a refitted hand-placed project whose groups start right of its header keeps its drawn width (no 12 px of padding left of the header)', () => {
  // As the canvas draws it: the box starts at the header (its groups start 21 px right of it) and ends 12 px right of them.
  const g = handGroup('p', 'Ops', 21, 30, 240, 2), p: LayoutItem = { key: headerLayoutKey('project', 'p'), kind: 'project', rect: rect(0, 0, 273, g.rect.bottom + 12), head: rect(0, 0, 261, 18), anchor: { x: 0, y: 0 }, pinned: true, hand: true, children: [g] }
  const out = autoArrange({ items: [p] }, AREA, { mode: 'tree', held: () => false }).placements
  // 458: its two cards may re-pack side by side (no width cap); the frame still starts at its header, not 12 px left of it.
  expect(out[p.key].rect.left).toBeCloseTo(p.rect.left, 6)
  expect(out[p.key].dx, 'header kept').toBeCloseTo(0, 6)
})

it('a free group in a refitted project never runs into a hand-kept sibling that reaches out left of the header', () => {
  // Leads kept 28 px out left of the header; a free group of 12 cards packed from the header (458: no width cap any more).
  const leads = { ...handGroup('p', '@leadership', -28, 30, 560, 1), lead: true }
  const cards = Array.from({ length: 12 }, (_, i) => card(`f-${i}`, 8, 200 + i * 96))
  const free: LayoutItem = { key: headerLayoutKey('group', 'p::Testing'), kind: 'group', rect: rect(0, 192, 240, 52 + 12 * 96), head: rect(8, 200, 224, 36), anchor: { x: 8, y: 200 }, children: cards }
  const p: LayoutItem = { key: headerLayoutKey('project', 'p'), kind: 'project', rect: rect(-40, -12, 600, free.rect.bottom + 24), head: rect(0, 0, 520, 18), anchor: { x: 0, y: 0 }, pinned: true, hand: true, children: [leads, free] }
  const out = autoArrange({ items: [p] }, AREA, { mode: 'tree', held: () => false }).placements
  const a = out[leads.key].rect, b = out[free.key].rect
  expect(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom).toBe(false)
})

// 266c r6 (VERDICT-266c-r5): the verifier's 0603 #211 and #217, each as an engine tree (that layout is not in the repo).
it('#211: a refitted project\'s header strip never takes it past its old right edge (only content can)', () => {
  // A lone leads group kept 23 px out left of the header; the box ends 12 px right of it (298 wide). The strip's 272 floor,
  // counted from the header, reached 21 px further right: 298 → 319 with nothing grown.
  const leads = { ...handGroup('p', '@leadership', -23, 30, 274, 1), lead: true }
  const p: LayoutItem = { key: headerLayoutKey('project', 'p'), kind: 'project', rect: rect(-35, -12, 298, leads.rect.bottom + 24), head: rect(0, 0, 300, 18), anchor: { x: 0, y: 0 }, pinned: true, hand: true, children: [leads] }
  const out = autoArrange({ items: [p] }, AREA, { mode: 'tree', held: () => false }).placements
  expect(out[p.key].rect.right - out[p.key].rect.left).toBeLessThanOrEqual(298 + .5)
  expect(out[p.key].dx, 'header kept').toBeCloseTo(0, 6)
})

it('#217: at the root a refit that grows down beside a project it was a full gap from keeps the gap (the lower one moves down)', () => {
  // A (hand-placed, 264 wide) refits its 8-card free group into one column and grows down; B stood 48 px below it, 1 px right of
  // its right edge. Without the gap A ended 1 px beside B, borders touching.
  const cards = Array.from({ length: 8 }, (_, i) => card(`a-${i}`, 20, 58 + (i % 2) * 96))
  const g: LayoutItem = { key: headerLayoutKey('group', 'a::Testing'), kind: 'group', rect: rect(12, 50, 240, 52 + 2 * 96), head: rect(20, 58, 224, 36), anchor: { x: 20, y: 58 }, children: cards }
  const a: LayoutItem = { key: headerLayoutKey('project', 'a'), kind: 'project', rect: rect(0, 0, 264, g.rect.bottom + 12), head: rect(12, 12, 240, 26), anchor: { x: 12, y: 12 }, pinned: true, hand: true, children: [g] }
  const bg = handGroup('b', 'Docs', 277, a.rect.bottom + 48 + 50, 240, 1)
  const b: LayoutItem = { key: headerLayoutKey('project', 'b'), kind: 'project', rect: rect(265, a.rect.bottom + 48, 264, bg.rect.bottom + 12 - (a.rect.bottom + 48)), head: rect(277, a.rect.bottom + 60, 240, 26), anchor: { x: 277, y: a.rect.bottom + 60 }, pinned: true, hand: true, children: [bg] }
  const out = autoArrange({ items: [a, b] }, AREA, { mode: 'tree', held: () => false }).placements
  const A = out[a.key].rect, B = out[b.key].rect
  expect(A.bottom, 'fixture: A grew down past B\'s top').toBeGreaterThan(b.rect.top)
  expect(out[b.key].dx, 'B keeps its x').toBeCloseTo(0, 6)
  expect(Math.max(B.left - A.right, B.top - A.bottom), 'the root gap between them').toBeGreaterThanOrEqual(24 - .5)
})

it('#217, the other side: at the root two hand-placed projects the human left closer than the gap both stay put', () => {
  // The root gap is kept only for pairs that had it before the Arrange (r6); a pair the human left 10 px apart is not pushed
  // apart (r5 change 5, anonymised seed 133: 22 px apart, the lower one went 160 px down with nothing grown).
  const ag = handGroup('a', 'Docs', 12, 50, 240, 2)
  const a: LayoutItem = { key: headerLayoutKey('project', 'a'), kind: 'project', rect: rect(0, 0, 264, ag.rect.bottom + 12), head: rect(12, 12, 240, 26), anchor: { x: 12, y: 12 }, pinned: true, hand: true, children: [ag] }
  const top = a.rect.bottom + 10
  const bg = handGroup('b', 'Docs', 12, top + 50, 240, 1)
  const b: LayoutItem = { key: headerLayoutKey('project', 'b'), kind: 'project', rect: rect(0, top, 264, bg.rect.bottom + 12 - top), head: rect(12, top + 12, 240, 26), anchor: { x: 12, y: top + 12 }, pinned: true, hand: true, children: [bg] }
  const out = autoArrange({ items: [a, b] }, AREA, { mode: 'tree', held: () => false }).placements
  expect(out[a.key].rect.bottom, 'fixture: A did not grow').toBeLessThanOrEqual(a.rect.bottom + .5)
  for (const k of [a.key, b.key]) expect([out[k].dx, out[k].dy], k).toEqual([0, 0])
})
