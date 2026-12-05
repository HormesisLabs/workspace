/** 419 (founder, 11 Oct: "back/forward buttons from mouse etc should work in the graph, not take me to the terminal"):
 *  on the map, the mouse's side buttons (and ⌘⌥← / ⌘⌥→, ⌘[ / ⌘], app-command) walk the map's OWN view history and
 *  never leave Home; at its start nothing happens. Elsewhere they keep walking the tab visit stack. Real map, real
 *  events through the real listeners (lib/back-forward-input), camera read from the rendered viewBox. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import type { HomeAgent } from '../home-map-model'
import { installBackForward, type Direction } from '../../lib/back-forward-input'
import { MAP_VIEW_SETTLE_MS, stepMap } from './map-history'

const agents: HomeAgent[] = ['Backend', 'Frontend', 'Ops'].flatMap((g, gi) => Array.from({ length: 3 }, (_, i) => ({ paneId: `${g}-${i}`, sessionId: `pty-${g}-${i}`, title: `${g} ${i}`, state: i ? 'idle' : 'working', projectId: gi ? 'hw' : 'bb', group: g })))
const props = { runs: [], receipts: [], query: '', agents, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
const box = () => svg().getAttribute('viewBox')
const cards = () => [...document.querySelectorAll('[data-home-agent]')].map(n => [n.getAttribute('data-world-x'), n.getAttribute('data-world-y')])
const settle = () => act(() => { vi.advanceTimersByTime(MAP_VIEW_SETTLE_MS + 100) })
const zoomIn = () => fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
const zoomOut = () => fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
/** A thumb button press as Chromium delivers it: mousedown, mouseup, auxclick, all with button 3 (back) or 4 (forward). */
const thumb = (el: Element, dir: Direction) => {
  const button = dir === 'back' ? 3 : 4
  act(() => {
    fireEvent.mouseDown(el, { button })
    fireEvent.mouseUp(el, { button })
    fireEvent(el, new MouseEvent('auxclick', { button, bubbles: true, cancelable: true }))
  })
}
const reduceMotion = (reduce: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))

