import { useHomeDetailSlot } from '../lib/home-detail-slot'
import { CHROME_GAP_PX } from './home/chrome-insets'
import { MINI_W } from './home/minimap-model'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { useState } from 'react'
import { useHome } from '../lib/open-home'
import { withoutReactOwnerStacksInThisFile } from '../lib/react-owner-stacks.testutil'
// The map's DEV-only owner stacks were most of these tests' time (src/renderer/lib/react-owner-stacks.testutil.ts).
withoutReactOwnerStacksInThisFile()

// 317 r2: a selected card's actions open from its "···" pill (an overlay; selecting never adds a row). Idempotent.
const openActions = () => { const b = screen.queryAllByRole('button', { name: /^Actions for / }).find(x => x.getAttribute('aria-expanded') !== 'true'); if (b) fireEvent.click(b) }

beforeEach(() => { const slot=document.createElement('div');document.body.appendChild(slot);useHomeDetailSlot.setState({element:slot}) })
afterEach(() => { useHomeDetailSlot.getState().element?.remove();useHomeDetailSlot.setState({element:null});cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); useHome.setState({ inspectionRequest: 0, terminal: undefined }) })

it('preserves camera origin and scale through selection, dock resize, and switching workers', () => {
  vi.stubGlobal('PointerEvent', MouseEvent)
  let resize: ResizeObserverCallback
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resize = callback }
    observe() {}
    disconnect() {}
  })
  const inspect = vi.fn()
  render(<HomeActivityMap runs={[]} receipts={[]} query="" onInspect={inspect} onAgent={vi.fn()} onRun={vi.fn()}
    agents={Array.from({ length: 6 }, (_, n) => ({ sessionId: `s${n}`, paneId: `p${n}`, tabId: `t${n}`, title: `Worker ${n}`, projectId: 'project', state: 'working' }))} />)
  const svg = screen.getByLabelText('Workspace activity map')
  const box = () => svg.getAttribute('viewBox')!.split(' ').map(Number)
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  // A non-zero camera origin makes unwanted recentering observable.
  Object.assign(svg, { setPointerCapture: vi.fn() })
  fireEvent.pointerDown(svg, { pointerId: 1, clientX: 100, clientY: 100, button: 1 }) // middle button pans (a plain drag rubber-bands, §2)
  expect(svg).toHaveAttribute('data-panning', 'true')
  fireEvent.pointerMove(svg, { pointerId: 1, clientX: 40, clientY: 60 })
  fireEvent.pointerUp(svg)
  expect(svg).toHaveAttribute('data-panning', 'false')
  const before = box()
  expect(before.every(Number.isFinite)).toBe(true)
  expect(before[0]).toBeGreaterThan(0)
  expect(before[1]).toBeGreaterThan(0)
  fireEvent.click(screen.getByRole('button', { name: 'Worker 5 · Working' }))
  expect(box()).toEqual(before)
  act(() => resize([{ contentRect: { width: 450, height: 550 } }] as ResizeObserverEntry[], {} as ResizeObserver))
  expect(box()).toEqual([before[0], before[1], before[2] / 2, before[3]])
  fireEvent.keyDown(screen.getByRole('button', { name: 'Worker 1 · Working' }), { key: 'Enter' })
  expect(box()).toEqual([before[0], before[1], before[2] / 2, before[3]])
  expect(inspect).toHaveBeenLastCalledWith(expect.objectContaining({ paneId: 'p1', tabId: 't1' }))
  act(() => resize([{ contentRect: { width: 900, height: 550 } }] as ResizeObserverEntry[], {} as ResizeObserver))
  expect(box()).toEqual(before)
})

