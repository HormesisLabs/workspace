/** 447 (founder, 20 Oct: "We should be able to easily access this, so we need a proper way"; the agent's ruling A+B+C+D).
 *  B: Layout ranks right after Scope — on a toolbar with room for Scope and Layout it stays inline, the counts and the
 *     drawer chips fold first — and with a selection its button names it ("Layout · BirdBite").
 *  C: ⇧⌘L (Ctrl+Shift+L off the Mac) on the map opens the Layout menu, its first item focused; the tooltip says so.
 *  D: right-clicking empty map space offers the same Layout items, naming their scope, and they run. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeMapToolbar, toolbarOverflow, HOME_TOOLBAR_PRIORITY, type HomeToolbarItem } from './HomeMapToolbar'
import { HomeLayoutMenu, LayoutItems, LAYOUT_MENU_KEYS } from './HomeLayoutMenu'
import { CanvasMenu } from './home/AddAgentPopover'
import { homeShortcut } from './home/inspector-model'

const BB = `header:${JSON.stringify(['project', 'bb'])}`
const CONTAINERS = [{ key: BB, title: 'BirdBite', kind: 'project' }]
function api(selected: string[]) {
  return {
    autoArrange: vi.fn(), arrangeScope: vi.fn(), rearrangeAll: vi.fn(), resetScope: vi.fn(), undoArrange: vi.fn(), arrangeSelection: vi.fn(), setFitMode: vi.fn(),
    arrangement: undefined, selectedKeys: new Set(selected), fitMode: () => 'fit-content' as const, canUndo: true, undoMessage: 'Moved BirdBite',
  }
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('447 B: Layout stays inline before the counts and drawer chips; with a selection it names it', () => {
  it('ranks first: the last control to fold (A3, 358; 447 B ranked it right after Fit and Scope)', () => {
    expect(HOME_TOOLBAR_PRIORITY.indexOf('arrange')).toBe(0)
    for (const id of ['counts', 'drawer-tasks', 'drawer-requests', 'drawer-runs', 'find']) expect(HOME_TOOLBAR_PRIORITY.indexOf('arrange'), id).toBeLessThan(HOME_TOOLBAR_PRIORITY.indexOf(id as never))
  })
  it("a founder build's crowded row (Scope, counts, Tasks, Open requests, Past runs, Find, Legend): the chips fold, Layout does not", () => {
    // Representative widths; release307 folded Layout behind these chips at a 1100 px window (447 FINDINGS).
    const widths = new Map([['scope', 128], ['counts', 236], ['drawer-tasks', 92], ['drawer-requests', 84], ['drawer-runs', 96], ['find', 120], ['legend', 64], ['arrange', 70], ['inspector', 34]])
    const hidden = toolbarOverflow({ ids: [...widths.keys()], widths, available: 620, fixed: 128, more: 30, gap: 6 })
    expect(hidden).not.toContain('arrange')
    expect(hidden).toContain('drawer-runs')
  })
  it('reads "Layout · BirdBite" with BirdBite selected, "Layout" with nothing selected', () => {
    const { rerender } = render(<HomeLayoutMenu layout={api([])} area={{ width: 600, height: 700 }} containers={CONTAINERS} />)
    expect(screen.getByRole('button', { name: /^Layout/ }).textContent).toBe('Layout▾')
    rerender(<HomeLayoutMenu layout={api([BB])} area={{ width: 600, height: 700 }} containers={CONTAINERS} />)
    expect(screen.getByRole('button', { name: /^Layout/ }).textContent).toBe('Layout · BirdBite▾')
  })
})

describe('447 C: ⇧⌘L opens the Layout menu', () => {
  const key = (over: Partial<KeyboardEvent>) => ({ key: 'L', code: 'KeyL', metaKey: false, ctrlKey: false, altKey: false, shiftKey: true, target: document.body, ...over })
  it('⇧⌘L on the Mac, Ctrl+Shift+L elsewhere; never in a field, never without ⇧', () => {
    expect(homeShortcut(key({ metaKey: true }), 'MacIntel')).toBe('layout-menu')
    expect(homeShortcut(key({ ctrlKey: true }), 'Win32')).toBe('layout-menu')
    expect(homeShortcut(key({ metaKey: true, shiftKey: false, key: 'l' }), 'MacIntel')).toBeUndefined()
    const input = document.createElement('input')
    expect(homeShortcut(key({ metaKey: true, target: input }), 'MacIntel')).toBeUndefined()
  })
  it('a request opens the menu with its first item focused; the button and its tooltip carry the keys', () => {
    const layout = api([])
    const { rerender } = render(<HomeLayoutMenu layout={layout} area={{ width: 600, height: 700 }} containers={CONTAINERS} openRequest={0} />)
    const button = screen.getByRole('button', { name: /^Layout/ })
    expect(button.getAttribute('title')).toContain(LAYOUT_MENU_KEYS.label)
    expect(button.getAttribute('aria-keyshortcuts')).toBe(LAYOUT_MENU_KEYS.aria)
    expect(screen.queryByRole('menu', { name: 'Layout' })).toBeNull()
    rerender(<HomeLayoutMenu layout={layout} area={{ width: 600, height: 700 }} containers={CONTAINERS} openRequest={1} />)
    const menu = screen.getByRole('menu', { name: 'Layout' })
    expect(document.activeElement).toBe(within(menu).getAllByRole('menuitem')[0])
    fireEvent.click(document.activeElement!)
    expect(layout.arrangeScope).toHaveBeenCalledTimes(1)
  })
})

describe('447 r2 C: ⇧⌘L reaches Layout folded into a closed "⋯" — it opens there, its first item focused, once', () => {
  // A3 (358): Layout is the last to fold, so "folded" is a toolbar too narrow for Layout alone: the 120 px grab stretch,
  // "⋯" (30) and Layout (70) need 220.
  let barWidth = 200
  const observers: Array<() => void> = []
  beforeEach(() => {
    observers.length = 0
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb) } observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.classList.contains('home-map-toolbar') ? barWidth : this.classList.contains('home-toolbar-more-button') ? 30 : this.dataset.toolbarItem === 'scope' ? 120 : this.dataset.toolbarItem === 'arrange' ? 70 : 0
      return { x: 0, y: 0, left: 0, top: 0, width, height: 26, right: width, bottom: 26, toJSON() {} } as DOMRect
    })
  })
  const bar = (layout: ReturnType<typeof api>, request: number) => <HomeMapToolbar selection={null} items={[
    { id: 'scope', label: 'Scope', node: <span>Scope</span> },
    { id: 'arrange', label: 'Layout', end: true, node: <HomeLayoutMenu layout={layout} area={{ width: 600, height: 700 }} containers={CONTAINERS} openRequest={request} /> },
  ]} />
  it('folded, "⋯" closed: a new request opens Layout with "Arrange map" focused; the item runs; Esc returns to "⋯"', () => {
    barWidth = 200
    const layout = api([]), view = render(bar(layout, 0)); act(() => { for (const cb of observers) cb() })
    expect(document.querySelector('.home-toolbar-overflow'), '"⋯" closed').toBeNull()
    view.rerender(bar(layout, 1))
    const menu = screen.getByRole('menu', { name: 'Layout' })
    expect(document.activeElement?.textContent).toMatch(/^Arrange map/)
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'Layout' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More map controls' }))
    view.rerender(bar(layout, 2))
    fireEvent.click(document.activeElement!)
    expect(layout.arrangeScope, 'the focused item runs').toHaveBeenCalledTimes(1)
  })
  it('the same request value again (a re-render, a remount) does not reopen it', () => {
    barWidth = 1000
    const layout = api([]), view = render(bar(layout, 0)); act(() => { for (const cb of observers) cb() })
    view.rerender(bar(layout, 1)); fireEvent.keyDown(screen.getByRole('menu', { name: 'Layout' }), { key: 'Escape' })
    view.rerender(bar(layout, 1))
    expect(screen.queryByRole('menu', { name: 'Layout' })).toBeNull()
    barWidth = 200; act(() => { for (const cb of observers) cb() })
    expect(screen.queryByRole('menu', { name: 'Layout' }), 'folded (remounted): not replayed').toBeNull()
  })
})

describe('447 D: the right-click menu on empty map space offers the Layout items', () => {
  for (const [name, selected, pick, called] of [
    ['nothing selected · Reset layout', [], /^Reset layout/, 'resetScope'],
    ['nothing selected · Arrange map', [], /^Arrange map/, 'arrangeScope'],
    ['BirdBite selected · Arrange BirdBite', [BB], /^Arrange BirdBite/, 'arrangeScope'],
    ['BirdBite selected · Re-arrange all', [BB], /^Re-arrange all/, 'rearrangeAll'],
  ] as const) it(name, () => {
    const layout = api([...selected]), onClose = vi.fn()
    render(<CanvasMenu at={{ x: 10, y: 10 }} onAddAgent={vi.fn()} onSelectAll={vi.fn()} onFit={vi.fn()} onClose={onClose}
      layout={<LayoutItems layout={layout} area={{ width: 600, height: 700 }} containers={CONTAINERS} onDone={onClose} />} />)
    const menu = screen.getByRole('menu', { name: 'Map' }), section = within(menu).getByRole('group', { name: 'Layout' })
    // The canvas commands first, then the Layout items, each naming its scope.
    expect(within(menu).getAllByRole('menuitem')[0].textContent).toMatch(/^Add agent here/)
    const item = within(section).getAllByRole('menuitem').find(b => pick.test(b.textContent ?? ''))!
    expect(item, name).toBeTruthy()
    fireEvent.click(item)
    expect(layout[called], name).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalled()
  })
})

describe('447: the toolbar and the right-click menu show the same items', () => {
  let barWidth = 1000
  const observers: Array<() => void> = []
  beforeEach(() => {
    observers.length = 0
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb) } observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.classList.contains('home-map-toolbar') ? barWidth : 0
      return { x: 0, y: 0, left: 0, top: 0, width, height: 26, right: width, bottom: 26, toJSON() {} } as DOMRect
    })
  })
  it('same labels, same order, with and without a selection', () => {
    for (const selected of [[], [BB]]) {
      const layout = api(selected)
      const items: HomeToolbarItem[] = [{ id: 'arrange', label: 'Layout', end: true, node: <HomeLayoutMenu layout={layout} area={{ width: 600, height: 700 }} containers={CONTAINERS} /> }]
      const view = render(<HomeMapToolbar items={items} selection={null} />)
      act(() => { for (const cb of observers) cb() })
      fireEvent.click(screen.getByRole('button', { name: /^Layout/ }))
      const toolbar = [...screen.getByRole('menu', { name: 'Layout' }).querySelectorAll('[role^="menuitem"]')].map(e => e.textContent)
      view.unmount()
      render(<CanvasMenu at={{ x: 0, y: 0 }} onAddAgent={vi.fn()} onSelectAll={vi.fn()} onFit={vi.fn()} onClose={vi.fn()} layout={<LayoutItems layout={layout} area={{ width: 600, height: 700 }} containers={CONTAINERS} onDone={vi.fn()} />} />)
      const canvas = [...screen.getByRole('group', { name: 'Layout' }).querySelectorAll('[role^="menuitem"]')].map(e => e.textContent)
      expect(canvas, `selected: ${selected.length}`).toEqual(toolbar)
      cleanup()
    }
  })
})
