import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY, HOME_CAMERA_KEY, saveCamera } from './home-layout'
import { live1215 } from './home/geometry-live1215.data'
const props = { runs: [], receipts: [], agents: live1215, query: '', now: 1_790_081_000_000, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
beforeEach(() => {
  localStorage.clear(); vi.useFakeTimers()
  vi.stubGlobal('WheelEvent', class extends MouseEvent { deltaY: number; deltaMode: number; constructor(type: string, init: WheelEventInit) { super(type, init); this.deltaY = init.deltaY ?? 0; this.deltaMode = init.deltaMode ?? 0 } })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const old = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? { x: 0, y: 0, left: 0, top: 0, width: 1488, height: 800, right: 1488, bottom: 800, toJSON() {} } as DOMRect : old.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })
const boxes = () => [...document.querySelectorAll('.home-container-boundary')].map(e => [e.getAttribute('data-container-key'), ...['x','y','width','height'].map(k => e.getAttribute(k))])
it('real camera events preserve document bytes and rendered SVG rectangles through the entire round-trip', () => {
  // A2 (358, fix 3): a fresh map opens arranged and framed, here at the 0.4 floor, where three wheel steps out reach the
  // camera's own floor and the way back cannot be exact. A saved camera is kept, so the round trip starts at zoom 1, as before.
  saveCamera({ x: -12, y: 0, zoom: 1 })
  render(<HomeActivityMap {...props} />)
  act(() => vi.advanceTimersByTime(600))
  const before = boxes(), bytes = localStorage.getItem(HOME_LAYOUT_KEY), svg = screen.getByLabelText('Workspace activity map'), camera = svg.getAttribute('viewBox')
  expect(before).toHaveLength(59); expect(bytes).not.toBeNull()
  for (const deltaY of [450, 450, 450, -450, -450, -450]) {
    fireEvent.wheel(svg, { deltaY, clientX: 700, clientY: 400 })
    act(() => vi.advanceTimersByTime(600))
    expect(boxes()).toEqual(before)
    expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(bytes)
  }
  expect(localStorage.getItem(HOME_CAMERA_KEY)).not.toBeNull()
  svg.getAttribute('viewBox')!.split(' ').map(Number).forEach((n, i) => expect(n).toBeCloseTo(Number(camera!.split(' ')[i]), 8))
})

it.each([false, true])('loading is not a membership transaction (persisted geometry: %s)', withGeometry => {
  render(<HomeActivityMap {...props} />)
  act(() => vi.advanceTimersByTime(600))
  const expected = boxes(), saved = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!)
  cleanup()
  if (!withGeometry) delete saved.geometry
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(saved))
  const view = render(<HomeActivityMap {...props} agents={[]} readiness="loading" />)
  act(() => vi.advanceTimersByTime(600))
  expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(JSON.stringify(saved))
  view.rerender(<HomeActivityMap {...props} readiness="live" />)
  act(() => vi.advanceTimersByTime(600))
  expect(boxes()).toEqual(expected)
  const restored = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!)
  expect(restored.positions).toEqual(saved.positions)
  expect(restored.sizes).toEqual(saved.sizes)
})
