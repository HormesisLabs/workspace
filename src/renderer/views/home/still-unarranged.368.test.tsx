/** 368b (items 5-7, PM 9 Oct): the strict rule for maps NOT arranged under 368. Between human actions no box moves or resizes on
 *  its own: on a map arranged before 368 (reserved cell, peaks), and for a project that first appears after an Arrange. (A map
 *  NEVER arranged is not held: see below.) The oracle has no allowances: every box keeps the rect it was FIRST drawn at,
 *  through departures and returns. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { HomeActivityMap } from '../HomeActivityMap'
import { type HomeAgent } from '../home-map-model'
import { setLayoutJournalSink } from './project-position'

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
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); if (restoreSink) setLayoutJournalSink(restoreSink) })

type Box = { left: number; top: number; right: number; bottom: number; kind: string; reserve: boolean }
const boxes = (): Record<string, Box> => Object.fromEntries([...document.querySelectorAll('rect.home-container-boundary[data-container-key]')].map(r => { const x = Math.round(+r.getAttribute('x')!), y = Math.round(+r.getAttribute('y')!); return [r.getAttribute('data-container-key')!, { left: x, top: y, right: x + Math.round(+r.getAttribute('width')!), bottom: y + Math.round(+r.getAttribute('height')!), kind: r.getAttribute('data-container-kind')!, reserve: r.hasAttribute('data-reserve-cell') }] }))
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
const rects = () => Object.fromEntries(Object.entries(boxes()).map(([k, v]) => [k, str(v)]))
const awake = (s: HomeAgent) => ({ ...s, state: 'working', asleep: false }) as HomeAgent
import { arrangeBefore368 } from './legacy-slots.331.fixture'
import { arrangeSeam, placement, slotBox } from './group-slots'
import { HOME_LAYOUT_KEY, headerLayoutKey } from '../home-layout'
import { withPlacedGroups, withStaleGroupsPlaced } from '../home-layout-engine'
import { editSignature } from './geometry-document'

type Mode = 'legacy' | 'late'
function night(mode: Mode, seed: number, events: number): string[] {
  let s = seed >>> 0
  const r = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296
  const pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)]
  const { draw } = mount()
  if (mode === 'legacy') { arrangeBefore368(); arrange(draw); delete arrangeSeam.before368 }
  if (mode === 'late') arrange(draw)
  draw(FLEET); draw(FLEET)
  const first = new Map<string, string>(Object.entries(rects())), changes: string[] = []
  let live = [...FLEET], asleep = [...ASLEEP], n = 0
  const GROUPS = ['Backend', 'Ops', 'Testing', 'Lanes', 'Frontend', 'Design', 'Infra', 'Night', 'Docs']
  NAMES.late = 'LateProject'
  for (let i = 0; i < events; i++) {
    const roll = r(), movable = live.filter(x => x.group !== 'Lead')
    let what = ''
    if (roll < .3) { const p = pick(['bb', 'hw', 'lr', ...(i > events / 4 ? ['late'] : [])]); const x = a(`n${n++}`, p, pick(GROUPS), { state: pick(['working', 'idle']) }); live = [...live, x]; what = `+${x.paneId} ${p}/${x.group}` }
    else if (roll < .5 && movable.length) { const x = pick(movable); live = live.filter(y => y !== x); what = `-${x.paneId}` }
    else if (roll < .68 && movable.length) { const x = pick(movable), g = pick(GROUPS.filter(k => k !== x.group)); live = live.map(y => y === x ? { ...x, group: g } : y); what = `${x.paneId} → ${g}` }
    else if (roll < .84 && movable.length) { const x = pick(movable); live = live.filter(y => y !== x); asleep = [...asleep, { ...x, state: 'asleep', asleep: true } as HomeAgent]; what = `${x.paneId} sleeps` }
    else if (asleep.length) { const x = pick(asleep); asleep = asleep.filter(y => y !== x); live = [...live, awake(x)]; what = `${x.paneId} wakes` }
    else continue
    draw(live, asleep); draw(live, asleep)
    // A2 r2 (358, PM ruling 4 Dec: a new agent is visible at once): a project with no free room GROWS for a group that
    // arrives (`placement.grow`): same origin, never smaller, only on an event that can bring a group. Anything else that
    // changes, every group and card box included, is still a change.
    const grows = (k: string, f: string, v: string) => { const [x0, y0, w0, h0] = f.split(',').map(Number), [x1, y1, w1, h1] = v.split(',').map(Number)
      return k.startsWith('header:["project"') && /^\+|→|wakes/.test(what) && x1 === x0 && y1 === y0 && w1 >= w0 && h1 >= h0 }
    for (const [k, v] of Object.entries(rects())) { const f = first.get(k); if (f === undefined || f !== v && grows(k, f, v)) first.set(k, v); else if (f !== v) changes.push(`${mode} seed ${seed} event ${i} (${what}): ${k} ${f} → ${v}`) }
  }
  dump(`still-${mode}-${seed}`, { events, boxes: first.size, changes })
  return changes
}
describe('368b · a night of churn on a map not arranged under 368: zero boxes moved or resized, but a project growing for a group that arrives', () => {
  // A map NEVER arranged (a first run, or one saved before any Arrange) is not held: it stays loose until its first Arrange
  // (the agent, 9 Oct: not the founder's map; said plainly in DELIVERY). Holding a first run changed resize, Add agent and fit
  // for every new map (27 existing tests), so it is not in this patch.
  it.each([1, 2])('arranged before 368 (reserved cell), seed %i', seed => { expect(night('legacy', seed, 60).slice(0, 8)).toEqual([]) }, 240_000)
  it.each([1, 2])('arranged under 368, a project appears later, seed %i: its boxes too', seed => { expect(night('late', seed, 60).slice(0, 8)).toEqual([]) }, 240_000)
})

/** A new project growing from one lead to three worker groups (the founder's pick, card "new groups: chip or grow"). */
describe('368b · a new project gets worker groups', () => {
  afterEach(() => { placement.grow = true })
  const grow = (draw: (a: HomeAgent[]) => void) => {
    NAMES.np = 'NewProject'
    let fleet = [...FLEET, lead('np-lead', 'np')]
    draw(fleet); draw(fleet)
    const rest = rects()
    for (const g of ['Backend', 'Frontend', 'Testing']) { fleet = [...fleet, a(`np-${g}`, 'np', g, { state: 'working' })]; draw(fleet); draw(fleet) }
    return { rest, now: rects() }
  }
  const NP = `header:${JSON.stringify(['project', 'np'])}`
  const xywh = (v: string) => v.split(',').map(Number)
  it('grow off: they wait behind the project chip; no box on the map changes, the new project\'s included', () => {
    // (Grow is on since A2 r2, 358: the PM ruled a new agent visible at once. The switch still holds this rule.)
    placement.grow = false
    const { draw } = mount(); arrange(draw)
    const { rest, now } = grow(draw)
    expect(now).toEqual(rest)
    expect(document.querySelector('[data-unplaced="np"]')?.textContent).toMatch(/^\+3/)
    // It was put just under the lowest project (held from birth, nothing closes it up later), not at its raw first anchor.
    const all = boxes(), np = all[NP], lowest = Math.max(...Object.entries(all).filter(([k, v]) => v.kind === 'project' && k !== NP).map(([, v]) => v.bottom))
    expect(np.top - lowest, 'one gap under the lowest project').toBeGreaterThanOrEqual(0)
    expect(np.top - lowest, 'one gap under the lowest project').toBeLessThanOrEqual(60)
  })
  it('grow (the default): the project box grows down or right into empty space; its origin stays and no other box moves or resizes', () => {
    const { draw } = mount(); arrange(draw)
    const { rest, now } = grow(draw)
    for (const [k, v] of Object.entries(rest)) if (k !== NP) expect(now[k], k).toBe(v)
    const [x0, y0, w0, h0] = xywh(rest[NP]), [x1, y1, w1, h1] = xywh(now[NP])
    expect([x1, y1]).toEqual([x0, y0]); expect(w1 >= w0 && h1 >= h0 && w1 * h1 > w0 * h0, 'it grew').toBe(true)
    const drawn = Object.keys(now).filter(k => k.includes('"np::') && !rest[k])
    expect(drawn.length, 'new groups drawn').toBeGreaterThan(0)
    for (const k of drawn) expect(xywh(now[k])[0], `${k} in line with Leads`).toBe(xywh(now[`header:${JSON.stringify(['group', 'np::@leadership'])}`])[0])
    // Clear of every other project.
    const all = boxes(), np = all[NP]
    for (const [k, v] of Object.entries(all)) if (v.kind === 'project' && k !== NP) expect(v.left >= np.right || v.right <= np.left || v.top >= np.bottom || v.bottom <= np.top, `${k} clear of the grown project`).toBe(true)
    // Held afterwards: an unrelated event changes nothing.
    const after = rects()
    const more = [...FLEET, lead('np-lead', 'np'), ...['Backend', 'Frontend', 'Testing'].map(g => a(`np-${g}`, 'np', g, { state: 'working' })), a('bb-x', 'bb', 'Ops')]
    draw(more); draw(more)
    expect(rects()).toEqual(after)
  })
})

