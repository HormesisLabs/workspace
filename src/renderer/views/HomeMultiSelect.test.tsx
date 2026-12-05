/** hr-multiselect slice 1 (BRIEF 151 §2): select many (⇧/⌘-click, marquee on empty canvas, ⌘A), the scope chip,
 *  drag the selection with a ghost and Δ readout, Arrange / Tidy the selection (nothing else moves), one undo entry
 *  per action with the toast. Same surface simulation as HomeActivityMap.layout.test.tsx. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY } from './home-layout'
import type { HomeAgent } from './home-map-model'

const names = ['Amira', 'Lena', 'Omar', 'Nils', 'Quill', 'Kip']
const agents: HomeAgent[] = [
  ...names.map((title, i) => ({ paneId: `hw-${i}`, sessionId: `s${i}`, title, state: i < 4 ? 'working' : 'idle', projectId: 'hw', projectName: 'HormesisWorkspace', group: i < 3 ? 'Backend' : 'Frontend' })),
  { paneId: 'bb-0', sessionId: 'b0', title: 'Billy', state: 'working', projectId: 'birdbite', projectName: 'BirdBite', group: 'Ops' },
]
const props = { runs: [], receipts: [], query: '', agents, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const tile = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name} · `) })
const xy = (n: Element) => ['data-world-x', 'data-world-y'].map(k => Number(n.getAttribute(k)))
const svg = () => screen.getByLabelText('Workspace activity map')
const shell = () => document.querySelector('.home-map-shell') as HTMLElement
const start = (target: Element, x = 100, y = 100, extra: Record<string, unknown> = {}) => fireEvent.pointerDown(target, { pointerId: 1, clientX: x, clientY: y, button: 0, ...extra })
const move = (x: number, y: number) => fireEvent.pointerMove(svg(), { pointerId: 1, clientX: x, clientY: y })
const end = (x = 0, y = 0) => fireEvent.pointerUp(svg(), { pointerId: 1, clientX: x, clientY: y })
const selectedNames = () => names.filter(n => tile(n).getAttribute('data-multiselected') === 'true')
const scopeChip = () => document.querySelector('.home-scope-chip') as HTMLElement
const everyXY = () => new Map([...names, 'Billy'].map(n => [n, xy(tile(n))]))
const zoom = () => 900 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
const toast = () => document.querySelector('.home-undo-toast') as HTMLElement | null

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.clearAllMocks(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('select many', () => {
  it('⇧-click and ⌘-click add and remove; a plain click replaces; Esc clears; the scope chip counts', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.click(tile('Amira')); fireEvent.click(tile('Lena'), { shiftKey: true }); fireEvent.click(tile('Omar'), { metaKey: true })
    expect(selectedNames()).toEqual(['Amira', 'Lena', 'Omar'])
    expect(scopeChip()).toHaveTextContent('Scope ·3 selected')
    fireEvent.click(tile('Lena'), { metaKey: true }); expect(selectedNames()).toEqual(['Amira', 'Omar'])
    fireEvent.click(tile('Lena'), { shiftKey: true }); fireEvent.click(tile('Lena'), { shiftKey: true }); expect(selectedNames()).toEqual(['Amira', 'Omar'])
    fireEvent.click(tile('Nils')); expect(selectedNames()).toEqual(['Nils'])
    expect(props.onInspect).toHaveBeenCalledTimes(2) // plain clicks inspect; modifier clicks only select
    fireEvent.keyDown(window, { key: 'Escape' }); expect(selectedNames()).toEqual([])
  })
  it('a plain drag on empty canvas is a marquee; ⌥ takes the members it touches; ⇧ adds to what is selected', () => {
    render(<HomeActivityMap {...props} />)
    const [ax, ay] = xy(tile('Amira')), [vx, vy] = xy(tile('Lena')), z = zoom()
    const left = Math.min(ax, vx) - 40, top = Math.min(ay, vy) - 40, right = Math.max(ax, vx) + 40, bottom = Math.max(ay, vy) + 40
    // Partly over Backend without ⌥: nothing inside it (§30.4).
    start(svg(), left * z, top * z); move(right * z, bottom * z); expect(svg().querySelector('.home-marquee')).not.toBeNull(); end(right * z, bottom * z)
    expect(selectedNames()).toEqual([])
    start(svg(), left * z, top * z, { altKey: true }); move(right * z, bottom * z); end(right * z, bottom * z)
    expect(selectedNames()).toEqual(expect.arrayContaining(['Amira', 'Lena']))
    const [nx, ny] = xy(tile('Nils'))
    start(svg(), (nx - 40) * z, (ny - 40) * z, { shiftKey: true, altKey: true }); move((nx + 40) * z, (ny + 40) * z); end((nx + 40) * z, (ny + 40) * z)
    expect(selectedNames()).toEqual(expect.arrayContaining(['Amira', 'Lena', 'Nils']))
    expect(props.onInspect).not.toHaveBeenCalled()
  })
  it('§30.4 top-level object: a marquee around a whole group selects the group, not its members; a member and its group are never both; ⌘-click drills in', () => {
    render(<HomeActivityMap {...props} />)
    const group = 'header:["group","hw::Backend"]', box = svg().querySelector(`.home-container-boundary[data-container-key='${group}']`)!
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => Number(box.getAttribute(k))), z = zoom()
    const multi = () => [...svg().querySelectorAll('[data-multiselected="true"]')].map(e => e.getAttribute('data-layout-key') ?? e.getAttribute('data-container-key'))
    start(svg(), (x - 20) * z, (y - 20) * z); move((x + w + 20) * z, (y + h + 20) * z); end((x + w + 20) * z, (y + h + 20) * z)
    expect(multi()).toEqual([group]); expect(selectedNames()).toEqual([]); expect(scopeChip()).toHaveTextContent('Backend')
    // ⇧-click a member of the selected group: the group wins, nothing changes.
    fireEvent.click(tile('Amira'), { shiftKey: true }); expect(multi()).toEqual([group])
    // ⌘-click drills in: the group leaves, the member enters.
    fireEvent.click(tile('Amira'), { metaKey: true }); expect(multi()).toEqual(['node:["pane","hw-0"]']); expect(selectedNames()).toEqual(['Amira'])
    // ⇧-marquee around the group again while Amira is selected: the group wins and Amira is dropped.
    start(svg(), (x - 20) * z, (y - 20) * z, { shiftKey: true }); move((x + w + 20) * z, (y + h + 20) * z); end((x + w + 20) * z, (y + h + 20) * z)
    expect(multi()).toEqual([group])
  })
  it('GAPS 4: marquee over two whole groups → the two groups; dragging one moves both as blocks, members keep their offsets', () => {
    render(<HomeActivityMap {...props} />)
    const groups = ['header:["group","hw::Backend"]', 'header:["group","hw::Frontend"]']
    const boxes = groups.map(g => svg().querySelector(`.home-container-boundary[data-container-key='${g}']`)!).map(b => ['x', 'y', 'width', 'height'].map(k => Number(b.getAttribute(k))))
    const z = zoom(), left = Math.min(...boxes.map(b => b[0])) - 20, top = Math.min(...boxes.map(b => b[1])) - 20, right = Math.max(...boxes.map(b => b[0] + b[2])) + 20, bottom = Math.max(...boxes.map(b => b[1] + b[3])) + 20
    start(svg(), left * z, top * z); move(right * z, bottom * z); end(right * z, bottom * z)
    const multi = () => [...svg().querySelectorAll('[data-multiselected="true"]')].map(e => e.getAttribute('data-layout-key') ?? e.getAttribute('data-container-key'))
    expect(new Set(multi())).toEqual(new Set(groups)); expect(scopeChip()).toHaveTextContent('2 selected')
    const before = everyXY(), grab = screen.getByRole('button', { name: 'Select and move group Backend' })
    start(grab); move(100 + 60 * z, 100 + 24 * z); end()
    const after = everyXY()
    const d = { x: after.get('Amira')![0] - before.get('Amira')![0], y: after.get('Amira')![1] - before.get('Amira')![1] }
    expect(Math.abs(d.x)).toBeGreaterThan(0)
    for (const n of names) { expect(after.get(n)![0] - before.get(n)![0]).toBeCloseTo(d.x); expect(after.get(n)![1] - before.get(n)![1]).toBeCloseTo(d.y) }
    expect(after.get('Billy')).toEqual(before.get('Billy'))
  })
  it('⌘A selects every card in view', () => {
    render(<HomeActivityMap {...props} />)
    // ⌘A takes what is in view (GAPS 23: the compacted first rows already sit inside the unmeasured surface); Escape clears.
    fireEvent.keyDown(shell(), { key: 'a', metaKey: true, ctrlKey: true })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(selectedNames()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }))
    fireEvent.keyDown(shell(), { key: 'a', metaKey: true, ctrlKey: true })
    // §30.4: everything in view is the two projects — top-level objects, not their cards.
    const multi = [...svg().querySelectorAll('[data-multiselected="true"]')].map(e => e.getAttribute('data-layout-key') ?? e.getAttribute('data-container-key'))
    expect(new Set(multi)).toEqual(new Set(['header:["project","hw"]', 'header:["project","birdbite"]']))
    expect(selectedNames()).toEqual([])
    expect(scopeChip()).toHaveTextContent('2 selected')
  })
})

describe('drag the selection', () => {
  it('moves every selected card together, snapped as one set, with a ghost at the origin and a Δ readout; one write, one undo entry', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.click(tile('Amira')); fireEvent.click(tile('Lena'), { shiftKey: true }); fireEvent.click(tile('Nils'), { shiftKey: true })
    const before = everyXY(), z = zoom(), writes = vi.spyOn(localStorage, 'setItem')
    start(tile('Amira')); move(100 + 19 * z, 100 + 11 * z)
    const ghost = svg().querySelector('.home-drag-ghost')!
    expect(ghost).not.toBeNull(); expect(ghost.querySelectorAll('rect')).toHaveLength(3)
    const readout = screen.getByTestId('home-drag-delta').textContent!
    expect(readout).toMatch(/^Δ \+\d+, \+\d+ · 3$/)
    const [dx, dy] = readout.match(/[+−]?\d+/g)!.slice(0, 2).map(Number)
    // §13: the set snaps as one — to the grid, or to a sibling's edge when one is within reach; the readout is the Δ that lands.
    expect(Math.abs(dx - 19)).toBeLessThanOrEqual(8); expect(Math.abs(dy - 11)).toBeLessThanOrEqual(8)
    end()
    expect(svg().querySelector('.home-drag-ghost')).toBeNull()
    const after = everyXY()
    for (const n of ['Amira', 'Lena', 'Nils']) { expect(after.get(n)![0] - before.get(n)![0]).toBeCloseTo(dx); expect(after.get(n)![1] - before.get(n)![1]).toBeCloseTo(dy) }
    for (const n of ['Omar', 'Quill', 'Kip', 'Billy']) expect(after.get(n)).toEqual(before.get(n))
    expect(writes.mock.calls.filter(c => c[0] === HOME_LAYOUT_KEY)).toHaveLength(1)
    expect(toast()).toHaveTextContent('Moved 3 selected')
    fireEvent.keyDown(shell(), { key: 'z', metaKey: true, ctrlKey: true })
    expect(everyXY()).toEqual(before)
    expect(props.onInspect).toHaveBeenCalledTimes(1); expect(props.onAgent).not.toHaveBeenCalled() // the first plain click only
  })
})

describe('arrange and tidy the selection', () => {
  it('Arrange selection packs only the selected cards around the unselected one; every other card and every container rect stays; Undo restores', () => {
    render(<HomeActivityMap {...props} />)
    // Backend holds Amira, Lena, Omar. Drag Amira and Lena onto each other (Omar stays where it is, unselected).
    for (const [n, dx, dy] of [['Amira', 40, 30], ['Lena', -60, 20]] as const) { start(tile(n)); move(100 + dx, 100 + dy); end(); fireEvent.click(svg()) }
    const scattered = everyXY()
    const boxes = () => Object.fromEntries([...svg().querySelectorAll('.home-container-boundary[data-container-key]')].map(e => [e.getAttribute('data-container-key')!, ['x', 'y', 'width', 'height'].map(k => e.getAttribute(k)).join(',')]))
    const boxesBefore = boxes()
    fireEvent.click(tile('Amira')); fireEvent.click(tile('Lena'), { shiftKey: true })
    const writes = vi.spyOn(localStorage, 'setItem')
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    // 275 r3: "Arrange 2 selected" is the one Arrange row (it was also repeated as "Arrange 2 selected · moves 2").
    const item = screen.getByRole('menuitem', { name: /^Arrange 2 selected/ })
    expect(item).toBeEnabled(); fireEvent.click(item)
    const arranged = everyXY()
    expect(['Amira', 'Lena'].some(n => String(arranged.get(n)) !== String(scattered.get(n)))).toBe(true)
    for (const n of ['Omar', 'Nils', 'Quill', 'Kip', 'Billy']) expect(arranged.get(n)).toEqual(scattered.get(n))
    // R1: every container rect (not just its anchor) is identical — no neighbour moved. GAPS 23: the selection's own
    // group hugs its cards, so its box follows the re-pack; every other box is untouched.
    const own = 'header:["group","hw::Backend"]', after = boxes()
    expect(Object.fromEntries(Object.entries(after).filter(([k]) => k !== own))).toEqual(Object.fromEntries(Object.entries(boxesBefore).filter(([k]) => k !== own)))
    const halos = ['Amira', 'Lena', 'Omar'].map(n => tile(n).querySelector('rect.home-map-halo')!).map(r => ['x', 'y', 'width', 'height'].map(k => Number(r.getAttribute(k))))
    for (let i = 0; i < halos.length; i++) for (let j = i + 1; j < halos.length; j++) { const [ax, ay, aw, ah] = halos[i], [bx, by, bw, bh] = halos[j]; expect(ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah, `${i} overlaps ${j}`).toBe(false) }
    expect(writes.mock.calls.filter(c => c[0] === HOME_LAYOUT_KEY)).toHaveLength(1)
    expect(toast()).toHaveTextContent('Arranged 2 selected')
    fireEvent.click(within(toast()!).getByRole('button', { name: 'Undo' }))
    expect(everyXY()).toEqual(scattered)
    expect(selectedNames()).toEqual(['Amira', 'Lena'])
  })
  it('Arrange selection on an already regular grid is a no-op: no write, nothing moves (the grid keeps its own pitch)', () => {
    render(<HomeActivityMap {...props} />)
    const before = everyXY(), writes = vi.spyOn(localStorage, 'setItem')
    fireEvent.click(tile('Amira')); fireEvent.click(tile('Lena'), { shiftKey: true }); fireEvent.click(tile('Omar'), { shiftKey: true })
    fireEvent.keyDown(shell(), { key: 'a', code: 'KeyA', ctrlKey: true, altKey: true })
    expect(everyXY()).toEqual(before)
    // GAPS 23: the canvas closed the default layout's empty bands on load; the first explicit write materialises those
    // drawn anchors once (nothing moves), so at most one write — and no toast, since nothing was arranged.
    expect(writes.mock.calls.filter(c => c[0] === HOME_LAYOUT_KEY).length).toBeLessThanOrEqual(1)
  })
  it('⌃⌥A and ⌃⌥T act on the selection from the keyboard; Tidy re-packs a selected group without moving its neighbours', () => {
    render(<HomeActivityMap {...props} />)
    for (const [n, dx, dy] of [['Amira', 40, 30], ['Lena', -60, 20]] as const) { start(tile(n)); move(100 + dx, 100 + dy); end(); fireEvent.click(svg()) }
    const before = everyXY()
    fireEvent.click(screen.getByRole('button', { name: 'Select and move group Backend' }))
    fireEvent.keyDown(shell(), { key: 't', code: 'KeyT', ctrlKey: true, altKey: true })
    expect(toast()).toHaveTextContent('Tidied 1 selected')
    const after = everyXY()
    // GAPS 23: the tidied group is shorter, so the band it frees is empty and the group below closes up as one —
    // every neighbour keeps its x, all by the same dy, none down.
    // (Billy is in the other project: it keeps its place exactly; the Frontend cards close up as one.)
    expect(after.get('Billy')).toEqual(before.get('Billy'))
    const dys = new Set(['Nils', 'Quill', 'Kip'].map(n => after.get(n)![1] - before.get(n)![1]))
    expect(dys.size).toBe(1); expect([...dys][0]).toBeLessThanOrEqual(0)
    for (const n of ['Nils', 'Quill', 'Kip']) expect(after.get(n)![0]).toEqual(before.get(n)![0])
    fireEvent.keyDown(window, { key: 'Escape' })
    // Nils and Quill share a row (a regular grid), so ⌃⌥A either does nothing (the Tidy toast stands) or repacks them:
    // after GAPS 23 the close-up above decides which. Then drop Quill onto Nils, and it arranges for certain.
    fireEvent.click(tile('Nils')); fireEvent.click(tile('Quill'), { metaKey: true })
    fireEvent.keyDown(shell(), { key: 'a', code: 'KeyA', ctrlKey: true, altKey: true })
    expect(toast()!.textContent).toMatch(/Tidied 1 selected|Arranged 2 selected/)
    start(tile('Quill')); move(100 - 200, 100 + 30); end(); fireEvent.click(svg())
    fireEvent.click(tile('Nils')); fireEvent.click(tile('Quill'), { metaKey: true })
    fireEvent.keyDown(shell(), { key: 'a', code: 'KeyA', ctrlKey: true, altKey: true })
    expect(toast()).toHaveTextContent('Arranged 2 selected')
    // The layout menu's Undo names the last write and walks the stack.
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    expect(screen.getByRole('menuitem', { name: /^Undo arranged 2 selected/ })).toBeEnabled()
  })
  it('with nothing or one item selected, there are no greyed selection rows and the shortcut is a no-op', () => {
    render(<HomeActivityMap {...props} />)
    const writes = vi.spyOn(localStorage, 'setItem')
    fireEvent.keyDown(shell(), { key: 'a', code: 'KeyA', ctrlKey: true, altKey: true })
    expect(writes.mock.calls.filter(c => c[0] === HOME_LAYOUT_KEY)).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    // 275 r3 (VERDICT F2): nothing selected, the menu offers what acts (Arrange map), not greyed selection rows.
    expect(screen.queryByRole('menuitem', { name: /selection|selected/ })).toBeNull()
    expect(screen.getByRole('menuitem', { name: /^Arrange map/ })).toBeEnabled()
  })
})

describe('L1 r2: a multi-selection moves as one rigid set (founder on 157, GAPS 4)', () => {
  const groupHeader = (group: string) => svg().querySelector(`foreignObject[data-layout-key='header:["group","hw::${group}"]']`)!
  /** Displayed world position: the drawn attributes plus a live move's CSS offset. */
  const shown = (n: Element) => { const [x, y] = xy(n); const [ox, oy] = ((n as SVGElement).style.translate || '0px 0px').split(' ').map(v => parseFloat(v) || 0); return [x + ox, y + oy] }
  const deltaOf = () => screen.getByTestId('home-drag-delta').textContent!.match(/[+−]?\d+/g)!.slice(0, 2).map(v => Number(v.replace('−', '-')))
  /** Which group a card belongs to in this fixture (Backend / Frontend). */
  const groupOfCard = (n: string) => ['Amira', 'Lena', 'Omar'].includes(n) ? 'Backend' : ['Nils', 'Quill', 'Kip'].includes(n) ? 'Frontend' : 'Ops'
  const expectRigid = (moved: string[], before: Map<string, number[]>, at: (n: string) => number[], [dx, dy]: number[]) => {
    for (const n of moved) { expect(at(n)[0] - before.get(n)![0], `${n} x`).toBeCloseTo(dx, 5); expect(at(n)[1] - before.get(n)![1], `${n} y`).toBeCloseTo(dy, 5) }
  }

  it('5 cards across 2 groups dragged 200 px diagonally: every card at start + Δ during and after, relative positions unchanged', () => {
    render(<HomeActivityMap {...props} />)
    const five = ['Amira', 'Lena', 'Omar', 'Nils', 'Quill']
    fireEvent.click(tile(five[0])); for (const n of five.slice(1)) fireEvent.click(tile(n), { shiftKey: true })
    expect(selectedNames()).toEqual(five)
    const before = everyXY(), z = zoom()
    start(tile('Amira')); move(100 + 100, 100 + 100); move(100 + 200, 100 + 200)
    const [dx, dy] = deltaOf()
    // The pointer, snapped as one set (grid 8, or an alignment within 6 screen px) — on BOTH axes: nothing clamps one away.
    const reach = Math.max(8, 6 / z)
    expect(Math.abs(dx - 200 / z)).toBeLessThanOrEqual(reach); expect(Math.abs(dy - 200 / z)).toBeLessThanOrEqual(reach)
    expectRigid(five, before, n => shown(tile(n)), [dx, dy])
    end()
    // GAPS 23: on release the set is where the pointer left it, except that a group the drop made taller pushes the
    // group below it down (make way) — those cards take their group's shift, the same for all of them, never negative.
    const after = everyXY()
    const shifts = new Map<string, number>()
    for (const n of five) {
      const g = groupOfCard(n)
      expect(after.get(n)![0] - before.get(n)![0], `${n} x`).toBeCloseTo(dx, 5)
      const extra = after.get(n)![1] - before.get(n)![1] - dy
      expect(extra, `${n} y (its group's make-way shift)`).toBeGreaterThanOrEqual(0)
      if (shifts.has(g)) expect(extra, `${n} moves with its group`).toBeCloseTo(shifts.get(g)!, 5); else shifts.set(g, extra)
    }
    const offsets = (m: Map<string, number[]>, shift: (n: string) => number) => five.map(n => [m.get(n)![0] - m.get('Amira')![0], m.get(n)![1] - shift(n) - (m.get('Amira')![1] - shift('Amira'))])
    expect(offsets(after, n => shifts.get(groupOfCard(n)) ?? 0)).toEqual(offsets(before, () => 0))
  })

  it('a selected group moves as one rigid body; two selected groups move as two blocks; a group and a loose card move as one set', () => {
    render(<HomeActivityMap {...props} />)
    const backend = ['Amira', 'Lena', 'Omar'], frontend = ['Nils', 'Quill', 'Kip']
    const cases: Array<[string, () => void, string[]]> = [
      ['one group', () => fireEvent.click(groupHeader('Backend')), backend],
      ['two groups', () => { fireEvent.click(groupHeader('Backend')); fireEvent.click(groupHeader('Frontend'), { shiftKey: true }) }, [...backend, ...frontend]],
      ['a group and a card of another group', () => { fireEvent.click(groupHeader('Frontend')); fireEvent.click(tile('Amira'), { shiftKey: true }) }, [...frontend, 'Amira']],
    ]
    for (const [label, select, moved] of cases) {
      fireEvent.keyDown(window, { key: 'Escape' }); select()
      const before = everyXY(), z = zoom()
      start(groupHeader(moved.includes('Nils') && !moved.includes('Omar') ? 'Frontend' : 'Backend').firstElementChild!)
      move(100 + 90, 100 + 140)
      const [dx, dy] = deltaOf(), reach = Math.max(8, 6 / z)
      expect(Math.abs(dx - 90 / z), label).toBeLessThanOrEqual(reach); expect(Math.abs(dy - 140 / z), label).toBeLessThanOrEqual(reach)
      expectRigid(moved, before, n => shown(tile(n)), [dx, dy])
      end(); fireEvent.click(svg()) // the browser's click after a drag: swallowed, as in the app
      expectRigid(moved, before, n => xy(tile(n)), [dx, dy])
      fireEvent.keyDown(shell(), { key: 'z', metaKey: true, ctrlKey: true })
      expect(everyXY(), `${label}: undo`).toEqual(before)
    }
  })
})

