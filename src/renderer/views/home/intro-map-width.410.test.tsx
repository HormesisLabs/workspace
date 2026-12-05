/** 410 r3 (review, Nils V.; PM ruling, the agent): r2 laid the "Keep the map still" card's wrapper IN the shell's grid (row 3,
 *  column 1); the map's real wrapper `.home-work-layout` (row 3, no column) then fell into an implicit second column of zero
 *  width, and the MAP WAS 0 px WIDE while the card showed. r2's own test did not mount the real shell.
 *
 *  This mounts the real Home map (jsdom render → markup, the card showing, then dismissed) and lays it out in headless
 *  Chromium with the app's CSS, in a box placed like the map's (240-px sidebar, 28-px status bar): the map is as wide as
 *  the shell, with the card and without it, at the 800 px minimum window and at 1400. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { arrangeBefore368 } from './legacy-slots.331.fixture'
import { HomeActivityMap } from '../HomeActivityMap'
import { birdBite, NOW, saveLooseMap } from '../home-layout-invariants.fixtures'

type M = { width: number; intro: boolean; shell: number; work: number; surface: number; surfaceLeft: number; shellLeft: number; cardInShell: boolean }

describe.skipIf(!chromiumBinary)('410 r3 · the "Keep the map still" card never takes room from the map', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  async function measure(): Promise<M[]> {
    arrangeBefore368()
    localStorage.clear()
    const observers: Array<(entries: Array<{ contentRect: { width: number; height: number } }>) => void> = []
    vi.stubGlobal('PointerEvent', MouseEvent)
    vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const zero = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
    })
    const s = birdBite()
    // A2 (358): a fresh map opens arranged; the card is for a map saved before slots (`saveLooseMap`).
    saveLooseMap(s)
    render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
    act(() => { for (const cb of observers) cb([{ contentRect: { width: 1440, height: 900 } }]) })
    expect(screen.getByRole('region', { name: 'Keep the map still' }), 'the card shows').toBeTruthy()
    const shell = () => document.querySelector('.home-map-shell')!.outerHTML
    const withCard = shell()
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(screen.queryByRole('region', { name: 'Keep the map still' })).toBeNull()
    const dismissed = shell()
    cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(withCard)
    // The probe's own box (never the app's): where the app puts the Home view, a column the shell fills.
    const page = (html: string) => `<html data-theme="dark"><head><style>${css}</style><style>*,*::before,*::after{animation:none!important;transition:none!important}.probe-410-home{position:fixed;left:240px;right:0;top:38px;bottom:28px;display:flex;flex-direction:column}</style></head><body style="margin:0"><div class="hormesis-home probe-410-home">${html}</div></body></html>`
    return inChromium<M>([800, 1400].flatMap(width => [withCard, dismissed].map(html => ({ html: page(html), width, height: 800 }))), `
      await page.setContent(input.html); await page.evaluate(() => document.fonts.ready)
      return page.evaluate(width => { const R = s => document.querySelector(s)?.getBoundingClientRect(), shell = R('.home-map-shell'), work = R('.home-work-layout'), surface = R('.home-map-surface'), card = R('.home-slots-intro')
        return { width, intro: !!card, shell: shell.width, work: work.width, surface: surface.width, surfaceLeft: surface.left, shellLeft: shell.left, cardInShell: !card || (card.left >= shell.left && card.right <= shell.right && card.top >= shell.top && card.bottom <= shell.bottom) } }, input.width)`)
  }

  it('with the card showing and after "Not now", the map is exactly as wide as the room it has (560 px at 800, 1160 at 1400)', async () => {
    const measured = await measure()
    expect(measured.map(m => [m.width, m.intro])).toEqual([[800, true], [800, false], [1400, true], [1400, false]])
    for (const m of measured) {
      const at = `${m.width} px, card ${m.intro ? 'showing' : 'dismissed'}`
      expect(m.shell, `shell at ${at}`).toBe(m.width - 240)
      expect(m.work, `the Work/map wrapper at ${at}`).toBe(m.shell)
      expect(m.surface, `the map at ${at}`).toBe(m.shell)
      expect(m.surfaceLeft, `the map starts at the shell's left at ${at}`).toBe(m.shellLeft)
      expect(m.cardInShell, `the card inside the shell at ${at}`).toBe(true)
    }
  }, 300_000)
})
