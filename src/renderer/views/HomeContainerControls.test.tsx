/** A4: the four-corner select button is gone. Container edge bands and headers select; header and edge
 *  drag move (WS-028 D2); the corner grip resizes. LogRaven-like project with two groups. Its runs are
 *  not containers (Addendum 12): they ride as badges, so the containers are the project and its groups. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from './home-layout'

const now = Date.now()
const run = (runId: string, graph: string, parentRunId?: string) => ({ runId, graph, root: '/lograven', domainId: 'lograven', parentRunId, parentNodeId: parentRunId ? 'build' : undefined, activityCheckedAt: now, nodes: { build: { state: 'running', attempts: 1, paneId: `${runId}-build`, liveAgentState: 'working' }, verify: { state: 'pending', attempts: 0 } }, edges: { verify: ['build'] }, verifies: {} })
const agents = ['Backend', 'Frontend'].flatMap(group => [0, 1].map(i => ({ paneId: `${group}${i}`, sessionId: `s${group}${i}`, title: `${group} ${i}`, state: 'working', projectId: 'lograven', projectName: 'LogRaven', group })))
const props = { runs: [run('ship', 'Ship'), run('ship-child', 'Verify subgraph', 'ship')] as never, agents: agents as never, receipts: [], query: '', now, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
/** Layout geometry only: boundaries, run regions, tiles and cards (selection frames and control hit areas are presentation). */
const rects = () => [...svg().querySelectorAll('.home-container-boundary, .home-map-run-region, rect.home-map-halo, foreignObject')].map(e => ['x', 'y', 'width', 'height'].map(k => e.getAttribute(k)).join(',')).join('|')
const layoutWrites = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY).length
const containers = [['project', 'LogRaven'], ['group', 'Backend'], ['group', 'Frontend']] as const

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  localStorage.clear(); localStorage.setItem('home-expanded-runs', JSON.stringify(['ship', 'ship-child']))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

