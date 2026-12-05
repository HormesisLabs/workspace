/** R1 (CARD-RULES): a group's resize floor is its members packed at the card gap plus padding, never where the arrangement
 *  placed them. The grip advertises it (`data-min-width`), the push stops at it, and neither ever exceeds the members'
 *  own footprint + padding (the hug). Rendered map; the Leads band of the tree arrange spans its row (1188 wide) with the
 *  two leads spread over it, which is exactly the case where the box's hug and the floor disagree. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, headerLayoutKey } from '../home-layout'
import { resetHomeLayout } from '../home-layout-engine'
import { legacyLeadsBand } from './legacy-leads-band.fixture'
import { homeMapModel } from '../home-map-model'
import { TREE_GAPS } from '../home-tree-metrics'
import { PUSH_OVERDRAG_PX } from './group-resize'

const a = (paneId: string, group: string) => ({ paneId, sessionId: `s-${paneId}`, title: paneId, state: 'working', projectId: 'hw', projectName: 'HormesisWorkspace', group })
const groups: Record<string, number> = { Backend: 3, Frontend: 3, Testing: 2, Docs: 2, Design: 2, Ops: 2 }
const agents = [a('hw', 'Lead'), a('pm', 'Lead'), ...Object.entries(groups).flatMap(([g, n]) => Array.from({ length: n }, (_, i) => a(`${g}${i}`, g)))]
const props = { runs: [] as never, agents: agents as never, receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const BAND = headerLayoutKey('group', 'hw::@leadership'), pad = TREE_GAPS.cardPad
const raw = homeMapModel([], agents as never, [], { order: Object.fromEntries(agents.map((x, i) => [x.paneId, i])) } as never)
// 266c r4: as saved before the leads hug (`legacyLeadsBand`): the band spans its row, so the hug and the floor disagree.
const arranged = legacyLeadsBand(raw, resetHomeLayout(raw, { x: 0, y: 0, zoom: 1 }, { width: 1800, height: 1100 }, { mode: 'tree' }), 'hw')

const svg = () => screen.getByLabelText('Workspace activity map')
const keyed = (sel: string, attr: string, key: string) => [...svg().querySelectorAll(sel)].find(e => e.getAttribute(attr) === key)
const box = (key: string) => { const e = keyed('.home-container-boundary', 'data-container-key', key)!; return { left: +e.getAttribute('x')!, width: +e.getAttribute('width')! } }
const grip = (key: string) => keyed('.home-container-grip', 'data-container-key', key)!
/** The leads' own footprint + padding, from the drawn cards (what the harness measures). */
const leadsHug = () => {
  const xs = ['hw', 'pm'].map(id => { const e = keyed('[data-home-agent]', 'data-layout-key', `node:${JSON.stringify(['pane', id])}`)!, x = +e.getAttribute('data-world-x')!, w = +e.getAttribute('data-world-w')!; return [x - w / 2, x + w / 2] })
  return Math.max(...xs.map(x => x[1])) - Math.min(...xs.map(x => x[0])) + 2 * pad
}
const mount = () => { localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ ...arranged, version: 1 })); render(<HomeActivityMap {...props} />) }

beforeEach(() => { vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null); localStorage.clear() })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('R1: the grip advertises the floor the push stops at', () => {
  it('fixture: the Leads band is far wider than its two leads (the hug and the floor disagree here)', () => {
    mount()
    expect(box(BAND).width).toBeGreaterThan(1000)
  })

  it('the Leads band floor is 8 + 258 + 8 + 258 + 8 = 540: both leads are important, nothing of theirs compresses', () => {
    mount()
    expect(+grip(BAND).getAttribute('data-min-width')!).toBeCloseTo(pad + 258 + TREE_GAPS.cardGap + 258 + pad, 6)
  })

  it('no group\'s advertised floor exceeds its members\' footprint + padding', () => {
    mount()
    for (const g of svg().querySelectorAll('.home-container-grip[data-container-kind="group"]')) {
      const key = g.getAttribute('data-container-key')!
      expect(+g.getAttribute('data-min-width')!, key).toBeLessThanOrEqual(box(key).width + 1e-6)
    }
    expect(+grip(BAND).getAttribute('data-min-width')!).toBeLessThanOrEqual(leadsHug() + 1)
  })

  it('pushing the band as far as it goes lands exactly on the advertised floor', () => {
    mount()
    const floor = +grip(BAND).getAttribute('data-min-width')!, start = box(BAND)
    fireEvent.click(keyed('[data-home-move]', 'data-home-move', BAND)!)
    fireEvent.pointerDown(grip(BAND).querySelector('[data-handle="e"] .home-container-grip-hit')!, { button: 0, pointerId: 1, clientX: 3000, clientY: 300 })
    const far = start.width + PUSH_OVERDRAG_PX + 400
    fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 3000 - far, clientY: 300, altKey: true })
    fireEvent.pointerUp(svg(), { pointerId: 1, clientX: 3000 - far, clientY: 300, altKey: true })
    expect(box(BAND).width).toBeCloseTo(floor, 6)
  })
})