it('keeps the full message out of the monitor and opens it only through an explicit action', () => {
  const text = 'LONG PRIVATE SPECIFICATION: inspect all modules and return evidence.'
  const onMessages = vi.fn()
  const slot=document.createElement('div');document.body.appendChild(slot);useHomeDetailSlot.setState({element:slot})
  render(<HomeActivityMap runs={[]} query="" onMessages={onMessages} onAgent={vi.fn()} onRun={vi.fn()}
    agents={[{ sessionId: 's', paneId: 'worker', tabId: 't', title: 'Worker', state: 'working' }]}
    receipts={[{ id: 'receipt', at: 10, updatedAt: 10, kind: 'delegation', status: 'delivered', text, truncated: false,
      source: { sessionId: 'lead-s', paneId: 'lead', title: 'Lead' }, target: { sessionId: 's', paneId: 'worker', title: 'Worker' } }]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Worker · Working' }))
  expect(screen.queryByText(text)).toBeNull()
  expect((openActions(), screen.getByLabelText('Selected agent'))).toHaveTextContent('View messages')
  expect(onMessages).not.toHaveBeenCalled()
  fireEvent.click((openActions(), screen.getByRole('button', { name: 'View messages' })))
  expect(onMessages).not.toHaveBeenCalled()
  expect(slot.querySelector('[aria-label="Selected messages"]')).toHaveTextContent(text)
  slot.remove();useHomeDetailSlot.setState({element:null})
})

it('zooms with the wheel around the cursor without scrolling the document', async () => {
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  render(<HomeActivityMap runs={[]} receipts={[]} query="" onAgent={vi.fn()} onRun={vi.fn()}
    agents={[{ sessionId: 's', paneId: 'p', title: 'Worker', state: 'working' }]} />)
  const svg = screen.getByLabelText('Workspace activity map')
  const box = () => svg.getAttribute('viewBox')!.split(' ').map(Number)
  const before = box()
  const originalZoom = 900 / before[2]
  const wheelAtCursor = (deltaY: number) => {
    const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true })
    // happy-dom's WheelEvent omits MouseEvent coordinates.
    Object.defineProperties(event, { clientX: { value: 120 }, clientY: { value: 80 } })
    return event
  }
  const wheel = wheelAtCursor(-100)
  act(() => { svg.dispatchEvent(wheel) })
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  expect(wheel.defaultPrevented).toBe(true)
  const zoomed = box(), zoom = 900 / zoomed[2]
  expect(zoom).toBeGreaterThan(originalZoom)
  expect(zoomed[0] + 120 / zoom).toBeCloseTo(before[0] + 120 / originalZoom)
  expect(zoomed[1] + 80 / zoom).toBeCloseTo(before[1] + 80 / originalZoom)
  act(() => { svg.dispatchEvent(wheelAtCursor(100)) })
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  box().forEach((value, i) => expect(value).toBeCloseTo(before[i]))
})

