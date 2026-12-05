/** 425a (founder, 13 Oct on release290: "DOCS APPEARED IN HORMESis workspace and it appeared at the bottom of the project,
 *  can't move it up, can't resize"; then "None of the layout options work").
 *  Measured (tmp/next191/425-asleep-group-size/FACTS.md): the saved "collapsed" choice of a group outlives the group. With
 *  ANY key in that list the map is drawn through the collapsed projection, which lost every card's slot marks, so the settle
 *  stacked each arranged project's groups one under another: the document was arranged, the picture was not, and Arrange
 *  wrote nothing. A group that arrived collapsed had no slot and no saved place: drawn at its raw default, far from the
 *  packed groups, where no drag and no Arrange could move it.
 *  Through the real map (HomeActivityMap, measured surface, the Layout menu's own buttons, the saved document). */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import type { HomeAgent } from '../home-map-model'
import { COLLAPSED_STALE_MS } from './fold-rule'
import { layoutDocument } from './layout-store'
import { forgetUnsettledArrangements } from '../home-layout-engine'
import { __resetSessionPlacements } from './project-position'

// Each case renders the real map several times: seconds on a loaded machine.
vi.setConfig({ testTimeout: 60_000 })
const NAMES: Record<string, string> = { bb: 'BirdBite', hw: 'HormesisWorkspace' }
const a = (paneId: string, projectId: string, group: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title: paneId, projectId, projectName: NAMES[projectId], group, state: 'working', ...extra })
const lead = (paneId: string, projectId: string) => a(paneId, projectId, 'Lead', { agentIdentity: { name: paneId, role: 'Lead', source: 'user' } as never })
const many = (n: number, prefix: string, projectId: string, group: string) => Array.from({ length: n }, (_, i) => a(`${prefix}-${i + 1}`, projectId, group))
/** The founder's HormesisWorkspace as his picture shows it, and a second project. */
const FLEET: HomeAgent[] = [lead('hw-pm', 'hw'), ...many(4, 'hw-fe', 'hw', 'Frontend'), ...many(1, 'hw-ts', 'hw', 'Testing'), ...many(1, 'hw-mk', 'hw', 'Marketing'), ...many(1, 'hw-be', 'hw', 'Backend'), ...many(1, 'hw-ds', 'hw', 'Design'), lead('bb-lead', 'bb'), ...many(2, 'bb-be', 'bb', 'Backend')]
const DOCS = a('hw-docs-1', 'hw', 'Docs')
const COLLAPSED = 'home-collapsed-groups'
/** Docs' one agent asleep and folded off the map: the group exists, collapsed by the human; when the agent WAKES the group
 *  comes back collapsed (r2: a pane that is new to the map would expand it instead). */
const DOCS_ASLEEP = { ...DOCS, state: 'asleep', asleep: true } as HomeAgent

const T0 = 1_790_000_000_000
const base = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const observers: Array<(e: Array<{ contentRect: { width: number; height: number } }>) => void> = []
const W = 1512, H = 900
beforeEach(() => {
  // (A2 r2: and the module memory an Arrange keeps, so a test does not pack against the one before it.)
  observers.length = 0; localStorage.clear(); forgetUnsettledArrangements(); __resetSessionPlacements()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON() {} } as DOMRect) : zero.call(this) })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

type Box = { left: number; top: number; right: number; bottom: number }
const G = (project: string, group: string) => `header:${JSON.stringify(['group', `${project}::${group}`])}`
const P = (project: string) => `header:${JSON.stringify(['project', project])}`
const svg = () => document.querySelector<SVGSVGElement>('[aria-label="Workspace activity map"]')!
const zoom = () => W / +svg().getAttribute('viewBox')!.split(/\s+/)[2]
const boxes = (): Record<string, Box> => Object.fromEntries([...document.querySelectorAll('rect.home-container-boundary[data-container-key]')].map(r => { const x = Math.round(+r.getAttribute('x')!), y = Math.round(+r.getAttribute('y')!); return [r.getAttribute('data-container-key')!, { left: x, top: y, right: x + Math.round(+r.getAttribute('width')!), bottom: y + Math.round(+r.getAttribute('height')!) }] }))
const groupsOf = (b: Record<string, Box>, project: string) => Object.entries(b).filter(([k]) => k.startsWith(`header:["group","${project}::`))
const toast = () => [...document.querySelectorAll('[role="status"]')].map(e => e.textContent).join(' | ')
const overlap = (p: Box, q: Box) => Math.min(p.right, q.right) - Math.max(p.left, q.left) > .5 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > .5

