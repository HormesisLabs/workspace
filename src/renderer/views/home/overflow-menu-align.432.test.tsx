/** 432 (founder, 14 Oct, the map's "⋯" menu with the dock open: "some of the items here have bad alignment"). Plain rows
 *  started ~6 px right of the control rows, chips and Find sat in boxes narrower than the row, and two rows were an icon or
 *  a symbol with no words. Measured in headless Chromium under the app's CSS (chromium-page.testutil): the real map's
 *  toolbar, every control folded into the menu, both themes. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { birdBite, NOW } from '../home-layout-invariants.fixtures'
import type { HomeDrawerSpec } from './HomeDrawer'
import { appCss, chromiumBinary, inChromium, RENDERER } from './chromium-page.testutil'

const css = () => readFileSync(join(RENDERER, 'views/home-map-toolbar.css'), 'utf8')
const drawers: HomeDrawerSpec[] = [{ id: 'runs', title: 'Past runs', unit: 'past runs', icon: 'schedule', count: 10, hint: 'finished runs', empty: 'No past runs.', groups: [] }]
const status = <><div className="home-totals" aria-label="Workspace status"><span data-attention><strong>4</strong> need you</span><span><strong>1</strong> working</span><span><strong>1</strong> active runs</span><span data-archived-total><strong>881</strong> archived</span></div><span className="home-checked">54 agents · 07:43:22</span></>

/** The open "⋯" menu's markup with every control folded into it (a 400 px row, 200 px controls). */
function menuMarkup(): string {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.classList.contains('home-map-toolbar') ? 400 : this.classList.contains('home-toolbar-more-button') ? 30 : this.dataset.toolbarItem ? 200 : 0
    return { x: 0, y: 0, left: 0, top: 0, width, height: 26, right: width, bottom: 26, toJSON() {} } as DOMRect
  })
  const s = birdBite()
  render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onQuery={() => {}} toolbar={status} drawers={drawers} onMessageLog={() => {}} onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'More map controls' })) })
  const panel = document.querySelector<HTMLElement>('.home-toolbar-overflow')!
  panel.style.top = '8px'; panel.style.left = '8px'
  return panel.outerHTML
}

