/** 368 · the compact Arrange, strict (founder, 8 Oct: "I kinda liked the old arrange better though, it made things more
 *  compact"; 9 Oct: "The current arrangement i have sucks". PM ruling 9 Oct, strict: no automatic membership change moves or
 *  resizes a box; only the human does, by a drag, a resize or Arrange).
 *  Arrange packs tight: no reserved cell, a slot is what the group draws now, an all-asleep group takes no room (counted on its
 *  project's ☾ chip). In a project arranged this way, between two Arranges: every box keeps its exact rect through arrivals,
 *  departures, regroups, sleep and wake; a full group keeps its box and pages through its other members in place (the "+N"
 *  in its header, one click); a new group is given a box in free room inside its project, else (A2 r2, PM ruling 4 Dec on 358:
 *  "a new agent must be VISIBLE at once") its project grows at its edge into empty map space, from the same origin, and nothing
 *  else moves; only where it cannot grow does the group wait behind the project's "+N · new group" chip (`placement.grow`).
 *  Through the real map (HomeActivityMap, measured surface). VD_OUT=<file> dumps what each case drew. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { HomeActivityMap } from '../HomeActivityMap'
import { homeMapModel, type HomeAgent } from '../home-map-model'
import { setLayoutJournalSink } from './project-position'
import { layoutDocument } from './layout-store'
import { placement } from './group-slots'

// Each case renders the real map several times: seconds on a loaded machine.
vi.setConfig({ testTimeout: 60_000 })
const NAMES: Record<string, string> = { bb: 'BirdBite', hw: 'HormesisWorkspace', lr: 'LogRaven' }
const a = (paneId: string, projectId: string, group: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title: paneId, projectId, projectName: NAMES[projectId], group, state: 'idle', ...extra })
const lead = (paneId: string, projectId: string) => a(paneId, projectId, 'Lead', { agentIdentity: { name: paneId, role: 'Lead', source: 'user' } as never })
const z = (paneId: string, projectId: string, group: string) => a(paneId, projectId, group, { state: 'asleep', asleep: true } as Partial<HomeAgent>)
/** Live cards. */
const FLEET: HomeAgent[] = [
  lead('bb-lead', 'bb'), a('bb-be-1', 'bb', 'Backend', { state: 'working' }), a('bb-be-2', 'bb', 'Backend'), a('bb-ops', 'bb', 'Ops'), a('bb-test', 'bb', 'Testing'),
  lead('hw-pm', 'hw'), a('hw-test-1', 'hw', 'Testing'), a('hw-test-2', 'hw', 'Testing'), a('hw-lanes', 'hw', 'Lanes'),
  lead('lr-lead', 'lr'),
]
/** Folded sleepers (the owner folds them; the map gets them apart): two all-asleep groups in HW, one in BB, one in LogRaven. */
const ASLEEP: HomeAgent[] = [z('hw-fe-1', 'hw', 'Frontend'), z('hw-fe-2', 'hw', 'Frontend'), z('hw-design', 'hw', 'Design'), z('bb-mkt', 'bb', 'Marketing'), z('lr-infra', 'lr', 'Infra'), z('hw-test-z', 'hw', 'Testing')]
const props = { runs: [], receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const observers: Array<(e: Array<{ contentRect: { width: number; height: number } }>) => void> = []
const journal: string[] = []
let restoreSink: ReturnType<typeof setLayoutJournalSink> | undefined
const W = 1512, H = 900
beforeEach(() => {
  observers.length = 0; localStorage.clear(); journal.length = 0; restoreSink = setLayoutJournalSink(l => journal.push(l))
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON() {} } as DOMRect) : zero.call(this) })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); if (restoreSink) setLayoutJournalSink(restoreSink); placement.grow = true })
/** The chip is where a new group waits when its project cannot grow (an obstacle on each side); with growth off it is reached
 *  directly. The tests of the chip itself use it. */
const chipOnly = () => { placement.grow = false }

type Box = { left: number; top: number; right: number; bottom: number; kind: string; reserve: boolean }
const boxes = (): Record<string, Box> => Object.fromEntries([...document.querySelectorAll('rect.home-container-boundary[data-container-key]')].map(r => { const x = Math.round(+r.getAttribute('x')!), y = Math.round(+r.getAttribute('y')!); return [r.getAttribute('data-container-key')!, { left: x, top: y, right: x + Math.round(+r.getAttribute('width')!), bottom: y + Math.round(+r.getAttribute('height')!), kind: r.getAttribute('data-container-kind')!, reserve: r.hasAttribute('data-reserve-cell') }] }))
const cards = (): Record<string, { x: number; y: number }> => Object.fromEntries([...document.querySelectorAll('[data-home-agent]')].map(e => [e.getAttribute('data-layout-key')!, { x: Math.round(+e.getAttribute('data-world-x')!), y: Math.round(+e.getAttribute('data-world-y')!) }]))
const G = (project: string, group: string) => `header:${JSON.stringify(['group', `${project}::${group}`])}`
const P = (project: string) => `header:${JSON.stringify(['project', project])}`
const card = (paneId: string) => `node:${JSON.stringify(['pane', paneId])}`
const str = (b: Box | undefined) => b ? `${b.left},${b.top},${b.right - b.left},${b.bottom - b.top}` : '—'
const dump = (name: string, data: unknown) => { if (process.env.VD_OUT) writeFileSync(`${process.env.VD_OUT}-${name}.json`, JSON.stringify(data, null, 1)) }

