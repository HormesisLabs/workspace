import { chooseSlots331 } from './legacy-slots.331.fixture'
/** 331 (founder 5 Oct on release268: "the BirdBite project just moved again as new agents appeared … groups should always be
 *  visible in a project even if all their agents are asleep … we need a proper way so things don't change that much").
 *  A group's SLOT (Arrange sets it) fixes its box: arrivals, departures, sleep and wake change what is inside, never its size,
 *  its project's size or a neighbour's place. Evidence and replay: tmp/next191/331-stable-map (DESIGN.md, replay.py). */
import { describe, expect, it } from 'vitest'
import { arrangeHome, headerLayoutKey, readLayout, saveLayout, type HomeLayout } from '../home-layout'
import { homeCompress } from '../home-compress'
import { homeContainers } from '../home-containers'
import { arrangeHomeLayout, homeLayoutTree, reconcileHomeMembership, translateHomeLayout } from '../home-layout-engine'
import { NOW, agent, rawModel, scene, type Scene } from '../home-layout-invariants.fixtures'
import type { HomeAgent, HomeMapModel } from '../home-map-model'
import { cardWidthOf, isLeadCard } from '../home-traffic'
import { drawnProjects, growPushed, guardProjectWrite } from './project-position'
import { SLOT_ROW, drawnPerGroup, notePeaks, peakOf, readPeaks, releaseStaleGroups, slotBox, slotFor, slotLookup } from './group-slots'

const P = (id: string) => headerLayoutKey('project', id)
const G = (id: string) => headerLayoutKey('group', id)
const team = (project: string, group: string, n: number, state = 'idle', from = 0): HomeAgent[] => Array.from({ length: n }, (_, i) => agent(`${project}-${group}-${from + i}`, project, group, state))
type Folded = { projectId: string | null; projectTitle: string; group: string; count: number }

/** The map's model as HomeActivityMap builds it: the saved slots from the layout, and the folded (asleep) groups. */
function model(s: Scene, folded: Folded[] = [], all = false): HomeMapModel {
  s.options = { ...s.options, foldedGroups: folded, allFoldedGroups: all, slotOf: slotLookup(s.layout) }
  const m = rawModel(s)
  return m.capped?.length ? { ...m, folded: new Set(m.capped) } : m
}
/** One authoritative render of useHomeLayout (membership write, arrange + compress, the grow-push write), every write guarded. */
function render(s: Scene, folded: Folded[] = []) {
  const raw = model(s, folded)
  const write = (next: HomeLayout, cause: 'membership' | 'render') => { s.layout = guardProjectWrite(s.layout, next, { cause, event: 'test' }).layout }
  const reconciled = reconcileHomeMembership(raw, s.layout)
  if (reconciled !== s.layout) write(reconciled, 'membership')
  const m = homeCompress(arrangeHome(raw, s.layout), s.layout).model
  const drawn = drawnProjects(m.groups)
  const pushed = growPushed(s.layout, drawn); if (pushed) write(pushed, 'render')
  return { model: m, drawn, boxes: new Map(homeContainers(m, s.layout.sizes).map(c => [c.key, c])) }
}
const mount = (s: Scene, folded: Folded[] = []) => { render(s, folded); return render(s, folded) }
const place = (s: Scene, keys: string[], delta: { x: number; y: number }) => { s.layout = translateHomeLayout(s.layout, homeLayoutTree(rawModel(s), s.layout), keys, delta) }
const widthOf = (n: HomeMapModel['nodes'][number]) => cardWidthOf({ ...n, cellWidth: undefined }, isLeadCard(n))
/** What an Arrange under 331 writes for slots (useHomeLayout `withSlots`), without re-packing anything else. */
const giveSlots = (s: Scene, folded: Folded[], peak: (k: string) => number = () => 0) => { s.layout = { ...s.layout, slots: chooseSlots331(model(s, folded, true), s.layout, peak, widthOf) } }
const box = (b: { left: number; top: number; right: number; bottom: number }) => [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)]

