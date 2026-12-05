import { Profiler } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as rowFit from './home/card-row-fit'
vi.mock('./home/card-row-fit', async original => {
  const m = await original<typeof import('./home/card-row-fit')>()
  return { ...m, fitRow: vi.fn(m.fitRow) }
})
// Structural verification deliberately rebuilds cache hits; measure the production cache path.
vi.mock('./home/card-cache', async original => {
  const m = await original<typeof import('./home/card-cache')>()
  return { ...m, createCardCache: () => m.createCardCache(false) }
})
import { FEATURES } from '../../shared/feature-flags'
import { readFileSync } from 'node:fs'
import { HomeActivityMap } from './HomeActivityMap'
const now = 1_800_000_000_000
const agents = () => Array.from({ length: 12 }, (_, i) => ({ paneId: `p${i}`, sessionId: `s${i}`, tabId: `t${i}`, title: `Agent ${i}`, state: 'idle', projectId: 'project', projectName: 'Project', group: 'Backend', lastOutputAt: now - 60_000 }))
const props = { runs: [], receipts: [], query: '', now, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const originalFlags = { ...FEATURES }
// Read the build's flips locally: importing a main-process test helper crosses tsconfig.web's boundary.
const buildScript = readFileSync('scripts/founder-build.mjs', 'utf8')
const buildFlips = [...buildScript.matchAll(/nextFlags\.replace\(\/\(\\n\\s\*(\w+):\\s\*\)(true|false)\(,\)\//g)]
function flagsFor(founder: boolean) {
  const flags: Record<string, boolean> = { ...originalFlags }
  expect(buildFlips.some(m => m[1] === 'founderTools')).toBe(true)
  for (const [, name, from] of buildFlips) {
    if (from === 'false') flags[name] = founder
    else if (founder) flags[name] = false
  }
  return flags
}
describe.each([false, true])('613 camera and poll (founder=%s)', founder => {
beforeEach(() => {
  Object.assign(FEATURES, flagsFor(founder))
  localStorage.clear()
  localStorage.setItem('hw.home.layout.v1', JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom: 1 } }))
  vi.useFakeTimers({ now })
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('WheelEvent', class extends MouseEvent { deltaY: number; deltaMode: number; constructor(type: string, init: WheelEventInit) { super(type, init); this.deltaY = init.deltaY ?? 0; this.deltaMode = init.deltaMode ?? 0 } })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { Object.assign(FEATURES, originalFlags); cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
function mount(rowsForPoll = agents) {
  let commits = 0
  const tree = (rows = rowsForPoll()) => <Profiler id="map" onRender={() => commits++}><HomeActivityMap {...props} agents={rows} /></Profiler>
  const result = render(tree())
  act(() => vi.advanceTimersByTime(9000))
  result.rerender(tree())
  return { ...result, poll: (rows = rowsForPoll()) => result.rerender(tree(rows)), commits: () => commits, svg: result.getByLabelText('Workspace activity map') }
}
it('unchanged polls do not fit card text; changed data still reaches the card', () => {
  const m = mount()
  vi.mocked(rowFit.fitRow).mockClear()
  m.poll()
  expect(rowFit.fitRow).not.toHaveBeenCalled()
  m.poll(agents().map((a, i) => i ? a : { ...a, title: 'Renamed agent' }))
  expect(m.getByRole('button', { name: /Renamed agent.*Idle/i })).toBeTruthy()
  expect(rowFit.fitRow).toHaveBeenCalled()
})
it('pan frames paint without committing React; release commits the final camera', () => {
  const m = mount(), svg = m.svg
  fireEvent.pointerDown(svg, { pointerId: 1, button: 1, clientX: 300, clientY: 300 })
  fireEvent.pointerMove(svg, { pointerId: 1, clientX: 290, clientY: 295 })
  act(() => vi.advanceTimersByTime(16))
  const mini = document.querySelector('.home-minimap-view')!
  const miniBefore = mini.getAttribute('x')
  const commits = m.commits(), before = svg.getAttribute('viewBox')
  for (let i = 2; i < 8; i++) {
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 300 - i * 10, clientY: 300 - i * 5 })
    act(() => vi.advanceTimersByTime(16))
  }
  expect(svg.getAttribute('viewBox')).not.toBe(before)
  expect(svg.getAttribute('viewBox')).not.toContain('NaN')
  expect(m.commits()).toBe(commits)
  expect(mini.getAttribute('x')).not.toBe(miniBefore)
  const final = svg.getAttribute('viewBox')
  fireEvent.pointerUp(window, { pointerId: 1 })
  m.poll()
  expect(svg.getAttribute('viewBox')).toBe(final)
})

it('wheel bursts paint from the latest camera and settle once', () => {
  const m = mount(), svg = m.svg
  const before = svg.getAttribute('viewBox'), commits = m.commits()
  for (let i = 0; i < 6; i++) {
    fireEvent.wheel(svg, { deltaY: -12, deltaMode: 0, clientX: 200, clientY: 180 })
    act(() => vi.advanceTimersByTime(16))
  }
  expect(svg.getAttribute('viewBox')).not.toBe(before)
  expect(svg.getAttribute('viewBox')).not.toContain('NaN')
  expect(m.commits()).toBe(commits)
  const final = svg.getAttribute('viewBox')
  act(() => vi.advanceTimersByTime(300))
  m.poll()
  expect(svg.getAttribute('viewBox')).toBe(final)
})
it('a poll during pan preserves the live camera; cancel restores the starting camera', () => {
  const m = mount(), svg = m.svg, before = svg.getAttribute('viewBox')
  fireEvent.pointerDown(svg, { pointerId: 1, button: 1, clientX: 300, clientY: 300 })
  fireEvent.pointerMove(svg, { pointerId: 1, clientX: 240, clientY: 270 })
  act(() => vi.advanceTimersByTime(16))
  const moved = svg.getAttribute('viewBox')
  expect(moved).not.toBe(before)
  m.poll()
  expect(svg.getAttribute('viewBox')).toBe(moved)
  fireEvent.pointerCancel(svg, { pointerId: 1 })
  act(() => vi.advanceTimersByTime(16))
  expect(svg.getAttribute('viewBox')).toBe(before)
})

it('Escape restores pan and a subsequent poll cannot resurrect the cancelled camera', () => {
  const m = mount(), svg = m.svg, before = svg.getAttribute('viewBox')
  fireEvent.pointerDown(svg, { pointerId: 1, button: 1, clientX: 300, clientY: 300 })
  fireEvent.pointerMove(svg, { pointerId: 1, clientX: 240, clientY: 270 })
  act(() => vi.advanceTimersByTime(16))
  expect(svg.getAttribute('viewBox')).not.toBe(before)
  fireEvent.keyDown(window, { key: 'Escape' })
  act(() => vi.advanceTimersByTime(300))
  m.poll()
  expect(svg.getAttribute('viewBox')).toBe(before)
})
it('a large pan refills culled cards before returning to the original viewport', () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 1600, bottom: 1000, width: 1600, height: 1000, toJSON() {} } as DOMRect)
  const rows = Array.from({ length: 180 }, (_, i) => ({ ...agents()[i % 12], paneId: `p${i}`, sessionId: `s${i}`, tabId: `t${i}`, title: `Agent ${i}` }))
  const m = mount(() => rows.map(a => ({ ...a }))), svg = m.svg
  const first = svg.querySelector('[data-home-agent]')?.getAttribute('data-layout-key')
  expect(first).toBeTruthy()
  fireEvent.pointerDown(svg, { pointerId: 1, button: 1, clientX: 300, clientY: 300 })
  const commits = m.commits()
  fireEvent.pointerMove(svg, { pointerId: 1, clientX: -8000, clientY: -8000 })
  act(() => vi.advanceTimersByTime(16))
  expect(m.commits()).toBeGreaterThan(commits)
  expect([...svg.querySelectorAll('[data-home-agent]')].some(e => e.getAttribute('data-layout-key') === first)).toBe(false)
  fireEvent.pointerMove(svg, { pointerId: 1, clientX: 300, clientY: 300 })
  act(() => vi.advanceTimersByTime(16))
  expect([...svg.querySelectorAll('[data-home-agent]')].some(e => e.getAttribute('data-layout-key') === first)).toBe(true)
  fireEvent.pointerUp(window, { pointerId: 1 })
})

})
