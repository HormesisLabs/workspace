/** Home map header (founder.138 R1): one fixed row, controls collapse into "⋯" in priority order, and the selection
 *  count/cue has a reserved slot, so selection never changes which controls are inline. Real-browser measurements of
 *  the map surface through selection, dock, legend, Work and resize live in the toolbar-stability harness probe. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeMapToolbar, HOME_TOOLBAR_PRIORITY, toolbarOverflow, type HomeToolbarItem } from './HomeMapToolbar'
import { HomeActivityMap } from './HomeActivityMap'
import { birdBite, NOW } from './home-layout-invariants.fixtures'

describe('toolbarOverflow', () => {
  const widths = new Map([['fit', 30], ['arrange', 160], ['inspector', 90], ['legend', 60], ['messages', 110], ['zoom', 50], ['search', 500]])
  const ids = ['search', 'legend', 'messages', 'zoom', 'fit', 'arrange', 'inspector']
  const run = (available: number) => toolbarOverflow({ ids, widths, available, fixed: 120, more: 30, gap: 8 })
  it('hides nothing when everything fits, including the reserved slot', () => {
    expect(run(120 + [...widths.values()].reduce((a, b) => a + b + 8, 0))).toEqual([])
  })
  it('collapses from the lowest priority up, never skipping a wider higher-priority control', () => {
    expect(run(900)).toEqual(['search'])
    expect(run(560)).toEqual(['messages', 'zoom', 'search'])
    // A3 (358): Layout ranks first (the last to fold). At 340 it stays and Fit, which would fit after it, folds; at 300 the
    // 160 px Layout itself does not fit, so nothing after it stays either, not even the 30 px Fit.
    expect(run(340)).toEqual(['fit', 'inspector', 'legend', 'messages', 'zoom', 'search'])
    expect(run(300)).toEqual(['arrange', 'fit', 'inspector', 'legend', 'messages', 'zoom', 'search'])
    expect(run(100)).toEqual(['arrange', 'fit', 'inspector', 'legend', 'messages', 'zoom', 'search'])
  })
  it('lists the brief order first and unknown controls after every listed one', () => {
    // 223: Scope, then the live counts and the two list chips (open requests, past runs), then the Layout menu (Arrange, Reset)
    // and the Inspector; Find folds before them.
    // 272b: the Tasks chip (the map's task view) ranks right after the counts, ahead of the two list chips.
    // 447 (founder: "We should be able to easily access this"): Layout ranked right after Scope — it folded behind the counts.
    // A3 (358, card b251fca3): Layout is the last to fold, ahead of Fit and Scope.
    expect(HOME_TOOLBAR_PRIORITY.slice(0, 13)).toEqual(['arrange', 'fit', 'scope', 'counts', 'drawer-tasks', 'drawer-requests', 'drawer-runs', 'inspector', 'find', 'legend', 'messages', 'zoom', 'search'])
    expect(toolbarOverflow({ ids: ['custom', 'fit'], widths: new Map([['custom', 50], ['fit', 30]]), available: 90, fixed: 0, more: 30, gap: 8 })).toEqual(['custom'])
  })
  it('does nothing without a measured toolbar (no layout)', () => {
    expect(run(0)).toEqual([])
  })
})

describe('HomeMapToolbar', () => {
  let barWidth = 1000
  const observers: Array<() => void> = []
  const widthOf: Record<string, number> = { fit: 30, zoom: 50, legend: 60, search: 400 }
  beforeEach(() => {
    barWidth = 1000; observers.length = 0
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb) } observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.classList.contains('home-map-toolbar') ? barWidth : this.dataset.toolbarSlot !== undefined ? 120 : this.classList.contains('home-toolbar-more-button') ? 30 : widthOf[this.dataset.toolbarItem ?? ''] ?? 0
      return { x: 0, y: 0, left: 0, top: 0, width, height: 26, right: width, bottom: 26, toJSON() {} } as DOMRect
    })
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  const resize = (width: number) => { barWidth = width; act(() => { for (const cb of observers) cb() }) }
  const inline = () => [...document.querySelectorAll<HTMLElement>('.home-map-toolbar > [data-toolbar-item]')].map(e => e.dataset.toolbarItem)
  const setup = (selection: React.ReactNode = null) => {
    const onZoom = vi.fn(), onFit = vi.fn()
    const items = (): HomeToolbarItem[] => [
      { id: 'search', label: 'Search', node: <input aria-label="Search Home" /> },
      { id: 'legend', label: 'Legend', node: <button>Legend</button> },
      { id: 'zoom', label: 'Zoom', end: true, node: <button aria-label="Zoom in" onClick={onZoom}>+</button> },
      { id: 'fit', label: 'Fit', end: true, node: <button onClick={onFit}>Fit</button> },
    ]
    const view = render(<HomeMapToolbar items={items()} selection={selection} />)
    return { onZoom, onFit, rerender: (s: React.ReactNode) => view.rerender(<HomeMapToolbar items={items()} selection={s} />) }
  }

  it('moves what does not fit into "⋯" and back as the width changes', () => {
    setup(); resize(1000)
    expect(inline()).toEqual(['search', 'legend', 'zoom', 'fit'])
    expect(screen.queryByRole('button', { name: 'More map controls' })).toBeNull()
    resize(400)
    expect(inline()).toEqual(['legend', 'zoom', 'fit'])
    resize(250) // legend outranks zoom, so zoom goes first even though it is narrower
    expect(inline()).toEqual(['legend', 'fit'])
    resize(200)
    expect(inline()).toEqual(['fit'])
    expect(screen.getByRole('button', { name: 'More map controls' })).toHaveAttribute('aria-expanded', 'false')
    resize(1000)
    expect(inline()).toEqual(['search', 'legend', 'zoom', 'fit'])
  })

  it('opens from the keyboard with the hidden controls in priority order, and they work', () => {
    const { onZoom } = setup(); resize(200)
    const more = screen.getByRole('button', { name: 'More map controls' })
    fireEvent.keyDown(more, { key: 'ArrowDown' })
    const menu = screen.getByRole('group', { name: 'More map controls' })
    expect([...menu.querySelectorAll<HTMLElement>('[data-toolbar-overflow-item]')].map(e => e.dataset.toolbarOverflowItem)).toEqual(['legend', 'zoom', 'search'])
    expect(document.activeElement).toBe(within(menu).getByRole('button', { name: 'Legend' }))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(within(menu).getByRole('button', { name: 'Zoom in' }))
    fireEvent.click(within(menu).getByRole('button', { name: 'Zoom in' }))
    expect(onZoom).toHaveBeenCalledTimes(1)
    expect(within(menu).getByRole('textbox', { name: 'Search Home' })).toBeTruthy()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'More map controls' })).toBeNull()
    expect(document.activeElement).toBe(more)
    expect(more).toHaveAttribute('aria-expanded', 'false')
  })

  it('keeps the selection slot rendered and empty when unused; filling it changes no inline control', () => {
    const view = setup(); resize(400)
    const slot = document.querySelector('[data-toolbar-slot]')!
    expect(slot).toBeEmptyDOMElement()
    const before = inline()
    view.rerender(<span className="home-selection-count" role="status">3 selected</span>); resize(400)
    expect(document.querySelector('[data-toolbar-slot]')).toBe(slot)
    expect(within(slot as HTMLElement).getByRole('status')).toHaveTextContent('3 selected')
    expect(inline()).toEqual(before)
  })
})

describe('HomeActivityMap toolbar', () => {
  beforeEach(() => { vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null) })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
  const mount = () => { const s = birdBite(); render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />) }
  const row = () => [...document.querySelector('.home-map-toolbar')!.children].filter(e => !e.matches('[data-toolbar-slot]')).map(e => (e as HTMLElement).dataset.toolbarItem ?? e.className)

  it('selection fills only the reserved slot; the legend floats outside the row', () => {
    mount()
    const slot = document.querySelector('[data-toolbar-slot]')!, before = row()
    expect(slot).toBeEmptyDOMElement()
    // 200: Select area, Zoom and Fit moved to the map's tool palette (bottom-centre), so the top bar holds none of them.
    // 223: the counters are in the row after Scope; Arrange/Reset are one Layout menu; the grab stretch holds the selection slot.
    // 272b: the Tasks drawer chip is always in the row (a zero count still opens and says why it is empty).
    expect(before).toEqual(['scope', 'counts', 'drawer-tasks', 'legend', 'messages', 'traffic', 'runs', 'in-view', 'home-toolbar-grab', 'arrange', 'inspector'])
    fireEvent.click(screen.getByRole('button', { name: 'Select group Marketing' }))
    // The count lives in the scope chip (§2 "Scope · 6 selected"); the reserved slot holds only link cues.
    expect(document.querySelector('.home-scope-chip')).toHaveTextContent('Marketing(selected)')
    expect(slot).toBeEmptyDOMElement()
    expect(row()).toEqual(before)
    fireEvent.keyDown(document.querySelector('.home-map-shell')!, { key: 'Escape' })
    expect(document.querySelector('.home-scope-chip')).not.toHaveTextContent('selected')
    expect(slot).toBeEmptyDOMElement()
    fireEvent.click(screen.getByRole('button', { name: 'Legend' }))
    expect(screen.getByLabelText('Map legend').closest('.home-map-legend-panel')).not.toBeNull()
    expect(screen.getByLabelText('Map legend').closest('[data-toolbar-item]')).toBeNull()
    expect(row().filter(c => c !== 'home-map-legend-panel')).toEqual(before)
  })
})
