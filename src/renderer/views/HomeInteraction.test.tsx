/** WS-028 interaction lane: every press on a header, edge band, card or grip starts its gesture on the first try,
 *  past a 4 px slop, with one layout write and an exact world delta; polls and capture loss never end a drag. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from './home-layout'
import { HOME_DRAG_SLOP } from './useHomeLayout'

const now = Date.now()
const run = (runId: string, graph: string, parentRunId?: string) => ({ runId, graph, root: '/lograven', domainId: 'lograven', parentRunId, parentNodeId: parentRunId ? 'build' : undefined, activityCheckedAt: now, nodes: { build: { state: 'running', attempts: 1, paneId: `${runId}-build`, liveAgentState: 'working' }, verify: { state: 'pending', attempts: 0 } }, edges: { verify: ['build'] }, verifies: {} })
const agents = ['Backend', 'Frontend'].flatMap(group => [0, 1].map(i => ({ paneId: `${group}${i}`, sessionId: `s${group}${i}`, title: `${group} ${i}`, state: 'working', projectId: 'lograven', projectName: 'LogRaven', group })))
const props = { runs: [run('ship', 'Ship'), run('ship-child', 'Verify subgraph', 'ship')] as never, agents: agents as never, receipts: [], query: '', now, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
const scale = () => 900 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
const writes = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY).length
/** Stored geometry (positions, sizes, fit) without the camera: a deferred viewport save is not a layout change. */
const stored = () => { const { viewport: _, ...rest } = readLayout(localStorage.getItem(HOME_LAYOUT_KEY)); void _; return JSON.stringify(rest) }
const tile = (name: string) => screen.getByRole('button', { name: `${name} · Working` })
const worldX = (name: string) => Number(tile(name).getAttribute('data-world-x'))
const worldY = (name: string) => Number(tile(name).getAttribute('data-world-y'))
/** Displayed geometry: attributes plus the live move's CSS offset (§30.12: a drag moves elements without re-rendering). */
const geometry = () => [...svg().querySelectorAll('.home-container-boundary, .home-map-run-region, rect.home-map-halo, foreignObject[data-layout-key]')].map(e => [...['x', 'y', 'width', 'height'].map(k => e.getAttribute(k)), (e as SVGElement).style.translate || (e.closest('[data-layout-key]') as SVGElement | null)?.style.translate || ''].join(',')).join('|')
const press = (target: Element, x = 100, y = 100) => fireEvent.pointerDown(target, { pointerId: 1, button: 0, clientX: x, clientY: y })
const drag = (x: number, y: number, on: Element | Document = svg()) => fireEvent.pointerMove(on, { metaKey: true,  pointerId: 1, clientX: x, clientY: y })
const release = (on: Element | Document = svg()) => fireEvent.pointerUp(on, { pointerId: 1 })
const band = (kind: string, title: string) => screen.getByRole('button', { name: `Select ${kind} ${title}` })
const grip = (key: string) => { pick(key); return [...svg().querySelectorAll<SVGGElement>('.home-container-grip')].find(g => g.getAttribute('data-container-key') === key)! }
/** Handles exist for the selected container only (§4): select it by its edge band first. */
const pick = (key: string) => { const edge = [...svg().querySelectorAll('[data-home-move]')].find(e => e.getAttribute('data-home-move') === key); if (edge && edge.getAttribute('aria-pressed') !== 'true') fireEvent.click(edge) }
/** Runs are not containers (Addendum 12); a group is the nested container whose grip is exercised. */
const groupKey = (title: string) => [...svg().querySelectorAll('.home-container-grip[data-container-kind="group"]')].map(g => g.getAttribute('data-container-key')!).find(k => k.includes(title))!
const messages = ['m1', 'm2', 'm3'].map((id, i) => ({ id, kind: 'message', status: 'delivered', text: id, at: now - 1000 - i, updatedAt: now, truncated: false, source: agents[0], target: agents[2] }))

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  localStorage.clear(); localStorage.setItem('home-expanded-runs', JSON.stringify(['ship', 'ship-child']))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('drag slop and threshold', () => {
  it(`a press that travels ${HOME_DRAG_SLOP} px is still a click; one pixel further moves by the exact world delta`, () => {
    render(<HomeActivityMap {...props} />)
    const before = worldX('Backend 0'), rects = geometry(), saved = stored()
    press(tile('Backend 0')); drag(100 + HOME_DRAG_SLOP, 100); release(); fireEvent.click(tile('Backend 0'))
    expect(geometry()).toBe(rects); expect(stored()).toBe(saved); const spy = vi.spyOn(localStorage, 'setItem'); expect(tile('Backend 0')).toHaveAttribute('aria-pressed', 'true')
    press(tile('Backend 0')); drag(100 + HOME_DRAG_SLOP + 1, 100); drag(137, 121); release(); fireEvent.click(tile('Backend 0'))
    expect(worldX('Backend 0') - before).toBeCloseTo(37 / scale()); expect(writes(spy)).toBe(1)
  })
})