let tabStep: ReturnType<typeof vi.fn<(dir: Direction) => void>>, homeOpen: boolean, appCommand: ((d: Direction) => void) | undefined, uninstall: () => void
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  reduceMotion(true)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
  tabStep = vi.fn<(dir: Direction) => void>(); homeOpen = true; appCommand = undefined
  uninstall = installBackForward({ tabStep, mapStep: stepMap, homeOpen: () => homeOpen, onAppCommand: cb => { appCommand = cb; return () => { appCommand = undefined } } })
})
afterEach(() => { uninstall(); cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

/** The map mounted with two settled views behind it: the opening view, then one zoom in. */
function mapWithTwoViews() {
  render(<HomeActivityMap {...props} />)
  settle(); const first = box()
  zoomIn(); settle(); const second = box()
  expect(second).not.toBe(first)
  return { first: first!, second: second! }
}

describe('419: the mouse side buttons over the map walk the map', () => {
  it('back returns to the previous view, forward redoes it; the tab stack is never asked (Home is not left)', () => {
    const { first, second } = mapWithTwoViews()
    thumb(svg(), 'back')
    expect(box()).toBe(first)
    thumb(svg(), 'forward')
    expect(box()).toBe(second)
    expect(tabStep).not.toHaveBeenCalled()
  })

  it('at the start of the map history back does nothing at all: no camera move, no jump to a terminal', () => {
    render(<HomeActivityMap {...props} />)
    settle(); const first = box()
    thumb(svg(), 'back'); thumb(svg(), 'back')
    expect(box()).toBe(first)
    expect(tabStep).not.toHaveBeenCalled()
  })

  it('a press on a card or a header inside the map belongs to the map too', () => {
    const { first } = mapWithTwoViews()
    thumb(document.querySelector('[data-home-agent]')!, 'back')
    expect(box()).toBe(first)
    expect(tabStep).not.toHaveBeenCalled()
  })

  it('a view still settling counts: zoom, then back at once, returns to before the zoom', () => {
    render(<HomeActivityMap {...props} />)
    settle(); const first = box()
    zoomIn()
    thumb(svg(), 'back')
    expect(box()).toBe(first)
  })

  it('a wheel burst is ONE view, not one per event', () => {
    render(<HomeActivityMap {...props} />)
    settle(); const first = box()
    // jsdom's WheelEvent drops clientX/Y from its init (the anchor would be NaN), so they are set on the event itself.
    const wheel = () => { const e = new WheelEvent('wheel', { deltaY: -60, bubbles: true, cancelable: true }); Object.defineProperties(e, { clientX: { value: 300 }, clientY: { value: 200 } }); svg().dispatchEvent(e) }
    for (let i = 0; i < 6; i++) { act(wheel); act(() => { vi.advanceTimersByTime(20) }) }
    settle()
    const after = box()
    expect(after).not.toBe(first)
    thumb(svg(), 'back')
    expect(box(), 'one back undoes the whole burst').toBe(first)
  })

  it('a new view after back drops the forward branch', () => {
    const { first } = mapWithTwoViews()
    thumb(svg(), 'back'); expect(box()).toBe(first)
    zoomOut(); settle(); const third = box()
    thumb(svg(), 'forward')
    expect(box()).toBe(third)
  })

  it('selection is not a step: clicking a card between views adds nothing to walk back through', () => {
    const { first } = mapWithTwoViews()
    fireEvent.click(document.querySelector('[data-home-agent]')!); settle()
    thumb(svg(), 'back')
    expect(box()).toBe(first)
  })

  it('camera only: no card moves across back and forward', () => {
    mapWithTwoViews()
    const before = cards()
    thumb(svg(), 'back'); thumb(svg(), 'forward'); thumb(svg(), 'back')
    expect(cards()).toEqual(before)
  })

  it('motion on: back eases through in-between views and lands exactly on the previous view', () => {
    reduceMotion(false)
    const { first, second } = mapWithTwoViews()
    thumb(svg(), 'back')
    act(() => { vi.advanceTimersByTime(100) })
    const mid = box()
    expect(mid).not.toBe(first); expect(mid).not.toBe(second)
    act(() => { vi.advanceTimersByTime(400) })
    expect(box()).toBe(first)
    settle()
    thumb(svg(), 'forward'); act(() => { vi.advanceTimersByTime(500) })
    expect(box(), 'the move itself was not recorded as a new view').toBe(second)
  })
})

describe('419: elsewhere back/forward keep today\'s behaviour', () => {
  it('over a terminal (or anything outside the map) the tab visit stack steps, the map does not', () => {
    const { second } = mapWithTwoViews()
    const term = document.createElement('div'); term.className = 'xterm'; document.body.appendChild(term)
    thumb(term, 'back')
    expect(tabStep).toHaveBeenCalledWith('back')
    expect(box()).toBe(second)
    term.remove()
  })

  it('Home not showing: even an element of the (hidden) map gives today\'s tab step', () => {
    const { second } = mapWithTwoViews()
    homeOpen = false
    thumb(svg(), 'back')
    expect(tabStep).toHaveBeenCalledWith('back')
    expect(box()).toBe(second)
  })

  it('the browser never gets the button: every phase is default-prevented, over the map and elsewhere', () => {
    render(<HomeActivityMap {...props} />)
    for (const el of [svg(), document.body]) for (const type of ['mousedown', 'mouseup', 'auxclick']) {
      const e = new MouseEvent(type, { button: 3, bubbles: true, cancelable: true })
      act(() => { el.dispatchEvent(e) })
      expect(e.defaultPrevented, `${type} on ${el.nodeName}`).toBe(true)
    }
  })
})

describe('419: keys follow focus', () => {
  it('⌘⌥← / ⌘⌥→ with focus in the map walk the map', () => {
    const { first, second } = mapWithTwoViews()
    ;(svg() as unknown as HTMLElement).focus()
    act(() => { fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft', metaKey: true, altKey: true }) })
    expect(box()).toBe(first)
    act(() => { fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight', metaKey: true, altKey: true }) })
    expect(box()).toBe(second)
    expect(tabStep).not.toHaveBeenCalled()
  })

  it('⌘[ / ⌘] walk the map only while it has focus; elsewhere they are left alone (TerminalGrid\'s pane keys)', () => {
    const { first, second } = mapWithTwoViews()
    ;(svg() as unknown as HTMLElement).focus()
    act(() => { fireEvent.keyDown(document.activeElement!, { key: '[', metaKey: true }) })
    expect(box()).toBe(first)
    act(() => { fireEvent.keyDown(document.activeElement!, { key: ']', metaKey: true }) })
    expect(box()).toBe(second)
    const outside = document.createElement('input'); document.body.appendChild(outside); outside.focus()
    const e = new KeyboardEvent('keydown', { key: '[', metaKey: true, bubbles: true, cancelable: true })
    act(() => { outside.dispatchEvent(e) })
    expect(e.defaultPrevented, 'not ours outside the map').toBe(false)
    expect(box()).toBe(second)
    expect(tabStep).not.toHaveBeenCalled()
    outside.remove()
  })

  it('⌘⌥← with focus outside the map steps the tab stack as before', () => {
    mapWithTwoViews()
    act(() => { fireEvent.keyDown(document.body, { key: 'ArrowLeft', metaKey: true, altKey: true }) })
    expect(tabStep).toHaveBeenCalledWith('back')
  })
})

describe('419: app-command (browser-backward / -forward, Windows and Linux)', () => {
  it('follows the last element under the pointer: the map steps over the map, the tab stack elsewhere', () => {
    const { first } = mapWithTwoViews()
    fireEvent.pointerOver(svg())
    act(() => { appCommand!('back') })
    expect(box()).toBe(first)
    expect(tabStep).not.toHaveBeenCalled()
    fireEvent.pointerOver(document.body)
    act(() => { appCommand!('back') })
    expect(tabStep).toHaveBeenCalledWith('back')
  })

  it('the same press arriving as a mouseup AND an app-command is one step', () => {
    render(<HomeActivityMap {...props} />)
    settle(); const first = box()
    zoomIn(); settle(); zoomIn(); settle()
    fireEvent.pointerOver(svg())
    thumb(svg(), 'back')
    act(() => { appCommand!('back') })
    thumb(svg(), 'back')
    expect(box(), 'two presses, two steps').toBe(first)
  })

  // r2 (the agent): the pairing is symmetric and keyed by direction. Whichever of the two arrives first steps; its twin
  // from the OTHER source, same direction, within the window, is dropped once. Nothing else is ever dropped.
  it('r2: app-command FIRST, then the mouseup of the same press, is one step too', () => {
    render(<HomeActivityMap {...props} />)
    settle(); const first = box()
    zoomIn(); settle(); const second = box()
    zoomIn(); settle()
    fireEvent.pointerOver(svg())
    act(() => { appCommand!('back') })
    thumb(svg(), 'back')
    expect(box(), 'one press, one step: view 3 -> view 2').toBe(second)
    expect(box()).not.toBe(first)
  })

  it('r2: a Back mouseup then a distinct FORWARD app-command inside the window: the Forward is not lost', () => {
    const { first, second } = mapWithTwoViews()
    fireEvent.pointerOver(svg())
    thumb(svg(), 'back')
    expect(box()).toBe(first)
    act(() => { appCommand!('forward') })
    expect(box(), 'an opposite direction is never dropped').toBe(second)
    thumb(svg(), 'forward')
    expect(box(), 'and its own mouseup twin is the same press').toBe(second)
  })

  it('r2: successive pairs in either order, and repeats from one source, each count once', () => {
    fireEvent.pointerOver(document.body)
    const pair = (a: 'mouse' | 'cmd', dir: Direction) => {
      const mouse = () => thumb(document.body, dir), cmd = () => act(() => { appCommand!(dir) })
      if (a === 'mouse') { mouse(); cmd() } else { cmd(); mouse() }
    }
    pair('mouse', 'back'); pair('cmd', 'back'); pair('cmd', 'forward'); pair('mouse', 'forward')
    expect(tabStep.mock.calls.map(c => c[0])).toEqual(['back', 'back', 'forward', 'forward'])
    tabStep.mockClear()
    // two fast presses whose events interleave: mouseup, mouseup, then both app-commands
    thumb(document.body, 'back'); thumb(document.body, 'back')
    act(() => { appCommand!('back') }); act(() => { appCommand!('back') })
    expect(tabStep, 'each duplicate is consumed once').toHaveBeenCalledTimes(2)
    // a third app-command has no twin left: it is a press of its own
    act(() => { appCommand!('back') })
    expect(tabStep).toHaveBeenCalledTimes(3)
  })

  it('r2: outside the window the twin has expired: a late event of the same direction is its own press', () => {
    fireEvent.pointerOver(document.body)
    act(() => { appCommand!('back') })
    act(() => { vi.advanceTimersByTime(301) })
    thumb(document.body, 'back')
    expect(tabStep).toHaveBeenCalledTimes(2)
  })

  it('r2: the pointer leaving the window, or the window losing focus, forgets the element under the pointer', () => {
    mapWithTwoViews()
    const after = box()
    fireEvent.pointerOver(svg())
    fireEvent.pointerOut(svg(), { relatedTarget: null })
    act(() => { appCommand!('back') })
    expect(box(), 'the pointer is not over the map any more').toBe(after)
    expect(tabStep).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(400) })
    fireEvent.pointerOver(svg())
    fireEvent.pointerOut(svg(), { relatedTarget: document.body })
    fireEvent.pointerOver(svg())
    fireEvent.blur(window)
    act(() => { appCommand!('back') })
    expect(box()).toBe(after)
    expect(tabStep).toHaveBeenCalledTimes(2)
  })
})
