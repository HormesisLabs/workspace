/** 266 A5 (founder, 150.png): the Layout ▾ menu was clipped under the docked terminal. It is portalled to the body, fixed,
 *  and kept inside the window; it still closes on an outside press and on Escape, and a press inside it doesn't close it. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HomeLayoutMenu } from './HomeLayoutMenu'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const layout = { autoArrange: vi.fn(), arrangement: undefined, undoArrange: vi.fn(), selectedKeys: new Set<string>(), fitMode: () => 'fit-content' as const, setFitMode: vi.fn() }

it('opens in a body-level layer, placed under its button and inside the window', () => {
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('innerWidth', 800); vi.stubGlobal('innerHeight', 600)
  const rect = (r: Partial<DOMRect>) => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {}, ...r }) as DOMRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    // The button at the map's right edge, next to the dock: a 240 px menu at its left would run past the window.
    return this.getAttribute('aria-haspopup') === 'menu' ? rect({ left: 700, right: 760, top: 10, bottom: 34 }) : this.getAttribute('role') === 'menu' ? rect({ width: 240, height: 300 }) : rect({})
  })
  const { container } = render(<div className="home-map-shell" style={{ overflow: 'hidden' }}><HomeLayoutMenu layout={layout} area={{ width: 800, height: 600 } as never} containers={[]} /></div>)
  fireEvent.click(screen.getByRole('button', { name: /Layout/ }))
  const menu = screen.getByRole('menu', { name: 'Layout' })
  expect(container.contains(menu)).toBe(false)
  expect(menu.parentElement).toBe(document.body)
  expect(menu.style.top).toBe('38px')
  expect(menu.style.left).toBe(`${800 - 240 - 8}px`)
  expect(menu.style.maxHeight).toBe(`${600 - 38 - 8}px`)
  fireEvent.pointerDown(menu)
  expect(screen.getByRole('menu', { name: 'Layout' })).toBeTruthy()
  fireEvent.keyDown(menu, { key: 'Escape' })
  expect(screen.queryByRole('menu', { name: 'Layout' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Layout/ }))
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole('menu', { name: 'Layout' })).toBeNull()
})

it('a height-only window resize re-clamps the menu height (hotfix-r2, P2)', () => {
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('innerWidth', 800); vi.stubGlobal('innerHeight', 900)
  const rect = (r: Partial<DOMRect>) => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {}, ...r }) as DOMRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('aria-haspopup') === 'menu' ? rect({ left: 100, right: 160, top: 10, bottom: 34 }) : this.getAttribute('role') === 'menu' ? rect({ width: 240, height: 300 }) : rect({})
  })
  render(<HomeLayoutMenu layout={layout} area={{ width: 800, height: 900 } as never} containers={[]} />)
  fireEvent.click(screen.getByRole('button', { name: /Layout/ }))
  expect(screen.getByRole('menu', { name: 'Layout' }).style.maxHeight).toBe('854px')
  vi.stubGlobal('innerHeight', 600)
  act(() => { window.dispatchEvent(new Event('resize')) })
  const menu = screen.getByRole('menu', { name: 'Layout' })
  expect(menu.style.maxHeight).toBe('554px')
  expect([menu.style.top, menu.style.left]).toEqual(['38px', '100px'])
})
