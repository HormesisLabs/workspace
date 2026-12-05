import { chooseSlots331 } from './legacy-slots.331.fixture'
/** 331 r2: the reserved cell and the "More groups" strip, and slot resize by whole cells. r1's replay of the founder's day
 *  left one source of project growth: a group with no slot yet (a new group, or one whose agents were all in the Archived tier
 *  at Arrange) waking for the first time. Each project now keeps one reserved cell; such a group is drawn in it, and two or
 *  more become the strip, so the project never grows for them. */
import { describe, expect, it } from 'vitest'
import { arrangeHome, headerLayoutKey, readLayout, type HomeLayout } from '../home-layout'
import { homeCompress } from '../home-compress'
import { homeContainers } from '../home-containers'
import { arrangeHomeLayout, homeLayoutTree, layoutWriteChanges, reconcileHomeMembership, translateHomeLayout } from '../home-layout-engine'
import { NOW, agent, rawModel, scene, type Scene } from '../home-layout-invariants.fixtures'
import { mainLeadOf, type HomeAgent, type HomeMapModel } from '../home-map-model'
import { cardWidthOf, isLeadCard } from '../home-traffic'
import { drawnProjects, growPushed, guardProjectWrite } from './project-position'
import { releaseStaleGroups, reserveKey, resizedSlot, slotBox, slotLookup } from './group-slots'

const P = (id: string) => headerLayoutKey('project', id)
const G = (id: string) => headerLayoutKey('group', id)
type Folded = { projectId: string | null; projectTitle: string; group: string; count: number }
const team = (project: string, group: string, n: number, state = 'idle', from = 0): HomeAgent[] => Array.from({ length: n }, (_, i) => agent(`${project}-${group}-${from + i}`, project, group, state))
function model(s: Scene, folded: Folded[] = [], all = false): HomeMapModel {
  s.options = { ...s.options, foldedGroups: folded, allFoldedGroups: all, slotOf: slotLookup(s.layout) }
  const m = rawModel(s)
  return m.capped?.length ? { ...m, folded: new Set(m.capped) } : m
}
function render(s: Scene, folded: Folded[] = []) {
  const raw = model(s, folded)
  const write = (next: HomeLayout, cause: 'membership' | 'render') => { s.layout = guardProjectWrite(s.layout, next, { cause, event: 'test' }).layout }
  const reconciled = reconcileHomeMembership(raw, s.layout); if (reconciled !== s.layout) write(reconciled, 'membership')
  const m = homeCompress(arrangeHome(raw, s.layout), s.layout).model
  const pushed = growPushed(s.layout, drawnProjects(m.groups)); if (pushed) write(pushed, 'render')
  return { model: m, drawn: drawnProjects(m.groups), boxes: new Map(homeContainers(m, s.layout.sizes).map(c => [c.key, c])) }
}
const mount = (s: Scene, folded: Folded[] = []) => { render(s, folded); return render(s, folded) }
const place = (s: Scene, keys: string[], delta: { x: number; y: number }) => { s.layout = translateHomeLayout(s.layout, homeLayoutTree(rawModel(s), s.layout), keys, delta) }
const widthOf = (n: HomeMapModel['nodes'][number]) => cardWidthOf({ ...n, cellWidth: undefined }, isLeadCard(n))
/** An Arrange under 331, as useHomeLayout runs it (withSlots + autoArrange with `held`: the settled re-pass), through the guard. */
const giveSlots = (s: Scene, folded: Folded[] = []) => {
  const drawn = new Set(model(s, folded).groups.filter(g => g.kind === 'group').map(g => G(g.key)))
  s.layout = releaseStaleGroups({ ...s.layout, slots: chooseSlots331(model(s, folded, true), s.layout, () => 0, widthOf) }, drawn, s.layout.slots)
  const next = arrangeHomeLayout(model(s, folded, true), s.layout, { width: 1440, height: 900 }, { mode: 'tree', pinned: k => s.layout.positions[k]?.manual === true, held: () => false }).layout
  s.layout = guardProjectWrite(s.layout, next, { cause: 'user-arrange', event: 'Arranged', subjects: 'all' }).layout
}
const box = (b: { left: number; top: number; right: number; bottom: number }) => [b.left, b.top, b.right, b.bottom].map(Math.round).join()

