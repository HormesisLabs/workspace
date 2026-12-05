/** 477 on the real map: a match a full slot holds back is drawn while the query stands, and nothing is saved (no cell, no
 *  anchor, no stored picture: before, the view went through the layout model and the next settle saved the evicted card as
 *  a ghost); ↵ zooms to 100 % without touching the selection; Esc puts the saved map and the camera back. And in Chromium,
 *  under the app's CSS, the step back computes (before, `opacity: 1` on every unmuted card beat the opacity=".2" attribute;
 *  Focus now blurs and fades the rest as one group). */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOME_CAMERA_KEY, HOME_LAYOUT_KEY } from '../home-layout'
import { HomeActivityMap } from '../HomeActivityMap'
import type { HomeAgent } from '../home-map-model'
import { SAVE_DEBOUNCE_MS } from './layout-store'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

vi.setConfig({ testTimeout: 60_000 })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })

const NOW = 1_800_000_000_000
const ops = (n: number, state = 'idle'): HomeAgent => ({ sessionId: `s${n}`, paneId: `p${n}`, tabId: `t${n}`, title: `Worker ${n} — Ops`, agentIdentity: { name: `Worker ${n}`, role: 'Ops' }, state, projectId: 'proj', projectName: 'Project 2', group: 'Ops', lastOutputAt: NOW - 60_000 })
const settle = () => act(() => new Promise(r => setTimeout(r, SAVE_DEBOUNCE_MS + 100)))

function mapWith(agents: HomeAgent[], query: string) {
  return <HomeActivityMap runs={[]} receipts={[]} agents={agents} query={query} onQuery={() => {}} now={NOW} onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />
}

