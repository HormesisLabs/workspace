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
  expect(desk.zoom, 'a readable whole map is framed whole').toBeCloseTo(Math.min(1272 / (1752 + 48), 845 / (1132 + 48)))
})
