/** 707 A r4 (Timo Z., round 3): the overflow drawer lists what the chip counts. With Find on, the map draws the Find view (its
 *  `+N more` and `::@listed` destinations come from `findModel`); the drawer used to read the ordinary page, so the chip said
 *  "+1 more" and the drawer "Nobody else here". One source now: the model the map draws (`heldModel`).
 *  Rendered through the real map: a one-cell Backend box (strict, from Arrange), Find off and on, and a bigger box. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import type { HomeAgent } from '../home-map-model'

vi.setConfig({ testTimeout: 60_000 })
const a = (paneId: string, group: string, title: string): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title, projectId: 'bb', projectName: 'BirdBite', group, state: 'idle' })
const props = { runs: [], receipts: [], now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const observers: Array<(e: Array<{ contentRect: { width: number; height: number } }>) => void> = []
const W = 1512, H = 900
beforeEach(() => {
  observers.length = 0; localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON() {} } as DOMRect) : zero.call(this) })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function mount(first: HomeAgent[]) {
  const view = render(<HomeActivityMap {...props} agents={first} query="" />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: W, height: H } }]) })
  const draw = (agents: HomeAgent[], query = '') => view.rerender(<HomeActivityMap {...props} agents={agents} query={query} />)
  draw(first)
  fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!)
  draw(first)
  return draw
}
const chip = () => document.querySelector<HTMLElement>('[data-slot-page="bb::Backend"]')
const countOf = (el: HTMLElement) => +(/\+(\d+)/.exec(el.textContent ?? '')?.[1] ?? NaN)

describe('707 r4 · the overflow drawer lists what the chip counts', () => {
  it('one-cell box, Find on: "+1 more" opens a drawer with the one worker the view holds back, and clearing Find restores paging', () => {
    const pia = a('pia', 'Backend', 'Pia Z.'), rui = a('rui', 'Backend', 'Rui Z.')
    const draw = mount([pia])
    draw([pia, rui])
    const shown = () => ['pia', 'rui'].filter(id => document.querySelector(`[data-home-agent][data-layout-key='node:["pane","${id}"]']`))
    expect(shown().length, 'one cell, one card').toBe(1)
    const first = shown()[0]
    // Find the other one: it is drawn, the first is held back.
    draw([pia, rui], first === 'pia' ? 'Rui' : 'Pia')
    expect(shown(), 'Find shows the match').toEqual([first === 'pia' ? 'rui' : 'pia'])
    expect(chip(), 'a header chip').toBeTruthy()
    expect(countOf(chip()!)).toBe(1)
    fireEvent.click(chip()!)
    const d = screen.getByRole('dialog')
    expect(d.textContent, 'not empty').not.toMatch(/Nobody else here/)
    expect(d.textContent, 'the held-back worker is listed').toContain(first === 'pia' ? 'Pia Z.' : 'Rui Z.')
    // Clear Find: ordinary paging again (the chip pages, no drawer).
    fireEvent.keyDown(window, { key: 'Escape' })
    draw([pia, rui], '')
    expect(shown().length).toBe(1)
    expect(chip()).toBeTruthy()
    fireEvent.click(chip()!)
    expect(shown().length, 'the next page, still one card').toBe(1)
  })

  it.each([0, 1, 2, 3])('chip count equals the drawer list with %i extra workers, Find on', extra => {
    const people = Array.from({ length: 1 + extra + 1 }, (_, i) => a(`w${i}`, 'Backend', `Worker N${i}`))
    const draw = mount([people[0]])
    draw(people)
    const target = people[people.length - 1]
    draw(people, target.title.toLowerCase())
    const c = chip()
    expect(c, 'a chip when anyone is held back').toBeTruthy()
    const n = countOf(c!)
    expect(n).toBe(people.length - 1)
    fireEvent.click(c!)
    const d = screen.getByRole('dialog')
    const names = people.filter(p => p !== target && d.textContent?.includes(p.title))
    expect(names.length, `drawer lists ${n}`).toBe(n)
  })
})