/** The map as the app mounts it, with a clock the test moves. */
function mount(agents: HomeAgent[], collapsed: string[] = [], asleep: HomeAgent[] = []) {
  if (collapsed.length) localStorage.setItem(COLLAPSED, JSON.stringify(collapsed))
  let fleet = agents, now = T0, folded = asleep
  const view = render(<HomeActivityMap {...base} now={now} agents={fleet} foldedAgents={folded} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: W, height: H } }]) })
  /** `sleepers`: the folded (asleep, off the map) agents; an agent moved from there into `next` WAKES (it is not a new pane). */
  const draw = (next = fleet, at = now, sleepers = folded) => { fleet = next; now = at; folded = sleepers; view.rerender(<HomeActivityMap {...base} now={now} agents={fleet} foldedAgents={folded} />); view.rerender(<HomeActivityMap {...base} now={now} agents={fleet} foldedAgents={folded} />) }
  draw()
  const press = (action: 'arrange' | 'rearrange-all' | 'arrange-map') => { fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector(`[data-layout-action="${action}"]`)!); draw() }
  const dragGroup = (project: string, group: string, dx: number, dy: number) => {
    const header = [...svg().querySelectorAll('foreignObject[data-layout-group]')].find(e => e.getAttribute('data-layout-key') === G(project, group))!.firstElementChild!, z = zoom()
    fireEvent.pointerDown(header, { button: 0, pointerId: 1, clientX: 400, clientY: 400 })
    fireEvent.pointerMove(svg(), { pointerId: 1, metaKey: true, clientX: 400 + dx * z / 2, clientY: 400 + dy * z / 2 })
    fireEvent.pointerMove(svg(), { pointerId: 1, metaKey: true, clientX: 400 + dx * z, clientY: 400 + dy * z })
    fireEvent.pointerUp(svg(), { pointerId: 1, metaKey: true, clientX: 400 + dx * z, clientY: 400 + dy * z })
    draw()
  }
  return { view, draw, press, dragGroup }
}
/** Unmount and let the shared map state (the stored lists) go, so the next mount reads storage again as a restart does. */
const restart = async (view: { unmount: () => void }) => { view.unmount(); observers.length = 0; await act(async () => { await new Promise(r => setTimeout(r, 0)) }) }

describe('425a · a key left in the collapsed list never distorts an arranged map', () => {
  it('the same saved document draws the same boxes with leftover keys of groups that are not on the map', async () => {
    const clean = mount(FLEET); clean.press('arrange')
    const arranged = boxes()
    expect(groupsOf(arranged, 'hw').length, 'the fixture has its six groups').toBe(6)
    await restart(clean.view)
    // The restart, with two leftover keys: one of this project, one of another.
    localStorage.setItem(COLLAPSED, JSON.stringify(['hw::Gone', 'bb::Old']))
    const again = mount(FLEET)
    expect(boxes(), 'drawn as arranged, not with its groups stacked one under another').toEqual(arranged)
    // The list really was read by this mount: a new pane arriving under one of its keys clears that key (r2: a spawn expands).
    again.draw([...FLEET, a('hw-gone-1', 'hw', 'Gone')])
    expect(JSON.parse(localStorage.getItem(COLLAPSED)!), 'the leftover key was live').toEqual(['bb::Old'])
  })

  it('Arrange and Re-arrange all draw what they write: the project hugs its groups, and a second click has nothing to do', () => {
    const { draw, press } = mount(FLEET, ['hw::Gone', 'bb::Old'])
    press('arrange'); draw([...FLEET, DOCS])
    press('rearrange-all')
    const b = boxes(), kids = groupsOf(b, 'hw').map(([, v]) => v), project = b[P('hw')]
    expect(kids.length).toBe(7)
    for (const [i, p] of kids.entries()) for (const q of kids.slice(i + 1)) expect(overlap(p, q), 'no two groups overlap').toBe(false)
    // The picture is the document: the box drawn is the size Re-arrange all saved (it was drawn 420 px taller).
    const size = layoutDocument.current.sizes?.[`${P('hw')}:expanded`]
    expect([project.right - project.left, project.bottom - project.top], 'drawn at the saved size').toEqual([Math.round(size!.width), Math.round(size!.height)])
    expect(project.bottom - Math.max(...kids.map(k => k.bottom)), 'the project hugs its lowest group').toBeLessThanOrEqual(24)
    // Two columns of groups, not a staircase: at least two groups share a top.
    const tops = kids.map(k => k.top)
    expect(new Set(tops).size, 'groups share rows').toBeLessThan(tops.length)
    const doc = JSON.stringify(layoutDocument.current), drawn = boxes()
    press('rearrange-all')
    expect(JSON.stringify(layoutDocument.current), 'the second click writes nothing').toBe(doc)
    expect(boxes()).toEqual(drawn)
    expect(toast()).toMatch(/Nothing to re-arrange/)
  })
})