// GAPS 22 (cad-zoom-anchor, §30.9): the founder's "zoom is going to the side" on 169. A trackpad delivers several
// wheel events per frame; the folded ones used to take their origin from the SVG's still-unrendered transform
// (getScreenCTM) and their scale from the camera ahead of it — each tick drifted sideways. Now the camera math
// never reads the DOM: 200 folded steps at 4 pointer positions keep the world point under the pointer within 1 px.
it('200 wheel steps folded 3 per frame at 4 pointer positions keep the world point under the pointer (< 1 px drift)', () => {
  // Frames are delivered by hand: three wheel events per frame, like a trackpad — the first renders at once, the
  // other two fold into the frame.
  const pending = new Map<number, FrameRequestCallback>(); let nextFrame = 1
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending.set(nextFrame, cb); return nextFrame++ })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { pending.delete(id) })
  const flush = () => { const cbs = [...pending.values()]; pending.clear(); act(() => { for (const cb of cbs) cb(performance.now()) }) }
  // The DOM lies the way a real browser does mid-frame: the CTM is the *rendered* camera, never the pending one.
  const ctm = vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockImplementation(function (this: SVGSVGElement) {
    const [x, y, w] = this.getAttribute('viewBox')!.split(' ').map(Number); const zoom = 900 / w
    return { a: zoom, b: 0, c: 0, d: zoom, e: -x * zoom, f: -y * zoom, inverse: () => ({ a: 1 / zoom, b: 0, c: 0, d: 1 / zoom, e: x, f: y }) } as unknown as DOMMatrix
  })
  render(<HomeActivityMap runs={[]} receipts={[]} query="" onAgent={vi.fn()} onRun={vi.fn()}
    agents={[{ sessionId: 's', paneId: 'p', title: 'Worker', state: 'working' }]} />)
  const svg = screen.getByLabelText('Workspace activity map')
  const box = () => { const [x, y, w, h] = svg.getAttribute('viewBox')!.split(' ').map(Number); return { x, y, zoom: 900 / w, h } }
  const wheelAt = (clientX: number, clientY: number, deltaY: number) => { const e = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }); Object.defineProperties(e, { clientX: { value: clientX }, clientY: { value: clientY } }); return e }
  for (const p of [{ x: 0, y: 0 }, { x: 900, y: 500 }, { x: 137, y: 411 }, { x: 812, y: 33 }]) {
    const start = box()
    const pinned = { x: start.x + p.x / start.zoom, y: start.y + p.y / start.zoom }
    let worst = 0, renders = 0
    for (let i = 0; i < 200; i++) {
      act(() => { svg.dispatchEvent(wheelAt(p.x, p.y, i < 120 ? -(7 + (i % 5) * 3) : 9 + (i % 7) * 2)) })
      if (i % 3 === 2) { flush(); renders++ }
      const v = box()
      worst = Math.max(worst, Math.hypot((pinned.x - v.x) * v.zoom - p.x, (pinned.y - v.y) * v.zoom - p.y))
    }
    flush()
    expect(worst, `pointer ${p.x},${p.y}`).toBeLessThan(1)
    expect(renders).toBe(66)
  }
  vi.unstubAllGlobals(); ctm.mockRestore()
})

it('⌘= / ⌘− / ⌘0 zoom about the viewport centre; ⇧1 fits; ⇧2 frames the selected card', () => {
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  render(<HomeActivityMap runs={[]} receipts={[]} query="" onAgent={vi.fn()} onRun={vi.fn()}
    agents={[{ sessionId: 's', paneId: 'p', title: 'Worker', state: 'working' }, { sessionId: 's2', paneId: 'p2', title: 'Other', state: 'idle' }]} />)
  const svg = screen.getByLabelText('Workspace activity map')
  const shell = svg.closest('.home-map-shell')!
  const box = () => { const [x, y, w, h] = svg.getAttribute('viewBox')!.split(' ').map(Number); return { x, y, w, h, zoom: 900 / w } }
  const centre = (v = box()) => ({ x: v.x + v.w / 2, y: v.y + v.h / 2 })
  const c0 = centre()
  for (const key of ['=', '=', '-', '=', '-', '-']) act(() => { fireEvent.keyDown(shell, { key, metaKey: true, ctrlKey: true }) })
  expect(centre().x).toBeCloseTo(c0.x, 6); expect(centre().y).toBeCloseTo(c0.y, 6)
  act(() => { fireEvent.keyDown(shell, { key: '0', metaKey: true, ctrlKey: true }) })
  expect(box().zoom).toBeCloseTo(1, 9); expect(centre().x).toBeCloseTo(c0.x, 6)
  // ⇧2 with nothing selected: no change. Select the card, ⇧2 frames it: its centre lands at the SAFE rect's
  // centre — 182: the map reserves the minimap's column on the right, so that is LEFT of the viewport centre.
  const before = box()
  act(() => { fireEvent.keyDown(shell, { key: '@', code: 'Digit2', shiftKey: true }) })
  expect(box()).toEqual(before)
  const tile = svg.querySelector('.home-map-agent[data-world-x]') as SVGGElement
  fireEvent.click(tile)
  act(() => { fireEvent.keyDown(shell, { key: '@', code: 'Digit2', shiftKey: true }) })
  // The drawn card lands centred IN THE SAFE RECT: the viewport centre now sits half the minimap's reserved
  // column to the RIGHT of the card, because the card is centred in a surface that is 180 px narrower on the
  // right. The drawn rect hangs below the tile's centre by its detail rows, so y is within half a card of it.
  // Never past 100 %. Before 182 this asserted the VIEWPORT centre and passed — that is the defect, pinned:
  // framing centred content into a surface whose right edge it knew nothing about.
  const reserved = (CHROME_GAP_PX + MINI_W) / 2
  expect(centre().x - +tile.dataset.worldX!).toBeCloseTo(reserved / box().zoom, 3)
  expect(Math.abs(centre().y - +tile.dataset.worldY!)).toBeLessThan(44)
  expect(box().zoom).toBeLessThanOrEqual(1)
  act(() => { fireEvent.keyDown(shell, { key: '!', code: 'Digit1', shiftKey: true }) })
  expect(box()).not.toEqual(before)
})

