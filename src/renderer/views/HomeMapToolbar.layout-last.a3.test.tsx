/** A3 (358, founder card b251fca3, "Fix all 7"): the Home toolbar folds what does not fit into the one "⋯ More map
 *  controls" menu, and Layout is the LAST to fold. 447 B ranked it after Fit and Scope, so a narrow map (the Home dock
 *  open on a small window) put Layout, the way out of a bad arrangement, behind "⋯" while Scope stayed in the row.
 *  Widths are the controls' widths in the app at 13 px (447 FINDINGS' representative row); the grab stretch is 120. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeMapToolbar, HOME_TOOLBAR_PRIORITY, toolbarOverflow, type HomeToolbarItem } from './HomeMapToolbar'

const WIDTHS: Record<string, number> = { fit: 28, scope: 128, counts: 236, 'drawer-tasks': 92, 'drawer-requests': 84, 'drawer-runs': 96, find: 120, legend: 64, arrange: 70, inspector: 34 }
let barWidth = 1000
const observers: Array<() => void> = []
beforeEach(() => {
  observers.length = 0
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.classList.contains('home-map-toolbar') ? barWidth : this.classList.contains('home-toolbar-more-button') ? 30 : WIDTHS[this.dataset.toolbarItem ?? ''] ?? 0
    return { x: 0, y: 0, left: 0, top: 0, width, height: 26, right: width, bottom: 26, toJSON() {} } as DOMRect
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const ITEMS: HomeToolbarItem[] = Object.keys(WIDTHS).map(id => ({ id, label: id === 'arrange' ? 'Layout' : id, end: id === 'arrange' || id === 'inspector', node: <button>{id === 'arrange' ? 'Layout' : id}</button> }))
function mount(width: number) {
  barWidth = width
  render(<HomeMapToolbar items={ITEMS} selection={null} />)
  act(() => { for (const cb of observers) cb() })
  const inline = [...document.querySelectorAll<HTMLElement>('.home-map-toolbar > [data-toolbar-item]')].map(e => e.dataset.toolbarItem)
  const more = screen.queryByRole('button', { name: 'More map controls' })
  let folded: string[] = []
  if (more) { fireEvent.click(more); folded = [...document.querySelectorAll<HTMLElement>('.home-toolbar-overflow [data-toolbar-overflow-item]')].map(e => e.dataset.toolbarOverflowItem!) }
  return { inline, folded, more: !!more }
}

it('Layout ranks first: every other control folds before it', () => {
  expect(HOME_TOOLBAR_PRIORITY[0]).toBe('arrange')
})

it('a narrow map (room for Layout, not for Scope too): Layout stays in the row; Fit and Scope fold into the one "⋯"', () => {
  // grab 120 + "⋯" 30 + Layout 70 = 220 ≤ 240; + Fit 28 = 248 > 240.
  const { inline, folded, more } = mount(240)
  expect(more, 'the existing "⋯ More map controls" menu').toBe(true)
  expect(inline, 'Layout in the row').toContain('arrange')
  expect(folded).toEqual(expect.arrayContaining(['fit', 'scope', 'counts', 'drawer-tasks', 'find']))
  expect(folded).not.toContain('arrange')
  expect(document.querySelectorAll('.home-toolbar-more-button'), 'one "⋯", not a second menu').toHaveLength(1)
})

it('from wide to narrow, Layout is the last control left in the row', () => {
  const ids = Object.keys(WIDTHS), widths = new Map(Object.entries(WIDTHS))
  let lastInline: string[] = ids
  for (let available = 1200; available >= 160; available -= 4) {
    const hidden = toolbarOverflow({ ids, widths, available, fixed: 120, more: 30, gap: 0 })
    const inline = ids.filter(id => !hidden.includes(id))
    if (inline.length) lastInline = inline
  }
  expect(lastInline).toEqual(['arrange'])
})