describe('425a · a group that arrives collapsed has a real place', () => {
  it('it lands beside or directly under the project\'s groups, the project grows by at most the strip and a gap, and its place is saved', () => {
    const { draw } = mount(FLEET, ['hw::Docs'], [DOCS_ASLEEP]); const m = { draw }
    fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!); m.draw()
    const before = boxes(), was = before[P('hw')], lowest = Math.max(...groupsOf(before, 'hw').map(([, v]) => v.bottom))
    m.draw([...FLEET, DOCS], T0, [])
    const b = boxes(), docs = b[G('hw', 'Docs')], project = b[P('hw')]
    expect(docs, 'the collapsed group is drawn').toBeTruthy()
    expect(docs.bottom - docs.top, 'as its header strip').toBe(44)
    for (const [k, v] of groupsOf(before, 'hw')) expect(b[k], `${k} did not move`).toEqual(v)
    for (const [k, v] of groupsOf(b, 'hw')) if (k !== G('hw', 'Docs')) expect(overlap(v, docs), `clear of ${k}`).toBe(false)
    expect(docs.top, 'never below an empty band: inside the project, or directly under its lowest group').toBeLessThanOrEqual(lowest + 12)
    expect(docs.left).toBeGreaterThanOrEqual(was.left)
    expect(docs.right, 'inside the project\'s columns').toBeLessThanOrEqual(Math.max(was.right, ...groupsOf(before, 'hw').map(([, v]) => v.right)))
    expect([project.left, project.top], 'the project stays where it is').toEqual([was.left, was.top])
    expect(project.right - was.right, 'no wider').toBeLessThanOrEqual(0)
    expect(project.bottom - was.bottom, 'taller by at most the strip and one gap').toBeLessThanOrEqual(44 + 12)
    const anchor = layoutDocument.current.positions[G('hw', 'Docs')]
    expect(anchor, 'its place is saved').toBeTruthy()
    expect(anchor.manual).toBe(false)
  })

  it('a drag moves it and saves the hand placement; nothing else in the project moves', () => {
    const { draw, press, dragGroup } = mount(FLEET, ['hw::Docs'], [DOCS_ASLEEP])
    press('arrange'); draw([...FLEET, DOCS], T0, [])
    const before = boxes(), docs = before[G('hw', 'Docs')]
    // Down into empty map space under the project's groups (a drop onto a neighbour pushes it, as any group's does).
    dragGroup('hw', 'Docs', 0, 120)
    const after = boxes(), moved = after[G('hw', 'Docs')]
    expect([moved.left - docs.left, moved.top - docs.top], 'it follows the pointer').toEqual([0, 120])
    for (const [k, v] of groupsOf(before, 'hw')) if (k !== G('hw', 'Docs')) expect(after[k], `${k} did not move`).toEqual(v)
    expect(layoutDocument.current.positions[G('hw', 'Docs')].manual, 'saved as placed by hand').toBe(true)
    // And back up: it is the human's to place.
    dragGroup('hw', 'Docs', 0, -120)
    expect(boxes()[G('hw', 'Docs')]).toEqual(docs)
  })

  it('Arrange packs it with the others and the project hugs again; expanded, it takes a slot', () => {
    const { draw, press } = mount(FLEET, ['hw::Docs'], [DOCS_ASLEEP])
    press('arrange'); draw([...FLEET, DOCS], T0, [])
    press('arrange')
    let b = boxes(), kids = groupsOf(b, 'hw').map(([, v]) => v)
    expect(b[G('hw', 'Docs')].bottom - b[G('hw', 'Docs')].top, 'still collapsed: the human\'s choice').toBe(44)
    const others = groupsOf(b, 'hw').filter(([k]) => k !== G('hw', 'Docs')).map(([, v]) => v)
    expect(b[G('hw', 'Docs')].top, 'packed with the others, never under an empty band').toBeLessThanOrEqual(Math.max(...others.map(k => k.bottom)) + 12)
    expect(b[G('hw', 'Docs')].left, 'in the project\'s columns').toBeLessThanOrEqual(Math.max(...others.map(k => k.left)))
    expect(b[P('hw')].right - Math.max(...others.map(k => k.right)), 'the project is no wider than its groups need').toBeLessThanOrEqual(24)
    for (const [i, p] of kids.entries()) for (const q of kids.slice(i + 1)) expect(overlap(p, q)).toBe(false)
    expect(b[P('hw')].bottom - Math.max(...kids.map(k => k.bottom)), 'the project hugs').toBeLessThanOrEqual(24)
    const doc = JSON.stringify(layoutDocument.current)
    press('arrange')
    expect(JSON.stringify(layoutDocument.current), 'a second Arrange writes nothing').toBe(doc)
    const strip = b[G('hw', 'Docs')], rest = Object.fromEntries(Object.entries(b).filter(([k]) => k !== G('hw', 'Docs') && k !== P('hw')))
    fireEvent.click(screen.getByRole('button', { name: 'Expand Docs' })); draw()
    b = boxes(); kids = groupsOf(b, 'hw').map(([, v]) => v)
    expect(b[G('hw', 'Docs')].bottom - b[G('hw', 'Docs')].top, 'expanded: a slot with its card').toBeGreaterThan(44)
    // A2 r2 (358): it opens where its strip was (no strip-high hole above it), and no other box moves.
    expect([b[G('hw', 'Docs')].left, b[G('hw', 'Docs')].top], 'where its strip was').toEqual([strip.left, strip.top])
    expect(Object.entries(rest).filter(([k, v]) => JSON.stringify(b[k]) !== JSON.stringify(v)).map(([k]) => k), 'no other box moved').toEqual([])
    expect(document.querySelector('[data-home-agent][data-layout-key=\'node:["pane","hw-docs-1"]\']'), 'its card is drawn').toBeTruthy()
    for (const [i, p] of kids.entries()) for (const q of kids.slice(i + 1)) expect(overlap(p, q)).toBe(false)
  })
})

