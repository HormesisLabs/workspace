import { describe, expect, it } from 'vitest'
import { FIXTURES, mount, rawModel } from '../home-layout-invariants.fixtures'
import { reconcileHomeMembership } from '../home-layout-engine'
import { headerLayoutKey, nodeLayoutKey, readLayout } from '../home-layout'
import { homeContainers } from '../home-containers'
import { homeCompress } from '../home-compress'
import { contentBox, type Rect } from '../home-traffic'
import { containerViolations } from './container-invariants'
import type { HomeAgent, HomeMapModel, HomeMapNode } from '../home-map-model'
import type { HomeLayout } from '../home-layout'

/**
 * 216 (PM, 26 Sep, tmp/next191/216-saved-groups-at-rest/BRIEF.md): a card with a saved entry never moves at rest, and that
 * covers whole saved GROUPS and projects. Both cases load a saved layout with its geometry document dropped (the
 * positions-only path every arrival or departure takes), as Verifier D measured them (VERDICT-219-typeramp-r4 §6).
 */
const cardsOf = (nodes: HomeMapNode[]) => new Map(nodes.filter(n => n.kind === 'agent' || n.kind === 'node').map(n => [nodeLayoutKey(n), contentBox(n)]))
const same = (a: Rect, b: Rect) => Math.abs(a.left - b.left) < 1e-6 && Math.abs(a.top - b.top) < 1e-6
const overlap = (a: Rect, b: Rect) => Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)
const LONG = ' — with a much longer descriptive title for this agent'
const f0Lead = (a: HomeAgent) => /lead/i.test(a.group ?? '') || /lead/i.test(a.paneId ?? '')