describe('slotFor: the size Arrange gives a group', () => {
  // A2 (358, founder picked "Fix all 7" on card b251fca3; A1 finding 1): no count cap. Was 2 columns and at most 3 rows (6
  // cards; 4 rows in Leads), which hid 24 of a 30-card group on an empty screen. The room decides (`fitSlotsToRoom`).
  it('one card wide until it has had two at once; cells for its busiest moment, however many; leads always fit', () => {
    expect(slotFor(1, false, 0)).toMatchObject({ cols: 1, rows: 1 })
    expect(slotFor(2, false, 0)).toMatchObject({ cols: 2, rows: 1 })
    for (const n of [5, 40]) { const s = slotFor(n, false, 0); expect(s.cols * s.rows, `${n}`).toBeGreaterThanOrEqual(n) }
    const leads = slotFor(7, true, 0); expect(leads.cols * leads.rows).toBeGreaterThanOrEqual(7)
    expect(slotFor(1, false, 900).cellW).toBe(360)
  })
})

describe('the model: a full slot draws its most urgent members; an all-asleep group keeps its slot', () => {
  const s0 = () => scene({ runs: [], receipts: [], agents: [...team('alpha', 'Dev', 6, 'idle'), agent('alpha-Dev-urgent', 'alpha', 'Dev', 'awaiting'), agent('alpha-Dev-busy', 'alpha', 'Dev', 'working')] })
  // 707 C r2: a loose slot's "+N more" chip is in the group header (one control per group), so its last cell holds a card:
  // 2 × 2 draws 4, the chip counts 4; a 1 × 2 draws 2.
  it('a 2 × 2 slot with 8 members draws 4 cards (needs-you and working first) and a +4 chip (in the header)', () => {
    const s = s0(); s.layout = { ...s.layout, slots: { [G('alpha::Dev')]: { cols: 2, rows: 2 } } }
    const m = model(s), drawn = m.nodes.filter(n => n.kind === 'agent').map(n => n.agent!.paneId)
    expect(drawn).toHaveLength(4)
    expect(drawn).toEqual(expect.arrayContaining(['alpha-Dev-urgent', 'alpha-Dev-busy']))
    expect(m.groups.find(g => g.key === 'alpha::Dev')).toMatchObject({ overflow: { n: 4, needs: 0 }, slot: { cols: 2, rows: 2 } })
    expect(m.capped).toHaveLength(4)
  })
  it('with more needing you than fit, the chip counts them', () => {
    const s = scene({ runs: [], receipts: [], agents: team('alpha', 'Dev', 4, 'awaiting') })
    s.layout = { ...s.layout, slots: { [G('alpha::Dev')]: { cols: 1, rows: 2 } } }
    expect(model(s).groups.find(g => g.key === 'alpha::Dev')!.overflow).toEqual({ n: 2, needs: 2 }) // 707 C r2: the chip left the last cell
  })
  // r2 (changed expectation, the agent's ruling 5 Oct): Leadership caps like any slot, but every cell holds a lead (its chip is in
  // the header) and the project's main lead, the most recently active, is always one of them.
  it('a full Leads slot draws a lead in every cell, its main lead first; the rest are compact rows (707: never in the chip)', () => {
    const leads = Array.from({ length: 5 }, (_, i) => ({ ...agent(`lead-${i}`, 'alpha', 'Lead', 'idle'), lastWorkAt: NOW - (i === 3 ? 1_000 : 3_600_000) }))
    const s = scene({ runs: [], receipts: [], agents: leads })
    s.layout = { ...s.layout, slots: Object.fromEntries(model(s).groups.filter(g => g.kind === 'group').map(g => [G(g.key), { cols: 1, rows: 1 }])) }
    const m = model(s), drawn = m.nodes.filter(n => n.kind === 'agent').map(n => n.agent!.paneId)
    // 707 (founder card d78ab94d, "Leads and Secretaries never hidden"): a Leads box no longer caps leads. The main lead holds the
    // one cell; the other four are compact rows under it (the box is four rows taller). Nothing rides in the chip.
    expect([...drawn].sort()).toEqual(leads.map(l => l.paneId).sort())
    expect(m.nodes.find(n => n.agent?.paneId === 'lead-3')?.extraRow).toBeUndefined()
    expect(m.nodes.filter(n => n.extraRow !== undefined)).toHaveLength(4)
    expect(m.groups.find(g => g.leadership)?.slot).toMatchObject({ cols: 1, rows: 1, compact: 4 })
    expect(m.groups.find(g => g.leadership)?.overflow).toBeUndefined()
    expect(m.cappedIn ?? {}).toEqual({})
  })
  it('an all-asleep group with a slot is drawn: its header says how many sleep; without a slot (before Arrange) it stays off the map', () => {
    const s = scene({ runs: [], receipts: [], agents: team('alpha', 'Dev', 2, 'working') })
    const folded = [{ projectId: 'alpha', projectTitle: 'Alpha', group: 'Marketing', count: 25 }]
    expect(model(s, folded).groups.some(g => g.key === 'alpha::Marketing'), 'no slot yet: release268 behaviour').toBe(false)
    s.layout = { ...s.layout, slots: { [G('alpha::Marketing')]: { cols: 1, rows: 1 } } }
    expect(model(s, folded).groups.find(g => g.key === 'alpha::Marketing')).toMatchObject({ asleepOnly: 25, slot: { cols: 1, rows: 1 } })
  })
})