describe('L1 r2: Space held is pan mode, exclusively (GAPS 9)', () => {
  const viewBox = () => svg().getAttribute('viewBox')
  it('Space + drag over a card pans the camera; the card and the selection stay; the hand cursor shows', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.click(tile('Lena'))
    const before = everyXY(), camera = viewBox(), selection = selectedNames()
    fireEvent.keyDown(window, { key: ' ' })
    expect(svg()).toHaveAttribute('data-pan-mode')
    start(tile('Amira')); move(160, 150); move(220, 190); end(220, 190); fireEvent.click(tile('Amira'))
    fireEvent.keyUp(window, { key: ' ' })
    expect(viewBox()).not.toBe(camera)
    expect(everyXY()).toEqual(before)
    expect(selectedNames()).toEqual(selection)
    expect(svg()).not.toHaveAttribute('data-pan-mode')
  })
  it('the middle button over a card pans too', () => {
    render(<HomeActivityMap {...props} />)
    const before = everyXY(), camera = viewBox()
    start(tile('Amira'), 100, 100, { button: 1 }); move(160, 150); end(160, 150)
    expect(viewBox()).not.toBe(camera); expect(everyXY()).toEqual(before)
  })
  it('Space pressed during a move cancels it to the snapshot, with no write', () => {
    render(<HomeActivityMap {...props} />)
    const before = everyXY(), writes = vi.spyOn(localStorage, 'setItem')
    start(tile('Amira')); move(200, 180)
    expect(xy(tile('Amira'))).toEqual(before.get('Amira')) // drawn with a CSS offset, not written
    expect((tile('Amira') as unknown as SVGElement).style.translate).not.toBe('')
    fireEvent.keyDown(window, { key: ' ' })
    expect((tile('Amira') as unknown as SVGElement).style.translate || '').toBe('')
    move(260, 220); end(260, 220)
    fireEvent.keyUp(window, { key: ' ' })
    expect(everyXY()).toEqual(before)
    expect(writes.mock.calls.filter(c => c[0] === HOME_LAYOUT_KEY)).toHaveLength(0)
  })
})

