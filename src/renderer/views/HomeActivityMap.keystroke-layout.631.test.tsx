import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'

/** 631 (release332, typing slow while agents message; found in the 631 rig): the ⇧⌘L Layout shortcut (447 C) listens on
 *  the window and asked "is the map on screen" (getClientRects, which forces a layout of the whole window) BEFORE asking
 *  whether the key was ⇧⌘L. So every key typed into the dock's terminal while Home was open paid one forced layout (rig:
 *  2.4 s of main-thread time a minute at 8 keys/s). The map reads its geometry only for the shortcut's own key. */
const fleet: HomeAgent[] = [
  { paneId: 'hw-1', sessionId: 'pty-1', title: 'Worker', state: 'working', projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Frontend' },
  { paneId: 'hw-2', sessionId: 'pty-2', title: 'Peer', state: 'idle', projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Frontend' },
]
const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn(), agents: fleet, visible: true }
let rectReads = 0
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  // The map is on screen (jsdom lays nothing out): every element has one client rect, and each read is counted.
  rectReads = 0
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(() => { rectReads++; return [{ x: 0, y: 0, width: 100, height: 100 }] as unknown as DOMRectList })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

/** A key as xterm's input element receives it: the dock's terminal has the focus. */
function typeInTerminal(term: HTMLTextAreaElement, key: string, mods: Partial<KeyboardEventInit> = {}) {
  term.dispatchEvent(new KeyboardEvent('keydown', { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ...mods }))
}

it('typing into the dock\'s terminal while Home is open reads no layout; ⇧⌘L still opens the Layout menu', () => {
  render(<HomeActivityMap {...props} />)
  const term = document.body.appendChild(Object.assign(document.createElement('textarea'), { className: 'xterm-helper-textarea' }))
  term.focus()
  rectReads = 0
  for (const key of 'the quick brown fox jumps over the lazy dog'.split('')) typeInTerminal(term, key === ' ' ? ' ' : key)
  for (const key of ['Enter', 'Backspace', 'ArrowUp', 'Tab']) typeInTerminal(term, key)
  expect(rectReads, 'layout reads for 47 typed keys').toBe(0)
  expect(screen.queryByRole('menu')).toBeNull()
  // The shortcut itself (Ctrl+Shift+L off the Mac: jsdom's platform is not a Mac) still reads the map's box, once, and opens the menu.
  act(() => typeInTerminal(term, 'L', { ctrlKey: true, shiftKey: true }))
  expect(rectReads).toBeGreaterThanOrEqual(1)
  expect(screen.getByRole('menu')).toBeTruthy()
})

it('the shortcut does nothing while the map is not on screen', () => {
  render(<HomeActivityMap {...props} />)
  vi.mocked(Element.prototype.getClientRects).mockImplementation(() => { rectReads++; return [] as unknown as DOMRectList })
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'L', code: 'KeyL', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })))
  expect(screen.queryByRole('menu')).toBeNull()
})