describe('425a · the collapsed choice does not outlive its group', () => {
  it('a key whose group has been off the roster for a minute is forgotten, so the group comes back expanded; a group on the roster keeps its choice', () => {
    const { draw, press } = mount(FLEET, ['hw::Docs', 'hw::Design'])
    press('arrange')
    const list = () => JSON.parse(localStorage.getItem(COLLAPSED) ?? '[]') as string[]
    expect(list().sort(), 'not at once: a blip is not a departure').toEqual(['hw::Design', 'hw::Docs'])
    draw(FLEET, T0 + COLLAPSED_STALE_MS - 1000)
    expect(list().sort()).toEqual(['hw::Design', 'hw::Docs'])
    draw(FLEET, T0 + COLLAPSED_STALE_MS + 1000)
    expect(list(), 'Docs is forgotten; Design, on the map, stays collapsed').toEqual(['hw::Design'])
    draw([...FLEET, DOCS], T0 + COLLAPSED_STALE_MS + 2000)
    const b = boxes()
    expect(b[G('hw', 'Docs')].bottom - b[G('hw', 'Docs')].top, 'it arrives expanded').toBeGreaterThan(44)
    expect(document.querySelector('[data-home-agent][data-layout-key=\'node:["pane","hw-docs-1"]\']'), 'with its card').toBeTruthy()
    expect(b[G('hw', 'Design')].bottom - b[G('hw', 'Design')].top, 'Design is still a strip').toBe(44)
  })

  it('r2: a group the human collapsed whose agents are all asleep (folded) or in the Archived tier still exists: its key is kept', () => {
    localStorage.setItem(COLLAPSED, JSON.stringify(['hw::Docs', 'hw::Legal', 'hw::Gone']))
    const asleep = { ...DOCS, state: 'asleep', asleep: true } as HomeAgent
    const archived = { ...a('hw-legal-1', 'hw', 'Legal'), state: 'asleep', asleep: true, archivedTier: true } as HomeAgent
    const view = render(<HomeActivityMap {...base} now={T0} agents={FLEET} foldedAgents={[asleep]} archivedTier={[archived]} />)
    act(() => { for (const cb of observers) cb([{ contentRect: { width: W, height: H } }]) })
    for (const at of [T0, T0 + COLLAPSED_STALE_MS + 1000, T0 + 5 * COLLAPSED_STALE_MS]) { view.rerender(<HomeActivityMap {...base} now={at} agents={FLEET} foldedAgents={[asleep]} archivedTier={[archived]} />); view.rerender(<HomeActivityMap {...base} now={at} agents={FLEET} foldedAgents={[asleep]} archivedTier={[archived]} />) }
    expect((JSON.parse(localStorage.getItem(COLLAPSED)!) as string[]).sort(), 'only the group that no longer exists is forgotten').toEqual(['hw::Docs', 'hw::Legal'])
  })

  it('an empty roster forgets nothing', () => {
    const { draw } = mount(FLEET, ['hw::Docs'])
    draw([], T0 + 10 * COLLAPSED_STALE_MS); draw([], T0 + 20 * COLLAPSED_STALE_MS)
    expect(JSON.parse(localStorage.getItem(COLLAPSED)!)).toEqual(['hw::Docs'])
  })
})