describe('a group with a slot is exactly its slot', () => {
  it('the drawn box equals slotBox for 0, 1, 2, 4 and 9 members', () => {
    const sizes = new Set<string>()
    for (const n of [0, 1, 2, 4, 9]) {
      const s = scene({ runs: [], receipts: [], agents: [...team('alpha', 'Ops', 1, 'working'), ...team('alpha', 'Dev', n, 'idle')] })
      s.layout = { ...s.layout, slots: { [G('alpha::Dev')]: { cols: 2, rows: 2 }, [G('alpha::Ops')]: { cols: 1, rows: 1 } } }
      const folded = n ? [] : [{ projectId: 'alpha', projectTitle: 'Alpha', group: 'Dev', count: 3 }]
      const { model: m, boxes } = mount(s, folded)
      const g = m.groups.find(v => v.key === 'alpha::Dev')!, b = boxes.get(G('alpha::Dev'))!
      expect(box(b), `${n} members`).toEqual(box(slotBox(g.x ?? 0, g.y, { cols: 2, rows: 2 })))
      sizes.add(`${Math.round(b.right - b.left)}×${Math.round(b.bottom - b.top)}`)
    }
    expect([...sizes]).toHaveLength(1)
  })
})

// ------------------------------------------------------------------ churn: his day, in miniature
/** Alpha (Leadership, Dev, Ops, Marketing) with Beta hand-placed 24 px below it and Gamma beside it; then the kinds of
 *  events his fleet had in a day (replay.py): arrivals and departures in a busy group, the last awake agent of a group going
 *  to sleep (its group folds), one waking in an all-asleep group, a burst over capacity, and a restart. */