describe('L1 r2: nothing invisible blocks a drag (GAPS 5)', () => {
  const shown = (n: Element) => { const [x, y] = xy(n); const [ox, oy] = ((n as SVGElement).style.translate || '0px 0px').split(' ').map(v => parseFloat(v) || 0); return [x + ox, y + oy] }
  it('r3 (Daniel, §30.3/§30.5): a bounced multi-select drop still lands the whole set rigidly — a card pushed aside and then carried by its pushed group never ends up under a selected card', () => {
    render(<HomeActivityMap {...props} />)
    // Backend + Frontend cards, dragged right and UP past the project header: refused on y, bounces to (Δx, floor).
    const five = ['Amira', 'Omar', 'Nils', 'Quill', 'Kip']
    fireEvent.click(tile(five[0])); for (const n of five.slice(1)) fireEvent.click(tile(n), { shiftKey: true })
    expect(selectedNames()).toEqual(five)
    const before = everyXY(), z = zoom()
    start(tile('Amira')); move(100 + 150, 100 - 150); move(100 + 300 * z, 100 - 900 * z)
    expect(svg()).toHaveAttribute('data-move-refused')
    end(); fireEvent.click(svg())
    const after = everyXY(), [dx, dy] = [after.get('Amira')![0] - before.get('Amira')![0], after.get('Amira')![1] - before.get('Amira')![1]]
    expect(dx).toBeGreaterThan(0); expect(dy).toBeGreaterThan(-900)
    for (const n of five) { expect(after.get(n)![0] - before.get(n)![0], `${n} x`).toBeCloseTo(dx, 5); expect(after.get(n)![1] - before.get(n)![1], `${n} y`).toBeCloseTo(dy, 5) }
    // The unselected card (Lena) neither overlaps a selected card nor was left where a selected card landed.
    const box = (n: string) => { const [x, y] = after.get(n)!; return { left: x - 112, right: x + 112, top: y - 44, bottom: y + 44 } }
    for (const n of five) { const a = box(n), b = box('Lena'); expect(Math.min(a.right, b.right) - Math.max(a.left, b.left) <= 0 || Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) <= 0, `Lena vs ${n}`).toBe(true) }
  })
  it('r6: a card dragged left past its group is drawn AT the landing (not the pointer); the set dims and the drop == what was shown', () => {
    render(<HomeActivityMap {...props} />)
    const [x0, y0] = xy(tile('Lena')), z = zoom()
    start(tile('Lena')); move(100 - 200 * z, 100 + 16 * z); move(100 - 900 * z, 100 + 16 * z)
    // GAPS 17 (2): no wall, but the ghost sits at the clamped landing — left of where it was, well short of the −900 pointer,
    // with the red no-drop ghost shown.
    const [sx] = shown(tile('Lena'))
    expect(sx).toBeLessThan(x0); expect(sx).toBeGreaterThan(x0 - 900)
    expect(svg()).toHaveAttribute('data-move-refused')
    // Preview == commit: the drop lands where the ghost sat (within a grid-snap unit — settle re-stacks in the group).
    end(); fireEvent.click(svg())
    expect(svg()).not.toHaveAttribute('data-move-refused')
    const [lx, ly] = xy(tile('Lena'))
    expect(Math.abs(lx - sx)).toBeLessThanOrEqual(8)
    expect(Math.abs(ly - y0 - 16)).toBeLessThanOrEqual(Math.max(8, 6 / z))
  })
})