function mount(agents = FLEET, folded = ASLEEP) {
  const view = render(<HomeActivityMap {...props} agents={agents} foldedAgents={folded} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: W, height: H } }]) })
  const draw = (next: HomeAgent[], nextFolded = folded) => view.rerender(<HomeActivityMap {...props} agents={next} foldedAgents={nextFolded} />)
  draw(agents)
  return { view, draw }
}
function arrange(draw: (a: HomeAgent[], f?: HomeAgent[]) => void, agents = FLEET, folded = ASLEEP) {
  fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!)
  draw(agents, folded); journal.length = 0
}

describe('368 · Arrange packs tight', () => {
  it('no reserved cell, no room for an all-asleep group, every group box holds a card, every project hugs its groups', () => {
    const { draw } = mount(); arrange(draw)
    const b = boxes(), c = cards()
    dump('arranged', { boxes: Object.fromEntries(Object.entries(b).map(([k, v]) => [k, str(v)])), cards: c })
    expect(Object.keys(b).filter(k => k.includes('@reserve')), 'no reserved cell').toEqual([])
    expect(document.querySelectorAll('[data-slot-reserve]').length, 'no "asleep · wakes here" slot').toBe(0)
    expect(document.querySelectorAll('[data-slot-strip]').length, 'no "new groups" strip').toBe(0)
    for (const g of ['Frontend', 'Design']) expect(b[G('hw', g)], `${g} (all asleep) is not drawn`).toBeUndefined()
    expect(b[G('bb', 'Marketing')]).toBeUndefined(); expect(b[G('lr', 'Infra')]).toBeUndefined()
    const inside = (k: string) => Object.values(c).filter(p => p.x > b[k].left && p.x < b[k].right && p.y > b[k].top && p.y < b[k].bottom).length
    for (const [k, v] of Object.entries(b)) if (v.kind === 'group') expect(inside(k), `${k} holds a card`).toBeGreaterThan(0)
    // Every project hugs its groups: its bottom and right edges are one padding from its lowest / rightmost group.
    for (const [k, v] of Object.entries(b)) if (v.kind === 'project') {
      const kids = Object.entries(b).filter(([g, gb]) => gb.kind === 'group' && g.includes(`"${JSON.parse(k.slice(7))[1]}::`)).map(([, gb]) => gb)
      expect(v.bottom - Math.max(...kids.map(g => g.bottom)), `${k} bottom`).toBeLessThanOrEqual(24)
      expect(v.right - Math.max(...kids.map(g => g.right)), `${k} right`).toBeLessThanOrEqual(24)
    }
  })

  it('the project ☾ chip counts the groups that are off the map', () => {
    const { draw } = mount(); arrange(draw)
    const chip = [...document.querySelectorAll<HTMLElement>('.home-asleep-chip')].find(e => e.getAttribute('aria-label')?.includes('HormesisWorkspace'))!
    expect(chip, 'HormesisWorkspace has its asleep chip').toBeTruthy()
    expect(chip.getAttribute('data-asleep-groups'), 'Frontend and Design').toBe('2')
    expect(chip.getAttribute('aria-label')).toMatch(/2 groups off the map/)
    expect(chip.textContent).toMatch(/2 groups/)
  })
})


const rects = () => Object.fromEntries(Object.entries(boxes()).map(([k, v]) => [k, str(v)]))
/** Every box of `before` is drawn at exactly the same rect in `after`. `emptied`: groups nobody is in now (a group with no
 *  member is not drawn; its room stays, and it returns to the same rect). */
const same = (before: Record<string, string>, after: Record<string, string>, what: string, emptied: string[] = [], grown: string[] = []) => { for (const [k, v] of Object.entries(before)) { if (emptied.includes(k)) expect(after[k], `${what}: ${k} is not drawn`).toBeUndefined(); else if (grown.includes(k)) expect(grewFrom(v, after[k]), `${what}: ${k} only grows from its origin (${v} → ${after[k]})`).toBe(true); else expect(after[k], `${what}: ${k}`).toBe(v) } }
/** A2 r2: `v` is `f` grown from the same origin (the project a new group made room in), never smaller. */
const grewFrom = (f: string, v: string | undefined) => { if (!v) return false; const [x0, y0, w0, h0] = f.split(',').map(Number), [x1, y1, w1, h1] = v.split(',').map(Number); return x1 === x0 && y1 === y0 && w1 >= w0 && h1 >= h0 }
const awake = (s: HomeAgent) => ({ ...s, state: 'working', asleep: false }) as HomeAgent