describe('the reserved cell', () => {
  // r3 (changed expectation, Codex verdict P2-5, PM ruling 6 Oct): a one-group project gets its reserved cell too.
  it('Arrange gives every project one (1 × 1), a one-group project too; unused, it is a slot box with nothing in it', () => {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 2, 'working'), ...team('alpha', 'Ops', 1), ...team('beta', 'Ops', 1)] })
    mount(s); giveSlots(s)
    expect(s.layout.slots?.[G(reserveKey('alpha'))]).toMatchObject({ cols: 1, rows: 1 })
    expect(s.layout.slots?.[G(reserveKey('beta'))], 'one group: a cell too (no exception)').toMatchObject({ cols: 1, rows: 1 })
    const { model: m, boxes } = mount(s)
    const r = m.groups.find(g => g.key === reserveKey('alpha'))!
    expect(r).toMatchObject({ reserve: true })
    expect(r.strip).toBeUndefined()
    expect(box(boxes.get(G(reserveKey('alpha')))!)).toBe(box(slotBox(r.x ?? 0, r.y, r.slot!)))
  })
  it('one group without a slot is drawn in the cell (the cell header is gone); two or more become the strip, their cards in the chip list', () => {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 2, 'working'), ...team('alpha', 'Ops', 1)] })
    mount(s); giveSlots(s); const before = mount(s)
    const cell = before.boxes.get(G(reserveKey('alpha')))!
    s.agents = [...s.agents, ...team('alpha', 'Infra', 1, 'working')]
    const one = mount(s)
    expect(one.model.groups.some(g => g.key === reserveKey('alpha'))).toBe(false)
    expect(one.model.groups.find(g => g.key === 'alpha::Infra')).toMatchObject({ reserveOf: reserveKey('alpha'), slot: { cols: 1, rows: 1 } })
    expect(box(one.boxes.get(G('alpha::Infra'))!), 'drawn exactly where the cell was').toBe(box(cell))
    s.agents = [...s.agents, ...team('alpha', 'Docs', 2, 'awaiting')]
    const two = mount(s)
    const strip = two.model.groups.find(g => g.key === reserveKey('alpha'))!
    expect(strip.strip?.map(r => [r.title, r.awake, r.needs])).toEqual([['Docs', 2, 2], ['Infra', 1, 0]])
    expect(two.model.nodes.some(n => n.kind === 'agent' && ['Docs', 'Infra'].includes(n.agent!.group!))).toBe(false)
    expect(two.model.capped).toHaveLength(3)
    expect(box(two.boxes.get(G(reserveKey('alpha')))!)).toBe(box(cell))
  })
})

