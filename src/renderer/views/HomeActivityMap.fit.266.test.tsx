/** 266 B3 (FIX-BRIEF B): after a map-wide Arrange or Re-arrange all the map frames what it arranged (it used to leave the
 *  camera where it was, often looking at empty space). Too big to read on one screen, it is framed to its width from the top,
 *  never below the readable floor: a narrow window scrolls, it never shrinks the cards to specks. Reset and selection arranges keep the camera. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { ARRANGE_READABLE_ZOOM, frameArranged } from './home-camera'
import type { HomeAgent } from './home-map-model'

const agents: HomeAgent[] = ['Backend', 'Frontend', 'Ops'].flatMap((g, gi) => Array.from({ length: 3 }, (_, i) => ({ paneId: `${g}-${i}`, sessionId: `pty-${g}-${i}`, title: `${g} ${i}`, state: i ? 'idle' : 'working', projectId: gi ? 'hw' : 'bb', group: g })))
const props = { runs: [], receipts: [], query: '', agents, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
const box = () => svg().getAttribute('viewBox')!.split(' ').map(Number)
const cards = () => [...document.querySelectorAll('[data-home-agent]')].map(n => [Number(n.getAttribute('data-world-x')), Number(n.getAttribute('data-world-y'))])
const menu = (action: string) => { fireEvent.click(screen.getByRole('button', { name: 'Layout' })); fireEvent.click(document.querySelector(`[data-layout-action="${action}"]`)!) }
beforeEach(() => { vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each(['arrange', 'rearrange-all'])('Layout → %s frames every card of the arranged map', action => {
  render(<HomeActivityMap {...props} />)
  for (let i = 0; i < 6; i++) fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  const zoomed = box()
  // Zoomed in, some card centres are off screen.
  const outside = (b: number[]) => cards().filter(([x, y]) => x < b[0] || y < b[1] || x > b[0] + b[2] || y > b[1] + b[3]).length
  expect(outside(zoomed)).toBeGreaterThan(0)
  menu(action)
  const framed = box()
  expect(framed).not.toEqual(zoomed)
  expect(outside(framed), 'every card is in view after arranging').toBe(0)
})
it('Reset keeps the camera (the layout test\'s contract)', () => {
  render(<HomeActivityMap {...props} />)
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  const camera = box()
  menu('reset')
  expect(box()).toEqual(camera)
})
it('a map too big to read whole: framed to its width from the top (a phone scrolls down), never below the readable floor', () => {
  const phone = { width: 390, height: 844 }
  const tall = frameArranged({ left: 0, top: 0, right: 564, bottom: 2608 }, phone)
  expect(tall.zoom, 'the width fills the phone').toBeCloseTo(390 / (564 + 48))
  expect(tall.y, 'from the top').toBe(-24)
  const wide = frameArranged({ left: 0, top: 0, right: 3000, bottom: 2400 }, phone)
  expect(wide.zoom).toBe(ARRANGE_READABLE_ZOOM)
  expect({ x: wide.x, y: wide.y }, 'its top-left corner (less the padding) is on screen').toEqual({ x: -24, y: -24 })
  expect(frameArranged({ left: 0, top: 0, right: 600, bottom: 400 }, { width: 1272, height: 845 }).zoom, 'a small map is not zoomed past 1').toBe(1)
  const desk = frameArranged({ left: 0, top: 0, right: 1752, bottom: 1132 }, { width: 1272, height: 845 })
  // A2 r3: the zoom the person had is kept where the map fits at it (centred), zoomed out only to fit, never in.
  const small = { left: 0, top: 0, right: 600, bottom: 400 }, deskSize = { width: 1272, height: 845 }
  const kept = frameArranged(small, deskSize, undefined, .53, 'keep')
  expect(kept.zoom, 'kept, not zoomed in to 1').toBe(.53)
  expect(kept.x + deskSize.width / 2 / kept.zoom, 'centred across').toBeCloseTo(300)
  expect(kept.y + deskSize.height / 2 / kept.zoom, 'centred down').toBeCloseTo(200)
  for (const mode of ['keep', 'near', 'fill'] as const) {
    expect(frameArranged({ left: 0, top: 0, right: 1752, bottom: 1132 }, deskSize, undefined, 1.2, mode).zoom, `${mode}: out only as far as it needs`).toBeCloseTo(Math.min(1272 / 1800, 845 / 1180))
    expect(frameArranged({ left: 0, top: 0, right: 3000, bottom: 2400 }, phone, undefined, .9, mode).zoom, `${mode}: never below the floor`).toBe(ARRANGE_READABLE_ZOOM)
  }
  expect(frameArranged(small, deskSize, undefined, .3, 'keep').zoom, 'keep, under the floor already: kept, not zoomed in').toBe(.3)
  // fill: the whole map as large as fits (here 1, the cap); near: kept only when the map at that zoom spans ARRANGE_NEAR (.8) of the window.
  expect(frameArranged(small, deskSize, undefined, .53, 'fill').zoom, 'fill zooms in').toBe(1)
  expect(frameArranged(small, deskSize, undefined, .53, 'near').zoom, 'near: .53 is far from the fit (1): filled').toBe(1)
  // Codex r3 verdict (home-camera.ts:37): near measures the span the map has at the kept zoom against the safe window
  // BEFORE fill's cap of 1. The padded small map (648 x 448) spans the window at 1272/648 or 845/448 = 1.886: at .85 it
  // spans 45.1 %, so near fills (1), as the card promises below 80 %.
  const spans = (b: typeof small) => Math.min(1272 / (b.right - b.left + 48), 845 / (b.bottom - b.top + 48))
  expect(frameArranged(small, deskSize, undefined, .85, 'near').zoom, 'near: .85 spans 45 % of the window: filled').toBe(1)
  for (const [box, name] of [[small, 'small map (span zoom 1.886)'], [{ left: 0, top: 0, right: 1752, bottom: 1132 }, 'larger map (span zoom .707)']] as const) {
    const at = spans(box), fill = Math.min(1, at)
    expect(frameArranged(box, deskSize, undefined, at * .81, 'near').zoom, `${name}: 81 % of the window: kept`).toBeCloseTo(at * .81, 6)
    expect(frameArranged(box, deskSize, undefined, at * .79, 'near').zoom, `${name}: 79 % of the window: filled, as fill frames it`).toBeCloseTo(fill, 6)
    expect(frameArranged(box, deskSize, undefined, at * .79, 'fill').zoom, `${name}: fill`).toBeCloseTo(fill, 6)
  }
  expect(desk.zoom, 'a readable whole map is framed whole').toBeCloseTo(Math.min(1272 / (1752 + 48), 845 / (1132 + 48)))
})
