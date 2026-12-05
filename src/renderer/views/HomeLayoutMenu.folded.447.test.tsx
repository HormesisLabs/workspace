/** 447 (founder, 20 Oct, release307: "None of the layout options work … even after manually moving a project", with a
 *  project selected and with nothing selected). The Layout menu is a toolbar item; a map narrower than ~800 px folds it into
 *  the toolbar's "⋯" panel. Both are portalled to <body> SEPARATELY: the Layout popover is not inside the "⋯" panel. So a
 *  press on any Layout item is "outside" the panel (its document pointerdown listener) and so is the focus moving into the
 *  popover (its onBlur): the panel closes, the Layout menu unmounts with it, and the click lands on nothing. Every item —
 *  Arrange, Re-arrange all, Undo, Reset, Fit, selection-scoped or map-wide — does nothing there, and the menu just vanishes.
 *  Inline (a wider map) the same items work. Fix (447 A): the popover carries `data-toolbar-popover` and the panel counts it as
 *  its own (HomeMapToolbar). On release307 every folded case failed; the inline cases are the control. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeMapToolbar, type HomeToolbarItem } from './HomeMapToolbar'
import { HomeLayoutMenu } from './HomeLayoutMenu'

const BB = `header:${JSON.stringify(['project', 'bb'])}`
function api(selected: string[]) {
  return {
    autoArrange: vi.fn(), arrangeScope: vi.fn(), rearrangeAll: vi.fn(), resetScope: vi.fn(), undoArrange: vi.fn(), arrangeSelection: vi.fn(), setFitMode: vi.fn(),
    arrangement: undefined, selectedKeys: new Set(selected), fitMode: () => 'fit-content' as const, canUndo: true, undoMessage: 'Moved BirdBite',
  }
}
type Api = ReturnType<typeof api>

let barWidth = 1000
const observers: Array<() => void> = []
const widthOf: Record<string, number> = { scope: 120, counts: 160, arrange: 70, inspector: 90 }
beforeEach(() => {
  observers.length = 0
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.classList.contains('home-map-toolbar') ? barWidth : this.classList.contains('home-toolbar-more-button') ? 30 : widthOf[this.dataset.toolbarItem ?? ''] ?? 0
    return { x: 0, y: 0, left: 0, top: 0, width, height: 26, right: width, bottom: 26, toJSON() {} } as DOMRect
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function mountBar(width: number, layout: Api) {
  barWidth = width
  const items: HomeToolbarItem[] = [
    { id: 'scope', label: 'Scope', node: <span>Scope</span> },
    { id: 'counts', label: 'Counts', node: <span>Counts</span> },
    { id: 'arrange', label: 'Layout', end: true, group: 'layout', node: <HomeLayoutMenu layout={layout} area={{ width: 600, height: 700 }} containers={[{ key: BB, title: 'BirdBite', kind: 'project' }]} /> },
    { id: 'inspector', label: 'Inspector', end: true, node: <button>Inspector</button> },
  ]
  render(<HomeMapToolbar items={items} selection={null} />)
  act(() => { for (const cb of observers) cb() })
}
/** Open Layout the way a person does: through "⋯" when it is folded there. */
function openLayout(): 'inline' | 'folded' {
  const folded = !!document.querySelector('.home-toolbar-more-button') && !document.querySelector('.home-map-toolbar > [data-toolbar-item="arrange"]')
  if (folded) fireEvent.click(screen.getByRole('button', { name: 'More map controls' }))
  fireEvent.click(screen.getByRole('button', { name: /^Layout/ }))
  return folded ? 'folded' : 'inline'
}
/** A person's click on a menu item: press (pointerdown), the focus moves to it, release, click. */
function press(item: HTMLElement) {
  fireEvent.pointerDown(item)
  act(() => { item.focus() })
  fireEvent.pointerUp(item)
  fireEvent.click(item)
}
const item = (re: RegExp) => [...document.querySelectorAll<HTMLElement>('[role="menu"][aria-label="Layout"] [role="menuitem"], [role="menu"][aria-label="Layout"] [role="menuitemradio"]')].find(b => re.test(b.textContent ?? ''))

const CASES: Array<{ name: string; selected: string[]; pick: RegExp; called: (l: Api) => ReturnType<typeof vi.fn> }> = [
  { name: 'nothing selected · Arrange map', selected: [], pick: /^Arrange map/, called: l => l.arrangeScope },
  { name: 'nothing selected · Re-arrange all', selected: [], pick: /^Re-arrange all/, called: l => l.rearrangeAll },
  { name: 'nothing selected · Reset layout', selected: [], pick: /^Reset layout/, called: l => l.resetScope },
  { name: 'nothing selected · Undo (after his hand move)', selected: [], pick: /^Undo/, called: l => l.undoArrange },
  { name: 'BirdBite selected · Arrange BirdBite', selected: [BB], pick: /^Arrange BirdBite/, called: l => l.arrangeScope },
  { name: 'BirdBite selected · Arrange whole map', selected: [BB], pick: /^Arrange whole map/, called: l => l.autoArrange },
  { name: 'BirdBite selected · Re-arrange all', selected: [BB], pick: /^Re-arrange all/, called: l => l.rearrangeAll },
  { name: 'BirdBite selected · Reset BirdBite layout', selected: [BB], pick: /^Reset BirdBite layout/, called: l => l.resetScope },
  { name: 'BirdBite selected · Fit content to container', selected: [BB], pick: /^Fit content to container/, called: l => l.setFitMode },
]

describe('447: every Layout item works when Layout is folded into "⋯" (a very narrow map), as it does inline', () => {
  // A3 (358): Layout is the last to fold: it folds only on a toolbar too narrow for Layout alone (200 px here: the 120 px
  // grab stretch, "⋯" and Layout need 220). 447 B folded it below Scope and Layout (250 px).
  for (const [width, where] of [[1000, 'inline'], [200, 'folded']] as const) {
    it.each(CASES.map(c => [c.name, c] as const))(`${where} (toolbar ${width} px) · %s`, (_name, c) => {
      const layout = api(c.selected)
      mountBar(width, layout)
      expect(openLayout(), 'where Layout is').toBe(where)
      const target = item(c.pick)
      expect(target, `the item is in the menu`).toBeTruthy()
      press(target!)
      expect(c.called(layout), `${c.name}: the action ran`).toHaveBeenCalledTimes(1)
    })
  }
})

describe('447: "⋯" still closes on a press or focus truly outside it (the Layout popover is the only exception)', () => {
  it('a press on the map closes "⋯" and the Layout menu with it', () => {
    mountBar(200, api([]))
    expect(openLayout()).toBe('folded')
    const outside = document.createElement('button'); document.body.append(outside)
    fireEvent.pointerDown(outside)
    expect(document.querySelector('.home-toolbar-overflow'), '"⋯" closed').toBeNull()
    expect(document.querySelector('[role="menu"][aria-label="Layout"]'), 'the Layout menu went with it').toBeNull()
    outside.remove()
  })
  it('the focus leaving for something else closes "⋯"', () => {
    mountBar(200, api([]))
    openLayout()
    const elsewhere = document.createElement('button'); document.body.append(elsewhere)
    act(() => { elsewhere.focus() })
    expect(document.querySelector('.home-toolbar-overflow'), '"⋯" closed').toBeNull()
    elsewhere.remove()
  })
})