function day(slotted: boolean) {
  const s = scene({ runs: [], receipts: [], agents: [agent('alpha-lead', 'alpha', 'Lead', 'idle'), ...team('alpha', 'Dev', 3, 'working'), ...team('alpha', 'Ops', 2, 'idle'), ...team('beta', 'Dev', 2), ...team('gamma', 'Dev', 2)] })
  let folded: Folded[] = [{ projectId: 'alpha', projectTitle: 'Alpha', group: 'Marketing', count: 2 }]
  const m0 = mount(s, folded).boxes
  place(s, [P('alpha')], { x: -m0.get(P('alpha'))!.left, y: -m0.get(P('alpha'))!.top })
  if (slotted) giveSlots(s, folded, k => ({ 'alpha::Dev': 4, 'alpha::Ops': 2 }[k] ?? 0))
  const a = mount(s, folded).boxes.get(P('alpha'))!
  place(s, [P('beta')], { x: a.left - m0.get(P('beta'))!.left, y: a.bottom + 24 - m0.get(P('beta'))!.top })
  place(s, [P('gamma')], { x: a.right + 48 - m0.get(P('gamma'))!.left, y: a.top - m0.get(P('gamma'))!.top })
  const start = mount(s, folded)
  const before = { alpha: box(start.boxes.get(P('alpha'))!), beta: start.drawn.get(P('beta'))!, gamma: start.drawn.get(P('gamma'))! }
  const log: string[] = []
  const step = (what: string) => {
    const now = mount(s, folded)
    const alpha = box(now.boxes.get(P('alpha'))!), beta = now.drawn.get(P('beta'))!, gamma = now.drawn.get(P('gamma'))!
    if (alpha.join() !== before.alpha.join()) log.push(`${what}: Alpha ${before.alpha.join()} → ${alpha.join()}`)
    if (Math.abs(beta.y - before.beta.y) > .5 || Math.abs(beta.x - before.beta.x) > .5) log.push(`${what}: Beta moved ${Math.round(beta.y - before.beta.y)} px`)
    if (Math.abs(gamma.y - before.gamma.y) > .5 || Math.abs(gamma.x - before.gamma.x) > .5) log.push(`${what}: Gamma moved`)
  }
  s.agents = [...s.agents, ...team('alpha', 'Dev', 1, 'working', 3)]; step('+1 in Dev')
  s.agents = [...s.agents, ...team('alpha', 'Dev', 4, 'idle', 4)]; step('+4 in Dev (over capacity)')
  s.agents = s.agents.filter(a => !['alpha-Dev-0', 'alpha-Dev-5'].includes(a.paneId!)); step('-2 in Dev')
  s.agents = s.agents.filter(a => !a.paneId!.startsWith('alpha-Ops-')); folded = [...folded, { projectId: 'alpha', projectTitle: 'Alpha', group: 'Ops', count: 2 }]; step('Ops all asleep')
  s.agents = [...s.agents, agent('alpha-Marketing-0', 'alpha', 'Marketing', 'working')]; folded = folded.map(f => f.group === 'Marketing' ? { ...f, count: 1 } : f); step('one wakes in Marketing')
  s.agents = s.agents.map(a => a.projectId === 'alpha' ? { ...a, state: a.state === 'working' ? 'idle' : 'working' } : a); step('states flip')
  s.layout = readLayout(JSON.stringify(s.layout)); step('restart')
  return log
}

describe('churn never changes a slotted project or moves a neighbour', () => {
  it('with slots: no project size change and no move through arrivals, departures, sleep, wake, overflow and a restart', () => {
    expect(day(true)).toEqual([])
  })
  it('without slots (release268): the same day changes Alpha and pushes Beta (what 331 removes)', () => {
    const log = day(false)
    expect(log.some(l => l.includes('Alpha')), log.join('\n')).toBe(true)
    expect(log.some(l => l.includes('Beta moved')), log.join('\n')).toBe(true)
  })
})