describe('368 · strict: between Arranges no box moves or resizes on its own', () => {
  it('a full group keeps its box and pages in place: "+N more" in its header, one click shows the next ones, another returns', () => {
    const { draw } = mount(); arrange(draw)
    const rest = rects(), was = cards(), cellsWas = JSON.stringify(layoutDocument.current.slots)
    const more = [a('bb-be-3', 'bb', 'Backend', { state: 'working' }), a('bb-be-4', 'bb', 'Backend'), a('bb-be-5', 'bb', 'Backend')]
    const fleet = [...FLEET, ...more]
    draw(fleet); draw(fleet)
    same(rest, rects(), 'three more in Backend'); expect(Object.keys(rects()).sort(), 'no new box').toEqual(Object.keys(rest).sort())
    const cells = ['bb-be-1', 'bb-be-2'].map(id => `${was[card(id)].x},${was[card(id)].y}`).sort()
    const drawnIn = () => ['bb-be-1', 'bb-be-2', 'bb-be-3', 'bb-be-4', 'bb-be-5'].filter(id => cards()[card(id)])
    const at = () => drawnIn().map(id => `${cards()[card(id)].x},${cards()[card(id)].y}`).sort()
    // Page 0: the most urgent two (both working ones); every cell holds a card.
    expect(drawnIn().sort(), 'the two working agents first').toEqual(['bb-be-1', 'bb-be-3'])
    expect(at(), 'in the two cells').toEqual(cells)
    expect(cards()[card('bb-be-1')], 'bb-be-1 keeps its cell').toEqual(was[card('bb-be-1')])
    const chip = () => document.querySelector<HTMLElement>(`[data-slot-page="bb::Backend"]`)!
    expect(chip(), 'the chip').toBeTruthy()
    expect(chip().closest('.home-map-group-header'), 'in the header, not in a cell').toBeTruthy()
    // r6 (REVIEW-codex r5 P1): not inside the header's optional metadata, which a small header hides (it was 0 × 0 at his zoom).
    expect(chip().closest('.home-map-group-counts, .home-group-reveal, .home-header-meta'), 'never hidden with the metadata').toBeNull()
    expect(document.querySelectorAll('foreignObject[data-slot-more]').length, 'no chip in a cell').toBe(0)
    expect(chip().textContent).toBe('+3 more')
    const page0 = drawnIn().sort(), saved = JSON.stringify(layoutDocument.current.slots)
    // One click: the next two, in the same two cells; nothing else changes.
    const seenOnPages = new Set(page0)
    fireEvent.click(chip()); draw(fleet)
    for (const id of drawnIn()) seenOnPages.add(id)
    expect(chip().textContent).toBe('2/3')
    expect(drawnIn().filter(id => page0.includes(id)), 'other agents now').toEqual([])
    expect(drawnIn().length).toBe(2); expect(at(), 'the same cells').toEqual(cells)
    same(rest, rects(), 'page 2')
    fireEvent.click(chip()); draw(fleet)
    for (const id of drawnIn()) seenOnPages.add(id)
    // The last page: the one nobody has seen yet (a seen one fills the other cell).
    expect(chip().textContent).toBe('3/3'); expect(at(), 'the same cells').toEqual(cells); same(rest, rects(), 'page 3')
    expect(seenOnPages.size, 'every member was on a page').toBe(5)
    expect(JSON.stringify(layoutDocument.current.slots), 'paging saves nothing').toBe(saved)
    // …and round again: the first page, each card in the cell it had.
    fireEvent.click(chip()); draw(fleet)
    expect(chip().textContent).toBe('+3 more'); expect(drawnIn().sort()).toEqual(page0)
    expect(cards()[card('bb-be-1')]).toEqual(was[card('bb-be-1')])
    // They leave again: the map is as the Arrange left it.
    draw(FLEET); draw(FLEET)
    same(rest, rects(), 'back'); expect(cards()).toEqual(was); expect(chip()).toBeNull()
    expect(cellsWas.length).toBeGreaterThan(2)
  })

  it('an all-asleep group wakes: it is drawn at once, in free room inside its project or where the project grows; no other box changes', () => {
    const { draw } = mount(); arrange(draw)
    const rest = rects()
    const fleet = [...FLEET, awake(ASLEEP[0])], folded = ASLEEP.filter(x => x !== ASLEEP[0])
    draw(fleet, folded); draw(fleet, folded); draw(fleet, folded)
    const now = boxes(), fe = now[G('hw', 'Frontend')], hw = now[P('hw')]
    dump('woken', { rest, now: rects(), slots: layoutDocument.current.slots, journal })
    same(rest, rects(), 'Frontend woke', [], [P('hw')])
    const chip = document.querySelector<HTMLElement>(`[data-unplaced="hw"]`)
    expect(fe, 'A2 r2: a woken group is drawn at once').toBeTruthy()
    if (fe) {
      expect(cards()[card('hw-fe-1')], 'its live agent is a card').toBeTruthy()
      expect(fe.left >= hw.left && fe.right <= hw.right && fe.top >= hw.top && fe.bottom <= hw.bottom, 'inside its project').toBe(true)
      for (const [k, v] of Object.entries(now)) if (v.kind === 'group' && k !== G('hw', 'Frontend')) expect(v.left >= fe.right || v.right <= fe.left || v.top >= fe.bottom || v.bottom <= fe.top, `${k} does not overlap Frontend`).toBe(true)
      expect(chip, 'no chip when it has a box').toBeNull()
    } else {
      expect(chip, 'the project lists it').toBeTruthy(); expect(chip!.textContent).toBe('+1 · 1 new group')
    }
    // It sleeps again, wakes again: the same place (or the same chip), and still nothing else changes.
    const place = fe && str(fe)
    draw(FLEET, ASLEEP); draw(FLEET, ASLEEP); same(rest, rects(), 'asleep again', [], [P('hw')])
    draw(fleet, folded); draw(fleet, folded); same(rest, rects(), 'awake again', [], [P('hw')])
    if (place) expect(str(boxes()[G('hw', 'Frontend')]), 'where it stood').toBe(place)
  })

  it('a new group with no free room inside its project is drawn at once where the project grows, never over or under a sibling; nothing else moves', () => {
    const { draw } = mount(); arrange(draw)
    const rest = rects()
    // Six new groups in LogRaven (one Leads box): there is room for none inside it.
    const news = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Eps', 'Zeta'].map((g, i) => a(`lr-new-${i}`, 'lr', g, { state: 'working' }))
    const fleet = [...FLEET, ...news]
    draw(fleet); draw(fleet); draw(fleet)
    dump('noroom', { rest, now: rects(), slots: layoutDocument.current.slots })
    same(rest, rects(), 'six new groups', [], [P('lr')])
    const lr = boxes()[P('lr')]
    for (const [k, v] of Object.entries(boxes())) if (v.kind === 'group' && k.includes('"lr::')) expect(v.left >= lr.left && v.right <= lr.right && v.top >= lr.top && v.bottom <= lr.bottom, `${k} is inside LogRaven`).toBe(true)
    const placed = news.filter(n => cards()[card(n.paneId!)]).length
    expect(placed, 'A2 r2: the new groups are on the map at once').toBe(6)
    for (const [k, v] of Object.entries(boxes())) for (const [j, u] of Object.entries(boxes())) if (k < j && v.kind === 'group' && u.kind === 'group') expect(v.left >= u.right || v.right <= u.left || v.top >= u.bottom || v.bottom <= u.top, `${k} and ${j} do not overlap`).toBe(true)
    expect(document.querySelector(`[data-unplaced="lr"]`), 'no chip').toBeNull()
    // The next Arrange gives every group its box.
    arrange(draw, fleet); draw(fleet)
    for (const n of news) expect(cards()[card(n.paneId!)], `${n.paneId} is a card after Arrange`).toBeTruthy()
    expect(document.querySelector(`[data-unplaced="lr"]`)).toBeNull()
  })

  it('r6 · a pair is never drawn without its partner on any page; one that cannot fit beside it is listed behind the same chip', () => {
    const pairOf = (id: string, partner: string, p: string) => a(id, p, 'Lead', { spawnedBy: partner, agentIdentity: { name: id, role: 'Codex pair', source: 'automatic' } as never } as Partial<HomeAgent>)
    const model = (page: number, cols: number, agents: HomeAgent[]) => homeMapModel([], agents, [], { now: props.now, slotOf: (k: string) => k === 'lr::@leadership' ? { cols, rows: 1, cellW: 300 } : undefined, compactOf: () => true, slotPage: () => page })
    const drawn = (m: ReturnType<typeof model>) => m.nodes.filter(n => n.kind === 'agent').map(n => n.agent!.paneId!)
    // One cell: the lead on the only page; its pair is listed, never a page of its own.
    const one = [lead('lr-lead', 'lr'), pairOf('lr-pair', 'lr-lead', 'lr')]
    for (const page of [0, 1, 2]) expect(drawn(model(page, 1, one)), `one cell, page ${page}`).toEqual(['lr-lead'])
    const o1 = model(0, 1, one).groups.find(g => g.key === 'lr::@leadership')!.overflow!
    expect([o1.pages, o1.listed, o1.n]).toEqual([1, 1, 1])
    expect(model(0, 1, one).cappedIn?.[card('lr-pair')]).toBe('lr::@leadership::@listed')
    // Two cells, two leads each with a pair. 707 (leads are never hidden, no page of theirs): both leads hold the cells, the pairs have
    // no room and are listed behind the chip; a pair is still never drawn without its partner.
    const two = [lead('lr-lead', 'lr'), pairOf('lr-pair', 'lr-lead', 'lr'), lead('lr-lead-2', 'lr'), pairOf('lr-pair-2', 'lr-lead-2', 'lr')]
    const o2 = model(0, 2, two).groups.find(g => g.key === 'lr::@leadership')!.overflow!
    expect([o2.pages, o2.listed, o2.n]).toEqual([1, 2, 2])
    for (const page of [0, 1]) expect(drawn(model(page, 2, two)).sort(), `two cells, page ${page}`).toEqual(['lr-lead', 'lr-lead-2'])
    // In the map: the one-cell Leads box, the pair arrives after Arrange: the chip lists it in one click.
    const { draw } = mount(); arrange(draw)
    const fleet = [...FLEET, pairOf('lr-pair', 'lr-lead', 'lr')]
    draw(fleet); draw(fleet)
    const chip = document.querySelector<HTMLElement>(`[data-slot-page="lr::@leadership"]`)!
    expect(chip, 'the chip').toBeTruthy(); expect(chip.textContent).toBe('+1 more')
    fireEvent.click(chip)
    expect(document.querySelector('.home-asleep-drawer')?.textContent ?? '').toContain('lr-pair')
    expect(cards()[card('lr-pair')], 'not drawn alone').toBeUndefined()
  })

  // r7 (REVIEW-codex r6 P2; the agent's probe uma368-r6-pages): leads with and without pairs in one Leads box. Every page is
  // visited: a pair is always beside its partner, and every member that fits gets a page (none is `listed`).
  it.each([{ cap: 2, firstPaired: true }, { cap: 4, firstPaired: true }, { cap: 2, firstPaired: false }, { cap: 4, firstPaired: false }, { cap: 6, firstPaired: true }])('r7 · mixed paired and unpaired leads, $cap cells (first lead paired: $firstPaired): 707, leads never paged, pairs in the spare cells beside a drawn partner', ({ cap, firstPaired }) => {
    const pairOf = (id: string, partner: string) => a(id, 'lr', 'Lead', { spawnedBy: partner, agentIdentity: { name: id, role: 'Codex pair', source: 'automatic' } as never } as Partial<HomeAgent>)
    const roster = [lead('l1', 'lr'), pairOf('p1', 'l1'), lead('l2', 'lr'), pairOf('p2', 'l2'), lead('l3', 'lr'), pairOf('p3', 'l3'), lead('l4', 'lr')].filter(x => firstPaired || x.paneId !== 'p1')
    const model = (page: number) => homeMapModel([], roster, [], { now: props.now, slotOf: (k: string) => k === 'lr::@leadership' ? { cols: 2, rows: cap / 2, cellW: 300 } : undefined, compactOf: () => true, slotPage: () => page })
    // 707: the four leads are never hidden and have no pages; a pair is drawn only in a cell the leads leave free, and beside a drawn
    // partner; every other pair is listed behind the chip (nobody is on a page of their own).
    const o = model(0).groups.find(g => g.key === 'lr::@leadership')?.overflow
    const pairs = roster.filter(x => /^p/.test(x.paneId!)), room = Math.max(0, cap - 4)
    for (const page of [0, 1, 2]) {
      const ids = model(page).nodes.filter(n => n.kind === 'agent').map(n => n.agent!.paneId!)
      for (const l of ['l1', 'l2', 'l3', 'l4']) expect(ids, `page ${page}: ${l} is drawn`).toContain(l)
      expect(ids.filter(id => /^p/.test(id)).length, `page ${page}: pairs fill the spare cells only`).toBe(Math.min(room, pairs.length))
      for (const j of [1, 2, 3]) if (ids.includes(`p${j}`)) expect(ids, `page ${page}: p${j} beside its partner`).toContain(`l${j}`)
    }
    expect(o?.listed ?? 0, 'the pairs without a cell are listed').toBe(pairs.length - Math.min(room, pairs.length))
  })

  it('r7 · one lead with two pairs in two cells pages through both pairs; in one cell every lead still gets a page and only the pair is listed', () => {
    const pairOf = (id: string, partner: string) => a(id, 'lr', 'Lead', { spawnedBy: partner, agentIdentity: { name: id, role: 'Codex pair', source: 'automatic' } as never } as Partial<HomeAgent>)
    const run = (cols: number, roster: HomeAgent[]) => {
      const model = (page: number) => homeMapModel([], roster, [], { now: props.now, slotOf: (k: string) => k === 'lr::@leadership' ? { cols, rows: 1, cellW: 300 } : undefined, compactOf: () => true, slotPage: () => page })
      const o = model(0).groups.find(g => g.key === 'lr::@leadership')!.overflow!
      return { o, pages: Array.from({ length: o.pages! }, (_, page) => model(page).nodes.filter(n => n.kind === 'agent').map(n => n.agent!.paneId!)) }
    }
    const twoPairs = run(2, [lead('l1', 'lr'), pairOf('pa', 'l1'), pairOf('pb', 'l1')])
    // 707: no page of its own for a pair: the lead and one pair fill the two cells, the other pair is listed.
    expect(twoPairs.pages).toEqual([['l1', 'pa']]); expect(twoPairs.o.listed).toBe(1)
    // One cell: every lead is drawn (the first in the cell, the others as compact rows); only the pair is listed.
    const oneCell = run(1, [lead('l1', 'lr'), pairOf('p1', 'l1'), lead('l2', 'lr'), lead('l3', 'lr')])
    expect(oneCell.pages.map(x => [...x].sort().join())).toEqual(['l1,l2,l3']); expect(oneCell.o.listed).toBe(1)
  })

  // r8 (REVIEW-codex r7 P2): page building had a 64-page limit; the 66th card of a one-cell box was `listed`, on no page.
  it.each([{ n: 66, cols: 1 }, { n: 200, cols: 1 }, { n: 131, cols: 2 }])('r8 · $n agents in a $cols-cell box: every one has a page, nobody is listed', ({ n, cols }) => {
    const roster = Array.from({ length: n }, (_, i) => a(`w${i}`, 'lr', 'Backend'))
    const model = (page: number) => homeMapModel([], roster, [], { now: props.now, slotOf: (k: string) => k === 'lr::Backend' ? { cols, rows: 1, cellW: 300 } : undefined, compactOf: () => true, slotPage: () => page })
    const o = model(0).groups.find(g => g.key === 'lr::Backend')!.overflow!, seen = new Set<string>()
    expect(o.pages).toBe(Math.ceil(n / cols)); expect(o.listed).toBeUndefined()
    for (let page = 0; page < o.pages!; page++) for (const node of model(page).nodes) if (node.kind === 'agent') seen.add(node.agent!.paneId!)
    expect(seen.size, 'every agent is on a page').toBe(n)
  })

  it('r6 · Arrange on a selected project gives its waiting groups their boxes and changes nothing outside it', () => {
    chipOnly()
    const { draw } = mount(); arrange(draw)
    const news = ['Alpha', 'Beta', 'Gamma'].map((g, i) => a(`lr-new-${i}`, 'lr', g, { state: 'working' }))
    const fleet = [...FLEET, ...news]
    draw(fleet); draw(fleet); draw(fleet)
    const rest = rects(), was = cards()
    expect(news.filter(n => !cards()[card(n.paneId!)]).length, 'some wait behind the chip').toBeGreaterThan(0)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Select and move project LogRaven' }), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!)
    draw(fleet); draw(fleet)
    for (const n of news) expect(cards()[card(n.paneId!)], `${n.paneId} is a card after Arrange LogRaven`).toBeTruthy()
    expect(document.querySelector(`[data-unplaced="lr"]`)).toBeNull()
    for (const [k, v] of Object.entries(rest)) if (!k.includes('"lr')) expect(rects()[k], `${k} outside the selection`).toBe(v)
    for (const [k, v] of Object.entries(was)) if (!k.includes('lr-')) expect(cards()[k], `${k} outside the selection`).toEqual(v)
    // …and from there LogRaven is strict again.
    const arranged = rects()
    const more = [...fleet, a('lr-new-9', 'lr', 'Omega', { state: 'working' }), a('lr-new-10', 'lr', 'Alpha')]
    draw(more); draw(more); same(arranged, rects(), 'after the scoped Arrange')
  })

  it('the project chip is never hidden with the header metadata', () => {
    chipOnly()
    const { draw } = mount(); arrange(draw)
    const fleet = [...FLEET, ...['Alpha', 'Beta', 'Gamma', 'Delta', 'Eps', 'Zeta'].map((g, i) => a(`lr-new-${i}`, 'lr', g, { state: 'working' }))]
    draw(fleet); draw(fleet); draw(fleet)
    const chip = document.querySelector<HTMLElement>(`[data-unplaced="lr"]`)!
    expect(chip.closest('.home-map-project-header'), 'in the project header').toBeTruthy()
    expect(chip.closest('.home-header-meta, .home-map-group-counts'), 'not in its optional metadata').toBeNull()
  })

  it('the project chip lists the waiting agents in one click', () => {
    chipOnly()
    const { draw } = mount(); arrange(draw)
    const news = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Eps', 'Zeta'].map((g, i) => a(`lr-new-${i}`, 'lr', g, { state: 'working' }))
    const fleet = [...FLEET, ...news]
    draw(fleet); draw(fleet); draw(fleet)
    const waiting = news.filter(n => !cards()[card(n.paneId!)])
    expect(waiting.length).toBeGreaterThan(0)
    fireEvent.click(document.querySelector<HTMLElement>(`[data-unplaced="lr"]`)!)
    const listed = document.querySelector('.home-asleep-drawer')?.textContent ?? ''
    for (const n of waiting) expect(listed, `${n.paneId} is listed`).toContain(n.paneId!)
  })

  it('a regroup, a departure and a return, a sleep and a wake: every box keeps its exact rect at each step and at the next unrelated event', () => {
    const { draw } = mount(); arrange(draw)
    const rest = rects()
    const step = (what: string, agents: HomeAgent[], folded = ASLEEP, emptied: string[] = []) => { draw(agents, folded); draw(agents, folded); same(rest, rects(), what, emptied); expect(Object.keys(rects()).filter(k => !rest[k]), `${what}: no new box`).toEqual([]) }
    const regrouped = FLEET.map(x => x.paneId === 'hw-test-1' ? { ...x, group: 'Lanes' } : x)
    step('hw-test-1 → Lanes', regrouped)
    step('then an arrival elsewhere', [...regrouped, a('bb-ops-2', 'bb', 'Ops')])
    step('back to Testing', [...FLEET, a('bb-ops-2', 'bb', 'Ops')])
    step('bb-test leaves (its group empties)', FLEET.filter(x => x.paneId !== 'bb-test'), ASLEEP, [G('bb', 'Testing')])
    step('then an arrival elsewhere', [...FLEET.filter(x => x.paneId !== 'bb-test'), a('hw-lanes-2', 'hw', 'Lanes')], ASLEEP, [G('bb', 'Testing')])
    step('bb-test returns', FLEET)
    const slept = FLEET.filter(x => x.paneId !== 'bb-ops')
    step('bb-ops sleeps', slept, [...ASLEEP, z('bb-ops', 'bb', 'Ops')])
    step('bb-ops wakes', FLEET)
    step('the only agent of a project leaves', FLEET.filter(x => x.paneId !== 'lr-lead'), ASLEEP, [G('lr', '@leadership')])
    step('…and return', FLEET)
    expect(cards()[card('bb-ops')], 'bb-ops is a card again').toBeTruthy()
    expect(journal.filter(l => /drawn|saved/.test(l) && /moved|→/.test(l)), 'nothing journaled as a move').toEqual([])
  })

  it('a project that appears later never moves an arranged one, whatever it then grows by', () => {
    const { draw } = mount(); arrange(draw)
    const rest = rects()
    NAMES.np = 'NewProject'
    let fleet = [...FLEET, lead('np-lead', 'np')]
    draw(fleet); draw(fleet); same(rest, rects(), 'a new project')
    for (let i = 0; i < 8; i++) { fleet = [...fleet, a(`np-${i}`, 'np', `G${i % 4}`, { state: 'working' })]; draw(fleet); draw(fleet); same(rest, rects(), `new project grows (${i})`) }
    const np = boxes()[P('np')]
    for (const [k, v] of Object.entries(boxes())) if (v.kind === 'project' && k !== P('np')) expect(v.left >= np.right || v.right <= np.left || v.top >= np.bottom || v.bottom <= np.top, `${k} is clear of the new project`).toBe(true)
  })

  it('a restart draws the arranged map exactly as it was', () => {
    const { draw, view } = mount(); arrange(draw); draw(FLEET); draw(FLEET)
    const rest = rects(), was = cards()
    view.unmount()
    mount()
    expect(rects()).toEqual(rest); expect(cards()).toEqual(was)
  })
})