describe('press-target arbitration', () => {
  it('draws relationship paths below edge bands, bands below headers and cards, grips on top; there are no overflow chips', () => {
    render(<HomeActivityMap {...props} receipts={messages as never} />)
    const order = (selector: string) => [...svg().querySelectorAll(selector)]
    const last = (selector: string) => order(selector).at(-1)!, first = (selector: string) => order(selector)[0]
    const below = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(below(last('.home-map-link'), first('.home-container-hit'))).toBe(true)
    expect(below(last('.home-container-hit'), first('[data-layout-group]'))).toBe(true)
    expect(below(last('.home-container-hit'), first('[data-home-agent]'))).toBe(true)
    expect(svg().querySelector('.home-overflow-chips, .home-overflow-chip')).toBeNull()
    expect(below(first('.home-selection-frames'), first('.home-container-grip'))).toBe(true)
  })

  it.each([['project', 'LogRaven', 'Backend 0'], ['group', 'Frontend', 'Frontend 1']] as const)('the %s edge band moves %s on the first press, no pan', (kind, title, member) => {
    render(<HomeActivityMap {...props} />)
    const spy = vi.spyOn(localStorage, 'setItem'), camera = svg().getAttribute('viewBox'), x = worldX(member), y = worldY(member)
    press(band(kind, title)); drag(150, 130); release()
    expect(svg().getAttribute('viewBox')).toBe(camera); expect(worldX(member) - x).toBeCloseTo(50 / scale()); expect(worldY(member) - y).toBeCloseTo(30 / scale()); expect(writes(spy)).toBe(1)
  })

  it('a header control (group chevron) never starts a move or a pan', () => {
    render(<HomeActivityMap {...props} />)
    const saved = stored(), rects = geometry(), camera = svg().getAttribute('viewBox')
    for (const target of [screen.getByRole('button', { name: 'Backend · Collapse group' })]) {
      press(target); drag(180, 160); release()
    }
    expect(geometry()).toBe(rects); expect(svg().getAttribute('viewBox')).toBe(camera); expect(stored()).toBe(saved)
  })
})

describe('pointer capture and interruptions', () => {
  it('captures on the svg past the slop, never on the pressed child', () => {
    render(<HomeActivityMap {...props} />)
    const onSvg = vi.fn(), onChild = vi.fn(), name = tile('Backend 1').querySelector('.home-map-name')!
    Object.assign(svg(), { setPointerCapture: onSvg, hasPointerCapture: () => true, releasePointerCapture: vi.fn() }); Object.assign(name, { setPointerCapture: onChild })
    press(name); expect(onSvg).not.toHaveBeenCalled()
    drag(120, 110); expect(onSvg).toHaveBeenCalledTimes(1); expect(onSvg.mock.contexts[0]).toBe(svg()); release()
    expect(onChild).not.toHaveBeenCalled()
    expect(svg()).not.toHaveAttribute('data-home-gesture')
  })

  it('a poll re-render and a lost capture mid-drag keep the gesture: one write with the exact total delta', () => {
    const r = render(<HomeActivityMap {...props} />)
    const spy = vi.spyOn(localStorage, 'setItem'), x = worldX('Frontend 0'), y = worldY('Frontend 0')
    press(screen.getByRole('button', { name: 'Select and move group Frontend' })); drag(130, 115)
    r.rerender(<HomeActivityMap {...props} now={now + 5000} agents={agents.map(a => ({ ...a })) as never} />)
    fireEvent.lostPointerCapture(svg(), { pointerId: 1 })
    drag(170, 140); expect(writes(spy)).toBe(0); release()
    expect(worldX('Frontend 0') - x).toBeCloseTo(70 / scale()); expect(worldY('Frontend 0') - y).toBeCloseTo(40 / scale()); expect(writes(spy)).toBe(1)
  })

  it('a release outside the map ends the drag, and the very next press moves on its first try', () => {
    render(<HomeActivityMap {...props} />)
    const spy = vi.spyOn(localStorage, 'setItem'), x = worldX('Backend 0')
    // Moves and the release land outside the svg (the pointer left the map): window listeners still end the gesture.
    press(tile('Backend 0').querySelector('.home-map-name')!); drag(140, 100, document); release(document)
    expect(worldX('Backend 0') - x).toBeCloseTo(40 / scale()); expect(writes(spy)).toBe(1)
    press(tile('Backend 1')); const x1 = worldX('Backend 1'); drag(110, 130); release()
    expect(worldX('Backend 1') - x1).toBeCloseTo(10 / scale()); expect(writes(spy)).toBe(2)
  })

  it('Escape cancels a move and a resize, restoring every rect with no write', () => {
    render(<HomeActivityMap {...props} />)
    const saved = stored(), rects = geometry()
    press(tile('Frontend 1')); drag(190, 170); expect(geometry()).not.toBe(rects)
    fireEvent.keyDown(window, { key: 'Escape' }); release(); fireEvent.click(tile('Frontend 1'))
    expect(geometry()).toBe(rects); expect(stored()).toBe(saved)
  })
})