describe('425a r2 · a NEW pane in a collapsed group expands it once; a wake or a restart never does (PM ruling 13 Oct)', () => {
  const strip = (group: string) => { const b = boxes()[G('hw', group)]; return b ? b.bottom - b.top === 44 : undefined }
  const list = () => JSON.parse(localStorage.getItem(COLLAPSED) ?? '[]') as string[]
  it('spawn: a pane the map has never seen arrives in a collapsed group: the group opens with its card, and the choice is cleared', () => {
    const { draw, press } = mount(FLEET, ['hw::Design', 'hw::Docs'], [DOCS_ASLEEP])
    press('arrange')
    expect(strip('Design'), 'Design is collapsed').toBe(true)
    // Docs exists (its one agent asleep, folded) and is collapsed; a NEW pane starts in it.
    draw([...FLEET, a('hw-docs-2', 'hw', 'Docs')])
    expect(strip('Docs'), 'the spawn opened it').toBe(false)
    expect(document.querySelector('[data-home-agent][data-layout-key=\'node:["pane","hw-docs-2"]\']'), 'the new pane is a card').toBeTruthy()
    expect(list(), 'Docs\' choice is cleared; Design keeps its own').toEqual(['hw::Design'])
    expect(strip('Design')).toBe(true)
    // Once: collapsing it again holds, also when its panes report again and its sleeper wakes.
    fireEvent.click(screen.getByRole('button', { name: 'Docs · Collapse group' })); draw(); draw()
    expect(strip('Docs'), 'collapsed again by the human: it holds').toBe(true)
    draw([...FLEET, a('hw-docs-2', 'hw', 'Docs'), DOCS], T0, [])
    expect(strip('Docs'), 'a wake does not open it').toBe(true)
    expect(list().sort()).toEqual(['hw::Design', 'hw::Docs'])
  })

  it('wake: an agent the map knew asleep wakes in a collapsed group: the group stays collapsed', () => {
    const { draw, press } = mount(FLEET, ['hw::Docs'], [DOCS_ASLEEP])
    press('arrange')
    draw([...FLEET, DOCS], T0, [])
    expect(strip('Docs'), 'his choice holds').toBe(true)
    expect(list()).toEqual(['hw::Docs'])
    // Asleep again, awake again: still his choice.
    draw(FLEET, T0, [DOCS_ASLEEP]); draw([...FLEET, DOCS], T0, [])
    expect(strip('Docs')).toBe(true)
  })

  it('restart: everything coming back on a fresh mount is not a spawn: collapsed groups stay collapsed', async () => {
    const first = mount([...FLEET, DOCS], ['hw::Design', 'hw::Docs'])
    first.press('arrange')
    expect([strip('Design'), strip('Docs')]).toEqual([true, true])
    await restart(first.view)
    // The app's restart: the roster arrives after the map mounts (first nobody, then everyone).
    const second = mount([], [])
    second.draw([...FLEET, DOCS]); second.draw([...FLEET, DOCS])
    expect([strip('Design'), strip('Docs')], 'both still collapsed').toEqual([true, true])
    expect(list().sort()).toEqual(['hw::Design', 'hw::Docs'])
  })
})