// Addendum 12: the run is a badge on its owner's card, so the dock test opens the badge pop-out and Open run instead of a run card.
it('opening a run badge, Open run, or a message keeps the docked terminal; only an explicit close dismisses it', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const inspect = vi.fn(), onRun = vi.fn()
  const now = Date.now()
  const worker = { sessionId: 's', paneId: 'worker', tabId: 't', projectId: 'hw', title: 'Worker', state: 'working' }
  const lead = { sessionId: 'l', paneId: 'lead', tabId: 'lt', projectId: 'bb', title: 'Lead', state: 'working' }
  const run = { runId: 'r', graph: 'Pipeline completion', root: '/bb', domainId: 'bb', startedAt: now - 1000, activityCheckedAt: now, launchedBy: { sessionId: 'l', paneId: 'lead', title: 'Lead' }, nodes: { a: { state: 'running', attempts: 0 } }, edges: {}, verifies: {} }
  render(<HomeActivityMap runs={[run as never]} query="" now={now} onInspect={inspect} onAgent={vi.fn()} onRun={onRun} agents={[worker, lead]}
    receipts={[{ id: 'm', at: now - 1000, updatedAt: now, kind: 'delegation', status: 'delivered', text: 'Build Home', truncated: false, source: lead, target: worker }]} />)
  expect(document.querySelector('.home-run-card')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Worker · Working' }))
  expect(inspect).toHaveBeenLastCalledWith(expect.objectContaining({ paneId: 'worker' }))
  inspect.mockClear()
  fireEvent.click(screen.getByRole('button', { name: /^Run Pipeline completion/ }))
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Run Pipeline completion' })).getByRole('button', { name: 'Open run' }))
  expect(onRun).toHaveBeenCalledWith(run)
  expect(screen.getByRole('button', { name: 'Worker · Working' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: /Messages between projects/ }))
  fireEvent.click(within(screen.getByLabelText('Activity panel')).getByRole('button',{name:'Expand details'}))
  fireEvent.click(screen.getByText(/→.*1 messages · 1 open/, { selector: 'summary' }))
  fireEvent.click(screen.getByRole('button', { name: /^Lead → Worker · 1 messages · 1 open/ }))
  expect(screen.getByLabelText('Conversation')).toHaveTextContent('Handing over work · Delivered')
  expect(inspect).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Worker · Working' }))
  expect(screen.queryByRole('button', { name: 'Close details' })).toBeNull()
  expect(inspect).not.toHaveBeenCalledWith(undefined)
})