describe('L3 cad-selection-gestures (§30.4 / audit items 1 + 4)', () => {
  it('⌘-drag is a CONTAIN marquee: a card only partly inside stays out, one held whole comes in; ⇧ still adds', () => {
    render(<HomeActivityMap {...props} />)
    const [ax, ay] = xy(tile('Amira')), [vx, vy] = xy(tile('Lena')), z = zoom()
    const left = Math.min(ax, vx) - 400, top = Math.min(ay, vy) - 200, bottom = Math.max(ay, vy) + 200
    // ⌥⌘: members, whole only. Stop the rectangle at the agent's centre → Lena is cut, Amira (to the left) is whole.
    const cut = vx > ax ? vx : ax, wholeName = vx > ax ? 'Amira' : 'Lena', cutName = vx > ax ? 'Lena' : 'Amira'
    start(svg(), left * z, top * z, { altKey: true, metaKey: true }); move(cut * z, bottom * z); end(cut * z, bottom * z)
    expect(selectedNames()).toContain(wholeName); expect(selectedNames()).not.toContain(cutName)
    // The same rectangle with ⌥ alone (touch) takes both.
    start(svg(), left * z, top * z, { altKey: true }); move(cut * z, bottom * z); end(cut * z, bottom * z)
    expect(selectedNames()).toEqual(expect.arrayContaining([wholeName, cutName]))
  })
  it('a press on empty canvas gives the map focus, so ⌘A and Esc work right after it', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }))
    ;(document.body as HTMLElement).focus()
    expect(shell().contains(document.activeElement)).toBe(false)
    start(svg(), 5, 5); end(5, 5)
    expect(shell().contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'a', metaKey: true, ctrlKey: true })
    expect(scopeChip()).toHaveTextContent('2 selected')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(svg().querySelectorAll('[data-multiselected="true"]')).toHaveLength(0)
  })
  it('undo restores the selection the write was made on (§30.10)', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.click(tile('Amira')); fireEvent.click(tile('Lena'), { shiftKey: true })
    const z = zoom()
    start(tile('Amira')); move(100 + 30 * z, 100 + 20 * z); end()
    expect(toast()).toHaveTextContent('Moved 2 selected')
    fireEvent.keyDown(shell(), { key: 'Escape' })
    expect(selectedNames()).toEqual([])
    fireEvent.keyDown(shell(), { key: 'z', metaKey: true, ctrlKey: true })
    expect(new Set(selectedNames())).toEqual(new Set(['Amira', 'Lena']))
  })
})