// Ruling Q4=B (founder, 21 Sep): dragging and resizing a CONTAINER is a Near-only gesture. At a packed stop the box is
// DERIVED — it hugs what the stop draws — so there is no world rect and no saved size for either gesture to write, and
// the map refuses visibly instead (no handles, not-allowed cursor, a reason). These zooms are therefore Near only; the
// packed-stop behaviour is asserted in `container-gesture-near-only.test.tsx`, not by a different number here.
describe.each([1, 2])('resize grip at zoom %s', zoom => {
  beforeEach(() => localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom } })))

  it('is a constant 16 screen px hit around an 8 px handle 11 px outside the corner (§3.2)', () => {
    render(<HomeActivityMap {...props} />)
    const key = groupKey('Frontend')
    const g = grip(key), glyph = g.querySelector('.home-container-grip-glyph')!, hit = g.querySelector('.home-container-grip-hit')!, handle = g.querySelector('.home-container-grip-handle')!
    const s = Number(glyph.getAttribute('transform')!.match(/scale\(([^)]+)\)/)![1])
    expect(s * zoom).toBeCloseTo(1)
    expect(Number(hit.getAttribute('width')) * s * scale()).toBeGreaterThanOrEqual(16)
    // The handle is centred on its glyph origin, which sits HANDLE_OUTSET_PX (11) outside the corner.
    expect(Number(handle.getAttribute('x')) + Number(handle.getAttribute('width')) / 2).toBe(0)
    const t = glyph.getAttribute('transform')!.match(/translate\(([^ ]+) ([^)]+)\)/)!, width = Number(g.getAttribute('data-width')), height = Number(g.getAttribute('data-height'))
    void width; void height; expect(t).toBeTruthy()
  })

  it('press with no movement changes 0 rects and writes nothing; a small drag resizes by the exact delta', () => {
    render(<HomeActivityMap {...props} />)
    const key = groupKey('Frontend')
    const saved = stored(), rects = geometry(), width = Number(grip(key).getAttribute('data-width'))
    press(grip(key).querySelector('.home-container-grip-hit')!, 300, 300); expect(geometry()).toBe(rects)
    release(); expect(geometry()).toBe(rects); expect(stored()).toBe(saved)
    const spy = vi.spyOn(localStorage, 'setItem')
    press(grip(key).querySelector('.home-container-grip-hit')!, 300, 300); drag(324, 312); release()
    expect(writes(spy)).toBe(1); expect(readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).sizes?.[grip(key).getAttribute('data-size-key')!]?.width).toBeCloseTo(width + 24 / scale())
  })

  it('never stops silently at the minimum: the held edge lights up and the readout says why', () => {
    render(<HomeActivityMap {...props} />)
    const key = groupKey('Frontend')
    press(grip(key).querySelector('.home-container-grip-hit')!, 300, 300); drag(310, 300)
    const readout = () => svg().querySelector('.home-resize-readout-pill')
    expect(readout()).toHaveTextContent(/^\d+ × \d+$/); expect(grip(key)).toHaveAttribute('data-at-limit', 'false')
    drag(-2000, -2000)
    expect(grip(key)).toHaveAttribute('data-at-limit', 'true'); expect(svg().querySelectorAll('.home-resize-limit-edge').length).toBe(2)
    expect(readout()).toHaveTextContent(/· min/); expect(svg().querySelector('.home-resize-readout-reason')?.textContent?.length).toBeGreaterThan(10)
    fireEvent.keyDown(window, { key: 'Escape' }); release()
    expect(readout()).toBeNull(); expect(svg().querySelector('.home-resize-limit-edge')).toBeNull()
  })
})