// Addendum 12: the run-card "Show nodes" half is gone (runs are not map cards); the group half stays.
it('collapses a sidebar group to its counts, and a run draws no card or node tiles', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.removeItem('home-collapsed-groups')
  const now = Date.now()
  const agents = [{ sessionId: 'a', paneId: 'a', tabId: 'a', projectId: 'p', projectName: 'P', group: 'Backend', title: 'API worker', state: 'working' }]
  const run = { runId: 'r', graph: 'Review fixes', root: '/p', domainId: 'p', activityCheckedAt: now, nodes: { grouping: { state: 'running', attempts: 0 } }, edges: {}, verifies: {} }
  render(<HomeActivityMap runs={[run as never]} query="" now={now} onAgent={vi.fn()} onRun={vi.fn()} agents={agents} receipts={[]} />)
  const header = screen.getByRole('button', { name: /Backend/, expanded: true })
  expect(header).toHaveAttribute('aria-expanded', 'true')
  fireEvent.click(header)
  // hr-live-2 §6 + L2c: the one member is working, so the collapsed group is surfaced (header accent) but stays collapsed.
  expect(screen.getByRole('button', { name: /^Collapsed Backend/ })).toBeInTheDocument()
  expect(document.querySelector('.home-map-group-header[data-surfaced]')).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'API worker · Working' })).toBeNull()
  expect(within(screen.getByRole('group', { name: 'Backend: 1 working' })).getByRole('button', { name: 'Select 1 working in Backend' })).toHaveTextContent('1')
  const map = screen.getByLabelText('Workspace activity map')
  expect(within(map).queryByRole('button', { name: /^grouping/ })).toBeNull()
  expect(within(map).queryByRole('button', { name: /^Run Review fixes/ })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Show nodes' })).toBeNull()
})

it('marks the collapsed container for a notified agent without overriding disclosure or camera', () => {
  const agents = [
    { sessionId: 's1', paneId: 'one', title: 'First', state: 'working', projectId: 'p' },
    { sessionId: 's2', paneId: 'two', title: 'Quiet', state: 'idle', projectId: 'p', group: 'Backend' },
  ]
  localStorage.setItem('home-collapsed-groups', JSON.stringify(['p::Backend']))
  const props = { runs: [], agents, receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn() }
  const { rerender } = render(<HomeActivityMap {...props} />)
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  const svg = screen.getByLabelText('Workspace activity map')
  const before = svg.getAttribute('viewBox')
  expect(screen.queryByRole('button', { name: 'Quiet · Idle' })).toBeNull()
  rerender(<HomeActivityMap {...props} selectedPaneId="two" />)
  expect(screen.getByRole('button', { name: /^Collapsed Backend/ })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.queryByRole('button', { name: 'Quiet · Idle' })).toBeNull()
  expect(svg.getAttribute('viewBox')).toBe(before)
  fireEvent.click(screen.getByRole('button', { name: 'Expand Backend' }))
  expect(screen.getByRole('button', { name: 'Quiet · Idle' })).toBeInTheDocument()
})

it('waits for a notified agent to arrive in polling while another agent is selected', () => {
  const agents = [{ sessionId: 's1', paneId: 'one', title: 'First', state: 'working' }]
  const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn() }
  const { rerender } = render(<HomeActivityMap {...props} agents={agents} selectedPaneId="one" />)
  const before = screen.getByLabelText('Workspace activity map').getAttribute('viewBox')
  rerender(<HomeActivityMap {...props} agents={agents} selectedPaneId="two" />)
  rerender(<HomeActivityMap {...props} agents={[...agents, { sessionId: 's2', paneId: 'two', title: 'Late', state: 'idle' }]} selectedPaneId="two" />)
  expect(screen.getByRole('button', { name: 'Late · Idle' })).toHaveAttribute('aria-pressed', 'true')
  expect((openActions(), screen.getByLabelText('Selected agent')).closest('[data-layout-key]')).toBe(screen.getByRole('button', {name:'Late · Idle'}))
  expect(screen.getByLabelText('Workspace activity map').getAttribute('viewBox')).toBe(before)
})

