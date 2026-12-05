/** 275 (founder, 158/159.png): the window's top row is ONE row. The Home map toolbar, the dock header beside it (the
 *  terminal's name bar), the sidebar header and the terminal view's tab strip share one height (--hw-top-row-h); the
 *  toolbar's and the dock header's bottom edges line up to the pixel, their controls sit on one centre line, and each
 *  row's controls have equal air above and below (|top − bottom| ≤ 1 px). Measured from computed rects in Chromium on the
 *  real components (HomeActivityMap's toolbar, HomeDockHeader), the sidebar header's and the tab strip's real classes
 *  (read from their sources), with the app's CSS in the app's order, in light and dark, at wide and narrow widths, with
 *  the sidebar expanded and collapsed (traffic lights over the map: 223's inset kept). */
import { act, cleanup, render } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HomeActivityMap } from '../HomeActivityMap'
import { HomeDockHeader } from '../../layouts/HomeDockHeader'
import { useTerminalStore } from '../../stores/terminalStore'
import { birdBite, NOW } from '../home-layout-invariants.fixtures'
import { RENDERER, appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

const layoutSrc = readFileSync(join(RENDERER, 'layouts/WorkspaceLayout.tsx'), 'utf8')
const tabsSrc = readFileSync(join(RENDERER, 'components/terminal/TerminalTabs.tsx'), 'utf8')
/** The expanded sidebar's header and its resize column's drag cap, as WorkspaceLayout renders them on macOS. */
// 376: the header is its own component now (SidebarHeader.tsx); WorkspaceLayout renders it.
const sidebarHeaderClass = readFileSync(join(RENDERER, 'components/sidebar/SidebarHeader.tsx'), 'utf8').match(/className="(sidebar-head[^"]*)"/)?.[1] ?? ''
const sidebarCapClass = layoutSrc.match(/<div className="([^"]*-ml-px w-\[7px\][^"]*)" aria-hidden \/>/)?.[1] ?? ''
/** The terminal view's tab strip (its top bar when Home is not open). */
const tabStripClass = tabsSrc.match(/<div className="([^"]*draggable-region flex items-center bg-\[rgb\(var\(--bg-panel\)\)\][^"]*)">/)?.[1] ?? ''

type Row = { h: number; top: number; bottom: number; gapTop: number; gapBottom: number; centre: number; controls: number; padLeft: number; firstLeft: number; mainLeft: number }
type Case = { column: string; theme: string; width: number; sidebar: string; token: number; toolbar: Row; dock: Row; side: Row | null; cap: { h: number } | null; tabs: Row; wrapped: { h: number; padTop: number; padBottom: number; airTop: number; airBottom: number } }
let cases: Case[] = []