describe('432 · the "⋯" menu: one left edge, one row height, every row in words', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('the menu holds the rows of the founder\'s screenshot', () => {
    const html = menuMarkup()
    const ids = [...html.matchAll(/data-toolbar-overflow-item="([^"]+)"/g)].map(m => m[1])
    for (const id of ['drawer-runs', 'arrange', 'inspector', 'find', 'legend', 'messages', 'search', 'runs', 'traffic', 'message-log', 'in-view']) expect(ids, id).toContain(id)
  })

  it('the icon-only controls carry their menu names; the toolbar row keeps the icon alone', () => {
    const html = menuMarkup()
    // The founder's words (card e528bae1); the accessible names are unchanged.
    expect(html).toMatch(/aria-label="Inspector"[^>]*data-menu-label="Show inspector"/)
    expect(html).toMatch(/aria-label="Messages between projects · \d+" data-menu-label="Cross-project messages ·"/)
    // Shown only inside the menu (the menu is portalled to <body>, outside the toolbar row).
    expect(css()).toMatch(/\.home-toolbar-overflow-row \[data-menu-label\]::before \{ content: attr\(data-menu-label\); \}/)
  })

  it('432b: the four counters carry their own titles cut at the dash as menu names; aria-label and tooltip unchanged', () => {
    const html = menuMarkup()
    for (const [k, title, menu] of [['working', 'working — click to frame them', 'Working ·'], ['waiting', 'waiting on agents or a gate — click to frame them', 'Waiting on agents or a gate ·'], ['needs', 'need you — click to frame them', 'Need you ·'], ['shipped', 'shipped today', 'Shipped today ·']]) {
      expect(html, k).toMatch(new RegExp(`data-k="${k}"[^>]*aria-label="\\d+ ${title}" title="\\d+ ${title}" data-menu-label="${menu}"`))
    }
  })

  it.skipIf(!chromiumBinary)('in Chromium, both themes: one ink edge, 32 px rows, no inner boxes but the find field, the select and the key cap', async () => {
    const html = menuMarkup()
    const style = await appCss(html)
    const [dark, light] = inChromium<{ rows: Array<{ id: string; height: number; ink: number; words: string; boxes: string[]; buttonFill: number | null; lines: number[]; counters: Array<{ height: number; ink: number; fill: number; left: number; words: string }> }> }>([{ theme: 'dark', html, style }, { theme: 'light', html, style }], `
      await page.setContent('<!doctype html><html data-theme="' + input.theme + '"><head><style>' + input.style + '</style></head><body style="margin:0;background:rgb(var(--bg))">' + input.html + '</body></html>')
      return await page.evaluate(() => {
        const panel = document.querySelector('.home-toolbar-overflow'), pr = panel.getBoundingClientRect()
        const ink = row => { let left = Infinity
          const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
          for (let n = w.nextNode(); n; n = w.nextNode()) { if (!n.textContent.trim()) continue; const r = document.createRange(); r.selectNodeContents(n); for (const b of r.getClientRects()) if (b.width > 0) left = Math.min(left, b.left) }
          for (const el of row.querySelectorAll('svg')) { const b = el.getBoundingClientRect(); if (b.width > 0) left = Math.min(left, b.left) }
          return +(left - pr.left).toFixed(1) }
        return { rows: [...panel.querySelectorAll('.home-toolbar-overflow-row')].map(row => {
          const r = row.getBoundingClientRect(), own = row.querySelector(':scope > button, :scope > .home-layout-menu > button')
          return { id: row.getAttribute('data-toolbar-overflow-item'), height: +r.height.toFixed(1), ink: ink(row),
            words: ([...row.querySelectorAll('[data-menu-label]')].map(el => getComputedStyle(el, '::before').content.replace(/^"|"$/g, '')).join(' ') + ' ' + [...row.querySelectorAll('input')].map(i => i.placeholder).join(' ') + ' ' + row.textContent).replace(/\\s+/g, ' ').trim(),
            boxes: [...row.querySelectorAll('*')].filter(el => { const cs = getComputedStyle(el); return el.getBoundingClientRect().width > 0 && ['Top', 'Left'].some(s => parseFloat(cs['border' + s + 'Width']) > 0 && cs['border' + s + 'Style'] !== 'none' && !/rgba\\(\\d+, \\d+, \\d+, 0\\)|transparent/.test(cs['border' + s + 'Color'])) }).map(el => el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]),
            buttonFill: own ? +(own.getBoundingClientRect().width - r.width).toFixed(1) : null,
            lines: [...row.children].map(c => +c.getBoundingClientRect().height.toFixed(1)),
            counters: [...row.querySelectorAll('.rts-counter')].map(c => { const b = c.getBoundingClientRect()
              return { height: +b.height.toFixed(1), ink: ink(c), fill: +(b.width - r.width).toFixed(1), left: +(b.left - r.left).toFixed(1),
                words: (getComputedStyle(c, '::before').content.replace(/^none$/, '').replace(/^"|"$/g, '') + ' ' + c.textContent).replace(/\\s+/g, ' ').trim() } }) } }) }
      })`)
    for (const [theme, m] of [['dark', dark], ['light', light]] as const) {
      const edge = m.rows[0].ink
      for (const r of m.rows) {
        expect(Math.abs(r.ink - edge), `${theme} ${r.id}: first word or icon on the shared edge (${r.ink} vs ${edge})`).toBeLessThanOrEqual(.5)
        if (r.id === 'search') expect(r.lines.every(h => h >= 32 && h <= 33), `${theme} status: each line one row (${r.lines})`).toBe(true)
        else if (r.id === 'counts') {
          // 432b: each counter is a row of its own, the whole width of the menu row, its icon on the shared edge.
          expect(r.counters.length, `${theme}: four counters`).toBe(4)
          for (const c of r.counters) {
            expect(c.height, `${theme} counter ${c.words}: one row height`).toBeCloseTo(32, 0)
            expect(Math.abs(c.ink - edge), `${theme} counter ${c.words}: icon on the shared edge`).toBeLessThanOrEqual(.5)
            expect(Math.abs(c.fill) + Math.abs(c.left), `${theme} counter ${c.words}: the whole row`).toBeLessThanOrEqual(.5)
          }
        }
        else expect(r.height, `${theme} ${r.id}: one row height`).toBeCloseTo(32, 0)
        expect(r.boxes.filter(b => !/^(label\.home-find|select\.|kbd\.)/.test(b)), `${theme} ${r.id}: no inner boxes`).toEqual([])
        if (r.buttonFill !== null) expect(Math.abs(r.buttonFill), `${theme} ${r.id}: its button is the whole row (overhang ${r.buttonFill})`).toBeLessThanOrEqual(.5)
        expect(r.words, `${theme} ${r.id}: says what it is in words`).toMatch(/[A-Za-z]{3,}/)
      }
      expect(m.rows.find(r => r.id === 'inspector')!.words).toBe('Show inspector')
      expect(m.rows.find(r => r.id === 'traffic')!.words).toMatch(/^Cross-project messages · \d+$/)
      expect(m.rows.find(r => r.id === 'counts')!.counters.map(c => c.words.replace(/\d+$/, 'N'))).toEqual(['Working · N', 'Waiting on agents or a gate · N', 'Need you · N', 'Shipped today · N'])
      expect(m.rows.find(r => r.id === 'find')!.boxes, `${theme}: Find on map keeps its field box`).toContain('label.home-find')
    }
  }, 120_000)
})
