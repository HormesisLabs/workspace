/** 684: the dock tells Arrange how much of the Home view it holds (`homeArrangeArea`): its width while a terminal is docked,
 *  0 once it closes or unmounts. Without it Arrange packed for the map the dock leaves (his 849 px dock: a one-column map). */
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HOME_DOCK_WIDTH_KEY, useHomeDockResize } from './useHomeDockResize'
import { homeArrangeArea, homeDockWidthNow, publishHomeDockWidth } from '../lib/home-dock-width'

function Main({ open }: { open: boolean }) {
  const dock = useHomeDockResize(open)
  return <main ref={dock.containerRef} data-testid="main" />
}
beforeEach(() => {
  localStorage.clear(); publishHomeDockWidth(0)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const real = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.tagName === 'MAIN' ? ({ x: 0, y: 0, left: 0, top: 0, width: 1543, height: 1518, right: 1543, bottom: 1518, toJSON() {} } as DOMRect) : real.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); publishHomeDockWidth(0) })

it('publishes the docked width while open, 0 when it closes and when it unmounts', () => {
  localStorage.setItem(HOME_DOCK_WIDTH_KEY, '849')
  const view = render(<Main open />)
  expect(homeDockWidthNow()).toBe(849)
  expect(homeArrangeArea({ width: 694, height: 1518 }), 'Arrange packs for the Home view').toEqual({ width: 1543, height: 1518 })
  view.rerender(<Main open={false} />)
  expect(homeDockWidthNow()).toBe(0)
  expect(homeArrangeArea({ width: 1543, height: 1518 }), 'no dock: the map as it is').toEqual({ width: 1543, height: 1518 })
  view.rerender(<Main open />)
  expect(homeDockWidthNow()).toBe(849)
  view.unmount()
  expect(homeDockWidthNow()).toBe(0)
})
it('the dock\'s clamp is what it publishes (a saved width wider than the room left is the width it draws)', () => {
  localStorage.setItem(HOME_DOCK_WIDTH_KEY, '5000')
  render(<Main open />)
  expect(homeDockWidthNow(), 'max = available − 320').toBe(1543 - 320)
})
