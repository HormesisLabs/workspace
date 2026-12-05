/** BRIEF §13 on the map: one move session — nothing else moves during a drag, the drop lands where shown and pushes
 *  overlapped siblings the shortest way (never the dropped one to the bottom, §12), Esc cancels, arrows nudge, guides,
 *  cards dropped into another group's body join it. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from './home-layout'
import { publishHomeConstraints } from './home/constraints-store'


const now = Date.now()
const agent = (project: string, projectName: string, group: string, i: number) => ({ paneId: `${project}-${group}-${i}`, tabId: `tab-${project}-${group}-${i}`, sessionId: `s-${project}-${group}-${i}`, title: `${projectName} ${group} ${i}`, state: 'working', projectId: project, projectName, group })
const agents = [...['Backend', 'Frontend'].flatMap(g => [0, 1].map(i => agent('lograven', 'LogRaven', g, i))), ...['Ops'].flatMap(g => [0, 1].map(i => agent('billy', 'BirdBite', g, i)))]
const props = { runs: [] as never, agents: agents as never, receipts: [], query: '', now, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
const zoom = () => 900 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
const P = (id: string) => `header:${JSON.stringify(['project', id])}`
/** Displayed box: attributes plus a live move's CSS offset. */
const box = (key: string) => { const r = [...svg().querySelectorAll('rect.home-container-boundary')].find(e => e.getAttribute('data-container-key') === key)!; const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => Number(r.getAttribute(k))); const [ox, oy] = ((r as SVGElement).style.translate || '0px 0px').split(' ').map(v => parseFloat(v) || 0); return { left: x + ox, top: y + oy, right: x + w + ox, bottom: y + h + oy } }
const boxes = () => Object.fromEntries([...svg().querySelectorAll('rect.home-container-boundary')].map(e => [e.getAttribute('data-container-key'), [...['x', 'y', 'width', 'height'].map(k => e.getAttribute(k)), (e as SVGElement).style.translate || ''].join(',')]))
const header = (id: string) => svg().querySelector(`foreignObject[data-layout-key='${P(id)}'] .home-map-project-header`)!.firstElementChild!
const press = (target: Element, x = 100, y = 100) => fireEvent.pointerDown(target, { pointerId: 1, button: 0, clientX: x, clientY: y })
const drag = (x: number, y: number, extra: Record<string, unknown> = {}) => fireEvent.pointerMove(svg(), { pointerId: 1, clientX: x, clientY: y, ...extra })
const release = () => fireEvent.pointerUp(svg(), { pointerId: 1 })
const shell = () => svg().closest('.home-map-shell')!
const stored = () => readLayout(localStorage.getItem(HOME_LAYOUT_KEY))

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  localStorage.clear()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { ...(window as unknown as { workspace?: Record<string, unknown> }).workspace, tabs: { setGroup: vi.fn(async () => ({ ok: true })) } }
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('§13 move session on the map', () => {
  it('during the drag nothing but the dragged project moves (no settling pass), and the drop lands exactly where shown', () => {
    render(<HomeActivityMap {...props} />)
    const start = boxes(), others = Object.keys(start).filter(k => !k.includes('lograven'))
    press(header('lograven'))
    for (let i = 1; i <= 10; i++) {
      drag(100 + i * 23, 100 + i * 41, { metaKey: true })
      for (const k of others) expect(boxes()[k], `${k} frame ${i}`).toBe(start[k])
    }
    const shown = box(P('lograven'))
    release()
    const landed = box(P('lograven'))
    expect(landed.left).toBeCloseTo(shown.left, 5); expect(landed.top).toBeCloseTo(shown.top, 5)
  })

  it('founder rule: a project dragged into another by 120 pushes it by the overlap only, along the drag axis, never on the other axis', () => {
    render(<HomeActivityMap {...props} />)
    const log0 = box(P('lograven')), billy0 = box(P('billy'))
    // Line BirdBite up just beside LogRaven along the axis they are stacked on, then push 120 into it.
    const vertical = billy0.top >= log0.bottom || log0.top >= billy0.bottom
    const gap = vertical ? (billy0.top >= log0.bottom ? billy0.top - log0.bottom : log0.top - billy0.bottom) : (billy0.left >= log0.right ? billy0.left - log0.right : log0.left - billy0.right)
    const toward = vertical ? (billy0.top >= log0.bottom ? 1 : -1) : (billy0.left >= log0.right ? 1 : -1)
    const push = gap + 120
    const d = vertical ? { x: 0, y: toward * push } : { x: toward * push, y: 0 }
    press(header('lograven')); drag(100 + d.x * zoom(), 100 + d.y * zoom(), { metaKey: true }); release()
    const log = box(P('lograven')), billy = box(P('billy'))
    const moved = { x: billy.left - billy0.left, y: billy.top - billy0.top }
    if (vertical) { expect(moved.x).toBe(0); expect(Math.abs(moved.y)).toBeLessThanOrEqual(120 + 1.5); expect(Math.sign(moved.y) || toward).toBe(toward) }
    else { expect(moved.y).toBe(0); expect(Math.abs(moved.x)).toBeLessThanOrEqual(120 + 1.5); expect(Math.sign(moved.x) || toward).toBe(toward) }
    // Pushed to contact, never further: the two touch (or LogRaven stopped at contact against the canvas edge).
    const apart = vertical ? (toward > 0 ? billy.top - log.bottom : log.top - billy.bottom) : (toward > 0 ? billy.left - log.right : log.left - billy.right)
    expect(apart).toBeGreaterThanOrEqual(-.5); expect(apart).toBeLessThanOrEqual(1.5)
    fireEvent.keyDown(shell(), { key: 'z', metaKey: true, ctrlKey: true })
    expect(box(P('lograven'))).toEqual(log0); expect(box(P('billy'))).toEqual(billy0)
  })

  it('§12: a project dropped onto a project the user placed earlier is never sent to the bottom — it pushes, or stops at contact', () => {
    render(<HomeActivityMap {...props} />)
    const log0 = box(P('lograven'))
    press(header('billy')); drag(100 + 8 * zoom(), 100, { metaKey: true }); release()
    const billy = box(P('billy'))
    expect(stored().positions[P('billy')].manual).toBe(true)
    const d = { x: billy.left + 40 - log0.left, y: billy.top + 40 - log0.top }
    press(header('lograven')); drag(100 + d.x * zoom(), 100 + d.y * zoom(), { metaKey: true }); release()
    const log = box(P('lograven')), billyAfter = box(P('billy'))
    // It lands on the drag path, between where it started and where it was dropped — never past it, never below everything.
    const t = Math.abs(d.y) >= Math.abs(d.x) ? (log.top - log0.top) / d.y : (log.left - log0.left) / d.x
    expect(t).toBeGreaterThanOrEqual(-.01); expect(t).toBeLessThanOrEqual(1.01)
    expect(Math.min(log.right, billyAfter.right) - Math.max(log.left, billyAfter.left) <= .5 || Math.min(log.bottom, billyAfter.bottom) - Math.max(log.top, billyAfter.top) <= .5).toBe(true)
  })

  it('r2 push rule, frame by frame: the pushed project follows the dragged one along the drag axis only, never jumps, never more than the overlap; nothing re-renders until the drop', () => {
    render(<HomeActivityMap {...props} />)
    const log0 = box(P('lograven')), billy0 = box(P('billy'))
    const vertical = billy0.top >= log0.bottom || log0.top >= billy0.bottom
    const toward = vertical ? (billy0.top >= log0.bottom ? 1 : -1) : (billy0.left >= log0.right ? 1 : -1)
    const gap = vertical ? (toward > 0 ? billy0.top - log0.bottom : log0.top - billy0.bottom) : (toward > 0 ? billy0.left - log0.right : log0.left - billy0.right)
    const writes = vi.spyOn(localStorage, 'setItem')
    press(header('lograven'))
    let prev = billy0, prevPointer = 0
    for (let i = 1; i <= 12; i++) {
      const along = i * (gap + 240) / 12, d = vertical ? { x: 0, y: toward * along } : { x: toward * along, y: 0 }
      drag(100 + d.x * zoom(), 100 + d.y * zoom(), { metaKey: true })
      const b = box(P('billy')), l = box(P('lograven'))
      const moved = vertical ? { a: b.top - billy0.top, o: b.left - billy0.left } : { a: b.left - billy0.left, o: b.top - billy0.top }
      expect(moved.o, `frame ${i}: never on the other axis`).toBe(0)
      expect(Math.sign(moved.a) || toward, `frame ${i}: along the drag`).toBe(toward)
      const depth = Math.max(0, along - gap)
      expect(Math.abs(moved.a), `frame ${i}: ≤ overlap`).toBeLessThanOrEqual(depth + 1.5)
      const step = Math.abs(vertical ? b.top - prev.top : b.left - prev.left)
      expect(step, `frame ${i}: no jump`).toBeLessThanOrEqual(along - prevPointer + 1.5)
      // It touches the dragged project once pushed (or has not been reached yet).
      if (depth > 0) { const apart = vertical ? (toward > 0 ? b.top - l.bottom : l.top - b.bottom) : (toward > 0 ? b.left - l.right : l.left - b.right); expect(apart).toBeLessThanOrEqual(1.5) }
      prev = b; prevPointer = along
    }
    expect(writes.mock.calls.filter(c => c[0] === HOME_LAYOUT_KEY)).toHaveLength(0)
    const shown = box(P('billy'))
    release()
    expect(box(P('billy'))).toEqual(shown) // the drop commits what was shown
  })

  // 368: no project is pushed any more (pinned or not); the dragged one lands at the nearest free spot, here flush against it.
  it('r2: a pinned project cannot be pushed — the dragged one stops at contact and the readout says why', () => {
    render(<HomeActivityMap {...props} />)
    publishHomeConstraints({ pinned: ['project:billy'] })
    try {
      const log0 = box(P('lograven')), billy0 = box(P('billy'))
      const vertical = billy0.top >= log0.bottom || log0.top >= billy0.bottom
      const toward = vertical ? (billy0.top >= log0.bottom ? 1 : -1) : (billy0.left >= log0.right ? 1 : -1)
      const gap = vertical ? (toward > 0 ? billy0.top - log0.bottom : log0.top - billy0.bottom) : (toward > 0 ? billy0.left - log0.right : log0.left - billy0.right)
      const d = vertical ? { x: 0, y: toward * (gap + 200) } : { x: toward * (gap + 200), y: 0 }
      press(header('lograven')); drag(100 + d.x * zoom(), 100 + d.y * zoom(), { metaKey: true })
      expect(box(P('billy'))).toEqual(billy0)
      const l = box(P('lograven'))
      const apart = vertical ? (toward > 0 ? billy0.top - l.bottom : l.top - billy0.bottom) : (toward > 0 ? billy0.left - l.right : l.left - billy0.right)
      expect(apart).toBeGreaterThanOrEqual(-.5); expect(apart).toBeLessThanOrEqual(1.5)
      expect(screen.getByTestId('home-drag-delta').textContent).toMatch(/lands clear of BirdBite/)
      release()
      expect(box(P('billy'))).toEqual(billy0)
    } finally { publishHomeConstraints({ pinned: [] }) }
  })

  it('Esc during the drag puts everything back at the snapshot and writes nothing', () => {
    render(<HomeActivityMap {...props} />)
    const start = boxes(), writes = vi.spyOn(localStorage, 'setItem')
    press(header('lograven')); drag(300, 260)
    fireEvent.keyDown(window, { key: 'Escape' })
    release()
    expect(boxes()).toEqual(start)
    expect(writes.mock.calls.filter(c => c[0] === HOME_LAYOUT_KEY)).toHaveLength(0)
  })

  it('snaps to the 8-unit grid without ⌘, follows the pointer exactly with ⌘, and shows the Δ readout', () => {
    render(<HomeActivityMap {...props} />)
    const log0 = box(P('lograven'))
    press(header('lograven')); drag(100 + 13.4 * zoom(), 100 + 21.7 * zoom())
    expect(screen.getByTestId('home-drag-delta').textContent).toMatch(/^Δ [+−]?\d+, [+−]?\d+$/)
    const snapped = box(P('lograven'))
    expect(Math.abs(snapped.left - (log0.left + 13.4))).toBeLessThanOrEqual(8)
    drag(100 + 13.4 * zoom(), 100 + 21.7 * zoom(), { metaKey: true })
    expect(box(P('lograven')).left).toBeCloseTo(log0.left + 13.4, 5)
    release()
  })

  it('arrow keys nudge the selection one grid unit (⇧: ten) as one committed move', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Select project LogRaven' }))
    const log0 = box(P('lograven')), writes = vi.spyOn(localStorage, 'setItem')
    fireEvent.keyDown(shell(), { key: 'ArrowRight' })
    expect(box(P('lograven')).left).toBeCloseTo(log0.left + 8, 5)
    fireEvent.keyDown(shell(), { key: 'ArrowDown', shiftKey: true })
    expect(box(P('lograven')).top).toBeCloseTo(log0.top + 80, 5)
    expect(writes.mock.calls.filter(c => c[0] === HOME_LAYOUT_KEY)).toHaveLength(2)
    fireEvent.keyDown(shell(), { key: 'z', metaKey: true, ctrlKey: true })
    expect(box(P('lograven')).top).toBeCloseTo(log0.top, 5)
  })

  it('a card dragged into another group\'s body highlights that group and joins it on drop (its tab\'s group)', () => {
    render(<HomeActivityMap {...props} />)
    const card = screen.getByRole('button', { name: /^LogRaven Backend 0 · Working/ })
    const target = box('header:["group","lograven::Frontend"]')
    const from = { x: Number(card.getAttribute('data-world-x')), y: Number(card.getAttribute('data-world-y')) }
    const to = { x: (target.left + target.right) / 2, y: target.bottom - 30 }
    // Without a screen CTM the map reads world = client / zoom + viewBox origin: press on the card's anchor, drag to the target.
    const [vx, vy] = svg().getAttribute('viewBox')!.split(' ').map(Number), client = (p: { x: number; y: number }) => ({ x: (p.x - vx) * zoom(), y: (p.y - vy) * zoom() })
    press(card, client(from).x, client(from).y)
    drag(client(to).x, client(to).y, { metaKey: true })
    expect(svg().querySelector('rect.home-container-boundary[data-drop-target]')?.getAttribute('data-container-key')).toBe('header:["group","lograven::Frontend"]')
    release()
    expect((window as unknown as { workspace: { tabs: { setGroup: ReturnType<typeof vi.fn> } } }).workspace.tabs.setGroup).toHaveBeenCalledWith('tab-lograven-Backend-0', 'Frontend')
  })
})