describe('425a · an Arrange of a selection says what it did with hand-placed groups', () => {
  it('the toast names the hand-placed groups it kept and the way to re-flow them', () => {
    const { draw, press, dragGroup } = mount(FLEET)
    press('arrange')
    dragGroup('hw', 'Design', 40, 260)
    // A corner resize leaves the project selected (as on the founder's map): Arrange then acts on that project alone.
    const corner = document.querySelector<SVGGElement>(`.home-container-corner[data-container-key='${P('hw')}']`)!, z = zoom()
    fireEvent.pointerDown(corner, { pointerId: 1, button: 0, clientX: 400, clientY: 400 })
    fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 400 + 30 * z, clientY: 400 + 30 * z })
    fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 400 + 60 * z, clientY: 400 + 60 * z })
    fireEvent.pointerUp(svg(), { pointerId: 1 }); draw()
    press('arrange')
    expect(toast()).toMatch(/selected · .*hand-placed group/)
    expect(toast()).toMatch(/Re-arrange all re-flows them/)
  })
})

/** A2 r2 (358, PM ruling 4 Dec: "a new agent must be VISIBLE at once"). An Arrange leaves a packed project no hole, so a group
 *  that appears after it has no free room inside: the project grows at its edge into empty map space (`placement.grow`) and
 *  nothing else moves. The next Arrange tidies it. Red with grow off (A2 r1: the card waited behind the project's chip). */
describe('A2 r2 · a new group in a packed project is on the map at once', () => {
  const cards = () => Object.fromEntries([...document.querySelectorAll('[data-home-agent][data-layout-key]')].map(e => [e.getAttribute('data-layout-key')!, `${e.getAttribute('data-world-x')},${e.getAttribute('data-world-y')}`]))
  it('Arrange, then a pane starts in a group the project did not have: its card is drawn, no other card or box moved, the project grew from its origin', () => {
    const { draw, press } = mount(FLEET)
    press('arrange')
    const before = cards(), was = boxes()
    expect(Object.keys(before).length, 'the fleet is drawn').toBeGreaterThan(5)
    draw([...FLEET, a('hw-research-1', 'hw', 'Research')])
    const now = cards(), b = boxes()
    expect(now['node:["pane","hw-research-1"]'], 'its card is on the map').toBeDefined()
    expect(b[G('hw', 'Research')], 'in its own group box').toBeDefined()
    expect(Object.entries(before).filter(([k, v]) => now[k] !== v), 'no other card moved').toEqual([])
    expect(Object.entries(was).filter(([k, v]) => k !== P('hw') && JSON.stringify(b[k]) !== JSON.stringify(v)).map(([k]) => k), 'no other box moved or resized').toEqual([])
    expect([b[P('hw')].left, b[P('hw')].top], 'the project keeps its origin').toEqual([was[P('hw')].left, was[P('hw')].top])
    for (const [k, v] of Object.entries(b)) if (k.startsWith('header:["project"') && k !== P('hw')) expect(overlap(v, b[P('hw')]), `${k} clear of the grown project`).toBe(false)
  })
})