describe('the top row in the source', () => {
  it('the sidebar header, its drag cap and the terminal tab strip take the shared row class, not a height of their own', () => {
    for (const cls of [sidebarHeaderClass, sidebarCapClass, tabStripClass]) {
      expect(cls).toMatch(/\bhw-top-row\b/)
      expect(cls).not.toMatch(/(^|\s)(min-)?h-\d/)
    }
  })
  it('the toolbar and the dock header read --hw-top-row-h; neither keeps a top-only padding or a pixel height', () => {
    const toolbarCss = readFileSync(join(RENDERER, 'views/home-map-toolbar.css'), 'utf8')
    expect(toolbarCss).not.toMatch(/\.home-map-shell > \.home-map-toolbar[^{]*\{[^}]*padding-top: [1-9]/)
    expect(toolbarCss).not.toMatch(/\.home-map-shell > \.home-map-toolbar[^{]*\{[^}]*height: \d+px/)
    expect(readFileSync(join(RENDERER, 'layouts/HomeDockHeader.tsx'), 'utf8')).not.toMatch(/className="home-dock-header[^"]*\s(min-h-|h-\d|py-)/)
  })
})

describe.skipIf(!chromiumBinary)('275 the window top row in Chromium', () => {
  beforeAll(async () => {
    // happy-dom has no layout: give the toolbar room for every control and the dock header room for its name, so the
    // frozen markup is the wide, unfolded, unwrapped state; the wrapped state is forced separately below.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.classList.contains('home-map-toolbar') ? 1400 : 60
      return { x: 0, y: 0, left: 0, top: 0, width, height: 28, right: width, bottom: 28, toJSON() {} } as DOMRect
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    Object.assign(window.workspace, { tabs: { ...(window.workspace as { tabs?: object }).tabs, renamePane: async () => {} } })
    useTerminalStore.setState({ tabs: { t1: { id: 't1', domainId: 'd1', cwd: '/w', title: 'Hormesis Workpace PM', activePaneId: 'p1', tree: { kind: 'leaf', id: 'p1', sessionId: 's1', paneKind: 'claude', userTitle: 'Hormesis Workpace PM' } } } } as never)
    const s = birdBite()
    const map = render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={() => {}} onRun={() => {}} onInspect={() => {}} />)
    await act(async () => {})
    const shell = map.container.querySelector('.home-map-shell')!
    // Only the toolbar row matters here: keep the shell (its classes scope the toolbar's rules) and drop the map body.
    const shellHtml = shell.outerHTML.replace(/(<div[^>]*class="home-map-shell[^"]*"[^>]*>)[\s\S]*$/, '$1') + (shell.querySelector('.home-map-toolbar')?.outerHTML ?? '') + '</div>'
    map.unmount()
    const dock = render(<HomeDockHeader terminal={{ tabId: 't1', paneId: 'p1', title: 'Hormesis Workpace PM' }} />)
    await act(async () => {})
    const dockHtml = dock.container.innerHTML
    dock.unmount()
    vi.restoreAllMocks()
    expect(shellHtml).toContain('home-map-toolbar')
    expect(dockHtml).toContain('home-dock-header')
    const side = `<div data-side class="${sidebarHeaderClass}"><span class="text-sm font-medium">Hormesis Workspace</span><button class="w-7 h-7">◧</button></div>`
    const cap = `<div data-cap class="${sidebarCapClass}"></div>`
    const tabs = `<div data-tabs class="${tabStripClass}"><div class="relative flex-1 min-w-0 self-stretch flex items-center"><div class="flex-1 flex items-center gap-0.5"><div role="tab" class="flex items-center h-7 px-2 text-xs">PM</div></div></div><button class="flex-shrink-0 w-6 h-6">+</button></div>`
    // The page below is composed from WorkspaceLayout's classes; they must be in Tailwind's content too, or the wrapper's
    // utilities (flex-col, h-full, …) are never emitted and the dock column turns into a row that stretches its header.
    const WRAPPER = 'h-screen w-screen flex flex-col flex-1 min-h-0 relative h-full w-10 border-r border-[rgb(var(--border))] w-1.5 flex-shrink-0 min-w-0 order-1 order-2 shrink-0 border-l'
    const css = await appCss(shellHtml + dockHtml + side + cap + tabs + `<div class="${WRAPPER}"></div>`)
    const inputs = [1512, 1024, 760].flatMap(width => ['dark', 'light'].flatMap(theme => ['expanded', 'collapsed'].map(sidebar => ({ width, height: 300, theme, sidebar, css, shellHtml, dockHtml, side, cap, tabs }))))
    cases = inChromium<Case>(inputs, `
      const { width, theme, sidebar, css, shellHtml, dockHtml, side, cap, tabs } = input
      const dockW = width > 1200 ? 560 : width > 900 ? 400 : 320
      const aside = sidebar==='expanded' ? '<aside style="width:240px" class="h-full flex flex-col border-r border-[rgb(var(--border))]">'+side+'</aside><div class="w-1.5 flex-shrink-0 flex flex-col">'+cap+'<div class="flex-1"></div></div>' : '<aside class="h-full w-10 border-r border-[rgb(var(--border))]"></aside>'
      const body = '<div class="h-screen w-screen flex flex-col"><div class="flex-1 min-h-0 flex relative">'+aside
        +'<main class="flex flex-col h-full min-w-0 flex-1"'+(sidebar==='collapsed'?' data-traffic-lights=""':'')+'><div class="flex flex-1 min-h-0 min-w-0">'
        +'<div data-home-dock="true" style="width:'+dockW+'px" class="relative h-full min-h-0 min-w-0 order-2 shrink-0 flex flex-col border-l border-[rgb(var(--border))]">'+dockHtml+'<div class="flex-1 min-h-0"></div></div>'
        +'<div class="h-full min-h-0 min-w-0 order-1 flex-1">'+shellHtml+'</div></div></main></div></div><div style="position:absolute;top:200px;left:0;width:600px">'+tabs+'</div>'
      await page.setContent('<html data-theme="'+theme+'"><head><style>'+css+'</style></head><body style="margin:0;background:rgb(var(--bg));font-family:system-ui">'+body+'</body></html>')
      return await page.evaluate(() => {
        const row = (el, sel) => {
          if (!el) return null
          const cs = getComputedStyle(el), r = el.getBoundingClientRect(), inT = r.top + parseFloat(cs.borderTopWidth), inB = r.bottom - parseFloat(cs.borderBottomWidth)
          const boxes = [...el.querySelectorAll(sel)].map(c => c.getBoundingClientRect()).filter(c => c.height > 0)
          const t = Math.min(...boxes.map(c => c.top)), b = Math.max(...boxes.map(c => c.bottom)), main = document.querySelector('main').getBoundingClientRect()
          return { h: r.height, top: r.top, bottom: r.bottom, gapTop: t - inT, gapBottom: inB - b, centre: (t + b) / 2, controls: boxes.length, padLeft: parseFloat(cs.paddingLeft), firstLeft: Math.min(...boxes.map(c => c.left)), mainLeft: main.left }
        }
        const token = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hw-top-row-h'))
        const toolbar = row(document.querySelector('.home-map-toolbar'), ':scope > .home-toolbar-item > button, :scope > .home-toolbar-item .home-layout-menu > button, :scope > .home-toolbar-more > button')
        const dock = row(document.querySelector('.home-dock-header'), ':scope > .home-dock-name, :scope > button, :scope > .home-dock-followups')
        const side = row(document.querySelector('[data-side]'), ':scope > *')
        const tabs = row(document.querySelector('[data-tabs]'), '[role="tab"], :scope > button')
        const column = getComputedStyle(document.querySelector('[data-home-dock]')).flexDirection
        const capEl = document.querySelector('[data-cap]'), cap = capEl ? { h: capEl.getBoundingClientRect().height } : null
        // A name too long for the dock wraps (223-r2): the row may grow, never shrink below the shared height.
        const hd = document.querySelector('.home-dock-header'); hd.setAttribute('data-name-wrap', 'true'); hd.querySelector('.home-dock-name-text').textContent = 'A very long agent name that cannot fit on one line in a narrow dock at all'
        const hcs = getComputedStyle(hd), hr = hd.getBoundingClientRect(), nr = hd.querySelector('.home-dock-name').getBoundingClientRect()
        const wrapped = { h: hr.height, padTop: parseFloat(hcs.paddingTop), padBottom: parseFloat(hcs.paddingBottom), airTop: nr.top - hr.top - parseFloat(hcs.borderTopWidth), airBottom: hr.bottom - parseFloat(hcs.borderBottomWidth) - nr.bottom }
        return { column, token, toolbar, dock, side, cap, tabs, wrapped }
      }).then(d => ({ theme, width, sidebar, ...d }))`)
  }, 150000)
  afterAll(() => cleanup())

  const each = () => cases.map(c => [`${c.width} ${c.theme} sidebar ${c.sidebar}`, c] as const)
  it('measured every case, with controls in every row', () => {
    expect(cases).toHaveLength(12)
    for (const c of cases) { expect(c.column, 'the composed page lays out like the app (wrapper utilities emitted)').toBe('column'); expect(c.toolbar.controls).toBeGreaterThanOrEqual(3); expect(c.dock.controls).toBeGreaterThanOrEqual(2); expect(c.tabs.controls).toBeGreaterThanOrEqual(2); expect(c.token).toBeGreaterThan(0) }
  })
  it('one height: the toolbar, the dock header, the sidebar header (and its drag cap) and the tab strip are --hw-top-row-h tall', () => {
    for (const [name, c] of each()) {
      expect(c.toolbar.h, `${name} toolbar`).toBeCloseTo(c.token, 1)
      expect(c.dock.h, `${name} dock`).toBeCloseTo(c.token, 1)
      expect(c.tabs.h, `${name} tabs`).toBeCloseTo(c.token, 1)
      if (c.side) expect(c.side.h, `${name} sidebar`).toBeCloseTo(c.token, 1)
      if (c.cap) expect(c.cap.h, `${name} cap`).toBeCloseTo(c.token, 1)
    }
  })
  it('bottom edges line up to the pixel (the toolbar\'s and the dock header\'s borders are one line)', () => {
    for (const [name, c] of each()) {
      expect(Math.abs(c.toolbar.bottom - c.dock.bottom), `${name} ${c.toolbar.bottom} vs ${c.dock.bottom}`).toBeLessThan(0.5)
      if (c.side) expect(Math.abs(c.side.bottom - c.toolbar.bottom), name).toBeLessThan(0.5)
    }
  })
  it('balanced padding: each row has the same air above and below its controls (≤ 1 px)', () => {
    for (const [name, c] of each()) for (const k of ['toolbar', 'dock', 'tabs'] as const)
      expect(Math.abs(c[k].gapTop - c[k].gapBottom), `${name} ${k} ${c[k].gapTop}/${c[k].gapBottom}`).toBeLessThanOrEqual(1)
  })
  it('one centre line: the toolbar\'s and the dock header\'s controls are centred on the same y (≤ 1 px)', () => {
    for (const [name, c] of each()) expect(Math.abs(c.toolbar.centre - c.dock.centre), `${name} ${c.toolbar.centre} vs ${c.dock.centre}`).toBeLessThanOrEqual(1)
  })
  it('376: every row centres its controls on the row\'s exact middle (the toolbar and the dock sat at 21.5 behind a laid-out border)', () => {
    for (const [name, c] of each()) for (const k of ['toolbar', 'dock', 'side', 'tabs'] as const) {
      const r = c[k]; if (!r) continue
      expect(r.centre - r.top, `${name} ${k}`).toBeCloseTo(c.token / 2, 1)
    }
  })
  it('the traffic-lights inset (223) is kept: with the rail collapsed the first control starts 44 px into the map column', () => {
    for (const [name, c] of each().filter(([, c]) => c.sidebar === 'collapsed')) {
      expect(c.toolbar.padLeft, name).toBe(44)
      expect(c.toolbar.firstLeft - c.toolbar.mainLeft, name).toBeGreaterThanOrEqual(44)
    }
  })
  it('a wrapped dock name may grow the dock header, never shrink it below the row', () => {
    for (const [name, c] of each()) expect(c.wrapped.h, name).toBeGreaterThanOrEqual(c.token - 0.01)
  })
  it('275 r3 (F5): a wrapped dock name grows the header CLEARLY (padding-block 4 px, ≥ 4 px past the row, never 1 px off) with even air', () => {
    for (const [name, c] of each()) {
      expect([c.wrapped.padTop, c.wrapped.padBottom], name).toEqual([4, 4])
      expect(c.wrapped.h, `${name} wrapped ${c.wrapped.h}`).toBeGreaterThanOrEqual(c.token + 4)
      expect(c.wrapped.airTop, name).toBeGreaterThanOrEqual(4)
      expect(Math.abs(c.wrapped.airTop - c.wrapped.airBottom), `${name} ${c.wrapped.airTop}/${c.wrapped.airBottom}`).toBeLessThanOrEqual(1)
    }
  })
})