// Ruling Q4=B (founder, 21 Sep): dragging and resizing a CONTAINER is a Near-only gesture. At a packed stop the box is
// DERIVED — it hugs what the stop draws — so there is no world rect and no saved size for either gesture to write, and
// the map refuses visibly instead (no handles, not-allowed cursor, a reason). These zooms are therefore Near only; the
// packed-stop behaviour is asserted in `container-gesture-near-only.test.tsx`, not by a different number here.
describe.each([1, 2])('LogRaven container controls at zoom %s', zoom => {
  beforeEach(() => localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom } })))

  it('renders no four-corner glyph or reserved header space at any nesting depth', () => {
    render(<HomeActivityMap {...props} />)
    expect(svg().querySelector('.home-container-select')).toBeNull()
    expect(svg().getAttribute('style') ?? '').not.toContain('--home-container-control-space')
    expect(screen.queryAllByRole('button', { name: /^Select (project|group|run) /, hidden: true })).toHaveLength(containers.length)
    // §4: no handles until a container is selected; the selected one gets its eight §3.2 squares, nobody else.
    expect(svg().querySelectorAll('.home-container-grip-handle')).toHaveLength(0)
    const [kind, title] = containers[0]
    const edge = screen.getByRole('button', { name: `Select ${kind} ${title}` })
    fireEvent.pointerDown(edge, { pointerId: 1, button: 0, clientX: 10, clientY: 10 }); fireEvent.pointerUp(svg(), { pointerId: 1 }); fireEvent.click(edge)
    expect(svg().querySelectorAll('.home-container-grip-handle')).toHaveLength(8)
    expect([...svg().querySelectorAll('.home-container-grip')].find(g => g.getAttribute('data-container-key') === edge.getAttribute('data-home-move'))!.querySelectorAll('.home-container-grip-handle')).toHaveLength(8)
  })

  it('selects every container by mouse edge and keyboard, headers included, with no camera, rect or write change', () => {
    render(<HomeActivityMap {...props} />)
    const camera = svg().getAttribute('viewBox'), geometry = rects(), writes = vi.spyOn(localStorage, 'setItem')
    for (const [kind, title] of containers) {
      const edge = screen.getByRole('button', { name: `Select ${kind} ${title}` })
      fireEvent.pointerOver(edge); fireEvent.pointerDown(edge, { pointerId: 1, button: 0, clientX: 10, clientY: 10 }); fireEvent.pointerUp(svg(), { pointerId: 1 }); fireEvent.click(edge)
      expect(edge).toHaveAttribute('aria-pressed', 'true'); expect(document.querySelector('.home-scope-chip')!.textContent).toContain('(selected)')
      expect(screen.getByRole('button', { name: `Resize ${kind} ${title}` }).getAttribute('data-container-key')).toBe(edge.getAttribute('data-home-move'))
      fireEvent.keyDown(window, { key: 'Escape' }); expect(edge).toHaveAttribute('aria-pressed', 'false')
      fireEvent.keyDown(edge, { key: 'Enter' }); expect(edge).toHaveAttribute('aria-pressed', 'true')
    }
    for (const [kind, title] of [['project', 'LogRaven'], ['group', 'Backend']] as const) {
      const header = screen.getByRole('button', { name: `Select and move ${kind} ${title}` })
      fireEvent.keyDown(window, { key: 'Escape' }); fireEvent.keyDown(header, { key: 'Enter' })
      expect(screen.getByRole('button', { name: `Select ${kind} ${title}` })).toHaveAttribute('aria-pressed', 'true')
    }
    expect(screen.queryByRole('button', { name: /^Select run / })).toBeNull()
    expect(svg().getAttribute('viewBox')).toBe(camera); expect(rects()).toBe(geometry); expect(layoutWrites(writes)).toBe(0); expect(props.onInspect).not.toHaveBeenCalled()
  })

  it('keeps edge bands above relationship paths, below headers and cards, and every grip above all of them', () => {
    render(<HomeActivityMap {...props} />)
    const after = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    const controls = [...svg().querySelectorAll('.home-container-control')], grips = [...svg().querySelectorAll('.home-container-grip')]
    const links = [...svg().querySelectorAll('.home-map-link, .home-map-hit')], above = [...svg().querySelectorAll('[data-home-agent], [data-layout-group], .home-overflow-chips, .home-selection-frames')]
    expect(controls.length).toBe(containers.length); expect(grips.length).toBe(containers.length); expect(above.length).toBeGreaterThan(0)
    for (const c of controls) { for (const l of links) expect(after(l, c)).toBe(true); for (const a of above) expect(after(c, a)).toBe(true) }
    for (const g of grips) for (const a of [...controls, ...links, ...above]) expect(after(a, g)).toBe(true)
  })

  it('header drag translates descendants; edge drag moves the container; grip drag resizes once on release and Escape rolls back', () => {
    render(<HomeActivityMap {...props} />)
    const scale = 900 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
    const tile = () => screen.getByRole('button', { name: 'Backend 0 · Working' }), x = () => Number(tile().getAttribute('data-world-x'))
    const writes = vi.spyOn(localStorage, 'setItem')
    // Header: moves the group and its members, one write.
    let before = x(); const header = screen.getByRole('button', { name: 'Select and move group Backend' })
    fireEvent.pointerDown(header, { pointerId: 1, button: 0, clientX: 100, clientY: 100 }); fireEvent.pointerMove(svg(), { metaKey: true,  pointerId: 1, clientX: 140, clientY: 100 }); fireEvent.pointerUp(svg(), { pointerId: 1 })
    expect(x() - before).toBeCloseTo(40 / scale); expect(layoutWrites(writes)).toBe(1)
    // Edge: moves that container and its members (D2), camera unchanged, one write.
    const frontend = () => Number(screen.getByRole('button', { name: 'Frontend 0 · Working' }).getAttribute('data-world-x'))
    before = frontend(); const camera = svg().getAttribute('viewBox'), edge = screen.getByRole('button', { name: 'Select group Frontend' })
    fireEvent.pointerDown(edge, { pointerId: 1, button: 0, clientX: 100, clientY: 100 }); fireEvent.pointerMove(svg(), { metaKey: true,  pointerId: 1, clientX: 160, clientY: 140 }); fireEvent.pointerUp(svg(), { pointerId: 1 })
    expect(svg().getAttribute('viewBox')).toBe(camera); expect(frontend() - before).toBeCloseTo(60 / scale); expect(layoutWrites(writes)).toBe(2)
    // Grip on an unselected group: hidden from the accessibility tree and without handles until selected (§4:
    // handles belong to the thing you selected); selected, its bottom-right handle resizes on drag.
    const gripKey = [...svg().querySelectorAll<SVGGElement>('.home-container-grip[data-container-kind="group"]')].find(g => g.getAttribute('data-selected') !== 'true')!.getAttribute('data-container-key')
    const grip = () => [...svg().querySelectorAll<SVGGElement>('.home-container-grip')].find(g => g.getAttribute('data-container-key') === gripKey)!
    const key = grip().getAttribute('data-size-key')!, width = Number(grip().getAttribute('data-width'))
    expect(grip()).toHaveAttribute('aria-hidden', 'true'); expect(grip().querySelector('.home-container-grip-handle')).toBeNull()
    const gripEdge = [...svg().querySelectorAll('[data-home-move]')].find(e => e.getAttribute('data-home-move') === gripKey)!
    fireEvent.pointerDown(gripEdge, { pointerId: 9, button: 0, clientX: 10, clientY: 10 }); fireEvent.pointerUp(svg(), { pointerId: 9 }); fireEvent.click(gripEdge)
    expect(grip().querySelectorAll('.home-container-grip-handle')).toHaveLength(8)
    const count = layoutWrites(writes)
    fireEvent.pointerDown(grip().querySelector('[data-handle="se"] .home-container-grip-hit')!, { pointerId: 2, button: 0, clientX: 300, clientY: 300 }); fireEvent.pointerMove(svg(), { metaKey: true,  pointerId: 2, clientX: 380, clientY: 330 })
    expect(layoutWrites(writes)).toBe(count); expect(grip()).not.toHaveAttribute('aria-hidden')
    fireEvent.pointerUp(svg(), { pointerId: 2 })
    expect(layoutWrites(writes)).toBe(count + 1); expect(readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).sizes?.[key]?.width).toBeCloseTo(width + 80 / scale)
    const resized = rects()
    fireEvent.pointerDown(grip().querySelector('[data-handle="se"] .home-container-grip-hit')!, { pointerId: 3, button: 0, clientX: 300, clientY: 300 }); fireEvent.pointerMove(svg(), { metaKey: true,  pointerId: 3, clientX: 400, clientY: 400 })
    expect(rects()).not.toBe(resized); fireEvent.keyDown(window, { key: 'Escape' }); fireEvent.pointerUp(svg(), { pointerId: 3 })
    expect(rects()).toBe(resized); expect(layoutWrites(writes)).toBe(count + 1)
  })

  it('the group chevron is the only disclosure: it collapses without selecting', () => {
    render(<HomeActivityMap {...props} />)
    const writes = vi.spyOn(localStorage, 'setItem')
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Backend · Collapse group' }), { pointerId: 1, button: 0 }); fireEvent.pointerUp(svg(), { pointerId: 1 })
    fireEvent.click(screen.getByRole('button', { name: 'Backend · Collapse group' }))
    expect(screen.getByRole('button', { name: 'Expand Backend' })).toBeInTheDocument()
    expect(document.querySelector('.home-scope-chip')!.textContent).not.toContain('selected'); expect(layoutWrites(writes)).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Select and move group Frontend' }))
    expect(screen.getByRole('button', { name: 'Frontend · Collapse group' })).toHaveAttribute('aria-expanded', 'true')
  })
})
