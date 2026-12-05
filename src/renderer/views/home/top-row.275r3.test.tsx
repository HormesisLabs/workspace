/** 275 r3 (audit 286 #15): the Home map toolbar's CONTROLS share one height and one type size. 275 r2 centred the row;
 *  inside it the scope chip was 26 px, the counters and drawer chips 22, the find box 26 and the buttons 28, set in
 *  14 / 13 / 12 / 15 / 11 px. Measured from computed rects in Chromium on the real toolbar (HomeActivityMap), with the
 *  app's CSS in the app's order, light and dark, wide and narrow: every control is --hw-top-control-h tall and centred
 *  in the row (equal air above and below), and every piece of text in the row is --hw-top-type. */
import { act, cleanup, render } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { birdBite, NOW } from '../home-layout-invariants.fixtures'
import { writeFileSync } from 'node:fs'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

type Control = { sel: string; h: number; gapTop: number; gapBottom: number }
type Case = { theme: string; width: number; rowH: number; controlToken: number; typeToken: number; controls: Control[]; sizes: { sel: string; text: string; size: number }[] }
let cases: Case[] = []

describe.skipIf(!chromiumBinary)('275 r3 the map toolbar: one control height, one type size', () => {
  beforeAll(async () => {
    // setup.ts installs the workspace mock per test (beforeEach); this render runs before any test.
    const w = window as unknown as { workspace?: object }; w.workspace ??= {}
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.classList.contains('home-map-toolbar') ? 1600 : 60
      return { x: 0, y: 0, left: 0, top: 0, width, height: 28, right: width, bottom: 28, toJSON() {} } as DOMRect
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    const s = birdBite()
    // The full row as Home shows it: AgentInteractions' totals (its markup), two drawer chips and Find.
    const toolbar = <><div className="home-totals" aria-label="Workspace status"><span data-attention><strong>2</strong> need you</span><span><strong>3</strong> working</span><span><strong>1</strong> active runs</span></div><span className="home-checked">9 agents · 21:04:10</span></>
    const drawers = [{ id: 'requests', title: 'Open requests', unit: 'open', icon: 'sends-to', count: 4, hint: 'open requests', empty: 'None.', groups: [] }, { id: 'runs', title: 'Past runs', unit: 'past runs', icon: 'schedule', count: 0, hint: 'past runs', empty: 'None.', groups: [] }] as never
    const map = render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onQuery={() => {}} toolbar={toolbar} drawers={drawers} onAgent={() => {}} onRun={() => {}} onInspect={() => {}} />)
    await act(async () => {})
    const shell = map.container.querySelector('.home-map-shell')!
    const shellHtml = shell.outerHTML.replace(/(<div[^>]*class="home-map-shell[^"]*"[^>]*>)[\s\S]*$/, '$1') + (shell.querySelector('.home-map-toolbar')?.outerHTML ?? '') + '</div>'
    map.unmount()
    vi.restoreAllMocks()
    expect(shellHtml).toContain('home-map-toolbar')
    // 275 r4 (VERDICT-r3 G1): the row is rendered wide enough that the "Messages" window select is IN it, not folded into ⋯.
    expect(shellHtml).toContain('home-map-select')
    const css = await appCss(shellHtml)
    const inputs = [1920, 1512, 1024].flatMap(width => ['dark', 'light'].map(theme => ({ width, height: 200, theme, css, shellHtml })))
    cases = inChromium<Case>(inputs, `
      const { width, theme, css, shellHtml } = input
      await page.setContent('<html data-theme="'+theme+'"><head><style>'+css+'</style></head><body style="margin:0;background:rgb(var(--bg));font-family:system-ui"><div style="width:'+width+'px">'+shellHtml+'</div></body></html>')
      return await page.evaluate(() => {
        const bar = document.querySelector('.home-map-toolbar'), cs = getComputedStyle(bar), r = bar.getBoundingClientRect()
        const inT = r.top + parseFloat(cs.borderTopWidth), inB = r.bottom - parseFloat(cs.borderBottomWidth)
        const visible = el => { const b = el.getBoundingClientRect(); return b.height > 0 && b.width > 0 && getComputedStyle(el).visibility !== 'hidden' }
        const name = el => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '') + (el.getAttribute('aria-label') ? '[' + el.getAttribute('aria-label') + ']' : '')
        // A control is a box the human clicks or types in; the outermost one counts (a counter's inner spans do not).
        const CONTROL = 'button, input, select, .home-scope-chip, .home-find, .rts-counter, .home-drawer-chip, .home-layout-scope'
        const all = [...bar.querySelectorAll(CONTROL)].filter(el => !el.closest('.home-toolbar-selection') && visible(el))
        const controls = all.filter(el => !all.some(o => o !== el && o.contains(el))).map(el => { const b = el.getBoundingClientRect(); return { sel: name(el), h: b.height, gapTop: b.top - inT, gapBottom: inB - b.bottom } })
        // Text the human reads (and types: Find's input): not screen-reader-only labels (a 1 px clip), not the ▾ carets (#16).
        const sizes = [...bar.querySelectorAll('*')].filter(el => !el.closest('.home-toolbar-selection, .home-layout-caret') && visible(el) && el.getBoundingClientRect().width > 1 && (el.tagName === 'INPUT' || [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())))
          .map(el => ({ sel: name(el), text: [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim().slice(0, 30), size: parseFloat(getComputedStyle(el).fontSize) }))
        const root = getComputedStyle(document.documentElement)
        return { rowH: r.height, controlToken: parseFloat(root.getPropertyValue('--hw-top-control-h')), typeToken: parseFloat(root.getPropertyValue('--hw-top-type')), controls, sizes }
      }).then(d => ({ theme, width, ...d }))`)
  }, 150000)
  afterAll(() => cleanup())

  it('measured the row with its controls and its text', () => {
    if (process.env.R3_CENSUS) writeFileSync(process.env.R3_CENSUS, JSON.stringify(cases.map(({ theme, width, rowH, controlToken, typeToken, controls, sizes }) => ({ theme, width, rowH, controlToken, typeToken, controls, sizes })), null, 1))
    expect(cases).toHaveLength(6)
    for (const c of cases) { expect(c.controls.length, 'controls').toBeGreaterThanOrEqual(6); expect(c.sizes.length, 'text').toBeGreaterThanOrEqual(4) }
  })
  it('one control height: every control is --hw-top-control-h tall', () => {
    for (const c of cases) {
      expect([...new Set(c.controls.map(k => k.h))].sort(), `${c.width} ${c.theme}: control heights in the row`).toHaveLength(1)
      expect(c.controlToken, 'the --hw-top-control-h token').toBeGreaterThan(0)
      const off = c.controls.filter(k => Math.abs(k.h - c.controlToken) > 0.5).map(k => `${k.sel} ${k.h}`)
      expect(off, `${c.width} ${c.theme}: controls off ${c.controlToken} px`).toEqual([])
    }
  })
  it('275 r4 (G1): the "Messages" window select is a control of the same height as its neighbours', () => {
    for (const c of cases) {
      const select = c.controls.filter(k => /^select\.home-map-select/.test(k.sel))
      expect(select, `${c.width} ${c.theme}: the select is measured`).toHaveLength(1)
      expect(select[0].h, `${c.width} ${c.theme}: select height`).toBe(c.controlToken)
    }
  })

  it('every control is centred in the row (air above = air below, ≤ 1 px)', () => {
    for (const c of cases) {
      const off = c.controls.filter(k => Math.abs(k.gapTop - k.gapBottom) > 1).map(k => `${k.sel} ${k.gapTop.toFixed(1)}/${k.gapBottom.toFixed(1)}`)
      expect(off, `${c.width} ${c.theme}`).toEqual([])
    }
  })
  it('one type size: every piece of text in the row is --hw-top-type', () => {
    for (const c of cases) {
      expect([...new Set(c.sizes.map(t => t.size))].sort(), `${c.width} ${c.theme}: type sizes in the row`).toHaveLength(1)
      expect(c.typeToken, 'the --hw-top-type token').toBeGreaterThan(0)
      const off = c.sizes.filter(t => t.size !== c.typeToken).map(t => `${t.sel} "${t.text}" ${t.size}`)
      expect(off, `${c.width} ${c.theme}: text off ${c.typeToken} px`).toEqual([])
    }
  })
})