/** A seeded night on an arranged map: arrivals (into groups and new groups), departures, regroups, sleep and wake, and a
 *  project that first appears during the night. The oracle has NO allowances: every box keeps the exact rect it was FIRST
 *  drawn at, for as long as it is drawn and whenever it is drawn again (a departed group returns to its rect).
 *  Scope: the boxes of projects arranged under 368. The late project is not arranged (it follows the rules before 368, which
 *  this patch leaves untouched) until `rearrange`: then the human presses Arrange mid-night, the baseline starts over (an
 *  Arrange may move anything) and from there EVERY box on the map is held to it, the late project's too. */
/** `tamper` (a negative control only): rewrites what the soak observes after an event, to prove a change it must catch is caught. */
function night(seed: number, events: number, rearrange = false, tamper?: (event: number, observed: Record<string, string>) => Record<string, string>): string[] {
  let s = seed >>> 0
  const r = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296
  const pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)]
  const { draw } = mount(); arrange(draw)
  let strictAll = false
  const inScope = (k: string) => strictAll || !/\["(project|group)","late(::|")/.test(k)
  const first = new Map<string, string>(Object.entries(rects())), changes: string[] = []
  let live = [...FLEET], asleep = [...ASLEEP], n = 0, regroups = 0
  const GROUPS = ['Backend', 'Ops', 'Testing', 'Lanes', 'Frontend', 'Design', 'Infra', 'Night', 'Docs']
  NAMES.late = 'LateProject'
  for (let i = 0; i < events; i++) {
    if (rearrange && i === Math.floor(events / 2)) { arrange(draw, live, asleep); draw(live, asleep); first.clear(); for (const [k, v] of Object.entries(rects())) first.set(k, v); strictAll = true }
    const waiting = new Set([...document.querySelectorAll('[data-unplaced]')].map(e => e.getAttribute('data-unplaced')))
    const roll = r(), movable = live.filter(x => x.group !== 'Lead')
    let what = '', target: string | undefined
    if (roll < .3) { const p = pick(['bb', 'hw', 'lr', ...(i > events / 4 ? ['late'] : [])]); const x = a(`n${n++}`, p, pick(GROUPS), { state: pick(['working', 'idle']) }); live = [...live, x]; what = `+${x.paneId} ${p}/${x.group}`; target = p }
    else if (roll < .5 && movable.length) { const x = pick(movable); live = live.filter(y => y !== x); what = `-${x.paneId}` }
    else if (roll < .68 && movable.length) { const x = pick(movable), g = pick(GROUPS.filter(k => k !== x.group)); live = live.map(y => y === x ? { ...x, group: g } : y); what = `${x.paneId} → ${g}`; target = x.projectId ?? undefined; regroups++ }
    else if (roll < .84 && movable.length) { const x = pick(movable); live = live.filter(y => y !== x); asleep = [...asleep, { ...x, state: 'asleep', asleep: true } as HomeAgent]; what = `${x.paneId} sleeps` }
    else if (asleep.length) { const x = pick(asleep); asleep = asleep.filter(y => y !== x); live = [...live, awake(x)]; what = `${x.paneId} wakes`; target = x.projectId ?? undefined }
    else continue
    const before = rects()
    draw(live, asleep); draw(live, asleep)
    const observed = tamper ? tamper(i, rects()) : rects()
    // A2 r2 (PM ruling 4 Dec on 358): a project may grow from the same origin only when it RECEIVES a newly placed group: the
    // project of this event's arrival, regroup or wake, or one whose group waited behind its chip, and a group box of it
    // appeared in this event. The one allowance (r3, Codex r2 FAIL 2: it was every project at any arrival); the grown rect is
    // held from then on. Every other project is checked exactly.
    const placedIn = (id: string) => Object.keys(observed).some(k => k.startsWith(`header:["group","${id}::`) && !(k in before))
    const grows = (k: string, f: string, v: string) => { if (!k.startsWith('header:["project"')) return false; const id = String(JSON.parse(k.slice(7))[1]); return (id === target || waiting.has(id)) && placedIn(id) && grewFrom(f, v) }
    for (const [k, v] of Object.entries(observed)) { if (!inScope(k)) continue; const f = first.get(k); if (f === undefined || f !== v && grows(k, f, v)) first.set(k, v); else if (f !== v) changes.push(`seed ${seed} event ${i} (${what}): ${k} ${f} → ${v}`) }
  }
  if (process.env.VD_OUT) writeFileSync(`${process.env.VD_OUT}-night-${seed}${rearrange ? '-rearranged' : ''}.json`, JSON.stringify({ events, regroups, boxes: first.size, changes }, null, 1))
  return changes
}
describe('368 · strict: a night of churn on an arranged map', () => {
  it.each([1, 2, 3, 4])('seed %i, 60 events: zero boxes of the arranged projects moved or resized, but a project growing for a group that appears', seed => {
    expect(night(seed, 60).slice(0, 8)).toEqual([])
  }, 240_000)
  it.each([5, 6, 7, 8])('seed %i, 80 events, Arrange pressed again mid-night: from there zero boxes moved or resized on the whole map, but a project growing for a group that appears', seed => {
    expect(night(seed, 80, true).slice(0, 8)).toEqual([])
  }, 240_000)
  // A2 r3 (Codex r2 FAIL 2, its control): BirdBite 100 px wider from the first event (+n0 hw/Frontend), with no group placed in
  // BirdBite. It was let through for all 60 events; it is caught at the first.
  it('negative control: a project that receives no new group never grows, whatever else arrives', () => {
    const bb = P('bb')
    const changes = night(1, 60, false, (_i, o) => { const [x, y, w, h] = o[bb].split(',').map(Number); return { ...o, [bb]: `${x},${y},${w + 100},${h}` } })
    expect(changes[0], 'caught at the first event').toMatch(/^seed 1 event 0 \(\+n0 hw\/Frontend\): header:\["project","bb"\]/)
  }, 240_000)
})