describe('216 · saved groups never re-stack at rest', () => {
  // 266c (founder 1 Oct, 168.png; PM: "push the siblings below/right by exactly the needed amount"): where the wider card
  // grows its project into the next one (alpha-beta, birdbite: 256 drew the two projects overlapping), that next project is
  // pushed clear as ONE block. So: no card is re-stacked; a saved card moves only with its whole project, by one shared
  // offset; nothing overlaps.
  for (const fx of FIXTURES) for (const pick of [0.25, 0.5, 0.75]) it(`${fx.id} · one saved card renamed ~150 px wider (pick ${pick}): no saved card re-stacks; a project pushed clear moves as one block`, () => {
    const s = fx.build(), before = cardsOf(mount(s).model.nodes)
    const saved = JSON.parse(JSON.stringify(s.layout)); delete saved.geometry
    const s2 = fx.build(); s2.layout = readLayout(JSON.stringify(saved))
    const victim = s2.agents[Math.floor(s2.agents.length * pick)]
    s2.agents = s2.agents.map(a => a === victim ? { ...a, title: (a.title ?? a.paneId) + LONG } : a)
    const frame = mount(s2), after = cardsOf(frame.model.nodes)
    const projectOf = new Map(frame.model.nodes.map(n => [nodeLayoutKey(n), n.projectKey ?? '']))
    const offsets = new Map<string, Set<string>>()
    for (const [k, b] of before) { const a = after.get(k); if (a) { const p = projectOf.get(k)!, set = offsets.get(p) ?? new Set(); set.add(`${Math.round(a.left - b.left)},${Math.round(a.top - b.top)}`); offsets.set(p, set) } }
    const split = [...offsets].filter(([, set]) => set.size > 1).map(([p, set]) => `${p}: ${[...set].join(' ')}`)
    expect(split, 'a project whose cards moved by different offsets (re-stacked)').toEqual([])
    expect(containerViolations(homeCompress(frame.model, s2.layout).model, s2.layout)).toEqual([])
  })

  const joinWith = (fx: (typeof FIXTURES)[number], protoOf: (agents: HomeAgent[]) => HomeAgent) => {
    const s = fx.build(), before = cardsOf(mount(s).model.nodes)
    const saved = JSON.parse(JSON.stringify(s.layout)); delete saved.geometry
    const s2 = fx.build(); s2.layout = readLayout(JSON.stringify(saved)); const proto = protoOf(s2.agents)
    s2.agents = [...s2.agents, ...[1, 2, 3].map(i => ({ ...proto, paneId: `nc-${i}`, sessionId: `nc-${i}`, title: `Newcomer ${i} with a fairly long agent name` }))]
    const after = cardsOf(mount(s2).model.nodes), moved = [...before].filter(([k, b]) => after.has(k) && !same(b, after.get(k)!)).map(([k, b]) => [k, b, after.get(k)!] as const)
    const fresh = [...after].filter(([k]) => k.includes('"nc-'))
    expect(fresh).toHaveLength(3)
    for (const [k, r] of fresh) for (const [o, q] of after) if (o !== k) expect(overlap(r, q), `${k} covers ${o}`).toBe(false)
    return { moved, fresh }
  }
  /** 313 r2 (PM, 3–4 Oct; supersedes 216's "an arrival only takes free space beside its group"): a newcomer takes its group's
   *  next free grid cell, else ONE new row under the group, never a new column (the founder's 60-card Frontend row of 9, the
   *  Lanes card drawn at x 6406). What stands below makes way straight DOWN by no more than the rows the newcomers opened;
   *  nothing moves sideways or up, nothing is covered. */
  const downByRows = ({ moved, fresh }: ReturnType<typeof joinWith>) => {
    const rows = fresh.reduce((sum, [, r]) => sum + r.bottom - r.top + 56, 0)
    for (const [k, b, a] of moved) { expect(a.left, k).toBeCloseTo(b.left, 6); expect(a.top - b.top, k).toBeGreaterThan(0); expect(a.top - b.top, k).toBeLessThanOrEqual(rows + 1e-6) }
  }
  for (const fx of FIXTURES.filter(f => !['six', 'birdbite'].includes(f.id))) it(`${fx.id} · three newcomers join the first group: its next free slots; saved cards only make way down by those rows, none is covered`, () => {
    downByRows(joinWith(fx, a => a[0]))
  })
  for (const fx of FIXTURES) it(`${fx.id} · three newcomers join the LAST agent's group: its next free slots; saved cards only make way down by those rows, none is covered`, () => {
    downByRows(joinWith(fx, a => a[a.length - 1]))
  })
  const scene3 = (id: string, protoOf: (a: HomeAgent[]) => HomeAgent, prep: (a: HomeAgent[]) => HomeAgent[] = a => a, group?: string, state = 'working') => {
    const fx = FIXTURES.find(f => f.id === id)!, s = fx.build(); s.agents = prep(s.agents); const f0 = mount(s)
    const saved = JSON.parse(JSON.stringify(s.layout)); delete saved.geometry
    const s2 = fx.build(); s2.agents = prep(s2.agents); s2.layout = readLayout(JSON.stringify(saved)); const proto = protoOf(s2.agents)
    s2.agents = [...s2.agents, ...[1, 2, 3].map(i => ({ ...proto, ...(group ? { group } : {}), state, paneId: `nc-${i}`, sessionId: `nc-${i}`, title: `Newcomer ${i} with a fairly long agent name` }))]
    const f = mount(s2), before = cardsOf(f0.model.nodes), after = cardsOf(f.model.nodes)
    const moved = [...before].filter(([k, b]) => after.has(k) && !same(b, after.get(k)!)).map(([k, b]) => [k, b, after.get(k)!] as const)
    return { s, s2, f0, f, moved }
  }
  const drawnGroups = (m: HomeMapModel, layout: HomeLayout) => homeContainers(homeCompress(m, layout).model, layout.sizes).filter(c => c.kind === 'group')

  // Step 2, compress in place (216b, PM ruling 26 Sep): six's cortex groups have no free space around them. Idle members and
  // idle arrivals squeeze, so the group keeps its SAVED box and draws every member inside it.
  const idle = (a: HomeAgent[]) => a.map(x => ({ ...x, state: 'idle' }))
  for (const g of ['Backend', 'Frontend', 'Testing']) it(`six · cortex ${g}: three idle arrivals, no free space: held at the saved box with every name painted, else step 3`, () => {
    const { s, s2, f0, f, moved } = scene3('six', a => a.find(x => x.projectId === 'cortex' && x.group === g)!, idle, undefined, 'idle')
    const held = f.model.groups.find(x => x.key === `cortex::${g}`)!
    const { model: cm, compression } = homeCompress(f.model, s2.layout)
    for (const [k, c] of compression) expect(c.scale, `${k} keeps its name`).toBeGreaterThanOrEqual(0.45 - 1e-9)
    if (!held.holdSize) { for (const [k, b, a] of moved) { expect(a.left, k).toBeCloseTo(b.left, 6); expect(a.top - b.top, k).toBeGreaterThan(0) } return }
    expect(moved.map(([k]) => k)).toEqual([])
    const k = headerLayoutKey('group', held.key), a = drawnGroups(f0.model, s.layout).find(c => c.key === k)!, b = drawnGroups(f.model, s2.layout).find(c => c.key === k)!
    // The saved box, grown only by arrivals that took free space (step 1) before the rest compressed (step 2).
    expect([b.left, b.top], 'keeps its saved top-left').toEqual([a.left, a.top])
    expect(b.right >= a.right - 1e-6 && b.bottom >= a.bottom - 1e-6).toBe(true)
    for (const n of cm.nodes.filter(n => n.kind === 'agent' && n.agent?.group === g && n.projectKey === 'cortex')) { const r = contentBox(n); expect(r.left >= b.left - 1e-6 && r.right <= b.right + 1e-6 && r.top >= b.top - 1e-6 && r.bottom <= b.bottom + 1e-6, `${n.agent?.paneId} inside`).toBe(true) }
    const boxes = drawnGroups(f.model, s2.layout)
    for (const [i, x] of boxes.entries()) for (const y of boxes.slice(i + 1)) expect(overlap(x, y), `${x.key} × ${y.key}`).toBe(false)
  })

  // …while three WORKING arrivals stay full size: a one-row group can't take three more full cards, so step 3 (straight down).
  for (const g of ['Backend', 'Frontend', 'Testing']) it(`six · cortex ${g}: three WORKING arrivals can't fit even compressed: step 3, straight down`, () => {
    const { f, moved } = scene3('six', a => a.find(x => x.projectId === 'cortex' && x.group === g)!, idle)
    expect(f.model.groups.find(x => x.key === `cortex::${g}`)!.holdSize).toBeUndefined()
    for (const [k, b, a] of moved) { expect(a.left, k).toBeCloseTo(b.left, 6); expect(a.top - b.top, k).toBeGreaterThan(0) }
  })

  // Step 3 (PM ruling 02:40): a full LEADS row can't compress (leads stay full size), so what is below makes way straight down.
  // 313 r2: by the rows the three new leads open in the leads grid (two rows here: 336 px), not release219's +194 (which
  // packed them right of the row, widening the project).
  for (const id of ['six', 'birdbite']) it(`${id} · three new leads, no free space, leads can't compress: straight down, by the rows they open`, () => {
    const { f, moved } = scene3(id, a => a[0])
    expect(f.model.groups.some(g => g.holdSize)).toBe(false)
    expect(moved.length).toBeGreaterThan(0)
    for (const [k, b, a] of moved) { expect(a.left, k).toBeCloseTo(b.left, 6); expect(a.top - b.top, k).toBeGreaterThan(0); expect(a.top - b.top, k).toBeLessThanOrEqual(336 + 1e-6) }
  })

  // A NEW group in a saved project is a newcomer too (PM ruling 02:40): free space inside the project first, right of the
  // last group column, else below. No saved card moves.
  for (const id of ['home131', 'forty', 'alpha-beta']) it(`${id} · a new group of three arrives in a saved project: it takes free space, no saved card moves`, () => {
    const { moved, f } = scene3(id, a => a.find(x => !f0Lead(x))!, a => a, 'Brand new group')
    expect(moved.map(([k]) => k).slice(0, 4)).toEqual([])
    expect(f.model.groups.some(g => g.title === 'Brand new group')).toBe(true)
  })

  // PM ruling 04:25 (VERDICT-219r4-groups-216b): step 2 never draws a member below chip (a dot paints no name), so with no
  // free space and N idle arrivals into six atlas::Backend it holds only while every member stays a chip or larger, and
  // otherwise takes step 3. Pinned for N = 1…8.
  for (let n = 1; n <= 8; n++) it(`six · atlas Backend: ${n} idle arrival(s), no free space: never a dot; held only while everyone stays chip or larger`, () => {
    const fx = FIXTURES.find(f => f.id === 'six')!, idle = (a: HomeAgent[]) => a.map(x => ({ ...x, state: 'idle' }))
    const s = fx.build(); s.agents = idle(s.agents); mount(s)
    const saved = JSON.parse(JSON.stringify(s.layout)); delete saved.geometry
    const s2 = fx.build(); s2.agents = idle(s2.agents); s2.layout = readLayout(JSON.stringify(saved))
    const proto = s2.agents.find(a => a.projectId === 'atlas' && a.group === 'Backend')!
    s2.agents = [...s2.agents, ...Array.from({ length: n }, (_, i) => ({ ...proto, state: 'idle', paneId: `ia-${i}`, sessionId: `ia-${i}`, title: `Idle arrival ${i}` }))]
    const f = mount(s2), { compression } = homeCompress(f.model, s2.layout)
    for (const [k, c] of compression) expect(c.scale, `${k} keeps its name (chip or larger)`).toBeGreaterThanOrEqual(0.45 - 1e-9)
    const held = f.model.groups.find(g => g.key === 'atlas::Backend')!.holdSize
    if (held) expect(compression.size, 'held means it compresses').toBeGreaterThanOrEqual(0)
    else expect(f.model.groups.every(g => !g.holdSize || g.key !== 'atlas::Backend')).toBe(true)
    // 313 r2: a group nobody sized is never held: the arrival opens a row in its grid (216b's hold stays for a sized group).
    expect(!held, 'not held: a new row').toBe(true)
    // Distance (PM ruling 26 Sep 08:50, VERDICT-219-stack-216c): no saved card ends farther from home than on release219.
    // release219 on this path moves atlas's own saved cards by at most ATLAS_219[n] and every other project's by 0 (echo only
    // from N = 7: 1,408 — ours stays 0 there too).
    const ATLAS_219 = [0, 176, 176, 352, 352, 528, 528, 3016, 3016], home = cardsOf(mount({ ...fx.build(), agents: idle(fx.build().agents), layout: readLayout(JSON.stringify(saved)) }).model.nodes)
    const moved = [...cardsOf(f.model.nodes)].filter(([k]) => home.has(k) && k in saved.positions).map(([k, b]) => [k, Math.hypot(b.left - home.get(k)!.left, b.top - home.get(k)!.top), f.model.nodes.find(x => nodeLayoutKey(x) === k)?.projectKey] as const)
    expect(moved.filter(([, d, p]) => p !== 'atlas' && d > 1e-6).map(([k, d]) => `${k} ${Math.round(d)}`), 'no other project moves').toEqual([])
    expect(moved.filter(([, d, p]) => p === 'atlas' && d > ATLAS_219[n] + 1e-6).map(([k, d]) => `${k} ${Math.round(d)}`), `atlas within release219's ${ATLAS_219[n]}`).toEqual([])
  })
  // The same crowd on the app path (useHomeLayout: reconcile → arrange → compress), where Verifier D measured cortex +2,176
  // against release219's 0: a project make-way moved passes a saved project below it and never pushes it down.
  for (const n of [5, 8]) it(`six · atlas Backend: ${n} idle arrivals on the app path: cortex, delta and forum stay put`, () => {
    const fx = FIXTURES.find(f => f.id === 'six')!, idle = (a: HomeAgent[]) => a.map(x => ({ ...x, state: 'idle' }))
    const s = fx.build(); s.agents = idle(s.agents); mount(s)
    const saved = JSON.parse(JSON.stringify(s.layout)); delete saved.geometry
    const app = (agents: HomeAgent[]) => { const sc = { ...fx.build(), agents, layout: readLayout(JSON.stringify(saved)) }; let m: HomeMapModel | undefined
      for (let i = 0; i < 2; i++) { sc.layout = reconcileHomeMembership(rawModel(sc), sc.layout); m = homeCompress(mount(sc).model, sc.layout).model } return cardsOf(m!.nodes) }
    const base = idle(fx.build().agents), proto = base.find(a => a.group === 'Backend')!
    const home = app(base), after = app([...base, ...Array.from({ length: n }, (_, i) => ({ ...proto, state: 'idle', paneId: `ib-${i}`, sessionId: `ib-${i}`, title: `Idle arrival ${i} with a fairly long agent name` }))])
    const stay = (k: string) => ['cortex', 'delta', 'forum'].some(p => k.includes(p))
    expect([...home].filter(([k, b]) => stay(k) && k in saved.positions && after.has(k) && !same(b, after.get(k)!)).map(([k]) => k)).toEqual([])
  })
})


