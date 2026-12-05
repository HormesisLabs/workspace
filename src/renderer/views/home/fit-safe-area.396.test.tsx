/** 396 (the agent's sweep of release287, B3; also in 286). Fit's safe area reserved the minimap but not the tool palette, so
 *  after Arrange or Fit the bottom row of projects came to rest under the palette; and Fit anchored the map at the safe
 *  area's top-left instead of centring it (on a small or wide map the content sat in a corner, and 100 % right after could
 *  show an empty canvas). Fit, the framing after a map-wide Arrange and the whole-map frame reserve the palette's band as
 *  well, and centre the map in what is left on every axis where it fits; an axis it overflows still starts at its top/left.
 *  Nothing else about the camera changes: go-to, centre-on and frame-selection keep the minimap-only safe area. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { fitBox, frameArranged } from '../home-camera'
import type { HomeAgent } from '../home-map-model'
import { CHROME_GAP_PX, PALETTE_BOTTOM_PX, PALETTE_SIZE, chromeInsets, minimapRect, paletteRect, reservedEdge, safeRect } from './chrome-insets'
import { MINI_H, MINI_W } from './minimap-model'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

vi.setConfig({ testTimeout: 60_000 })
/** His map surface in the agent's rig (window 1512 × 945): the palette's top was at y 883 of 945. */
const HIS = { width: 1512, height: 945 }
/** The palette's band from the surface's bottom edge: 14 px below it + its 48 px (map-tools.css). A literal, so the cases
 *  below mean the same on a tree that has no palette constants yet. */
const BAND = 62
const screenOf = (cam: { x: number; y: number; zoom: number }, p: { x: number; y: number }) => ({ x: (p.x - cam.x) * cam.zoom, y: (p.y - cam.y) * cam.zoom })

describe('396 · the palette is permanent chrome: it reserves the bottom band', () => {
  const mini = minimapRect(HIS, { width: MINI_W, height: MINI_H })!
  it('the palette\'s rect is bottom-centre, and its cheapest edge is the bottom', () => {
    const palette = paletteRect(HIS)!
    expect(PALETTE_BOTTOM_PX + PALETTE_SIZE.height).toBe(BAND)
    expect(palette).toEqual({ left: (HIS.width - PALETTE_SIZE.width) / 2, right: (HIS.width + PALETTE_SIZE.width) / 2, top: HIS.height - BAND, bottom: HIS.height - PALETTE_BOTTOM_PX })
    expect(palette.top, 'where Nora measured it on his window').toBe(883)
    expect(reservedEdge(HIS, palette)).toBe('bottom')
    for (const s of [{ width: 390, height: 844 }, { width: 2560, height: 600 }, { width: 700, height: 1400 }]) expect(reservedEdge(s, paletteRect(s)!), `${s.width} × ${s.height}`).toBe('bottom')
  })
  it('with the minimap: the right column for the minimap, the bottom band for the palette', () => {
    expect(chromeInsets(HIS, [mini, paletteRect(HIS)!])).toEqual({ top: 0, left: 0, right: CHROME_GAP_PX + MINI_W, bottom: BAND })
  })
})

describe('396 · Fit centres the map in the safe area', () => {
  const insets = { top: 0, left: 0, right: CHROME_GAP_PX + MINI_W, bottom: BAND }, safe = safeRect(HIS, insets)
  const centre = (cam: { x: number; y: number; zoom: number }, box: { left: number; top: number; right: number; bottom: number }) => screenOf(cam, { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 })
  it('his arranged map (2206 × 1790 world px): nothing rests under the palette or the minimap, and the slack is shared left and right', () => {
    const world = { left: 40, top: 60, right: 2246, bottom: 1850 }
    const cam = fitBox(world, HIS, { pad: 24, max: 1.3, insets })
    expect(screenOf(cam, { x: world.right, y: world.bottom }).y).toBeLessThanOrEqual(HIS.height - BAND + .001)
    expect(screenOf(cam, { x: world.right, y: world.bottom }).x).toBeLessThanOrEqual(HIS.width - CHROME_GAP_PX - MINI_W + .001)
    expect(centre(cam, world).x).toBeCloseTo(safe.x + safe.width / 2, 6)
    expect(centre(cam, world).y).toBeCloseTo(safe.y + safe.height / 2, 6)
  })
  it('a small map (zoom capped): centred on both axes, not in the top-left corner', () => {
    const world = { left: 0, top: 0, right: 600, bottom: 300 }
    const cam = fitBox(world, HIS, { pad: 24, max: 1.3, insets })
    expect(cam.zoom).toBe(1.3)
    expect(centre(cam, world)).toEqual({ x: expect.closeTo(safe.x + safe.width / 2, 6), y: expect.closeTo(safe.y + safe.height / 2, 6) })
  })
  it('an axis the map overflows still starts at its top / left (a tall arranged map on a phone scrolls down)', () => {
    const phone = { width: 390, height: 844 }
    const tall = frameArranged({ left: 0, top: 0, right: 564, bottom: 2608 }, phone)
    expect({ x: tall.x, y: tall.y }).toEqual({ x: -24, y: -24 })
    const wide = frameArranged({ left: 0, top: 0, right: 3000, bottom: 2400 }, phone)
    expect({ x: wide.x, y: wide.y }).toEqual({ x: -24, y: -24 })
  })
  it('with no chrome and a map that fills the surface on one axis, only the other axis moves (to its centre)', () => {
    const size = { width: 1000, height: 800 }, world = { left: 0, top: 0, right: 952, bottom: 300 }
    const cam = fitBox(world, size, { pad: 24, max: 1.3 })
    expect(cam.zoom).toBe(1)
    expect(cam.x).toBe(-24)
    expect(centre(cam, world).y).toBeCloseTo(400, 6)
  })
})