describe('368 item 8 · Arrange frames every project', () => {
  it('a fleet shaped like his (one big project, one medium, eight small, asleep groups): after Arrange every project is wholly in view at a readable zoom', () => {
    const ids = ['big', 'mid', ...Array.from({ length: 8 }, (_, i) => `s${i}`)]
    for (const id of ids) NAMES[id] = `Project ${id}`
    const fleet = [
      lead('big-l1', 'big'), lead('big-l2', 'big'), lead('big-l3', 'big'), lead('big-l4', 'big'), ...['Backend', 'Backend', 'Backend', 'Ops', 'Research', 'Testing'].map((g, i) => a(`big-${i}`, 'big', g)),
      lead('mid-l1', 'mid'), lead('mid-l2', 'mid'), a('mid-1', 'mid', 'Testing'), a('mid-2', 'mid', 'Testing'),
      ...ids.slice(2).map(id => lead(`${id}-lead`, id)),
    ]
    const asleep = [...['Frontend', 'Design', 'Infra', 'Marketing', 'Lanes', 'Release'].flatMap(g => [z(`mid-z-${g}`, 'mid', g), z(`big-z-${g}`, 'big', g)]), ...ids.slice(2).map(id => z(`${id}-z`, id, 'Research'))]
    const { draw } = mount(fleet, asleep); arrange(draw, fleet, asleep); draw(fleet, asleep)
    const [vx, vy, vw, vh] = document.querySelector('[aria-label="Workspace activity map"]')!.getAttribute('viewBox')!.split(/\s+/).map(Number)
    const projects = Object.entries(boxes()).filter(([, v]) => v.kind === 'project')
    expect(projects.length).toBe(10)
    for (const [k, v] of projects) expect(v.left >= vx - 1 && v.right <= vx + vw + 1 && v.top >= vy - 1 && v.bottom <= vy + vh + 1, `${k} ${str(v)} is wholly inside the view ${[vx, vy, vw, vh].map(Math.round)}`).toBe(true)
    expect(W / vw, 'cards stay readable (the arrange floor)').toBeGreaterThanOrEqual(.4)
  })
})