// Addendum 12: a run worker is an agent tile in its group with a run glyph; a notified selection lands on it, repeat requests included.
it('selects a notified run worker as its own tile with a run glyph, including repeat requests', () => {
  const now = Date.now()
  const agents = [{ sessionId: 's', paneId: 'worker', tabId: 't', projectId: 'p', title: 'Worker', state: 'working' }]
  const run = { runId: 'r', graph: 'Review fixes', root: '/p', domainId: 'p', startedAt: now - 1000, activityCheckedAt: now, nodes: { worker: { paneId: 'worker', state: 'running', attempts: 0 } }, edges: {}, verifies: {} }
  const props = { runs: [run as never], agents, receipts: [], query: '', now, onAgent: vi.fn(), onRun: vi.fn() }
  const { rerender } = render(<HomeActivityMap {...props} selectedPaneId="worker" />)
  expect(screen.queryByLabelText('Selected run')).toBeNull()
  const tile = screen.getByRole('button', { name: /^Worker · / })
  expect(tile).toHaveAttribute('aria-pressed', 'true')
  expect(within(tile).getByRole('img', { name: 'Step worker of Review fixes' })).toBeInTheDocument()
  expect((openActions(), screen.getByLabelText('Selected agent'))).toBeInTheDocument()
  act(() => useHome.getState().inspect({ paneId: 'worker', tabId: 't', title: 'Worker' }, true))
  rerender(<HomeActivityMap {...props} selectedPaneId="worker" now={now + 1000} />)
  expect(screen.getByRole('button', { name: /^Worker · / })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.queryByLabelText('Selected run')).toBeNull()
})

it('does not switch the dock during polling or close it when leaving the map', () => {
  const inspect = vi.fn()
  const agents = [{ sessionId: 's', paneId: 'worker', tabId: 'old', title: 'Worker', state: 'working' }]
  const props = { runs: [], receipts: [], query: '', onInspect: inspect, onAgent: vi.fn(), onRun: vi.fn() }
  const { rerender, unmount } = render(<HomeActivityMap {...props} agents={agents} />)
  fireEvent.click(screen.getByRole('button', { name: 'Worker · Working' }))
  inspect.mockClear()
  rerender(<HomeActivityMap {...props} agents={[{ ...agents[0], tabId: 'moved' }]} selectedPaneId="unavailable" />)
  expect(screen.queryByLabelText('Selected agent')).toBeNull()
  expect(inspect).not.toHaveBeenCalled()
  unmount()
  expect(inspect).not.toHaveBeenCalled()
})