const a = (paneId: string, projectId: string, group: string, state: string): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title: paneId, projectId, projectName: projectId, group, state } as HomeAgent)
const FLEET: HomeAgent[] = ['hw', 'bb', 'ut'].flatMap(p => ['Lead', 'Backend', 'Frontend', 'Testing', 'Ops', 'Research'].flatMap(g => [a(`${p}-${g}-1`, p, g, 'working'), a(`${p}-${g}-2`, p, g, 'idle')]))
const props = { runs: [], receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const observers: Array<(e: Array<{ contentRect: { width: number; height: number } }>) => void> = []
let W = 1512, H = 945

describe('396 · on the mounted map', () => {
  beforeEach(() => {
    W = 1512; H = 945
    observers.length = 0; localStorage.clear()
    vi.stubGlobal('PointerEvent', MouseEvent)
    vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const zero = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON() {} } as DOMRect) : zero.call(this) })
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  const mount = () => {
    const view = render(<HomeActivityMap {...props} agents={FLEET} />)
    act(() => { for (const cb of observers) cb([{ contentRect: { width: W, height: H } }]) })
    view.rerender(<HomeActivityMap {...props} agents={FLEET} />)
    return view
  }
  /** Every project box in SCREEN px, from the camera the svg draws with. */
  const projects = () => {
    const [x, y, w] = screen.getByLabelText('Workspace activity map').getAttribute('viewBox')!.split(' ').map(Number), zoom = W / w
    const boxes = [...document.querySelectorAll('rect.home-container-boundary[data-container-kind="project"]')].map(r => { const n = (k: string) => Number(r.getAttribute(k)); return { left: (n('x') - x) * zoom, top: (n('y') - y) * zoom, right: (n('x') + n('width') - x) * zoom, bottom: (n('y') + n('height') - y) * zoom } })
    return { zoom, n: boxes.length, left: Math.min(...boxes.map(b => b.left)), top: Math.min(...boxes.map(b => b.top)), right: Math.max(...boxes.map(b => b.right)), bottom: Math.max(...boxes.map(b => b.bottom)) }
  }
  const rests = (p: ReturnType<typeof projects>, SAFE = { left: 0, top: 0, right: W - CHROME_GAP_PX - MINI_W, bottom: H - BAND }) => ({ clearOfPalette: p.bottom <= SAFE.bottom + .5, clearOfMinimap: p.right <= SAFE.right + .5, onScreen: p.left >= -.5 && p.top >= -.5,
    centredAcross: Math.abs((p.left + p.right) / 2 - (SAFE.left + SAFE.right) / 2) < 1.5, centredDown: Math.abs((p.top + p.bottom) / 2 - (SAFE.top + SAFE.bottom) / 2) < 1.5 })
  const GOOD = { clearOfPalette: true, clearOfMinimap: true, onScreen: true, centredAcross: true, centredDown: true }

  it('Fit: every project is clear of the palette and the minimap, and the map is centred in what is left', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }))
    const p = projects()
    expect(p.n).toBe(3)
    expect(rests(p)).toEqual(GOOD)
  })
  it('Fit in a short, wide window (the height decides the zoom): the bottom row stops above the palette', () => {
    W = 1512; H = 420
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }))
    const p = projects()
    expect(p.zoom, 'the map does not fit at the cap, so the height binds').toBeLessThan(1.3)
    expect(rests(p)).toEqual(GOOD)
  })
  it('Layout → Arrange frames its result the same way', () => {
    const view = mount()
    fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!)
    view.rerender(<HomeActivityMap {...props} agents={FLEET} />)
    expect(rests(projects())).toEqual(GOOD)
  })
  it('Fit after zooming in and Fit again give the same camera (it does not creep)', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Fit' })); const first = projects()
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }))
    expect(projects()).toEqual(first)
  })
})

describe.skipIf(!chromiumBinary)('396 · the reserved band is the palette the app draws (Chromium, the app\'s CSS)', () => {
  it('the palette sits inside the band the camera reserves, at three surface widths', async () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const view = render(<HomeActivityMap {...props} agents={FLEET} />)
    const html = document.querySelector('.map-tool-palette')!.outerHTML
    view.unmount(); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(html)
    const sizes = [{ width: 1512, height: 945 }, { width: 900, height: 600 }, { width: 390, height: 844 }]
    const got = inChromium<{ left: number; top: number; right: number; bottom: number }>(sizes.map(s => ({ ...s, html, css })), `
      const { html, css, width, height } = input
      await page.setContent('<html data-theme="dark"><head><style>'+css+'</style></head><body style="margin:0"><div class="hormesis-home"><div class="home-map-surface" style="position:relative;width:'+width+'px;height:'+height+'px">'+html+'</div></div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      return await page.evaluate(() => { const r = document.querySelector('.map-tool-palette').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom } })`)
    sizes.forEach((s, i) => {
      const band = paletteRect(s)!, r = got[i]
      expect({ size: s, topInBand: r.top >= band.top - .5, bottomInBand: r.bottom <= s.height - PALETTE_BOTTOM_PX + .5, drawn: r.bottom - r.top > 30 && r.right - r.left > 200 }).toEqual({ size: s, topInBand: true, bottomInBand: true, drawn: true })
    })
  })
})
