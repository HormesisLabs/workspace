/** 707 C: ONE header control per group for its hidden members. A slot that holds members back used to show "Show N idle"
 *  (home-overview-model groupReveal) and "+N more" (the overflow chip) for the same agents. Now: one chip, its count the union of
 *  the hidden members (never counted twice), its click a list of exactly that many, with "Show all on map"; Find on or off.
 *  Long titles keep at least 8 characters before the chips. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { layoutDocument } from './layout-store'
import { homeMapModel, type HomeAgent } from '../home-map-model'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

vi.setConfig({ testTimeout: 60_000 })
const w = (i: number, group = 'Backend', st = 'idle'): HomeAgent => ({ paneId: `w${i}`, sessionId: `s${i}`, tabId: `t${i}`, title: `Worker N${i}`, projectId: 'bb', projectName: 'BirdBite', group, state: st })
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
const header = () => document.querySelector('.home-map-group-header')!.closest('foreignObject') as Element
const controls = () => [...header().querySelectorAll('button')].filter(b => /more|idle|^\+?\d/.test(b.textContent ?? '') && !b.closest('.home-map-group-counts'))
const chipN = (el: Element) => +(/\+(\d+)/.exec(el.textContent ?? '')?.[1] ?? NaN)

describe('707 C · one chip, one list', () => {
  it.each([1, 2, 4])('a one-cell box with %i held back: one control, count = list = union, Show all on map; Find on and off', extra => {
    const crowd = Array.from({ length: 1 + extra }, (_, i) => w(i))
    const draw = mount([crowd[0]])
    draw(crowd)
    for (const query of ['', crowd.at(-1)!.title.toLowerCase()]) {
      draw(crowd, query)
      expect(header().querySelector('.home-group-reveal:not([data-idle-on-map])'), `Find "${query}": no second "Show N idle" control`).toBeNull()
      const c = controls(); expect(c.length, `Find "${query}": exactly one control for hidden members`).toBe(1)
      const n = chipN(c[0]); expect(n, 'the count is the members not drawn').toBe(extra)
      expect(document.querySelectorAll('[data-home-agent]').length + n, 'drawn + counted = everyone').toBe(crowd.length)
      if (!query) {
        // Find off: the paged chip (368) turns pages in place; every held-back member is on some page, none counted twice.
        const seen = new Set<string>(); const note = () => document.querySelectorAll('[data-home-agent]').forEach(e => seen.add(e.getAttribute('data-layout-key')!))
        note(); for (let i = 0; i < extra + 1; i++) { fireEvent.click(controls()[0]); note() }
        expect(seen.size, 'every member is on a page: the count has no one twice and no one missing').toBe(crowd.length)
        expect(screen.queryByRole('dialog')).toBeNull()
        continue
      }
      fireEvent.click(controls()[0])
      const d = screen.getByRole('dialog')
      expect(d.querySelectorAll('.home-asleep-row').length, `Find: the list holds all ${n}`).toBe(n)
      expect(within(d).getByRole('button', { name: 'Show all on map' })).toBeTruthy()
      fireEvent.click(within(d).getByRole('button', { name: 'Show all on map' }))
      expect(screen.queryByRole('dialog'), 'Show all closes the list').toBeNull()
    }
  })

  it.each([false, true])('the model: hiddenActivity (the old "Show N") equals the chip count and the capped members (strict %s)', strict => {
    for (const [cols, rows] of [[1, 1], [2, 1], [2, 2]]) for (const n of [2, 5, 9]) for (const find of [undefined, `w${n - 1}`]) {
      const agents = Array.from({ length: n }, (_, i) => w(i))
      const m = homeMapModel([], agents, [], { slotOf: g => g === 'bb::Backend' ? { cols, rows } : undefined, compactOf: () => strict, ...(find ? { findMatch: (a: HomeAgent) => a.paneId === find } : {}) })
      const g = m.groups.find(x => x.key === 'bb::Backend')!
      const capped = Object.values(m.cappedIn ?? {}).filter(k => k.startsWith('bb::Backend')).length
      expect(g.hiddenActivity?.total ?? 0, `${cols}x${rows} n=${n} find=${find}: Show N = capped`).toBe(capped)
      expect(g.overflow?.n ?? 0, 'chip = capped').toBe(capped)
    }
  })
})


const lead = (id: string, group: string): HomeAgent => ({ ...w(0, group), paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, title: id, agentIdentity: { name: id, role: 'Lead', source: 'user' } as never })
const headerOf = (name: string) => [...document.querySelectorAll('.home-map-group-header')].find(h => h.querySelector('.home-map-group-name')?.textContent === name)!
const hiddenControls = (h: Element) => [...h.querySelectorAll('button.home-slot-more')]

describe('707 C r2 · review fixes', () => {
  it('1 · a Backend worker and a lead promoted out of Backend, both drawn: no chip, no empty drawer', () => {
    const worker = w(0), promoted = lead('boss', 'Backend')
    const draw = mount([worker, promoted])
    draw([worker, promoted])
    expect(document.querySelectorAll('[data-home-agent]').length, 'both cards are drawn').toBe(2)
    expect(hiddenControls(headerOf('Backend')), 'nobody is hidden: no chip').toHaveLength(0)
    expect(document.querySelector('[data-hidden-chip], [data-slot-more]')).toBeNull()
  })

  it('2 · Show all on map moves the camera: to the listed member or, with no cell for it, its group', async () => {
    const settle = () => act(async () => { await new Promise(r => setTimeout(r, 600)) })
    const pia = w(0), rui = w(1), others = [w(2, 'Frontend'), w(3, 'Frontend'), w(4, 'Testing'), w(5, 'Ops'), w(6, 'Ops'), w(7, 'Ops')]
    const fleet = [pia, rui, ...others]
    const draw = mount([pia, ...others]); draw(fleet)
    const first = ['w0', 'w1'].find(id => document.querySelector(`[data-home-agent][data-layout-key='node:["pane","${id}"]']`))!
    draw(fleet, first === 'w0' ? 'Worker N1' : 'Worker N0')
    const svg = screen.getByLabelText('Workspace activity map')
    const centre = (v: string) => { const [x, y, ww, hh] = v.split(/\s+/).map(Number); return { x: x + ww / 2, y: y + hh / 2 } }
    await settle()
    // Offset the camera: pan the map away (a plain wheel pans).
    fireEvent.pointerDown(svg, { button: 0, clientX: 800, clientY: 700, pointerId: 1 }); fireEvent.pointerMove(svg, { clientX: 200, clientY: 200, pointerId: 1, buttons: 1 }); fireEvent.pointerMove(svg, { clientX: 100, clientY: 100, pointerId: 1, buttons: 1 }); fireEvent.pointerUp(svg, { clientX: 100, clientY: 100, pointerId: 1 }); await settle()
    fireEvent.click(document.querySelector<HTMLElement>('[data-hidden-chip], [data-slot-page]')!)
    const d = screen.getByRole('dialog')
    const before = svg.getAttribute('viewBox')!
    fireEvent.click(within(d).getByRole('button', { name: 'Show all on map' }))
    await settle()
    const after = svg.getAttribute('viewBox')!
    expect(after, 'the camera moved').not.toBe(before)
    const box = document.querySelector<SVGRectElement>('rect.home-container-boundary[data-container-key*="Backend"]')!
    const by = +box.getAttribute('y')! + +box.getAttribute('height')! / 2
    const c1 = centre(after)
    // The camera lands on the group's box (a fixed box has no cell for the listed member): its vertical centre, to the pixel
    // (the horizontal one is shifted by the side chrome's inset).
    expect(Math.abs(c1.y - by), 'centred on the Backend box').toBeLessThan(2)
  })

  it('3 · a loose multi-cell group keeps ONE control, in the header (no grid-cell chip), and every capped member is in its list', () => {
    for (const n of [5, 7]) {
      const crowd = Array.from({ length: n }, (_, i) => w(i))
      const draw = mount(crowd.slice(0, 2))
      // pre-368 (loose): Arrange marks the project; take the mark off, as a layout from before 368 has none.
      layoutDocument.current.slots = Object.fromEntries(Object.entries(layoutDocument.current.slots ?? {}).filter(([k]) => !k.includes('@arranged')))
      draw([...crowd]); draw([...crowd])
      const h = headerOf('Backend'), chips = hiddenControls(h)
      expect(chips.length, `${n} workers: one control in the header`).toBe(1)
      expect(document.querySelectorAll('foreignObject[data-slot-more]').length, 'none in a grid cell').toBe(0)
      const drawnN = document.querySelectorAll('[data-home-agent]').length
      expect(chipN(chips[0]) + drawnN, 'drawn + counted = everyone').toBe(n)
      fireEvent.click(chips[0])
      expect(screen.getByRole('dialog').querySelectorAll('.home-asleep-row').length, 'the list holds all of them').toBe(chipN(chips[0]))
      fireEvent.keyDown(window, { key: 'Escape' }); cleanup(); observers.length = 0; localStorage.clear()
    }
  })
})

describe.skipIf(!chromiumBinary)('707 C · long titles keep 8 characters', () => {
  it('a header with a long title and two chips leaves the title at least 8 ch wide', async () => {
    const ICON = '<svg class="hi" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></svg>'
    const html = `<div class="home-arrange" style="--map-zoom: 1"><div class="home-map-group-header" data-container-header data-polish style="display:flex;width:150px;--header-meta:10px;--header-font:11px;--header-line:13.75px;--header-height:24px;--header-control:16px;--header-icon:12px;--hs:1">
      <span class="home-header-slot"></span><span class="home-container-grab"><span class="home-map-group-name">Agent Infrastructure and Tooling</span><span class="home-map-group-counts"><span class="hi-row"><span class="hi-count">${ICON}<span class="hi-num">6</span></span></span></span></span>
      <button class="home-slot-more home-slot-more-inline home-slot-always"><span class="home-slot-more-n">+12</span> more</button></div></div>`
    const css = await appCss(html)
    const [o] = inChromium<{ name: number; ch: number }>([{ css, html }], String.raw`
      await page.setContent('<html data-theme="dark"><style>' + input.css + '</style><body>' + input.html + '</body></html>')
      return page.evaluate(() => { const n = document.querySelector('.home-map-group-name'); const probe = document.createElement('span'); probe.style.cssText = 'position:absolute;width:8ch;font:' + getComputedStyle(n).font; document.body.appendChild(probe); return { name: n.getBoundingClientRect().width, ch: probe.getBoundingClientRect().width } })`)
    expect(o.name, 'title width >= 8ch').toBeGreaterThanOrEqual(o.ch - 0.5)
  })
})