/**
 * 216c (PM rulings 26 Sep 03:55 / 04:25 / 07:30): a DEPARTURE never pulls a saved container up at rest — a card, a whole group
 * or a whole project leaving keeps its room (a ghost) until an Arrange; an automatic retire is such a departure. Measured on
 * the app's path: the document captured at rest, then useHomeLayout's reconcileHomeMembership → arrangeHome.
 */
describe('216c · departures keep their room at rest', () => {
  const rects = (m: HomeMapModel, layout: HomeLayout) => new Map([
    ...homeContainers(homeCompress(m, layout).model, layout.sizes).filter(c => c.kind !== 'run').map(c => [c.key, c as Rect] as const),
    ...cardsOf(homeCompress(m, layout).model.nodes)])
  const leave = (id: string, pick: (a: HomeAgent[]) => HomeAgent[]) => {
    const s = FIXTURES.find(f => f.id === id)!.build(), rest = mount(s), before = rects(rest.model, s.layout)
    const gone = new Set(pick(s.agents).map(a => a.paneId)), s2 = { ...s, agents: s.agents.filter(a => !gone.has(a.paneId)) }
    s2.layout = reconcileHomeMembership(rawModel(s2), s.layout)
    const after = rects(mount(s2).model, s2.layout)
    return { gone: gone.size, lifted: [...before].filter(([k, b]) => after.has(k) && after.get(k)!.top < b.top - 1e-6).map(([k, b]) => `${k} ${Math.round(after.get(k)!.top - b.top)}`) }
  }
  const byTop = (a: HomeAgent[], key: (x: HomeAgent) => string) => { const first = key(a[0]); return a.filter(x => key(x) === first) }
  for (const fx of FIXTURES) {
    it(`${fx.id} · one card leaves: nothing saved is pulled up`, () => { const r = leave(fx.id, a => [a[0]]); expect(r.gone).toBe(1); expect(r.lifted).toEqual([]) })
    it(`${fx.id} · a whole group leaves: nothing saved is pulled up`, () => { const r = leave(fx.id, a => byTop(a, x => `${x.projectId}::${x.group ?? ''}`)); expect(r.gone).toBeGreaterThan(0); expect(r.lifted).toEqual([]) })
    it(`${fx.id} · a whole project leaves: nothing saved is pulled up`, () => { const r = leave(fx.id, a => byTop(a, x => x.projectId ?? '')); expect(r.gone).toBeGreaterThan(0); expect(r.lifted).toEqual([]) })
  }
})

