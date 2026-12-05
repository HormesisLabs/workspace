/** hr-live-2 §11c (founder.153 "I select something and a selected empty rectangle appears somewhere else"):
 *  the map selection (ring) and the inspected card (outline + action row) are ONE selection. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { HomeActivityMap } from './HomeActivityMap'
import { RING_OUTSET_PX } from './home/SelectionLayer'

const agents = [
  { paneId: 'a', sessionId: 's-a', title: 'Alpha', state: 'working', projectId: 'p', projectName: 'Project', group: 'Backend' },
  { paneId: 'b', sessionId: 's-b', title: 'Beta', state: 'working', projectId: 'p', projectName: 'Project', group: 'Backend' },
  { paneId: 'c', sessionId: 's-c', title: 'Gamma', state: 'idle', projectId: 'p', projectName: 'Project', group: 'Backend' },
]
const props = { agents, runs: [], receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
const tile = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name} · `) })
const rings = () => [...svg().querySelectorAll('[data-selection-key]')].filter(g => g.querySelector('.home-selection-ring')).map(g => g.getAttribute('data-selection-key'))
const looksSelected = () => [...svg().querySelectorAll('g.home-agent-tile[data-selected="true"]')].map(g => g.getAttribute('data-layout-key'))
const key = (pane: string) => `node:["pane","${pane}"]`
/** The invariant: every card that looks selected is ringed, and there is no ring without a selected key. */
function expectOneSelection() {
  const r = rings(), s = looksSelected(), multi = [...svg().querySelectorAll('[data-multiselected="true"]')].map(e => e.getAttribute('data-layout-key') ?? e.getAttribute('data-container-key'))
  for (const k of s) expect(r, `${k} looks selected but has no ring`).toContain(k)
  expect(new Set(r)).toEqual(new Set(multi))
}

