import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { BIRDBITE_345 } from './trace-birdbite.345.data'
import { RECORDED_345 } from './trace-recorded.345.data'
import { HIT_DEBUG_KEY } from './hit-model'
import { polylineOf } from './trace-routing'
import * as Routing from './trace-routing'
import { segmentHitsRect } from '../home-layout-graph'
import { writeFileSync } from 'node:fs'
import { appCss } from './chromium-page.testutil'

// 580: this file pins wire geometry on a recorded layout, so it draws the wire set it was recorded with, whatever their age or place.
vi.mock('./wire-decay', async importOriginal => ({ ...await importOriginal<typeof import('./wire-decay')>(), wireStays: (l: { planned?: unknown[]; emerging?: boolean }) => !!l.planned?.length || !!l.emerging, wireInView: () => true }))

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

for (const zoom of [1, .7, .5]) it(`345 saved BirdBite layout at ${zoom}: rendered wires never cross painted cards`, async () => {
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ ...BIRDBITE_345.layout, viewport: { x: -2000, y: -300, zoom } }))
  localStorage.setItem(HIT_DEBUG_KEY, '1')
  const agents = BIRDBITE_345.agents
  const now = 1791195800000
  // Stress every lead-to-member direction while retaining the founder's saved geometry.
  const receipts = RECORDED_345.map(r => ({ ...r, source: agents[r.from], target: agents[r.to], text: 'Review src/report.ts', truncated: false }))
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={now} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  const svg = screen.getByLabelText('Workspace activity map')
  const lead = [...svg.querySelectorAll('[data-home-agent]')].find(e => e.getAttribute('data-layout-key')?.includes(agents[3].paneId))!
  fireEvent.click(lead)
  if (process.env.HW_TRACE_CAPTURE) {
    // Capture settled geometry. The optional hook also lets this exact capture
    // fixture run against release272, which predates deferred routing.
    const stats = (Routing as Partial<typeof Routing>).__traceFallbackStats
    const started = performance.now()
    while (stats?.().pending && performance.now() - started < 5000) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
    }
    expect(stats?.().pending ?? 0, 'capture must not omit pending wires').toBe(0)
  }
  const number = (e: Element, a: string) => Number(e.getAttribute(a))
  const cards = [...svg.querySelectorAll('[data-hit-kind="member"][data-hit-painted="true"]')].map(e => ({ left: number(e, 'x') + .5, top: number(e, 'y') + .5, right: number(e, 'x') + number(e, 'width') - .5, bottom: number(e, 'y') + number(e, 'height') - .5 }))
  const paths = [...svg.querySelectorAll('path.home-map-link, path.home-flow-link')]
  expect(cards.length).toBeGreaterThan(10)
  expect(paths.length).toBeGreaterThan(10)
  const hits = paths.flatMap(e => { const p = polylineOf(e.getAttribute('d')!); return p.slice(1).flatMap((b, i) => cards.flatMap((r, j) => segmentHitsRect(p[i], b, r) ? [{ wire: e.closest('[data-trace]')?.getAttribute('data-trace'), card: j, a: p[i], b }] : [])) })
  expect(hits).toEqual([])
  if (process.env.HW_TRACE_CAPTURE) {
    const copy = svg.cloneNode(true) as SVGSVGElement
    copy.querySelectorAll('[data-hit-rect]').forEach(e => e.remove())
    copy.setAttribute('viewBox', `-990 -15 ${880 / zoom} ${420 / zoom}`)
    copy.setAttribute('width', '880'); copy.setAttribute('height', '420')
    const markup = `<div class="home-map-shell home-arrange">${copy.outerHTML}</div>`
    writeFileSync(`${process.env.HW_TRACE_CAPTURE}-${zoom}.html`, `<html data-theme="dark"><head><style>${await appCss(markup)}\nbody{margin:0;background:#1d1c18}svg[aria-label="Workspace activity map"]{width:880px!important;height:420px!important}</style></head><body>${markup}</body></html>`)
  }
})
