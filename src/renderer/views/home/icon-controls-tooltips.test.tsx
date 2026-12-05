/** BRIEF §5 (hr-live-tooltips): every icon-only interactive element on Home carries a verb tooltip (title) and an aria-label;
 *  nothing on Home reads "base". Walks the founder-like fixture with a lead selected, at zoom 1 and 0.5. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { birdBite, NOW } from '../home-layout-invariants.fixtures'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const iconOnly = (el: Element) => !(el.textContent ?? '').replace(/[\s·+−×▸▾…]/g, '').trim()
const tooltipOf = (el: Element) => el.getAttribute('title') || el.querySelector(':scope > title')?.textContent || el.getAttribute('aria-label') || ''
const nameOf = (el: Element) => el.getAttribute('aria-label') || el.getAttribute('title') || el.querySelector(':scope > title')?.textContent || ''

function walk(zoom: number) {
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom } }))
  const s = birdBite()
  render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  const svg = screen.getByLabelText('Workspace activity map')
  // Select the Leads group so its handles are on the map too.
  const edge = [...svg.querySelectorAll('[data-home-move]')].find(e => e.getAttribute('data-home-move')?.includes('@leadership'))!
  fireEvent.click(edge)
  const controls = [...document.querySelectorAll('.home-map-shell button, .home-map-shell [role="button"], .home-map-shell [role="img"]')]
    .filter(el => !el.closest('[aria-hidden="true"]'))
  const missing = controls.filter(el => iconOnly(el) && !(tooltipOf(el).trim() && nameOf(el).trim())).map(el => `${el.tagName}.${el.className && typeof el.className === 'string' ? el.className : (el as SVGElement).className?.baseVal} ${el.outerHTML.slice(0, 80)}`)
  return { controls: controls.length, missing, text: (document.querySelector('.home-map-shell') as HTMLElement).innerText ?? document.querySelector('.home-map-shell')!.textContent ?? '' }
}

it('every icon-only control on Home has a verb tooltip and an aria-label (zoom 1 and 0.5)', () => {
  for (const zoom of [1, .5]) {
    const r = walk(zoom)
    expect(r.controls).toBeGreaterThan(8)
    expect(r.missing, `zoom ${zoom}`).toEqual([])
    cleanup()
  }
})

it('resize handles are plain squares with "Resize …" tooltips and no glyph', () => {
  walk(1)
  const handles = [...document.querySelectorAll('.home-container-grip-glyph')]
  expect(handles).toHaveLength(8)
  for (const h of handles) {
    expect(h.getAttribute('aria-label')).toMatch(/^Resize /)
    expect(h.querySelector('title')!.textContent).toMatch(/^Resize .*Drag to resize/)
    expect(h.querySelector('rect.home-container-grip-handle')).toHaveAttribute('width', '8')
    expect(h.querySelector('path, use, text')).toBeNull()
  }
})

it('no visible Home text says "base"', () => {
  const r = walk(1)
  expect(r.text).not.toMatch(/\bbase\b/i)
})
