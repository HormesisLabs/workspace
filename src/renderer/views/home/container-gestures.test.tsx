/** Canonical container bounds are editable at every LOD; zoom changes only content disclosure. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, HOME_CAMERA_KEY, headerLayoutKey } from '../home-layout'

const agents = ['Backend', 'Frontend'].flatMap(group => [0, 1].map(i => ({ paneId: `${group}${i}`, sessionId: `s${group}${i}`, title: `${group} ${i}`, state: 'working', projectId: 'lograven', projectName: 'LogRaven', group })))
const props = { runs: [] as never, agents: agents as never, receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
const keyed = (selector: string, attribute: string, key: string) => [...svg().querySelectorAll(selector)].find(e => e.getAttribute(attribute) === key)!
const rect = (key: string) => { const e = keyed('.home-container-boundary', 'data-container-key', key); return ['x', 'y', 'width', 'height'].map(k => Number(e.getAttribute(k))) }
const pick = (key: string) => fireEvent.click(keyed('[data-home-move]', 'data-home-move', key))
const drag = (target: Element, dx = 60, dy = 42) => {
  fireEvent.pointerDown(target, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
  fireEvent.pointerMove(svg(), { pointerId: 1, metaKey: true, clientX: 100 + dx, clientY: 100 + dy })
  fireEvent.pointerUp(svg(), { pointerId: 1, metaKey: true, clientX: 100 + dx, clientY: 100 + dy })
}
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  localStorage.clear()
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe.each([1, .6, .3])('human container edits at zoom %s', zoom => {
  const mount = () => { localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom } })); return render(<HomeActivityMap {...props} />) }
  for (const kind of ['project', 'group'] as const) {
    const key = headerLayoutKey(kind, kind === 'project' ? 'lograven' : 'lograven::Frontend')
    it.each([false, true])(`${kind} header drag, previously selected=%s, persists through reload`, selected => {
      const mounted = mount(); if (selected) pick(key)
      const before = rect(key)
      drag(keyed('foreignObject[data-layout-group]', 'data-layout-key', key).firstElementChild!)
      const after = rect(key)
      expect(after[0] - before[0]).toBeCloseTo(60 / zoom)
      expect(after[1] - before[1]).toBeCloseTo(42 / zoom)
      expect(after.slice(2)).toEqual(before.slice(2))
      mounted.unmount(); render(<HomeActivityMap {...props} />)
      expect(rect(key)).toEqual(after)
    })
    it(`${kind} selected resize uses screen-to-world delta and survives a zoom round trip`, () => {
      const mounted = mount(); pick(key)
      const grip = keyed('.home-container-grip', 'data-container-key', key)
      expect(grip.querySelectorAll('.home-container-grip-glyph')).toHaveLength(8)
      const before = rect(key)
      drag(grip.querySelector('[data-handle="se"] .home-container-grip-hit')!)
      const after = rect(key)
      expect(after.slice(0, 2)).toEqual(before.slice(0, 2))
      expect(after[2] - before[2]).toBeCloseTo(60 / zoom)
      expect(after[3] - before[3]).toBeCloseTo(42 / zoom)
      mounted.unmount()
      const bytes = localStorage.getItem(HOME_LAYOUT_KEY)
      for (const z of [.3, .6, 1, zoom]) {
        localStorage.setItem(HOME_CAMERA_KEY, JSON.stringify({ x: 0, y: 0, zoom: z }))
        const next = render(<HomeActivityMap {...props} />)
        expect(rect(key)).toEqual(after)
        next.unmount()
        expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(bytes)
      }
    })
    it(`${kind} keyboard nudge uses the same canonical geometry`, () => {
      mount(); pick(key); const before = rect(key)
      fireEvent.keyDown(svg(), { key: 'ArrowRight' })
      expect(rect(key)[0] - before[0]).toBe(8)
    })
  }
})
