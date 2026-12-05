import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { homeMapModel } from '../home-map-model'
import { arrangeHome, emptyLayout, readLayout, saveLayout, loadLayout, HOME_CAMERA_KEY, HOME_LAYOUT_KEY } from '../home-layout'
import { homeContainers } from '../home-containers'
import { homeCompress } from '../home-compress'
import { containerViolations } from './container-invariants'
import { useLodScene } from './useLodScene'
import { live1215 } from './geometry-live1215.data'

const NOW = 1_790_081_000_000
const raw = () => homeMapModel([], structuredClone(live1215), [], { now: NOW, layoutWidth: 1488 })
const rects = (cs: ReturnType<typeof homeContainers>) => cs.map(c => [c.key, c.left, c.top, c.right, c.bottom])
afterEach(() => { cleanup(); localStorage.clear() })

// FIRST acceptance: the former per-stop repack left saved bytes intact while moving
// the visible document. A round-trip-only or storage-only assertion passing was the
// defect: every intermediate stop must render the same world rectangles too.
it('live-1215 saved document survives zoom round-trip byte for byte and at every intermediate stop', () => {
  const layout = emptyLayout(), model = arrangeHome(raw(), layout)
  expect(model.nodes.filter(n => n.kind === 'agent')).toHaveLength(128)
  const saved = homeContainers(model, layout.sizes), before = rects(saved)
  saveLayout(layout)
  const bytes = localStorage.getItem(HOME_LAYOUT_KEY)
  const rebuild = (boxes: Parameters<typeof homeContainers>[3]) => homeContainers(model, layout.sizes, undefined, boxes)
  const { result, rerender } = renderHook(({ zoom }) => useLodScene(model, saved, zoom, NOW, undefined, undefined, undefined, rebuild), { initialProps: { zoom: 1 } })
  for (const zoom of [.55, .35, .2, .1, .35, .55, 1]) {
    rerender({ zoom })
    expect.soft(rects(result.current.containers), `world rectangles at ${zoom}`).toEqual(before)
    saveLayout(layout)
    expect.soft(localStorage.getItem(HOME_LAYOUT_KEY), `document bytes at ${zoom}`).toBe(bytes)
  }
  expect(rects(homeContainers(arrangeHome(raw(), readLayout(bytes)), layout.sizes))).toEqual(before)
})

it('activity, output, poll order and viewport width cannot invalidate the document; membership can', () => {
  const layout = emptyLayout(), model = arrangeHome(raw(), layout), before = rects(homeContainers(model, layout.sizes))
  const bytes = JSON.stringify(layout)
  const changed = structuredClone(live1215).reverse().map(a => ({ ...a, state: 'working', lastOutputAt: NOW + 1000 }))
  for (const now of [NOW + 1000, NOW + 9000, NOW + 31000]) {
    const next = arrangeHome(homeMapModel([], changed, [], { now, layoutWidth: 700 }), layout)
    expect(rects(homeContainers(next, layout.sizes))).toEqual(before)
    expect(JSON.stringify(layout)).toBe(bytes)
    expect(next.nodes.filter(n => n.kind === 'agent').every(n => n.agent?.state === 'working')).toBe(true)
  }
  const arrived = [...changed, { ...changed[0], paneId: 'genuine-arrival', sessionId: 'arrival', title: 'New member' }]
  const next = arrangeHome(homeMapModel([], arrived, [], { now: NOW + 32000, layoutWidth: 700 }), layout)
  expect(next.nodes.some(n => n.agent?.paneId === 'genuine-arrival')).toBe(true)
  expect(layout.geometry?.membership).not.toBe(JSON.parse(bytes).geometry.membership)
  expect(rects(homeContainers(next, layout.sizes))).not.toEqual(before)
})

// 266c (founder 1 Oct, 167.png): a title that makes cards WIDER than their stored boxes is the one live change that does
// invalidate the document. 256 kept the boxes byte for byte here and drew 44 of these cards outside their groups.
it('a title that makes cards wider than their stored boxes settles again, and every card stays inside its group', () => {
  const layout = emptyLayout(); arrangeHome(raw(), layout)
  const renamed = structuredClone(live1215).reverse().map(a => ({ ...a, title: `${a.title} updated` }))
  const next = arrangeHome(homeMapModel([], renamed, [], { now: NOW + 1000, layoutWidth: 700 }), layout)
  expect(containerViolations(homeCompress(next, layout).model, layout)).toEqual([])
})


it('a damaged camera or membership signature cannot discard or crash a saved document', () => {
  const layout = emptyLayout(); arrangeHome(raw(), layout); saveLayout(layout)
  localStorage.setItem(HOME_CAMERA_KEY, '{')
  expect(loadLayout().positions).toEqual(layout.positions)
  expect(loadLayout().geometry).toEqual(layout.geometry)
  const damaged = structuredClone(layout); damaged.geometry!.membership = '{'
  const read = readLayout(JSON.stringify(damaged))
  expect(read.positions).toEqual(layout.positions)
  expect(read.geometry).toBeUndefined()
  expect(() => arrangeHome(raw(), read)).not.toThrow()
})
