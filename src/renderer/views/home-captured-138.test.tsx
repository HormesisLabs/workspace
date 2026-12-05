/** founder.140 containers hotfix (WS-028), built from the user's captured founder.138 Home storage (anonymised).
 *  The user saw sibling containers drawn over each other, cards from one group painting inside another, projects
 *  thousands of px tall with blank space, a collapsed group drawn as a box around its header, Reset rebuilding one tall
 *  column, and resize jumping to a huge height. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { capturedScene, layoutViolations } from './home-captured-138.fixtures'
import { HomeActivityMap } from './HomeActivityMap'
import { homeContainers } from './home-containers'
import { importantMember } from './home-compress'
import { headerLayoutKey, HOME_LAYOUT_KEY, nodeLayoutKey, type HomeLayout } from './home-layout'
import { homeCompress, homeLayoutTree, reflowHomeContainer, resetHomeLayout, setHomeFitMode } from './home-layout-engine'
import { agent, diff, drag, frame, mount, next, rawModel, scene, type Frame, type Scene } from './home-layout-invariants.fixtures'
import { collapsedGroupBox, contentBox, type Rect } from './home-traffic'

const withLayout = (s: Scene, layout: HomeLayout): Scene => ({ ...s, layout: structuredClone(layout) })
const rectOf = (f: Frame, key: string) => f.rects.get(key)!
const inside = (outer: Rect, inner: Rect) => inner.left >= outer.left - .5 && inner.top >= outer.top - .5 && inner.right <= outer.right + .5 && inner.bottom <= outer.bottom + .5
const billy = (g: string) => headerLayoutKey('group', `birdbite::${g}`)

describe('captured founder.138 layout', () => {
  it.each(['saved', 'arrivals'] as const)('%s: no sibling containers overlap, no card paints inside another container, no blank run', variant => {
    const s = capturedScene(variant), f = mount(s), v = layoutViolations(f, s.layout.sizes)
    expect(v.siblingOverlaps).toEqual([])
    expect(v.foreignCards).toEqual([])
    // Largest vertical gap inside any project or group stays below the settle threshold (founder.138 had 6,970 px;
    // the saved fleet's largest is one card-row gap).
    expect(Math.max(...v.blank.map(b => b.gap))).toBeLessThanOrEqual(variant === 'saved' ? 96 : 320)
    // A second frame never moves anything, and settling never writes a saved anchor.
    const saved = JSON.stringify(s.layout)
    expect(diff(f, frame(s)).changed).toEqual([])
    expect(JSON.stringify(s.layout)).toBe(saved)
  })

  it('arrivals no longer make projects thousands of px tall', () => {
    const s = capturedScene('arrivals'), f = mount(s)
    const tallest = Math.max(...homeContainers(f.model, s.layout.sizes).filter(c => c.kind === 'project').map(c => c.bottom - c.top))
    expect(tallest).toBeLessThan(3000) // founder.138: BirdBite 11,100
  })

  it('a collapsed group is exactly one rect: its header strip, never a saved or expanded size', () => {
    const s = capturedScene('saved'), key = billy('Backend')
    s.layout.sizes = { [`${key}:collapsed`]: { width: 900, height: 2400 }, [`${key}:expanded`]: { width: 900, height: 2400 } }
    const f = mount(s), header = f.model.groups.find(g => g.key === 'birdbite::Backend')!
    expect(header.collapsed).toBe(true)
    const strip = collapsedGroupBox(header.x ?? 0, header.y, header.width) // 141: a compact container at header height
    expect(rectOf(f, `group:${key}`)).toEqual(strip)
    expect(rectOf(f, `collapsed:${key}`)).toEqual(strip)
  })

  it('expanding Backend happens in place: header fixed, members unfold below it inside the group, siblings make room, then collapse retains their slots', () => {
    const s = capturedScene('saved'), base = mount(s), key = billy('Backend')
    const opened = next(s, { options: { collapsedGroups: s.options.collapsedGroups!.filter(g => g !== 'birdbite::Backend') } })
    frame(opened); const after = frame(opened)
    const header = (f: Frame) => { const g = f.model.groups.find(g => g.key === 'birdbite::Backend')!; return [g.x, g.y] }
    expect(header(after)).toEqual(header(base))
    const box = rectOf(after, `group:${key}`), members = after.model.nodes.filter(n => n.kind === 'agent' && n.projectKey === 'birdbite' && n.agent?.group === 'Backend')
    expect(members.length).toBeGreaterThan(20)
    expect(members.filter(n => !inside(box, contentBox(n)) || contentBox(n).top < base.model.groups.find(g => g.key === 'birdbite::Backend')!.y + 36 - 4).map(n => n.id)).toEqual([])
    expect(inside(rectOf(after, `project:${headerLayoutKey('project', 'birdbite')}`), box)).toBe(true)
    // GAPS 23: siblings make way for the unfolding group (right or down, never resized) — as saved, this row of groups
    // closed up beside Backend's chip and reopens to its saved anchors; the collapse below restores every rect.
    const siblings = [...base.rects.keys()].filter(k => k.startsWith('group:') && k.includes('"birdbite::') && !k.includes('Backend'))
    for (const k of siblings) { const b = rectOf(base, k), a = rectOf(after, k); expect([a.right - a.left, a.bottom - a.top], `${k} keeps its size`).toEqual([b.right - b.left, b.bottom - b.top]); expect(a.left >= b.left && a.top >= b.top, `${k} only makes way`).toBe(true) }
    expect(layoutViolations(after, s.layout.sizes).siblingOverlaps).toEqual([])
    // The old comparison to the compact initial layout required unrelated
    // containers to move on collapse. Retain the room made by the human expansion.
    const closed = frame(next(opened, { options: { collapsedGroups: s.options.collapsedGroups } }))
    for (const [k, r] of after.rects) if (k.startsWith('project:') || siblings.includes(k)) expect(closed.rects.get(k), k).toEqual(r)
    expect(rectOf(closed, `group:${key}`)).toEqual(rectOf(base, `group:${key}`))
  })

  it('in "Fit content to container" an expanding group compresses into its bounds: every member drawn inside, none hidden', () => {
    const s = capturedScene('saved'), key = billy('Backend')
    const opened = next(s, { options: { collapsedGroups: s.options.collapsedGroups!.filter(g => g !== 'birdbite::Backend') } })
    const natural = mount(opened), members = natural.model.nodes.filter(n => n.kind === 'agent' && n.agent?.group === 'Backend' && n.projectKey === 'birdbite')
    const tree = homeLayoutTree(rawModel(opened), opened.layout), item = homeContainers(natural.model, opened.layout.sizes).find(c => c.key === key)!
    const fixed = reflowHomeContainer(rawModel(opened), opened.layout, tree, key, { right: item.right, bottom: item.top + 360 }).layout
    const reopened = withLayout(opened, fixed), f = mount(reopened)
    const { model, compression } = homeCompress(f.model, reopened.layout)
    const box = homeContainers(model, reopened.layout.sizes).find(c => c.key === key)!
    const shown = model.nodes.filter(n => n.kind === 'agent' && n.agent?.group === 'Backend' && n.projectKey === 'birdbite')
    expect(shown.map(n => n.id).sort()).toEqual(members.map(n => n.id).sort())
    expect(box.bottom - box.top).toBeCloseTo(fixed.sizes![`${key}:expanded`].height, 5) // the request, or the smallest compression if that is taller
    expect(box.bottom - box.top).toBeLessThan(item.bottom - item.top)
    expect(shown.filter(n => !inside(box, contentBox(n)))).toEqual([])
    // R-FLOOR (196): only unimportant members step down, and some did.
    expect(shown.some(n => (compression.get(nodeLayoutKey(n))?.scale ?? 1) < 1)).toBe(true)
    expect(shown.filter(n => compression.has(nodeLayoutKey(n))).every(n => !importantMember(n))).toBe(true)
    // Switching back to "Fit container to content" draws every member at full size again.
    const fitLayout = setHomeFitMode(rawModel(opened), fixed, key, 'fit-content'), fitted = mount(withLayout(opened, fitLayout))
    expect(homeCompress(fitted.model, fitLayout).compression.size).toBe(0)
  })
})

describe('drags on the captured fleet land exactly where dropped', () => {
  it('every card, group header and project header moves by the exact delta; nothing overlaps afterwards', () => {
    const s = capturedScene('arrivals'), base = mount(s), missed: string[] = []
    const targets = [
      ...base.model.nodes.filter(n => n.kind === 'agent').map(n => [`agent:${nodeLayoutKey(n)}`, nodeLayoutKey(n)] as const),
      ...base.model.groups.map(g => [`${g.kind}:${headerLayoutKey(g.kind, g.key)}`, headerLayoutKey(g.kind, g.key)] as const),
    ]
    for (const [rect, key] of targets) {
      const moved = drag({ ...s, layout: structuredClone(s.layout) }, base.model, key, { x: 60, y: 40 }), after = frame(moved)
      const a = base.rects.get(rect)!, b = after.rects.get(rect)
      if (!b || b.left - a.left !== 60 || b.top - a.top !== 40) missed.push(`${rect} ${b ? [b.left - a.left, b.top - a.top] : 'gone'}`)
      else if (layoutViolations(after, moved.layout.sizes).siblingOverlaps.length) missed.push(`${rect} overlaps after drop`)
    }
    expect(missed).toEqual([])
  })
})

describe('Reset layout', () => {
  const leadsAndBackend = () => {
    const leads = Array.from({ length: 6 }, (_, i) => agent(`lead-${i}`, 'birdbite', 'Lead', 'working'))
    const backend = Array.from({ length: 39 }, (_, i) => agent(`backend-${i}`, 'birdbite', 'Backend', 'idle'))
    const agents = [...leads, ...backend]
    return scene({ runs: [], agents, receipts: [], options: { collapsedGroups: ['birdbite::Backend'], recent: Object.fromEntries(agents.map(a => [a.tabId!, Date.now() - 60_000])) } })
  }
  it('first load sizes the project from what is visible: the collapsed 39-agent group adds only its header', () => {
    const s = leadsAndBackend(), f = mount(s), project = rectOf(f, `project:${headerLayoutKey('project', 'birdbite')}`)
    const leadership = rectOf(f, `group:${headerLayoutKey('group', 'birdbite::@leadership')}`), collapsed = rectOf(f, `group:${billy('Backend')}`)
    expect(collapsed.bottom - collapsed.top).toBe(44)
    expect(project.bottom - Math.max(leadership.bottom, collapsed.bottom)).toBeLessThanOrEqual(16)
    expect(collapsed.top - leadership.bottom).toBeLessThanOrEqual(96)
  })
  it('a project with 6 leads and a collapsed 39-agent group is as tall as its leads, the collapsed header and padding', () => {
    const s = leadsAndBackend()
    mount(s)
    const reset = resetHomeLayout(rawModel(s), { x: 0, y: 0, zoom: 1 }, { width: 1512, height: 860 })
    const f = mount(withLayout(s, reset)), project = rectOf(f, `project:${headerLayoutKey('project', 'birdbite')}`)
    const leadership = rectOf(f, `group:${headerLayoutKey('group', 'birdbite::@leadership')}`), collapsed = rectOf(f, `group:${billy('Backend')}`)
    expect(collapsed.bottom - collapsed.top).toBe(44)
    const content = Math.max(leadership.bottom, collapsed.bottom) - Math.min(leadership.top, collapsed.top)
    // Header strip (86) above the content, padding around it; founder.138 drew ~3,000 px of blank for the hidden 39.
    expect(project.bottom - project.top).toBeLessThanOrEqual(content + 86 + 64)
    expect(layoutViolations(f).siblingOverlaps).toEqual([])
    expect(Object.values(reset.positions).some(p => p.manual)).toBe(false)
    expect(reset.viewport).toEqual({ x: 0, y: 0, zoom: 1 })
  })

  it('packs projects for the viewport shape instead of one tall column', () => {
    const s = capturedScene('arrivals'); mount(s)
    const f = mount(withLayout(s, resetHomeLayout(rawModel(s), s.layout.viewport, { width: 1512, height: 860 })))
    const projects = homeContainers(f.model, undefined).filter(c => c.kind === 'project')
    const width = Math.max(...projects.map(p => p.right)) - Math.min(...projects.map(p => p.left)), height = Math.max(...projects.map(p => p.bottom)) - Math.min(...projects.map(p => p.top))
    expect(width / height).toBeGreaterThan(.8)
    expect(layoutViolations(f).siblingOverlaps).toEqual([])
    expect(Math.max(...layoutViolations(f).blank.map(b => b.gap))).toBeLessThanOrEqual(320)
  })
})

describe('resize on the captured layout (pointer)', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
  const mountMap = (layout: HomeLayout, collapsed: string[]) => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const s = capturedScene('saved')
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ ...layout, viewport: { x: 0, y: 0, zoom: 1 } }))
    localStorage.setItem('home-collapsed-groups', JSON.stringify(collapsed))
    render(<HomeActivityMap runs={[]} agents={s.agents} receipts={[]} recent={s.options.recent} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
    return screen.getByLabelText('Workspace activity map')
  }
  const drawn = (key: string) => { const e = document.querySelector(`.home-container-boundary[data-container-key='${key}']`)!; return ['x', 'y', 'width', 'height'].map(a => Number(e.getAttribute(a))) }
  const grip = (key: string) => document.querySelector(`[data-home-resize][data-layout-key='${key}']`)!

  it('pointer-down on a grip with no movement changes nothing; a small drag follows the pointer exactly; a width-only drag keeps the height', () => {
    const s = capturedScene('saved'), svg = mountMap(s.layout, ['birdbite::Backend'])
    const key = billy('Ops'), before = drawn(key), writes = vi.spyOn(localStorage, 'setItem')
    fireEvent.pointerDown(grip(key), { pointerId: 1, button: 0, clientX: 500, clientY: 500 })
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 502, clientY: 501 })
    expect(drawn(key)).toEqual(before)
    fireEvent.pointerUp(svg, { pointerId: 1, clientX: 502, clientY: 501 })
    expect(drawn(key)).toEqual(before); expect(writes).not.toHaveBeenCalledWith(HOME_LAYOUT_KEY, expect.anything())
    fireEvent.pointerDown(grip(key), { pointerId: 2, button: 0, clientX: 500, clientY: 500 })
    fireEvent.pointerMove(svg, { pointerId: 2, clientX: 540, clientY: 530 })
    const grown = drawn(key)
    expect([grown[0], grown[1], grown[2] - before[2], grown[3] - before[3]]).toEqual([before[0], before[1], 40, 30])
    fireEvent.pointerUp(svg, { pointerId: 2, clientX: 540, clientY: 530 })
    expect(writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY)).toHaveLength(1)
    fireEvent.pointerDown(grip(key), { pointerId: 3, button: 0, clientX: 500, clientY: 500 })
    fireEvent.pointerMove(svg, { pointerId: 3, clientX: 560, clientY: 500 })
    expect(drawn(key)[3]).toBe(grown[3])
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(drawn(key)).toEqual(grown)
  })
})