describe('368 item 9 · a project box can be resized, and stops at its content', () => {
  it('every unselected project shows a resize corner; dragging it out grows the box, dragging it in stops at the content, and the size is saved', () => {
    const { draw, view } = mount(); arrange(draw)
    const hug = boxes()[P('lr')]
    const corner = () => document.querySelector<SVGGElement>(`.home-container-corner[data-container-key='${P('lr')}']`)!
    for (const p of ['bb', 'hw', 'lr']) expect(document.querySelector(`.home-container-corner[data-container-key='${P(p)}']`), `${p} has its corner`).toBeTruthy()
    const svg = () => document.querySelector<SVGSVGElement>('[aria-label="Workspace activity map"]')!
    const zoom = () => W / +svg().getAttribute('viewBox')!.split(/\s+/)[2]
    const dragCorner = (dx: number, dy: number) => {
      fireEvent.pointerDown(corner() ?? document.querySelector(`.home-container-grip-glyph[data-handle='se'][data-container-key='${P('lr')}']`)!, { pointerId: 1, button: 0, clientX: 400, clientY: 400 })
      fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 400 + dx * zoom() / 2, clientY: 400 + dy * zoom() / 2 })
      fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 400 + dx * zoom(), clientY: 400 + dy * zoom() })
      fireEvent.pointerUp(svg(), { pointerId: 1 })
      draw(FLEET)
    }
    dragCorner(120, 90)
    const grown = boxes()[P('lr')]
    expect([grown.left, grown.top], 'its origin stays').toEqual([hug.left, hug.top])
    expect([grown.right - hug.right, grown.bottom - hug.bottom], 'it follows the pointer').toEqual([120, 90])
    dragCorner(-900, -900)
    const shrunk = boxes()[P('lr')]
    // It stops at its content (a hand resize may sit a few px tighter than Arrange's padding, never inside a group).
    const kid = boxes()[G('lr', '@leadership')]
    expect([shrunk.left, shrunk.top], 'its origin stays').toEqual([hug.left, hug.top])
    expect(shrunk.right >= kid.right && shrunk.bottom >= kid.bottom, 'its group is still inside it').toBe(true)
    expect([hug.right - shrunk.right, hug.bottom - shrunk.bottom].every(d => d >= 0 && d <= 12), `it stops at its content (${str(shrunk)} against Arrange's ${str(hug)})`).toBe(true)
    // Saved: a restart draws the size the human gave it.
    dragCorner(60, 40)
    const sized = str(boxes()[P('lr')])
    view.unmount()
    mount()
    expect(str(boxes()[P('lr')]), 'kept across a restart').toBe(sized)
  })
})