describe('new groups never grow a slotted project or move a neighbour', () => {
  it('a first and a second new group (and one whose agents were all archived at Arrange) leave Alpha and Beta exactly where they were', () => {
    const s = scene({ runs: [], receipts: [], agents: [agent('alpha-lead', 'alpha', 'Lead', 'idle'), ...team('alpha', 'Dev', 3, 'working'), ...team('alpha', 'Ops', 1), ...team('beta', 'Dev', 2)] })
    const m0 = mount(s).boxes
    place(s, [P('alpha')], { x: -m0.get(P('alpha'))!.left, y: -m0.get(P('alpha'))!.top })
    giveSlots(s)
    const a = mount(s).boxes.get(P('alpha'))!
    place(s, [P('beta')], { x: a.left - m0.get(P('beta'))!.left, y: a.bottom + 24 - m0.get(P('beta'))!.top })
    const start = mount(s), alpha0 = box(start.boxes.get(P('alpha'))!), beta0 = start.drawn.get(P('beta'))!
    const log: string[] = []
    const check = (what: string) => {
      const now = mount(s)
      if (box(now.boxes.get(P('alpha'))!) !== alpha0) log.push(`${what}: Alpha ${alpha0} → ${box(now.boxes.get(P('alpha'))!)}`)
      const b = now.drawn.get(P('beta'))!; if (Math.abs(b.x - beta0.x) > .5 || Math.abs(b.y - beta0.y) > .5) log.push(`${what}: Beta moved`)
    }
    s.agents = [...s.agents, ...team('alpha', 'Frontend', 1, 'working')]; check('Frontend wakes (archived at Arrange)')
    s.agents = [...s.agents, ...team('alpha', 'Frontend', 3, 'working', 1)]; check('Frontend grows to 4')
    s.agents = [...s.agents, ...team('alpha', 'Infra', 2, 'working')]; check('a second new group')
    s.agents = [...s.agents, ...team('alpha', 'Docs', 1, 'awaiting')]; check('a third new group')
    s.agents = s.agents.filter(a => a.group !== 'Infra' && a.group !== 'Docs'); check('two leave again')
    s.layout = readLayout(JSON.stringify(s.layout)); check('restart')
    expect(log).toEqual([])
  })
  it('leads arriving after Arrange (r1 verifier P8; 707: all drawn, the box grows by rows, nothing overlaps)', () => {
    const lead = (id: string, extra: Partial<HomeAgent> = {}) => ({ ...agent(id, 'alpha', 'Lead', 'idle'), ...extra })
    const s = scene({ runs: [], receipts: [], agents: [lead('alpha-lead', { lastWorkAt: NOW }), ...team('alpha', 'Dev', 3, 'working'), ...team('alpha', 'Ops', 1), ...team('beta', 'Dev', 2)] })
    const m0 = mount(s).boxes
    place(s, [P('alpha')], { x: -m0.get(P('alpha'))!.left, y: -m0.get(P('alpha'))!.top })
    giveSlots(s)
    const a = mount(s).boxes.get(P('alpha'))!
    place(s, [P('beta')], { x: a.left - m0.get(P('beta'))!.left, y: a.bottom + 24 - m0.get(P('beta'))!.top })
    const log: string[] = []
    // 707: leads arriving after Arrange are never hidden: the Leads box grows by compact rows (its project and the groups below make
    // way once, never overlapping), the main lead stays drawn and every lead is drawn.
    const overlap = (p: { left: number; right: number; top: number; bottom: number }, q: { left: number; right: number; top: number; bottom: number }) => p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom
    const check = (what: string) => {
      const now = mount(s)
      const a = now.boxes.get(P('alpha'))!, b = now.boxes.get(P('beta'))!
      if (overlap(a, b)) log.push(`${what}: Alpha and Beta overlap`)
      for (const l of s.agents.filter(x => /^alpha-lead/.test(x.paneId!))) if (!now.model.nodes.some(n => n.agent?.paneId === l.paneId)) log.push(`${what}: ${l.paneId} is not drawn`)
      return now
    }
    s.agents = [...s.agents, ...Array.from({ length: 4 }, (_, i) => lead(`alpha-lead-${i}`, { lastWorkAt: NOW - 60_000, lastOutputAt: NOW }))]; check('4 leads arrive')
    s.agents = s.agents.map(x => x.paneId === 'alpha-lead-0' ? { ...x, state: 'awaiting' } : x)
    const urgent = check('a new lead needs you')
    expect(urgent.model.groups.find(g => g.key === 'alpha::@leadership')!.overflow).toBeUndefined()
    s.agents = s.agents.filter(x => !/^alpha-lead-[23]$/.test(x.paneId!)); check('two leave')
    s.layout = readLayout(JSON.stringify(s.layout)); check('restart')
    expect(log).toEqual([])
  })
  it('the main lead: the most recent work evidence (the work clock or human input); output never counts (a restore repaint)', () => {
    const at = (id: string, extra: Partial<HomeAgent>) => ({ ...agent(id, 'alpha', 'Lead', 'idle'), ...extra })
    const human: Record<string, number> = { 'tab-b': NOW - 5_000 }
    const recent = (a: HomeAgent) => human[a.tabId ?? '']
    const a = at('a', { lastWorkAt: NOW - 60_000 }), b = at('b', { tabId: 'tab-b' }), repaint = at('c', { lastOutputAt: NOW, availability: 'suspended' }), asleep = at('d', { lastOutputAt: NOW, asleep: true })
    expect(mainLeadOf([a, b, repaint, asleep], recent)?.paneId).toBe('b')
    expect(mainLeadOf([a, repaint], () => undefined)?.paneId).toBe('a')
    expect(mainLeadOf([repaint, asleep], () => undefined)?.paneId, 'no signal: saved order').toBe('c')
    // 335 r2: the persisted work clock counts for an asleep lead (a lead that worked 1 h ago beats a live one silent for 2 h).
    const worked = at('e', { asleep: true, lastWorkAt: NOW - 3_600_000, archivedAt: NOW - 60_000 }), quiet = at('f', { lastWorkAt: NOW - 7_200_000, lastOutputAt: NOW })
    expect(mainLeadOf([quiet, worked], () => undefined)?.paneId).toBe('e')
  })
  it('an Arrange whose only change is a slot (rows, or the cell width) is a write (r1 verifier note)', () => {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 2, 'working'), ...team('alpha', 'Ops', 1)] })
    mount(s); giveSlots(s)
    const k = G('alpha::Dev'), was = s.layout.slots![k]
    expect(layoutWriteChanges(s.layout, { ...s.layout })).toBe(false)
    expect(layoutWriteChanges(s.layout, { ...s.layout, slots: { ...s.layout.slots, [k]: { ...was, rows: was.rows + 1 } } })).toBe(true)
    expect(layoutWriteChanges(s.layout, { ...s.layout, slots: { ...s.layout.slots, [k]: { ...was, cellW: (was.cellW ?? 258) + 40 } } })).toBe(true)
  })
  it('the next Arrange gives the new group its own slot and frees the cell', () => {
    const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 2, 'working'), ...team('alpha', 'Ops', 1)] })
    mount(s); giveSlots(s); mount(s)
    s.agents = [...s.agents, ...team('alpha', 'Infra', 2, 'working')]
    mount(s); giveSlots(s)
    const after = mount(s).model
    expect(after.groups.find(g => g.key === 'alpha::Infra')).toMatchObject({ slot: { cols: 2, rows: 1 } })
    expect(after.groups.find(g => g.key === 'alpha::Infra')!.reserveOf).toBeUndefined()
    expect(after.groups.find(g => g.key === reserveKey('alpha'))).toMatchObject({ reserve: true })
  })
})

describe('resize by whole cells', () => {
  it('snaps the asked-for box to columns × rows within the limits', () => {
    const one = { cols: 1, rows: 1, cellW: 258 }, b = slotBox(0, 0, one)
    expect(resizedSlot(one, b.right - b.left, b.bottom - b.top)).toMatchObject({ cols: 1, rows: 1 })
    expect(resizedSlot(one, b.right - b.left + 200, b.bottom - b.top + 100)).toMatchObject({ cols: 2, rows: 2 })
    // A2 (358, founder: no count cap; was 2 × 3, 2 × 12 in Leads): a hand resize gets the whole cells the box holds. The project
    // edge still stops it (§11b), and a stored slot is bounded only against corrupt data (SLOT_DIM_MAX).
    for (const leads of [false, true]) {
      const big = resizedSlot(one, 5000, 5000, leads), box = slotBox(0, 0, big)
      expect(big.cols).toBeGreaterThan(2); expect(big.rows).toBeGreaterThan(12)
      expect(box.right - box.left).toBeLessThanOrEqual(5000 + 258); expect(box.bottom - box.top).toBeLessThanOrEqual(5000 + 112)
    }
    expect(resizedSlot(one, 10, 10)).toMatchObject({ cols: 1, rows: 1 })
  })
})