describe('477 · Find on the real map', () => {
  it('draws a held match in a cell as a view, saves nothing, ↵ zooms without selecting, Esc restores', async () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const zero = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: 1400, height: 900, right: 1400, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
    })
    // Arrange with three, then six arrive: the slot keeps its size, the newcomers ride in its "+N more" (331, 368).
    const v = render(mapWith([1, 2, 3].map(n => ops(n)), ''))
    await act(async () => {})
    fireEvent.click(v.container.querySelector('.home-layout-menu > button')!)
    fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!)
    await settle()
    const fleet = [1, 2, 3, 4, 5, 6].map(n => ops(n, n <= 3 ? 'working' : 'idle'))
    v.rerender(mapWith(fleet, ''))
    await settle()
    const key = (n: number) => `node:${JSON.stringify(['pane', `p${n}`])}`
    const drawn = () => new Set([...v.container.querySelectorAll('[data-home-agent]')].map(e => e.getAttribute('data-layout-key')))
    const held = [4, 5, 6].filter(n => !drawn().has(key(n)))
    expect(held.length, 'the slot holds someone back').toBeGreaterThan(0)
    const target = held.at(-1)!
    // Far out (as the founder looks for something), then one card selected before typing: Find never touches it (§1.4).
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    await settle()
    expect(JSON.parse(localStorage.getItem(HOME_CAMERA_KEY)!).zoom).toBeLessThan(0.83)
    fireEvent.click(v.container.querySelector(`[data-home-agent][data-layout-key='${key(1)}']`)!)
    await act(async () => {})
    const saved = localStorage.getItem(HOME_LAYOUT_KEY), camera = JSON.parse(localStorage.getItem(HOME_CAMERA_KEY) ?? 'null')
    const selected = () => v.container.querySelector('[data-home-agent][data-visual-selected="true"]')?.getAttribute('data-layout-key')
    expect(selected()).toBe(key(1))

    v.rerender(mapWith(fleet, `Worker ${target}`))
    await settle()
    expect(drawn().has(key(target)), 'the held match is drawn').toBe(true)
    expect(v.container.querySelector(`[data-layout-key='${key(target)}']`)!.getAttribute('data-find')).toBe('match')
    expect(screen.getByText('1 · ↵')).toBeInTheDocument()
    expect(selected(), 'typing keeps the selection').toBe(key(1))
    expect(localStorage.getItem(HOME_LAYOUT_KEY), 'nothing saved while finding').toBe(saved)

    const input = screen.getByLabelText('Search Home')
    fireEvent.keyDown(input, { key: 'Enter' })
    await settle()
    expect(screen.getByText('1 of 1 · ↵')).toBeInTheDocument()
    expect(v.container.querySelector(`[data-layout-key='${key(target)}']`)!.getAttribute('data-find')).toBe('current')
    expect(JSON.parse(localStorage.getItem(HOME_CAMERA_KEY)!).zoom, '↵ zooms to 100 %').toBeGreaterThanOrEqual(1)
    expect(selected(), '↵ never selects').toBe(key(1))
    expect(localStorage.getItem(HOME_LAYOUT_KEY), 'nothing saved after ↵').toBe(saved)

    fireEvent.keyDown(input, { key: 'Escape' })
    v.rerender(mapWith(fleet, ''))
    await settle()
    expect(drawn().has(key(target)), 'Esc: the saved page again').toBe(false)
    expect(v.container.querySelector('[data-find]')).toBeNull()
    expect(localStorage.getItem(HOME_LAYOUT_KEY), 'nothing saved after Esc').toBe(saved)
    expect(JSON.parse(localStorage.getItem(HOME_CAMERA_KEY)!), 'Esc: the camera from before the first ↵').toEqual(camera)
    expect(selected()).toBe(key(1))
  })

  it('a card keeps focus when a click selects it, with no query and while finding (the selected card changes group then)', async () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const fleet = [1, 2, 3].map(n => ops(n))
    const v = render(mapWith(fleet, ''))
    await act(async () => {})
    const key = (n: number) => `node:${JSON.stringify(['pane', `p${n}`])}`
    const tile = (n: number) => v.container.querySelector<SVGGElement>(`[data-home-agent][data-layout-key='${key(n)}']`)!
    const first = tile(1)
    first.focus(); fireEvent.click(first)
    await act(async () => {})
    expect(tile(1).getAttribute('data-visual-selected')).toBe('true')
    expect(document.activeElement, 'no query: the same element, never remounted').toBe(first)

    v.rerender(mapWith(fleet, 'Worker 2'))
    await act(async () => {})
    tile(3).focus(); fireEvent.click(tile(3))
    await act(async () => {})
    expect(tile(3).getAttribute('data-visual-selected')).toBe('true')
    expect((document.activeElement as Element | null)?.getAttribute('data-layout-key'), 'finding: focus follows it into the sharp group').toBe(key(3))
  })

  it('the group chevrons stay the top layer with no query; while one stands only Find\'s own layers (the found cards, their shadows and chips) paint above them (card 40720f56)', async () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const fleet = [1, 2, 3].map(n => ops(n))
    const above = () => { const out: string[] = []; for (let e = document.querySelector('g.home-group-chevrons')?.nextElementSibling; e; e = e.nextElementSibling) if (!e.matches('.home-hit-overlay')) out.push(e.getAttribute('class') ?? e.tagName); return out }
    const v = render(mapWith(fleet, ''))
    await act(async () => {})
    expect(document.querySelector('g.home-group-chevrons'), 'the group has a chevron').not.toBeNull()
    expect(above(), 'no query: nothing above the chevrons').toEqual([])
    v.rerender(mapWith(fleet, 'Worker 2'))
    await act(async () => {})
    expect(above(), 'a query: the found cards above them').toContain('home-cards home-cards-found')
    expect(above().every(c => /^home-(find-glows|cards home-cards-found|find-marks)$/.test(c)), `only Find's layers: ${above().join(', ')}`).toBe(true)
    v.rerender(mapWith(fleet, ''))
    await act(async () => {})
    expect(above(), 'cleared: nothing above the chevrons again').toEqual([])
  })

  it.skipIf(!chromiumBinary)('in Chromium under the app CSS, Focus: the rest of the cards blur and step back as one group, a found card stays sharp and full', async () => {
    const tile = (find?: string) => `<g class="home-map-agent home-agent-tile"${find ? ` data-find="${find}"` : ''} data-work="idle"><rect class="home-map-halo home-worker-surface" width="200" height="80"/></g>`
    const html = (finding: boolean) => `<div class="home-map-shell home-arrange"><svg${finding ? ' data-finding=""' : ''} style="--map-zoom: .5"><g class="home-cards home-cards-rest">${tile('dim')}</g><g class="home-cards home-cards-found">${tile('match')}</g></svg></div>`
    const css = await appCss(html(true))
    const out = inChromium<{ theme: string; finding: boolean; rest: { opacity: number; filter: string }; match: number }>(['dark', 'light'].flatMap(theme => [true, false].map(finding => ({ theme, finding, html: html(finding), css }))), String.raw`
      await page.setContent('<html data-theme="' + input.theme + '"><style>' + input.css + '</style><body>' + input.html + '</body></html>')
      return page.evaluate(({ theme, finding }) => { const rest = getComputedStyle(document.querySelector('.home-cards-rest'))
        return { theme, finding, rest: { opacity: +rest.opacity, filter: rest.filter }, match: +getComputedStyle(document.querySelector('.home-cards-found .home-agent-tile')).opacity } }, { theme: input.theme, finding: input.finding })`)
    for (const o of out) {
      const at = `${o.theme} ${o.finding ? 'finding' : 'no query'}`
      expect(o.match, `${at}: a found card is full`).toBe(1)
      if (!o.finding) { expect(o.rest, `${at}: nothing steps back`).toEqual({ opacity: 1, filter: 'none' }); continue }
      expect(o.rest.opacity, `${at}: the rest steps back`).toBe(o.theme === 'dark' ? 0.55 : 0.62)
      expect(o.rest.filter, `${at}: the rest is out of focus`).toBe('blur(2.5px)')
    }
  })
})
