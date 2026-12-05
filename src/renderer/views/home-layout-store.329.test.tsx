/** 329 (audit 325-layout 1, 3, 4): the saved map layout has exactly ONE writer. Workspace always mounts Home, and an agent can
 *  open the same Home ('agent-interactions') in a pane: before, each mount loaded its own copy of the document and saved it
 *  whole, so the later save erased the other map's edits. A failed save was silent and never retried. An agent added while
 *  a card was being dragged lost its placement to the drop (and to a cancel). Driven through the real hook. */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOME_LAYOUT_KEY, headerLayoutKey, loadLayout, nodeLayoutKey } from './home-layout'
import { homeContainers } from './home-containers'
import { agent, rawModel, scene } from './home-layout-invariants.fixtures'
import { useHomeLayout } from './useHomeLayout'

const raw = () => rawModel(scene({ runs: [], receipts: [], agents: [agent('a', 'hw', 'Ops'), agent('b', 'hw', 'Ops'), agent('c', 'hw', 'Ops')] }))
const placed = () => Object.keys(loadLayout().positions).filter(k => k.includes('new-'))
const pane = (id: string) => `node:${JSON.stringify(['pane', id])}`
beforeEach(() => localStorage.clear())
/** happy-dom's Storage keeps a spied method after vi.restoreAllMocks: every storage spy is restored by hand. */
const spies: Array<{ mockRestore: () => void }> = []
afterEach(() => { for (const s of spies.splice(0)) s.mockRestore(); vi.restoreAllMocks(); localStorage.clear() })

describe('329-1: two mounted Home maps share one document', () => {
  it('an edit in either map survives the other map\'s next save', () => {
    const model = raw()
    const home = renderHook(() => useHomeLayout(model, true))
    const view = renderHook(() => useHomeLayout(model, true))
    act(() => { home.result.current.placeNewCard('new-1', { x: 400, y: 300 }, []) })
    act(() => { view.result.current.placeNewCard('new-2', { x: 900, y: 300 }, []) })
    expect(placed().toSorted()).toEqual([pane('new-1'), pane('new-2')])
    // The hidden Home writes next (a nudge) — it must not take back the pane's card.
    act(() => home.result.current.toggleSelected(pane('new-1')))
    act(() => { home.result.current.nudge(40, 0) })
    expect(placed().toSorted()).toEqual([pane('new-1'), pane('new-2')])
    // …and its unmount flush (the founder closes the pane, Home keeps running) neither.
    view.unmount(); home.unmount()
    expect(placed().toSorted()).toEqual([pane('new-1'), pane('new-2')])
  })

  it('a write in one map is drawn by the other (no stale copy left to save)', () => {
    const model = raw()
    const home = renderHook(() => useHomeLayout(model, true))
    const view = renderHook(() => useHomeLayout(model, true))
    const key = nodeLayoutKey(model.nodes.find(n => n.agent?.paneId === 'a')!)
    const x = (map: typeof home) => map.result.current.model.nodes.find(n => nodeLayoutKey(n) === key)!.x
    const before = x(home)
    act(() => view.result.current.toggleSelected(key))
    act(() => { view.result.current.nudge(200, 0) })
    expect(x(view)).toBeGreaterThan(before + 40)
    expect(x(home)).toBe(x(view))
    // Undo is one stack too: ⌘Z in the hidden Home takes back the pane's write.
    expect(home.result.current.canUndo).toBe(true)
    act(() => home.result.current.undo())
    expect(x(view)).toBe(before)
  })
})

describe('329-3: a failed layout save is retried and reported', () => {
  it('QuotaExceededError on the write: the edit lands once storage accepts it again, and Health hears of it', () => {
    vi.useFakeTimers()
    const report = vi.fn()
    ;(window.workspace as unknown as { homeLayout: unknown }).homeLayout = { saveState: report }
    const real = localStorage.setItem.bind(localStorage)
    let full = true
    spies.push(vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (full && k === HOME_LAYOUT_KEY) throw new DOMException('quota', 'QuotaExceededError')
      real(k, v)
    }))
    const home = renderHook(() => useHomeLayout(raw(), true))
    act(() => { home.result.current.placeNewCard('new-1', { x: 400, y: 300 }, []) })
    expect(placed()).toEqual([])
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ failing: true }))
    full = false
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(placed()).toEqual([pane('new-1')])
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ failing: false }))
    home.unmount()
  })
})