it('adds new agents and runs live while one is selected, without moving the camera, the selection or the dock', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const inspect = vi.fn()
  const now = Date.now()
  const first = { sessionId: 's1', paneId: 'one', tabId: 't1', projectId: 'p', title: 'First', state: 'working' }
  const props = { receipts: [], query: '', now, onInspect: inspect, onAgent: vi.fn(), onRun: vi.fn() }
  const { rerender } = render(<HomeActivityMap {...props} runs={[]} agents={[first]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  fireEvent.click(screen.getByRole('button', { name: 'First · Working' }))
  const svg = screen.getByLabelText('Workspace activity map')
  const before = svg.getAttribute('viewBox')
  inspect.mockClear()
  const run = { runId: 'new', graph: 'Arrived run', root: '/p', domainId: 'p', startedAt: now - 1000, activityCheckedAt: now, launchedBy: { sessionId: 's1', paneId: 'one', title: 'First' }, nodes: { a: { state: 'running', attempts: 0 } }, edges: {}, verifies: {} }
  rerender(<HomeActivityMap {...props} runs={[run as never]} agents={[first, { sessionId: 's2', paneId: 'two', tabId: 't2', projectId: 'p', title: 'Second', state: 'working' }]} />)
  expect(screen.getByRole('button', { name: 'Second · Working' })).toBeInTheDocument()
  // Addendum 12: an arriving run is a badge on its owner's card, not a new map card.
  // 209 (PM-approved, judge a8d18296): the card is painted at its class box (worker 88). 317 r2 (founder, 4 Oct: selecting
  // never moves a row): its "···" is an overlay, so the run line STAYS while its owner is selected (it used to give way).
  expect(within(screen.getByRole('button', { name: 'First · Working' })).getByRole('button', { name: /^Run Arrived run/ })).toBeInTheDocument()
  expect(document.querySelector('.home-run-card')).toBeNull()
  expect(screen.queryByRole('button', { name: /Refocus/ })).toBeNull()
  expect(svg.getAttribute('viewBox')).toBe(before)
  expect(screen.getByRole('button', { name: 'First · Working' })).toHaveAttribute('aria-pressed', 'true')
  expect(inspect).not.toHaveBeenCalled()
  // Arrivals are marked once; the pre-existing agent is not.
  expect(document.querySelector('.home-map-pulse[data-kind="arrival"]')).not.toBeNull()
  expect(screen.getByRole('button', { name: 'First · Working' }).querySelector('.home-map-pulse')).toBeNull()
  fireEvent.keyDown(svg, { key: 'Escape' })
  expect(screen.getByRole('button', { name: 'First · Working' })).toHaveAttribute('aria-pressed', 'false')
  expect(within(screen.getByRole('button', { name: 'First · Working' })).getByRole('button', { name: /^Run Arrived run/ })).toBeInTheDocument()
})

// Deleted: 'draws run progress as a stage bar…' — its subject was the run card, which Addendum 12 removes from the map.
// The pipeline, owner and time now live in the run badge pop-out: see home/RunBadge.test.tsx and home-run-badges.test.ts.

it('shows provider compaction as an indeterminate phase and changes notification mode only by explicit choice', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const get = vi.fn().mockResolvedValue({ notifications: { agentModes: {} } })
  const setNotifications = vi.fn().mockResolvedValue(undefined)
  const original = window.workspace
  Object.assign(window, { workspace: { ...original, settings: { get, setNotifications } } })
  const agent = { sessionId: 's', paneId: 'p', tabId: 't', title: 'Compactor', state: 'working',
    activity: { latest: null, compaction: { provider: 'claude', sessionId: 'c', phase: 'compaction', status: 'compacting', phaseId: null, startedAt: 1, endedAt: null, elapsedMs: 120_000, updatedAt: 1, evidenceSource: 'claude-hook', timingSource: 'observed', progress: { mode: 'indeterminate', percent: null }, reason: 'native-start' } } }
  render(<HomeActivityMap runs={[]} receipts={[]} query="" onAgent={vi.fn()} onRun={vi.fn()} agents={[agent as never]} />)
  const node = screen.getByRole('button', { name: 'Compactor · Compacting' })
  expect(node.querySelector('[aria-label="Compacting · indeterminate (provider reports no percent)"]')).not.toBeNull()
  expect(node.textContent).not.toMatch(/%/)
  fireEvent.click(node)
  fireEvent.click((openActions(), screen.getByRole('button', { name: 'Activity' })))
  expect(await screen.findByRole('button', { name: 'Auto' })).toHaveAttribute('aria-pressed', 'true')
  expect(setNotifications).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Quiet' }))
  expect(setNotifications).toHaveBeenCalledWith({ agentModes: { 'pane:p': 'quiet' } })
  Object.assign(window, { workspace: original })
})