describe('216c · membership reconcile re-tidies only a regroup', () => {
  it('an arrival or a departure is not a transaction (the 216 ladder and 216c own them); a member changing group is', () => {
    const fx = FIXTURES.find(f => f.id === 'six')!, s = fx.build(); mount(s)
    const layout = s.layout, proto = s.agents[0]
    const arrived = { ...s, agents: [...s.agents, { ...proto, paneId: 'rc-new', sessionId: 'rc-new', title: 'Arrival' }] }
    expect(reconcileHomeMembership(rawModel(arrived), layout)).toBe(layout)
    const departed = { ...s, agents: s.agents.slice(1) }
    expect(reconcileHomeMembership(rawModel(departed), layout)).toBe(layout)
    const other = s.agents.find(a => a.projectId === proto.projectId && a.group !== proto.group)!
    const regrouped = { ...s, agents: s.agents.map(a => a === proto ? { ...a, group: other.group } : a) }
    expect(reconcileHomeMembership(rawModel(regrouped), layout)).not.toBe(layout)
  })
})

describe('216c · an arrival takes the room a departed member of its group left', () => {
  for (const fx of FIXTURES) it(`${fx.id} · one card leaves and one arrives in the same group: the arrival takes its slot, nothing else moves`, () => {
    const s = fx.build(), rest = mount(s), before = cardsOf(rest.model.nodes), gone = s.agents[s.agents.length - 1]
    const s2 = { ...s, agents: [...s.agents.filter(a => a !== gone), { ...gone, paneId: 'slot-new', sessionId: 'slot-new', title: 'Arrival taking the slot' }] }
    s2.layout = reconcileHomeMembership(rawModel(s2), s.layout)
    const f = mount(s2), after = cardsOf(f.model.nodes), goneKey = [...before.keys()].find(k => k.includes(gone.paneId!))!, arrived = [...after].find(([k]) => k.includes('slot-new'))![1]
    expect([...before].filter(([k, b]) => k !== goneKey && after.has(k) && !same(b, after.get(k)!)).map(([k]) => k)).toEqual([])
    expect(same(arrived, before.get(goneKey)!), `arrival at ${arrived.left},${arrived.top}, slot at ${before.get(goneKey)!.left},${before.get(goneKey)!.top}`).toBe(true)
  })
})