describe('329-3b: storage that refuses the geometry still gets the anchors', () => {
  it('a write too big for the quota saves the positions without the geometry, and says so', () => {
    const report = vi.fn()
    ;(window.workspace as unknown as { homeLayout: unknown }).homeLayout = { saveState: report }
    const real = localStorage.setItem.bind(localStorage)
    spies.push(vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k === HOME_LAYOUT_KEY && v.includes('"geometry"')) throw new DOMException('quota', 'QuotaExceededError')
      real(k, v)
    }))
    const home = renderHook(() => useHomeLayout(raw(), true))
    act(() => { home.result.current.placeNewCard('new-1', { x: 400, y: 300 }, []) })
    expect(placed()).toEqual([pane('new-1')])
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ failing: true, geometryDropped: true }))
    home.unmount()
  })
})

describe('329-4: Add agent during a drag keeps the new card where it was placed', () => {
  function pressCard(api: ReturnType<typeof useHomeLayout>, key: string) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), card = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    card.setAttribute('data-layout-key', key); svg.appendChild(card); document.body.appendChild(svg)
    const view = { x: 0, y: 0, zoom: 1 }
    act(() => api.down({ button: 0, pointerId: 1, clientX: 100, clientY: 100, target: card, currentTarget: svg, preventDefault() {}, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false } as never, view))
    return { move: (dx: number) => act(() => api.move(new PointerEvent('pointermove', { pointerId: 1, clientX: 100 + dx, clientY: 100 }))), up: (cancel = false) => act(() => api.up(new PointerEvent('pointerup', { pointerId: 1, clientX: 300, clientY: 100 }), undefined, cancel)) }
  }
  it.each([['dropped', false], ['cancelled', true]])('the drag is %s after the spawn returns', (_name, cancel) => {
    const model = raw()
    const { result } = renderHook(() => useHomeLayout(model, true))
    const key = nodeLayoutKey(model.nodes.find(n => n.agent?.paneId === 'a')!)
    const g = pressCard(result.current, key)
    g.move(200)
    let anchor: { x: number; y: number } | undefined
    act(() => { result.current.placeNewCard('new-1', { x: 1400, y: 900 }, []) })
    anchor = loadLayout().positions[pane('new-1')]
    expect(anchor).toMatchObject({ x: 1400, y: 900, manual: true })
    g.up(cancel)
    // The next write of any kind (here a nudge of another card) saves the document as the map now holds it.
    act(() => result.current.toggleSelected(nodeLayoutKey(model.nodes.find(n => n.agent?.paneId === 'b')!)))
    act(() => { result.current.nudge(0, 40) })
    expect(loadLayout().positions[pane('new-1')]).toMatchObject({ x: 1400, y: 900, manual: true })
  })
})

/** 329 r2 (VERDICT-268): sharing the document is not one writer. Each map derives layout state from its OWN model (201's
 *  pending group after a drop, its stored collapsed lists, its width); a second map reconciling into the shared document
 *  reverted the first one's drop. One map holds the writer lease; the others draw and never write. */