beforeEach(() => { localStorage.clear(); vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('one selection', () => {
  it('⇧-clicking the inspected card out of the selection stops it looking selected; clearing does not bring the ring back', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.click(tile('Alpha')); expect(rings()).toEqual([key('a')]); expect(looksSelected()).toEqual([key('a')]); expectOneSelection()
    fireEvent.click(tile('Beta'), { shiftKey: true }); expect(new Set(rings())).toEqual(new Set([key('a'), key('b')])); expectOneSelection()
    fireEvent.click(tile('Alpha'), { shiftKey: true })
    expect(rings()).toEqual([key('b')]); expect(looksSelected()).toEqual([]); expectOneSelection()
    // An empty marquee clears the map selection: no ring may reappear on the card deselected before.
    fireEvent.pointerDown(svg(), { pointerId: 1, clientX: 2, clientY: 2, button: 0 }); fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 12, clientY: 12 }); fireEvent.pointerUp(svg(), { pointerId: 1, clientX: 12, clientY: 12 })
    expect(rings()).toEqual([]); expect(looksSelected()).toEqual([]); expectOneSelection()
  })
  it('a marquee that picks other cards ends the inspection of the card outside it', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.click(tile('Gamma')); expect(looksSelected()).toEqual([key('c')])
    fireEvent.click(tile('Alpha'), { metaKey: true }); fireEvent.click(tile('Gamma'), { metaKey: true })
    expect(rings()).toEqual([key('a')]); expect(looksSelected()).toEqual([]); expectOneSelection()
    fireEvent.keyDown(window, { key: 'Escape' }); expect(rings()).toEqual([]); expectOneSelection()
  })
  it('selecting from outside the map (sidebar / dock: selectedPaneId) selects the card on the map too, with one ring', () => {
    const view = render(<HomeActivityMap {...props} selectedPaneId="b" />)
    expect(rings()).toEqual([key('b')]); expectOneSelection()
    view.rerender(<HomeActivityMap {...props} selectedPaneId="c" />)
    expect(rings()).toEqual([key('c')]); expectOneSelection()
  })
  it('a member folded into a collapsed group, selected from outside the map: the group header is ringed AND selected, and Escape / an empty marquee clear it', () => {
    localStorage.setItem('home-collapsed-groups', JSON.stringify(['p::Backend']))
    const view = render(<HomeActivityMap {...props} agents={agents.map(a => ({ ...a, state: 'idle' }))} selectedPaneId="c" />)
    const group = 'header:["group","p::Backend"]'
    const multi = () => [...svg().querySelectorAll('[data-multiselected="true"]')].map(e => e.getAttribute('data-layout-key') ?? e.getAttribute('data-container-key'))
    expect(rings()).toEqual([group]); expect(multi()).toContain(group); expectOneSelection()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(rings()).toEqual([]); expectOneSelection()
    // The same selection from outside again (a new request), then an empty marquee.
    view.rerender(<HomeActivityMap {...props} agents={agents.map(a => ({ ...a, state: 'idle' }))} selectedPaneId="b" />)
    expect(rings()).toEqual([group])
    fireEvent.pointerDown(svg(), { pointerId: 1, clientX: 2, clientY: 2, button: 0 }); fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 12, clientY: 12 }); fireEvent.pointerUp(svg(), { pointerId: 1, clientX: 12, clientY: 12 })
    expect(rings()).toEqual([]); expectOneSelection()
  })
  it('§30.4: Space (the pan latch) never activates a tile, container or link — a 2-card selection survives a Space tap and a Space-drag pan; Enter still selects', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.click(tile('Alpha')); fireEvent.click(tile('Beta'), { shiftKey: true })
    expect(new Set(rings())).toEqual(new Set([key('a'), key('b')]))
    tile('Beta').focus(); fireEvent.keyDown(tile('Beta'), { key: ' ' }); fireEvent.keyDown(window, { key: ' ' }); fireEvent.keyUp(window, { key: ' ' })
    expect(new Set(rings())).toEqual(new Set([key('a'), key('b')])); expectOneSelection()
    fireEvent.keyDown(window, { key: ' ' })
    fireEvent.pointerDown(svg(), { pointerId: 1, clientX: 40, clientY: 400, button: 0 }); fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 140, clientY: 460 }); fireEvent.pointerUp(svg(), { pointerId: 1, clientX: 140, clientY: 460 })
    fireEvent.keyUp(window, { key: ' ' })
    expect(new Set(rings())).toEqual(new Set([key('a'), key('b')])); expectOneSelection()
    const grab = screen.getByRole('button', { name: 'Select and move group Backend' }); grab.focus(); fireEvent.keyDown(grab, { key: ' ' })
    expect(new Set(rings())).toEqual(new Set([key('a'), key('b')]))
    fireEvent.keyDown(tile('Gamma'), { key: 'Enter' }); expect(rings()).toEqual([key('c')]); expectOneSelection()
  })
  it('GAPS 9 + 424: one stylesheet decides the ring — 2.5 px in the selection colour, no underlay, no inner outline, hover 1 px at 60 %, dashed set box', async () => {
    const { readFileSync } = await import('node:fs'), { join } = await import('node:path')
    const css = readFileSync(join(process.cwd(), 'src/renderer/views/home/selection.css'), 'utf8')
    expect(css).toMatch(/\.home-selection-ring \{ stroke: rgb\(var\(--selection\)\); stroke-width: 2\.5; fill: none; filter: none; \}/)
    expect(css).toMatch(/\.home-selection-underlay \{ display: none; \}/)
    expect(css).toMatch(/:is\(\[data-selected='true'\], \[data-multiselected='true'\], \[data-visual-selected='true'\]\) \.home-map-halo\.home-worker-surface \{ stroke: transparent; \}/)
    expect(css).toMatch(/:hover:not\(\[data-selected='true'\]\)[^{]*\{ stroke: rgb\(var\(--accent\) \/ \.6\); stroke-width: 1;/)
    expect(css).toMatch(/\.home-selection-set \{ stroke: rgb\(var\(--selection\) \/ \.7\); stroke-width: 1; stroke-dasharray: 4 3;/)
    // No other stylesheet sets a ring width any more.
    const { readdirSync } = await import('node:fs')
    const others = ['src/renderer/views', 'src/renderer/views/home', 'src/renderer'].flatMap(d => readdirSync(join(process.cwd(), d)).filter(f => f.endsWith('.css') && f !== 'selection.css').map(f => join(process.cwd(), d, f)))
    for (const f of others) expect(readFileSync(f, 'utf8'), f).not.toMatch(/\.home-selection-(ring|underlay)\s*\{/)
  })
  it('GAPS 9: the ring is drawn under the cards (badges above it) and outside the painted rect; several selected get one dashed set box', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.click(tile('Alpha'))
    const frames = svg().querySelector('.home-selection-frames')!, tileEl = tile('Alpha')
    expect(frames.compareDocumentPosition(tileEl) & Node.DOCUMENT_POSITION_FOLLOWING, 'selection layer precedes the tiles in paint order').toBeTruthy()
    const ring = svg().querySelector(`[data-selection-key='${key('a')}'] .home-selection-ring`)!, halo = tileEl.querySelector('rect.home-map-halo')!
    const n = (e: Element, k: string) => Number(e.getAttribute(k)), z = 900 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
    expect(n(ring, 'x')).toBeCloseTo(n(halo, 'x') - RING_OUTSET_PX / z, 5); expect(n(ring, 'width')).toBeCloseTo(n(halo, 'width') + 2 * RING_OUTSET_PX / z, 5)
    expect(svg().querySelector('.home-selection-set')).toBeNull()
    fireEvent.click(tile('Beta'), { shiftKey: true })
    const set = svg().querySelector('.home-selection-set')!
    expect(set).not.toBeNull(); expect(set.getAttribute('data-count')).toBe('2')
    const rings = [...svg().querySelectorAll('.home-selection-ring')].map(r => [n(r, 'x'), n(r, 'y'), n(r, 'x') + n(r, 'width'), n(r, 'y') + n(r, 'height')])
    expect(n(set, 'x')).toBeLessThan(Math.min(...rings.map(r => r[0]))); expect(n(set, 'x') + n(set, 'width')).toBeGreaterThan(Math.max(...rings.map(r => r[2])))
  })
})
