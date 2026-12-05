/** L8 cad-inspector-precision: an x / y / w / h edit in the Inspector is the same write a drag makes — one undo entry. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { birdBite, NOW } from '../home-layout-invariants.fixtures'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { useHomeConstraints } from './constraints-store'

let surfaceWidth = 1440
const observers: Array<(entries: Array<{ contentRect: { width: number; height: number } }>) => void> = []
beforeEach(() => {
  surfaceWidth = 1440; observers.length = 0; localStorage.clear()
  useHomeConstraints.setState({ locked: new Set(), pinned: new Set() })
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: surfaceWidth, height: 900, right: surfaceWidth, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const svg = () => screen.getByLabelText('Workspace activity map')
const PROJECT = 'header:["project","birdbite"]'
const box = (key: string) => { const e = svg().querySelector(`.home-container-boundary[data-container-key='${key}']`)!; return ['x', 'y', 'width', 'height'].map(k => Math.round(Number(e.getAttribute(k)))) }
const field = (name: string) => screen.getByRole('textbox', { name: `${name} (world units)` }) as HTMLInputElement

describe('Inspector x / y / w / h', () => {
  it('shows the selected project\'s rect as inputs; X commits a move by the delta and one undo restores it; W commits a resize', () => {
    const s = birdBite(); localStorage.setItem('home-collapsed-groups', JSON.stringify([]))
    render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Inspector' }))
    const header = svg().querySelector(`foreignObject[data-layout-key='${PROJECT}'] .home-container-grab`) as HTMLElement
    fireEvent.click(header)
    const before = box(PROJECT)
    expect(Number(field('X').value)).toBe(before[0]); expect(Number(field('W').value)).toBe(before[2])
    const writes = vi.spyOn(localStorage, 'setItem')
    // 368: a project moved onto another lands at the nearest free spot (it never pushes one), so the move goes left, into free space.
    fireEvent.change(field('X'), { target: { value: String(before[0] - 40) } }); fireEvent.keyDown(field('X'), { key: 'Enter' })
    const moved = box(PROJECT)
    expect(moved[0]).toBe(before[0] - 40); expect(moved[1]).toBe(before[1])
    expect(writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY).length).toBe(1)
    expect(field('X').value).toBe(String(before[0] - 40))
    fireEvent.keyDown(document.querySelector('.home-map-shell')!, { key: 'z', metaKey: true, ctrlKey: true })
    expect(box(PROJECT)[0]).toBe(before[0])
    fireEvent.change(field('W'), { target: { value: String(before[2] + 100) } }); fireEvent.blur(field('W'))
    expect(box(PROJECT)[2]).toBe(before[2] + 100)
    expect(writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY).length).toBe(3) // move, undo, resize
  })
  it('an agent card: x / y editable, w / h not; a locked subject takes no edit', () => {
    const s = birdBite(); localStorage.setItem('home-collapsed-groups', JSON.stringify([]))
    render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Inspector' }))
    fireEvent.click(svg().querySelectorAll('g.home-agent-tile[data-layout-key]')[0])
    expect(field('W')).toBeDisabled(); expect(field('X')).not.toBeDisabled()
    act(() => { useHomeConstraints.setState({ locked: new Set(['project:birdbite']), pinned: new Set() }) })
    const header = svg().querySelector(`foreignObject[data-layout-key='${PROJECT}'] .home-container-grab`) as HTMLElement
    fireEvent.click(header)
    expect(field('X')).toBeDisabled()
  })
})