describe('329-1 r2: exactly one map writes the layout', () => {
  const mk = (aGroup = 'Ops') => rawModel(scene({ runs: [], receipts: [], agents: [agent('a', 'hw', aGroup), agent('b', 'hw', 'Ops'), agent('c', 'hw', 'Ops'), agent('d', 'hw', 'Design'), agent('e', 'hw', 'Design')] }))
  const memberOf = (id: string) => (JSON.parse(loadLayout().geometry?.membership || '[]') as string[][]).find(m => m[0] === pane(id))?.[2]
  const boxes = (api: ReturnType<typeof useHomeLayout>) => homeContainers(api.model, api.sizes).map(c => `${c.key}@${c.left},${c.top},${c.right},${c.bottom}`).join(' | ')
  const stored = () => (loadLayout().geometry?.containers ?? []).map(c => `${c.key}@${c.left},${c.top},${c.right},${c.bottom}`).join(' | ')
  type Props = { raw: ReturnType<typeof mk>; visible: boolean }
  const map = (raw: ReturnType<typeof mk>, visible: boolean) => renderHook(({ raw, visible }: Props) => useHomeLayout(raw, true, { visible }), { initialProps: { raw, visible } })

  it('the pane drags card a into Design (a reparent drop) while the hidden Home redraws and polls: the drop survives', () => {
    vi.useFakeTimers()
    const home = map(mk(), true)
    act(() => { vi.advanceTimersByTime(1_000) })
    // The founder opens Home in a pane: that tab is in front, the always-mounted Home behind it is hidden.
    const view = renderHook(({ raw, visible }: Props) => useHomeLayout(raw, true, { visible, onReparent: () => { reparented = true } }), { initialProps: { raw: mk(), visible: true } })
    let reparented = false
    home.rerender({ raw: mk(), visible: false })
    act(() => { vi.advanceTimersByTime(1_000) })
    const a = view.result.current.model.nodes.find(n => n.agent?.paneId === 'a')!
    const design = homeContainers(view.result.current.model, view.result.current.sizes).find(c => c.key === headerLayoutKey('group', 'hw::Design'))!
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), card = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    card.setAttribute('data-layout-key', pane('a')); svg.appendChild(card); document.body.appendChild(svg)
    const at = { x: (design.left + design.right) / 2, y: (design.top + design.bottom) / 2 }
    act(() => view.result.current.down({ button: 0, pointerId: 7, clientX: a.x, clientY: a.y, target: card, currentTarget: svg, preventDefault() {}, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false } as never, { x: 0, y: 0, zoom: 1 }))
    act(() => view.result.current.move(new PointerEvent('pointermove', { pointerId: 7, clientX: (a.x + at.x) / 2, clientY: (a.y + at.y) / 2 })))
    act(() => view.result.current.move(new PointerEvent('pointermove', { pointerId: 7, clientX: at.x, clientY: at.y })))
    act(() => view.result.current.up(new PointerEvent('pointerup', { pointerId: 7, clientX: at.x, clientY: at.y })))
    expect(reparented).toBe(true)
    // 201: the pane's pending group holds a in Design until the poll agrees; the hidden Home's model still has a in Ops.
    view.rerender({ raw: mk('Design'), visible: true })
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(memberOf('a')).toBe('Design')
    for (let poll = 0; poll < 5; poll++) { home.rerender({ raw: mk(), visible: false }); act(() => { vi.advanceTimersByTime(1_000) }) }
    expect(memberOf('a')).toBe('Design')
    expect(stored()).toBe(boxes(view.result.current))
    // The pane closes: Home (alone, hidden) takes the lease and writes again — from its model, once the poll agrees.
    view.unmount()
    home.rerender({ raw: mk('Design'), visible: false }); act(() => { vi.advanceTimersByTime(1_000) })
    expect(memberOf('a')).toBe('Design')
    home.unmount()
  })

  it('verifier probe C: the pane commits while its model has a in Design; the store redraws the other map; nothing reverts', () => {
    vi.useFakeTimers()
    const home = map(mk(), true), view = map(mk(), true)
    act(() => { vi.advanceTimersByTime(2_000) })
    view.rerender({ raw: mk('Design'), visible: true })
    act(() => view.result.current.toggleSelected(pane('b')))
    act(() => { view.result.current.nudge(0, 40) })
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(memberOf('a')).toBe('Design')
    expect(stored()).toBe(boxes(view.result.current))
    home.unmount(); view.unmount()
  })

  it('the lease: the map acted in writes; a shown map takes it from a hidden one; a hidden writer alone keeps it', () => {
    vi.useFakeTimers()
    const writes = vi.spyOn(localStorage, 'setItem'); spies.push(writes)
    const layoutWrites = () => writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY).length
    const home = map(mk(), true)
    act(() => { vi.advanceTimersByTime(1_000) })
    // Home alone, hidden behind a project tab, still saves an arrival (L2c).
    home.rerender({ raw: mk(), visible: false })
    let n = layoutWrites()
    home.rerender({ raw: rawModel(scene({ runs: [], receipts: [], agents: [agent('a', 'hw', 'Ops'), agent('b', 'hw', 'Ops'), agent('c', 'hw', 'Ops'), agent('d', 'hw', 'Design'), agent('e', 'hw', 'Design'), agent('f', 'hw', 'Ops')] })), visible: false })
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(layoutWrites()).toBeGreaterThan(n)
    // A pane is shown: it takes the lease; the hidden Home's polls write nothing from now on.
    const view = map(mk(), true)
    act(() => { vi.advanceTimersByTime(1_000) })
    n = layoutWrites()
    for (let poll = 0; poll < 5; poll++) { home.rerender({ raw: mk('Design'), visible: false }); act(() => { vi.advanceTimersByTime(1_000) }) }
    expect(layoutWrites()).toBe(n)
    // The founder comes back to Home (the pane's tab goes to the back): Home writes again, the pane does not.
    home.rerender({ raw: mk(), visible: true }); view.rerender({ raw: mk(), visible: false })
    act(() => { vi.advanceTimersByTime(1_000) })
    n = layoutWrites()
    for (let poll = 0; poll < 5; poll++) { view.rerender({ raw: mk('Design'), visible: false }); act(() => { vi.advanceTimersByTime(1_000) }) }
    expect(layoutWrites()).toBe(n)
    expect(memberOf('a')).toBe('Ops')
    home.unmount(); view.unmount()
  })
})