/** r2: the cases the agent's review of r1 found (b1/REVIEW-codex.md), and the first frame of a saved pre-368 map. */
describe('368b r2 · held maps through absences, stale anchors and births', () => {
  afterEach(() => { placement.grow = true; delete arrangeSeam.before368 })
  const legacy = () => { const m = mount(); arrangeBefore368(); arrange(m.draw); delete arrangeSeam.before368; m.draw(FLEET); m.draw(FLEET); return m }
  const compact = () => { const m = mount(); arrange(m.draw); m.draw(FLEET); return m }
  const moved = (was: Record<string, string>, now: Record<string, string>, except?: string) => Object.entries(was).filter(([k, v]) => k !== except && now[k] !== undefined && now[k] !== v).map(([k, v]) => `${k} ${v} → ${now[k]}`)
  const P = (id: string) => headerLayoutKey('project', id), G = (id: string) => headerLayoutKey('group', id)
  /** Every x / y / width / height React commits to a box, in order. A render in a test flushes effects, so the DOM after it
   *  is already a settled frame; the first COMMIT is what a browser paints first (r3, the agent REVIEW b2 P1-1). */
  const commitsOf = () => {
    const all: Array<{ el: Element; name: string; value: string }> = [], set = Element.prototype.setAttribute
    vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name: string, value: string) { if (this.tagName === 'rect' && ['x', 'y', 'width', 'height'].includes(name)) all.push({ el: this, name, value: String(value) }); return set.call(this, name, value) })
    /** Per container key: the distinct rects committed, first to last ("x,y,w,h"; a value not yet set is "?"). */
    return (): Record<string, string[]> => {
      const now = new Map<Element, Record<string, string>>(), seen: Record<string, string[]> = {}
      for (const c of all) {
        const key = c.el.getAttribute('data-container-key'); if (!key || !c.el.classList.contains('home-container-boundary')) continue
        const r = now.get(c.el) ?? {}; r[c.name] = String(Math.round(+c.value)); now.set(c.el, r)
        if (['x', 'y', 'width', 'height'].some(n => r[n] === undefined)) continue
        const v = `${r.x},${r.y},${r.width},${r.height}`; if ((seen[key] ??= []).at(-1) !== v) seen[key].push(v)
      }
      return seen
    }
  }

  it.each([['arranged before 368', legacy], ['arranged under 368', compact]] as const)('P1-1 %s: the whole roster leaves, then a new project appears and gets eight groups: it keeps the origin of its first frame and only grows', (_name, start) => {
    const { draw } = start()
    draw([], [])
    NAMES.alone = 'Alone'
    const one = a('alone-0', 'alone', 'Dev', { state: 'working' })
    draw([one], [])
    const first = rects()
    expect(Object.keys(first).some(k => k === P('alone')), 'the newcomer is drawn').toBe(true)
    const more = Array.from({ length: 8 }, (_, i) => a(`alone-${i + 1}`, 'alone', `Group ${i}`, { state: 'working' }))
    draw([one, ...more], []); draw([one, ...more], [])
    // A2 r2 (358, PM ruling: a new agent is visible at once): its box grows from its first frame's origin for the groups
    // that do not fit (`placement.grow`); every other box is where it was.
    const now = rects(), [x0, y0, w0, h0] = first[P('alone')].split(',').map(Number), [x1, y1, w1, h1] = now[P('alone')].split(',').map(Number)
    expect(moved(first, now, P('alone'))).toEqual([])
    expect([x1, y1], 'its origin stays').toEqual([x0, y0]); expect(w1 >= w0 && h1 >= h0, 'it never shrinks').toBe(true)
  })

  it.each([['arranged before 368', legacy], ['arranged under 368', compact]] as const)('P1-2 %s: a held project that leaves and comes back, alone or with the whole map, is drawn in the box it had', (_name, start) => {
    const { draw } = start()
    // HW holds more room than it shows: two of its groups left (their room stays), so its box is bigger than its content.
    const fewer = FLEET.filter(x => !(x.projectId === 'hw' && (x.group === 'Testing' || x.group === 'Lanes'))), sleepers = ASLEEP.filter(x => x.paneId !== 'hw-test-z')
    draw(fewer, sleepers); draw(fewer, sleepers)
    const before = rects()
    draw(fewer.filter(x => x.projectId !== 'hw'), sleepers.filter(x => x.projectId !== 'hw')); draw(fewer, sleepers)
    expect(moved(before, rects()), 'one project left and returned').toEqual([])
    expect(Object.keys(rects()).sort()).toEqual(Object.keys(before).sort())
    draw([], []); draw(fewer, sleepers)
    expect(moved(before, rects()), 'the whole map left and returned').toEqual([])
  })

  it('P1-3: an all-asleep group with a stale anchor that was never in the saved picture is put back alone: no drawn box moves or resizes', () => {
    const m = legacy(), before = rects(); m.view.unmount()
    const saved = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!), key = G('bb::Marketing')
    expect(saved.positions[key] && saved.slots[key], 'the sleeping group has a slot and an anchor').toBeTruthy()
    saved.positions[key].y += 3000; saved.positions[key].manual = false; delete saved.positions[key].arrival
    saved.geometry.containers = saved.geometry.containers.filter((c: { key: string }) => c.key !== key)
    delete saved.geometry.groups[key]; if (saved.geometry.ghosts) { delete saved.geometry.ghosts.containers[key]; delete saved.geometry.ghosts.headers[key] }
    saved.geometry.edits = editSignature(saved)
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(saved))
    const r = mount(), more = [...FLEET, a('trigger', 'bb', 'Backend', { state: 'working' })]
    expect(moved(before, rects(), key), 'on restore').toEqual([])
    r.draw(more); r.draw(more)
    expect(moved(before, rects(), key), 'after one arrival').toEqual([])
  })

  it.each([['with an ordinary arrival in the same pass', true], ['with the same roster', false]] as const)('P1 (r3): a stale sleeper with NO room, %s: it waits in the reserved cell, no saved box moves or resizes, on any commit', (_name, arrival) => {
    const m = legacy(), before = rects(); m.view.unmount()
    const saved = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!), key = G('lr::Infra')
    expect(saved.positions[key] && saved.slots[key], 'the sleeping group has a slot and an anchor').toBeTruthy()
    // A slot far too big for its project, a stale anchor 3,000 px below, and never in the saved picture.
    saved.slots[key] = { ...saved.slots[key], cols: 2, rows: 3, cellW: 360 }; delete saved.slots[key].cells
    saved.positions[key].y += 3000; saved.positions[key].manual = false; delete saved.positions[key].arrival
    saved.geometry.containers = saved.geometry.containers.filter((c: { key: string }) => c.key !== key)
    delete saved.geometry.groups[key]; if (saved.geometry.ghosts) { delete saved.geometry.ghosts.containers[key]; delete saved.geometry.ghosts.headers[key] }
    saved.geometry.edits = editSignature(saved)
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(saved))
    const more = arrival ? [...FLEET, a('arrival', 'bb', 'Backend', { state: 'working' })] : FLEET, committed = commitsOf()
    const r = mount(more)
    expect(moved(before, rects(), key), 'restored').toEqual([])
    // Where it waits: the project's reserved cell (room the project kept for a group without a slot; 331), from the first frame.
    // It is inside its project's saved box and over no other group of it.
    const cell = rects()[key], all = boxes(), at = all[key], project = all[P('lr')]
    expect(cell, 'the sleeper is drawn').toBeDefined()
    expect(at.left >= project.left && at.top >= project.top && at.right <= project.right && at.bottom <= project.bottom, `inside LogRaven: ${cell} in ${before[P('lr')]}`).toBe(true)
    for (const [k, v] of Object.entries(all)) if (k !== key && v.kind === 'group' && k.includes('"lr::')) expect(v.left >= at.right || v.right <= at.left || v.top >= at.bottom || v.bottom <= at.top, `clear of ${k}`).toBe(true)
    r.draw(more); r.draw(FLEET); r.draw(more)
    expect(moved(before, rects(), key), 'later frames').toEqual([])
    expect(rects()[key], 'and stays there').toBe(cell)
    expect(committed()[key], 'never committed anywhere else').toEqual([cell])
    expect(Object.entries(committed()).filter(([k, v]) => k !== key && before[k] !== undefined && v.some(x => x !== before[k])).map(([k, v]) => `${k} saved ${before[k]}, committed ${v.join(' then ')}`), 'every commit').toEqual([])
  })

  it.each([['arranged before 368', legacy], ['arranged under 368', compact]] as const)('P1 (r4) %s: a drawn group leaves, the app reloads while it is away, it returns: its box, slot and cards are back where they were', (_name, start) => {
    const m = start(), before = rects(), cards = () => Object.fromEntries([...document.querySelectorAll('[data-home-agent]')].map(e => [e.getAttribute('data-layout-key')!, `${e.getAttribute('data-world-x')},${e.getAttribute('data-world-y')}`]))
    const cardsBefore = cards(), key = G('bb::Backend'), away = FLEET.filter(x => !(x.projectId === 'bb' && x.group === 'Backend'))
    expect(before[key], 'Backend is drawn').toBeDefined()
    m.draw(away); m.draw(away)
    expect(moved(before, rects()), 'while it is away').toEqual([])
    m.view.unmount()
    const saved = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!)
    expect(saved.slots[key], 'its slot is in the saved document').toBeDefined()
    const committed = commitsOf(), r = mount(away)
    expect(moved(before, rects()), 'reloaded without it').toEqual([])
    r.draw(FLEET); r.draw(FLEET)
    expect(rects()[key], 'its box is back').toBe(before[key])
    expect(moved(before, rects()), 'after it returned').toEqual([])
    expect(cards(), 'its cards too').toEqual(cardsBefore)
    expect(Object.entries(committed()).filter(([k, v]) => before[k] !== undefined && v.some(x => x !== before[k])).map(([k, v]) => `${k} saved ${before[k]}, committed ${v.join(' then ')}`), 'every commit').toEqual([])
  })

  it.each([['arranged before 368', false, legacy], ['arranged under 368', false, compact], ['arranged before 368', true, legacy], ['arranged under 368', true, compact]] as const)('P1 (r5) %s: a drawn group leaves and returns with all its members ASLEEP (a new project in the same update: %s): its box is back, no saved box moves', (_name, withProject, start) => {
    const m = start(), before = rects(), key = G('bb::Backend')
    const members = FLEET.filter(x => x.projectId === 'bb' && x.group === 'Backend'), away = FLEET.filter(x => !members.includes(x))
    const asleepNow = [...ASLEEP, ...members.map(x => ({ ...x, state: 'asleep', asleep: true }) as HomeAgent)]
    expect(before[key], 'Backend is drawn').toBeDefined()
    m.draw(away); m.draw(away)
    expect(moved(before, rects()), 'while it is away').toEqual([])
    // It returns entirely asleep (no card is added: the membership signature stays the same), alone or with a newborn project.
    NAMES.co = 'CoArrival'
    const live = withProject ? [...away, lead('co-lead', 'co'), a('co-a', 'co', 'Dev', { state: 'working' })] : away
    m.draw(live, asleepNow); m.draw(live, asleepNow)
    expect(rects()[key], 'its box is back').toBe(before[key])
    expect(moved(before, rects()), 'no saved box moved').toEqual([])
    if (withProject) expect(rects()[P('co')], 'the new project is drawn').toBeDefined()
    m.draw(live, asleepNow); m.draw(FLEET, ASLEEP); m.draw(FLEET, ASLEEP)
    expect(moved(before, rects()), 'and after it wakes').toEqual([])
  })

  it('P1 (r4), the rule itself: at load a group that was drawn and left (a ghost of the current picture) keeps its slot and anchor even where its saved place is not clear; one never drawn does not', () => {
    // A held pre-368 project (it has its reserved cell) with one drawn group and one group away, 4 px too close to it: the
    // founder's BirdBite Backend against Leads. No free room anywhere else in the project.
    const old = { cols: 1, rows: 1, cellW: 200 }, oldBox = slotBox(8, 46, old)
    const positions = { [P('A')]: { x: 20, y: 12, parents: [], manual: false }, [G('A::Old')]: { x: 8, y: 46, parents: [P('A')], manual: false }, [G('A::Away')]: { x: 8, y: oldBox.bottom + 16, parents: [P('A')], manual: false } }
    const slots = { [G('A::Old')]: old, [G('A::Away')]: { cols: 1, rows: 1, cellW: 200 }, [G('A::@reserve')]: { cols: 1, rows: 1, cellW: 200 } }
    const awayBox = slotBox(8, oldBox.bottom + 16, slots[G('A::Away')])
    const project = { key: P('A'), kind: 'project', projectKey: 'A', left: oldBox.left - 12, top: oldBox.top - 30, right: oldBox.right + 12, bottom: awayBox.bottom + 12 }
    const make = (ghost: boolean) => {
      const layout = { version: 1, positions, slots, geometry: { containers: [project, { key: G('A::Old'), kind: 'group', projectKey: 'A', ...oldBox }], groups: {}, nodes: {}, regions: {}, ...(ghost ? { ghosts: { nodes: {}, headers: {}, containers: { [G('A::Away')]: { ...awayBox, kind: 'group', projectKey: 'A' } } } } : {}) } } as never as Parameters<typeof withStaleGroupsPlaced>[1]
      layout.geometry!.edits = editSignature(layout)
      return layout
    }
    expect(awayBox.top - oldBox.bottom, 'closer than the group gap').toBeLessThan(12)
    const ghost = make(true)
    expect(withStaleGroupsPlaced(undefined, ghost), 'a ghost is left exactly as it is').toBe(ghost)
    // r5 (the agent REVIEW b4 P1-2): …also when the picture's signature is NOT current. A project born in the same pass adds
    // slots, which changes the signature; r4 then moved the ghost under the project's lowest group (Backend 2,096 px, with
    // 13 other saved boxes). And with a model: the group back on the map, every member asleep.
    const unsigned = { ...ghost, geometry: { ...ghost.geometry!, edits: 'not current' } } as typeof ghost
    expect(withStaleGroupsPlaced(undefined, unsigned), 'a ghost of a picture that is no longer signed').toBe(unsigned)
    const asleepBack = { groups: [{ kind: 'group', key: 'A::Away', projectKey: 'A', asleepOnly: 3 }] } as never as Parameters<typeof withStaleGroupsPlaced>[0]
    expect(withStaleGroupsPlaced(asleepBack, unsigned), 'returning all asleep, in the membership pass').toBe(unsigned)
    // The control: the same document where that group was never drawn. It is the one that may be placed, or wait.
    const never = make(false), after = withStaleGroupsPlaced(undefined, never)
    expect(after.slots![G('A::Away')] === undefined || after.positions[G('A::Away')].y !== never.positions[G('A::Away')].y, 'a never-drawn group at that place is dealt with').toBe(true)
  })

  it('item 6 on a map arranged before 368: a project saved while drawn away from its anchor (pushed down by a neighbour) is drawn where the picture has it', () => {
    const m = legacy(), before = rects(); m.view.unmount()
    const saved = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!), hw = P('hw')
    // What the app before 368b left: the anchors 700 px above where the project was drawn (the push lived in the settle only).
    for (const [k, e] of Object.entries(saved.positions as Record<string, { y: number; parents: string[] }>)) if (k === hw || e.parents[0] === hw) e.y -= 700
    saved.geometry.edits = editSignature(saved)
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(saved))
    // The roster at launch is never the roster of the last save: the picture is not simply restored, it is laid out again.
    const more = [...FLEET, a('later', 'bb', 'Backend', { state: 'working' })]
    const committed = commitsOf()
    const r = mount(more)
    expect(moved(before, rects()), 'first settled frame').toEqual([])
    // From the very first commit (before the map is measured or holds the writer lease): no box that was in the saved picture
    // is ever committed anywhere else.
    expect(Object.entries(committed()).filter(([k, v]) => before[k] !== undefined && v.some(x => x !== before[k])).map(([k, v]) => `${k} saved ${before[k]}, committed ${v.join(' then ')}`), 'every commit').toEqual([])
    r.draw(FLEET); r.draw(FLEET)
    expect(moved(before, rects()), 'after one departure').toEqual([])
  })

  it('P1-4: a project born on a held map is shown in its final box on the first frame that draws it', () => {
    const { draw } = compact()
    NAMES.np = 'NewProject'
    const fleet = [...FLEET, lead('np-lead', 'np'), a('np-a', 'np', 'Backend', { state: 'working' })]
    // Every value React commits to a box, in order: a rerender in a test flushes effects, so the DOM after it is already the
    // settled frame. The first COMMIT is what a browser paints first (the agent sampled animation frames in Chromium).
    const commits: Array<{ el: Element; name: string; value: string }> = [], set = Element.prototype.setAttribute
    vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name: string, value: string) { if (this.tagName === 'rect' && ['x', 'y', 'width', 'height'].includes(name)) commits.push({ el: this, name, value: String(value) }); return set.call(this, name, value) })
    draw(fleet)
    const first = rects()
    expect(first[P('np')], 'drawn on that frame').toBeDefined()
    draw(fleet); draw(fleet); draw(fleet)
    expect(rects()).toEqual(first)
    const born = commits.filter(c => (c.el.getAttribute('data-container-key') ?? '').includes('"np')), seen: Record<string, string[]> = {}
    for (const c of born) { const k = `${c.el.getAttribute('data-container-key')} ${c.name}`; if (!(seen[k] ??= []).includes(c.value)) seen[k].push(c.value) }
    expect(born.length, 'the newborn boxes were committed').toBeGreaterThan(0)
    expect(Object.entries(seen).filter(([, v]) => v.length > 1), 'each newborn box had one value from its first commit on').toEqual([])
  })

  it('grow: two projects growing in the same pass stay clear of each other (the second sees what the first took)', () => {
    placement.grow = true
    const hit = (x: { left: number; top: number; right: number; bottom: number }, y: typeof x) => x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom
    const positions: Record<string, unknown> = {}, slots: Record<string, { cols: number; rows: number; cellW: number }> = {}, containers: Array<{ key: string; kind: string; projectKey: string; left: number; top: number; right: number; bottom: number }> = []
    for (const [id, [x, y]] of Object.entries({ A: [0, 300], B: [400, 0], C: [0, 550] } as Record<string, [number, number]>)) {
      positions[P(id)] = { x: x + 8, y: y + 4, parents: [], manual: false }; positions[G(`${id}::Old`)] = { x: x - 4, y: y + 38, parents: [P(id)], manual: false }
      slots[G(`${id}::Old`)] = { cols: 1, rows: 1, cellW: 200 }
      const g = slotBox(x - 4, y + 38, slots[G(`${id}::Old`)]); containers.push({ key: P(id), kind: 'project', projectKey: id, left: x, top: y, right: g.right + 12, bottom: g.bottom + 12 })
    }
    const layout = { version: 1, positions, slots, geometry: { containers } } as never as Parameters<typeof withPlacedGroups>[1]
    const raw = { groups: ['A', 'B'].map(id => ({ kind: 'project', key: id, unplaced: [{ key: `${id}::New`, awake: 1 }] })) } as never as Parameters<typeof withPlacedGroups>[0]
    const next = withPlacedGroups(raw, layout)
    const grown = containers.map(p => { const gs = Object.entries(next.slots!).filter(([k]) => next.positions[k].parents[0] === p.key).map(([k, v]) => slotBox(next.positions[k].x, next.positions[k].y, v)); return { ...p, right: Math.max(p.right, ...gs.map(g => g.right + 12)), bottom: Math.max(p.bottom, ...gs.map(g => g.bottom + 12)) } })
    expect(Object.keys(next.slots!).filter(k => k.includes('::New')).length, 'at least one grew').toBeGreaterThan(0)
    expect(grown.flatMap((x, i) => grown.slice(i + 1).filter(y => hit(x, y)).map(y => `${x.projectKey} over ${y.projectKey}`))).toEqual([])
  })
})