it('keeps person identity and task separate and exposes native evidence without claiming task success', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const agent = { sessionId: 's', paneId: 'p', title: 'Repair Home adapter', displayName: 'Sam B. — Integration Specialist', agentIdentity: { name: 'Sam B. — Integration Specialist', role: 'Integration Specialist' }, state: 'working',
    activity: { availability: 'available', historyLimited: true, active: [], latest: { provider: 'codex', sessionId: 'native', toolId: 'call', toolName: 'exec_command', summary: '<script>literal</script>', status: 'completed', evidenceSource: 'codex-rollout', timestamp: null, observedAt: 1 }, compaction: { status: 'unknown', elapsedMs: null, evidenceSource: 'codex-rollout' } } }
  render(<HomeActivityMap runs={[]} receipts={[]} query="" onAgent={vi.fn()} onRun={vi.fn()} agents={[agent as never]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Sam B. — Integration Specialist · Integration Specialist · Working' }))
  fireEvent.click((openActions(), screen.getByRole('button', { name: 'Activity' })))
  const evidence = screen.getByLabelText('Native activity')
  expect(evidence).toHaveTextContent('exec_command · Result received · <script>literal</script>')
  expect(evidence.querySelector('script')).toBeNull()
  expect(evidence).toHaveTextContent('Result receipt does not establish task success')
  expect(evidence).toHaveTextContent('Compaction status unknown')
  expect(evidence).toHaveTextContent('History limited')
  expect(evidence).not.toHaveTextContent('Compacted')
})

it('names each one-shot pulse by the recorded transition, never by polling', async () => {
  const { pulseKind } = await import('./HomeActivityMap')
  expect(pulseKind({ kind: 'agent' }, undefined, 'working')).toBe('arrival')
  expect(pulseKind({ kind: 'node' }, 'review', 'accepted')).toBe('accepted')
  expect(pulseKind({ kind: 'agent' }, 'working', 'needs-you')).toBe('attention')
  expect(pulseKind({ kind: 'agent' }, 'waiting', 'working')).toBe('resolved')
  expect(pulseKind({ kind: 'agent' }, 'working', 'idle')).toBe('change')
  expect(pulseKind({ kind: 'run' }, 'working:1:0:0', 'working:2:0:0')).toBe('accepted')
  expect(pulseKind({ kind: 'run' }, 'working:1:0:0', 'needs-you:1:0:1')).toBe('attention')
  expect(pulseKind({ kind: 'run' }, 'needs-you:1:0:1', 'working:1:0:0')).toBe('resolved')
})

// Direct-map tests supply the same host slot as the real terminal dock.
beforeEach(() => { const element = document.createElement('div'); element.dataset.testDockSlot = 'true'; document.body.appendChild(element); useHomeDetailSlot.setState({ element }) })
afterEach(() => { useHomeDetailSlot.setState({ element: null }); document.querySelectorAll('[data-test-dock-slot]').forEach(n => n.remove()) })

it('Find: ↵ moves the camera to the match without selecting it, Esc restores the camera (477 §1.4: the selection is not Find\'s)', async () => {
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  function Host() {
    const [query, setQuery] = useState('')
    return <HomeActivityMap runs={[]} receipts={[]} query={query} onQuery={setQuery} onAgent={vi.fn()} onRun={vi.fn()}
      agents={[{ sessionId: 's1', paneId: 'p1', title: 'Nora', state: 'working', projectId: 'd1', projectName: 'BirdBite' }, { sessionId: 's2', paneId: 'p2', title: 'Sam', state: 'idle', projectId: 'd1', projectName: 'BirdBite' }]} />
  }
  render(<Host />)
  const svg = screen.getByLabelText('Workspace activity map')
  const before = svg.getAttribute('viewBox')
  const input = screen.getByLabelText('Search Home')
  fireEvent.change(input, { target: { value: 'nora' } })
  expect(screen.getByText('1 · ↵')).toBeInTheDocument()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.getByText('1 of 1 · ↵')).toBeInTheDocument()
  // r3: the camera moves there (a 320 ms tween), it does not jump.
  await act(() => new Promise(r => setTimeout(r, 500)))
  expect(svg.getAttribute('viewBox')).not.toBe(before)
  expect(document.querySelector('[data-home-agent][data-find="current"]')).not.toBeNull()
  expect(document.querySelector('[data-home-agent][data-visual-selected="true"]')).toBeNull()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect((input as HTMLInputElement).value).toBe('')
  expect(svg.getAttribute('viewBox')).toBe(before)
  expect(document.querySelector('[data-find]')).toBeNull()
})