// ------------------------------------------------------------------ the first Arrange under 331
describe('the first Arrange gives every group a slot and packs the stale ones into the project', () => {
  it('a hand-placed all-asleep group anchored 3,000 px below its project (BirdBite Marketing) lands inside it; the project stays where it was', () => {
    const s = scene({ runs: [], receipts: [], agents: [agent('bb-lead', 'bb', 'Lead', 'idle'), ...team('bb', 'Ops', 3, 'working'), ...team('bb', 'Marketing', 1, 'idle')] })
    mount(s)
    place(s, [P('bb')], { x: 300, y: 120 })
    mount(s)
    // Marketing was drawn once (it has a saved, hand-placed anchor), then everyone in it went to sleep.
    place(s, [G('bb::Marketing')], { x: 0, y: 3000 })
    s.agents = s.agents.filter(a => !a.paneId!.startsWith('bb-Marketing'))
    const folded = [{ projectId: 'bb', projectTitle: 'Bb', group: 'Marketing', count: 25 }]
    const before = mount(s, folded)
    expect(before.model.groups.some(g => g.key === 'bb::Marketing'), 'hidden before the first Arrange').toBe(false)
    const header0 = before.drawn.get(P('bb'))!
    // Arrange (useHomeLayout withSlots + autoArrange).
    const slots = chooseSlots331(model(s, folded, true), s.layout, () => 0, widthOf)
    const base = releaseStaleGroups({ ...s.layout, slots }, new Set(before.model.groups.filter(g => g.kind === 'group').map(g => G(g.key))))
    expect(base.positions[G('bb::Marketing')].manual, 'the stale group is released').toBe(false)
    s.layout = base
    const arranged = arrangeHomeLayout(model(s, folded, true), s.layout, { width: 1440, height: 900 }, { mode: 'tree', pinned: k => s.layout.positions[k]?.manual === true })
    s.layout = guardProjectWrite(s.layout, arranged.layout, { cause: 'user-arrange', event: 'Arranged', subjects: 'all' }).layout
    const after = mount(s, folded)
    const project = after.boxes.get(P('bb'))!, marketing = after.boxes.get(G('bb::Marketing'))!
    expect(after.model.groups.find(g => g.key === 'bb::Marketing')).toMatchObject({ asleepOnly: 25 })
    expect(marketing.top).toBeGreaterThanOrEqual(project.top)
    expect(marketing.bottom).toBeLessThanOrEqual(project.bottom)
    expect(project.bottom - project.top, 'a few slot rows, not 3,000 px').toBeLessThan(1200)
    expect(after.drawn.get(P('bb')), 'the hand-placed project keeps its place').toEqual(header0)
    // Each group is drawn exactly its slot.
    for (const g of after.model.groups.filter(v => v.kind === 'group')) expect(box(after.boxes.get(G(g.key))!), g.key).toEqual(box(slotBox(g.x ?? 0, g.y, g.slot!)))
  })
})

describe('storage', () => {
  it('slots round-trip through save and read; a document without slots reads without them', () => {
    const store = new Map<string, string>()
    const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } }
    Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true })
    const doc: HomeLayout = { version: 1, positions: {}, slots: { [G('a::Dev')]: { cols: 2, rows: 3, cellW: 300 }, [G('a::Ops')]: { cols: 1, rows: 1 } } }
    expect(saveLayout(doc)).toBe(true)
    expect(readLayout(store.get('hw.home.layout.v1')!).slots).toEqual(doc.slots)
    expect(readLayout(JSON.stringify({ version: 1, positions: {} })).slots).toBeUndefined()
    // Out of range (A2: no count cap, only a bound against corrupt data, SLOT_DIM_MAX) or not a group key: dropped.
    expect(readLayout(JSON.stringify({ version: 1, positions: {}, slots: { [G('a::X')]: { cols: 1001, rows: 1 }, [G('a::Y')]: { cols: 0, rows: 1 }, [P('a')]: { cols: 1, rows: 1 } } })).slots).toEqual({})
    expect(readLayout(JSON.stringify({ version: 1, positions: {}, slots: { [G('a::X')]: { cols: 9, rows: 4 } } })).slots).toEqual({ [G('a::X')]: { cols: 9, rows: 4 } })
  })
})

describe('peaks: the 7-day high of cards drawn at once', () => {
  it('rises only on a new high, forgets days older than a week, and counts a full slot\'s overflow', () => {
    const day0 = new Date(2026, 9, 5, 12).getTime()
    let peaks = notePeaks({}, { 'a::Dev': 3 }, day0)
    expect(notePeaks(peaks, { 'a::Dev': 2 }, day0)).toBe(peaks)
    peaks = notePeaks(peaks, { 'a::Dev': 5 }, day0 + 86_400_000)
    expect(peakOf(peaks, 'a::Dev', day0 + 86_400_000)).toBe(5)
    expect(peakOf(peaks, 'a::Dev', day0 + 9 * 86_400_000)).toBe(0)
    expect(readPeaks(JSON.stringify(peaks))).toEqual(peaks)
    expect(readPeaks('{"a::Dev":{"bad":3}}')).toEqual({})
    const s = scene({ runs: [], receipts: [], agents: team('a', 'Dev', 5) })
    s.layout = { ...s.layout, slots: { [G('a::Dev')]: { cols: 1, rows: 2 } } }
    expect(drawnPerGroup(model(s))['a::Dev']).toBe(5)
    expect(SLOT_ROW).toBeGreaterThan(0)
  })
})