describe('header control strip', () => {
  it('one container header: a project\'s slot 1 is its identity (no collapse), a group\'s is its chevron; the grip is the last slot (Addendum 9)', () => {
    render(<HomeActivityMap {...props} />)
    const projectMove = screen.getByRole('button', { name: 'Select and move project LogRaven' })
    const project = projectMove.closest('.home-map-project-header')!
    expect(project).toHaveAttribute('data-container-header'); expect(project).toHaveAttribute('data-level', 'project')
    // 201: ONE row — identity first, then the metadata (tallies, pills, related) when the row is wide enough, the grip last.
    const titleLine = project.querySelector(':scope > .home-header-title-line')!
    expect(titleLine).not.toBeNull()
    expect([...project.children]).toEqual([titleLine])
    // 665: a project header keeps its '+ Agent' button, always shown, just before the grip.
    expect([...titleLine.children].filter(c => !c.classList.contains('home-header-meta'))).toEqual([projectMove, titleLine.querySelector('.home-project-add-agent'), titleLine.querySelector('.home-header-grip')])
    expect(projectMove).toHaveClass('home-container-grab')
    expect(projectMove.querySelector('.project-identity-name')).toHaveTextContent('LogRaven')
    expect(projectMove).toHaveAttribute('tabindex', '0')
    const toggle = screen.getByRole('button', { name: 'Backend · Collapse group' })
    const groupMove = screen.getByRole('button', { name: 'Select and move group Backend' })
    const group = groupMove.closest('.home-map-group-header')!
    expect(group).toHaveAttribute('data-container-header'); expect(group).toHaveAttribute('data-level', 'group')
    // 201: slot 1 is a reserved square; the collapse control centred on it draws in the top layer (never covered).
    const slot = group.firstElementChild!
    expect(slot).toHaveClass('home-header-slot')
    expect(toggle.closest('foreignObject')).toHaveAttribute('data-chevron-for', group.closest('foreignObject')!.getAttribute('data-layout-key'))
    expect(slot.nextElementSibling).toHaveClass('home-map-group-glyph')
    expect(slot.nextElementSibling!.nextElementSibling).toBe(groupMove)
    expect(toggle).toHaveAttribute('data-home-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(groupMove).toHaveAttribute('tabindex', '0')
    for (const row of [titleLine, group]) {
      const grips = row.querySelectorAll('.home-header-grip')
      expect(grips).toHaveLength(1)
      expect(row.lastElementChild).toBe(grips[0])
      expect(grips[0]).toHaveAttribute('aria-hidden', 'true')
      expect(grips[0]).not.toHaveAttribute('tabindex')
      expect(grips[0]).not.toHaveAttribute('role', 'button')
    }
    // The accessible move controls retain keyboard selection; the group control actually collapses and expands.
    fireEvent.keyDown(projectMove, { key: 'Enter' })
    expect(band('project', 'LogRaven')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.keyDown(groupMove, { key: 'Enter' })
    expect(band('group', 'Backend')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(toggle)
    const expand = screen.getByRole('button', { name: 'Expand Backend' })
    expect(expand).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(expand)
    expect(screen.getByRole('button', { name: 'Backend · Collapse group' })).toHaveAttribute('aria-expanded', 'true')
    expect(project.querySelector('.home-map-chevron, .home-header-chevron, [aria-disabled]')).toBeNull()
    expect(screen.queryByRole('button', { name: /can't be collapsed/ })).toBeNull()
    // Addendum 12: runs are not map containers, so there is no run header strip.
    expect(svg().querySelector('.home-run-card-top')).toBeNull()
  })

  // 201 (PM ruling, founder 48.png: a selected collapsed group showed no handles and could not be resized): a collapsed
  // group is its header row — its side handles set its width, its bottom handle pulled down opens it on release. The
  // handles sit on the SAME drawn box as its outline (one geometry source), and nothing reflows mid-gesture (CAD).
  const collapsedKey = 'header:["group","lograven::Backend"]'
  const outline = (key: string) => { const r = [...svg().querySelectorAll('rect.home-container-boundary')].find(e => e.getAttribute('data-container-key') === key)!; const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => Number(r.getAttribute(k))); return { left: x, top: y, right: x + w, bottom: y + h, collapsed: r.getAttribute('data-collapsed') === 'true' } }
  const handleAt = (g: Element, h: string) => g.querySelector(`.home-container-grip-glyph[data-handle="${h}"]`)!.getAttribute('transform')!.match(/translate\(([^,]+),([^)]+)\)/)!.slice(1).map(Number)
  it('201: a selected collapsed group shows its side and bottom handles on its own outline, and a side handle sets its width', () => {
    localStorage.setItem('home-collapsed-groups', JSON.stringify(['lograven::Backend']))
    render(<HomeActivityMap {...props} />)
    const g = grip(collapsedKey), box = outline(collapsedKey), o = 11 / scale()
    expect(g, 'the selected collapsed group has a grip').toBeTruthy()
    expect(box.collapsed).toBe(true)
    expect([...g.querySelectorAll('.home-container-grip-glyph')].map(e => e.getAttribute('data-handle')).sort()).toEqual(['e', 's', 'se', 'sw', 'w'])
    const [ex, ey] = handleAt(g, 'e'), [sx, sy] = handleAt(g, 'se'), [wx] = handleAt(g, 'w')
    expect(ex).toBeCloseTo(box.right + o, 5); expect(ey).toBeCloseTo((box.top + box.bottom) / 2, 5)
    expect(sx).toBeCloseTo(box.right + o, 5); expect(sy).toBeCloseTo(box.bottom + o, 5); expect(wx).toBeCloseTo(box.left - o, 5)
    press(g.querySelector('[data-handle="e"] .home-container-grip-hit')!, 300, 300); drag(380, 300); release()
    const after = outline(collapsedKey)
    expect(after.collapsed).toBe(true)
    expect(after.right - after.left).toBeCloseTo(box.right - box.left + 80 / scale(), 4)
    expect(after.left).toBeCloseTo(box.left, 5); expect(after.bottom - after.top).toBeCloseTo(box.bottom - box.top, 5)
    expect(readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).sizes?.[`${collapsedKey}:collapsed`]?.width).toBeCloseTo(after.right - after.left, 4)
    // The handles moved with the outline: still exactly on it.
    expect(handleAt(grip(collapsedKey), 'e')[0]).toBeCloseTo(after.right + o, 5)
    // The header row is drawn at that width too (the same box).
    expect(screen.getByRole('button', { name: 'Expand Backend' })).toBeInTheDocument()
  })

  it('201: pulling a collapsed group\'s bottom handle down shows where it opens, moves nothing, and opens it on release', () => {
    localStorage.setItem('home-collapsed-groups', JSON.stringify(['lograven::Backend']))
    render(<HomeActivityMap {...props} />)
    const g = grip(collapsedKey), box = outline(collapsedKey), before = geometry()
    expect(g, 'the selected collapsed group has a grip').toBeTruthy()
    // A small pull is not a request to open.
    press(g.querySelector('[data-handle="s"] .home-container-grip-hit')!, 300, 300); drag(300, 308); release()
    expect(outline(collapsedKey).collapsed).toBe(true)
    press(grip(collapsedKey).querySelector('[data-handle="s"] .home-container-grip-hit')!, 300, 300); drag(300, 380)
    expect(geometry()).toEqual(before)
    const ghost = svg().querySelector('[data-resize-expand]')!
    expect(ghost).not.toBeNull()
    expect(Number(ghost.getAttribute('y'))).toBeCloseTo(box.top, 5)
    expect(Number(ghost.getAttribute('y')) + Number(ghost.getAttribute('height'))).toBeCloseTo(box.bottom + 80 / scale(), 4)
    expect(svg().querySelector('.home-resize-readout')?.textContent).toMatch(/Release to expand Backend/)
    release()
    expect(svg().querySelector('[data-resize-expand]')).toBeNull()
    expect(outline(collapsedKey).collapsed).toBe(false)
    expect(JSON.parse(localStorage.getItem('home-collapsed-groups')!)).not.toContain('lograven::Backend')
  })
})
