/** 458 (founder 22 Oct, release312: "Arranging still sucks … I can't move the lower ones up", "I can't resize it smaller and it
 *  got very vertical"). PM rulings, on his layout's shape (12 projects, ~90 agents, one tall project he placed by hand):
 *  1. Arrange never leaves a gap larger than one row: what it keeps is packed around (a free-rectangle search, not a shelf).
 *  2. Arrange keeps a project only when the human placed it in this session or pinned it; an old `manual` flag is history.
 *  3. A project dropped onto another lands where dropped; the neighbours make way (a pinned one does not).
 *  4. Every frame can shrink to its content, and content hangs from the header. Width is never an implicit constraint. */
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { arrangeHome, HOME_LAYOUT_KEY, headerLayoutKey, loadLayout, readLayout, type HomeLayout } from './home-layout'
import { homeCompress } from './home-compress'
import { homeContainers } from './home-containers'
import { arrangeHomeLayout, autoArrange, homeLayoutTree, PROJECT_VOID_TRADE, reflowHomeContainer, translateHomeLayout, type LayoutItem } from './home-layout-engine'
import { agent, mount, rawModel, scene, type Scene } from './home-layout-invariants.fixtures'
import { __resetSessionPlacements, placedThisSession } from './home/project-position'
import { PINS_KEY, publishHomeConstraints, useHomeConstraints } from './home/constraints-store'
import { LayoutItems } from './HomeLayoutMenu'
import { HomeActivityMap } from './HomeActivityMap'
import { useHomeLayout } from './useHomeLayout'
import { captured266c } from './home-captured-266c.data'
import { TREE_GAPS } from './home-tree-metrics'

const AREA = { width: 1600, height: 1000 }
const P = (id: string) => headerLayoutKey('project', id)
beforeEach(() => { __resetSessionPlacements(); publishHomeConstraints({ pinned: [], locked: [] }) })
afterEach(() => { cleanup(); localStorage.clear(); __resetSessionPlacements(); publishHomeConstraints({ pinned: [], locked: [] }) })

/** His shape: BirdBite (24 agents in 7 groups) and Workspace (34 in 5) tall, ten small projects, 91 agents in all. */
function fleet(): Scene {
  const spec: Array<[string, Record<string, number>]> = [
    ['birdbite', { Lead: 5, Testing: 3, Research: 4, Ops: 2, Backend: 4, Frontend: 3, Infra: 3 }],
    ['workspace', { Lead: 4, Backend: 10, Frontend: 8, Testing: 8, Docs: 4 }],
    ['morning', { Ops: 1 }], ['pequals', { Research: 1 }], ['prime', { Research: 1 }], ['labs', { Lead: 1 }], ['lograven', { Lead: 2 }],
    ['marketing', { Lead: 1 }], ['roboshop', { Lead: 2, Frontend: 3, Backend: 3 }], ['core', { Backend: 3 }], ['buster', { Testing: 2 }], ['domorbit', { Lead: 1, Backend: 2 }],
  ]
  const agents = spec.flatMap(([p, groups]) => Object.entries(groups).flatMap(([g, n]) => Array.from({ length: n }, (_, i) => agent(`${p}-${g}-${i}`, p, g, i % 3 ? 'working' : 'awaiting'))))
  return scene({ runs: [], agents, receipts: [], options: { layoutWidth: AREA.width } })
}
const arranged = (s: Scene) => { s.layout = arrangeHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree' }).layout; mount(s); return s }
const projectBoxes = (s: Scene) => new Map(homeContainers(homeCompress(arrangeHome(rawModel(s), s.layout), s.layout).model, s.layout.sizes).filter(c => c.kind === 'project').map(c => [c.key, c]))
const move = (s: Scene, id: string, d: { x: number; y: number }) => { s.layout = translateHomeLayout(s.layout, homeLayoutTree(rawModel(s), s.layout), [P(id)], d); mount(s) }
/** The saved document round-tripped, as an app restart reads it. */
const restart = (s: Scene) => { s.layout = readLayout(JSON.stringify(s.layout)); mount(s) }
/** Arrange through the real hook (the toolbar's path), on the scene's saved layout. */
function arrangeThroughHook(s: Scene): Scene & { message?: string } {
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
  const raw = rawModel(s), { result } = renderHook(() => useHomeLayout(raw, true))
  act(() => result.current.autoArrange(AREA))
  const after = { ...s, layout: loadLayout(), message: result.current.lastAction?.message }; mount(after)
  return after
}
const result458 = (s: { message?: string }) => s.message ?? ''
/** Ruling 1, measured: every project that Arrange placed has, straight above it, either another box within one row gap or
 *  the top of the map. (Holes only a kept project explains are not counted: a kept project is not one that was placed.) */
function holes(s: Scene, kept: string[] = []): string[] {
  const boxes = [...projectBoxes(s)], top = Math.min(...boxes.map(([, b]) => b.top)), out: string[] = []
  for (const [key, b] of boxes) {
    if (kept.includes(key)) continue
    const above = boxes.filter(([k, o]) => k !== key && o.left < b.right && b.left < o.right && o.bottom <= b.top + 1)
    const ref = above.length ? Math.max(...above.map(([, o]) => o.bottom)) : top
    if (b.top - ref > TREE_GAPS.rootGap + 2) out.push(`${key} ${Math.round(b.top - ref)} px under what is above it`)
  }
  return out
}

describe('ruling 2: what Arrange keeps', () => {
  it('a project dragged in an earlier session (its saved `manual` flag) is re-packed, and no gap is left (the 800 px band)', () => {
    const s = arranged(fleet())
    move(s, 'birdbite', { x: -900, y: 800 })
    restart(s)
    expect(s.layout.positions[P('birdbite')].manual, 'the old drag is saved as hand-placed').toBe(true)
    const after = arrangeThroughHook(s)
    expect(after.layout.positions[P('birdbite')].manual, 'Arrange released the stale flag').not.toBe(true)
    expect(holes(after), 'and packed it with the rest: no gap').toEqual([])
    expect(result458(after)).not.toMatch(/hand-placed project/)
  })
  it('a project dragged in THIS session stays where it was put; the others pack around it with no gap above or beside it', () => {
    const s = arranged(fleet())
    move(s, 'birdbite', { x: -900, y: 800 }); placedThisSession([P('birdbite')])
    const at = { ...s.layout.positions[P('birdbite')] }
    const after = arrangeThroughHook(s)
    const e = after.layout.positions[P('birdbite')]
    expect([e.x, e.y]).toEqual([at.x, at.y])
    expect(holes(after, [P('birdbite')])).toEqual([])
    // Something fills the room above it (the shelf left all of it empty and dropped Workspace under it).
    const boxes = projectBoxes(after), bb = boxes.get(P('birdbite'))!
    expect([...boxes].some(([k, b]) => k !== P('birdbite') && b.bottom <= bb.top && b.left < bb.right && bb.left < b.right)).toBe(true)
  })
  it('a pinned project is kept across a restart; the pin is saved and shown as one store', () => {
    const s = arranged(fleet())
    move(s, 'core', { x: 0, y: 1500 }); restart(s)
    publishHomeConstraints({ pinned: ['project:core'] })
    expect(JSON.parse(localStorage.getItem(PINS_KEY) ?? '[]')).toEqual(['project:core'])
    const y0 = s.layout.positions[P('core')].y
    const after = arrangeThroughHook(s)
    expect(after.layout.positions[P('core')].y).toBeCloseTo(y0, 3)
    expect(holes(after, [P('core')])).toEqual([])
  })
})

describe('r3 (founder on card v2: "even projects should be more properly packed")', () => {
  it('a group dragged in an earlier session is re-packed inside its project too; one dragged this session is kept', () => {
    const s = arranged(fleet())
    const G = Object.keys(s.layout.positions).find(k => k.startsWith('header:["group","workspace::Docs'))!, H = Object.keys(s.layout.positions).find(k => k.startsWith('header:["group","birdbite::Ops'))!
    s.layout = translateHomeLayout(s.layout, homeLayoutTree(rawModel(s), s.layout), [G], { x: 0, y: 900 }); mount(s)
    s.layout = translateHomeLayout(s.layout, homeLayoutTree(rawModel(s), s.layout), [H], { x: 0, y: 900 }); mount(s)
    restart(s); placedThisSession([H])
    expect(s.layout.positions[G].manual).toBe(true)
    const g0 = s.layout.positions[G].y, h0 = { ...s.layout.positions[H] }
    const after = arrangeThroughHook(s)
    expect(after.layout.positions[G].manual, 'the old drag is released').not.toBe(true)
    expect(after.layout.positions[G].y, 'and the group packed back up').toBeLessThan(g0 - 600)
    expect(after.layout.positions[H].manual, 'the this-session drag is kept').toBe(true)
    void h0
  })
})

describe('s2 tight packing (PM ruling on the founder\'s card v2 answer)', () => {
  const area = (r: { left: number; top: number; right: number; bottom: number }) => (r.right - r.left) * (r.bottom - r.top)
  const drawn = (s: Scene) => { const m = homeCompress(arrangeHome(rawModel(s), s.layout), s.layout).model; return { m, cs: homeContainers(m, s.layout.sizes) } }
  const fresh = () => arrangeThroughHook(arranged(fleet()))
  it('every project with several groups fills at least 70 % of its frame', () => {
    const { cs } = drawn(fresh())
    for (const p of cs.filter(c => c.kind === 'project')) {
      const groups = cs.filter(c => c.kind === 'group' && c.projectKey === p.projectKey)
      if (groups.length < 2) continue
      // A2 fix 2 (brief: "score shape first, void second"; founder on card c1b1da0b): a project may give up to
      // PROJECT_VOID_TRADE of its frame to keep a landscape shape instead of a column (`consider`, home-layout-engine).
      const fill = groups.reduce((n, g) => n + area(g), 0) / area(p), landscape = p.right - p.left >= p.bottom - p.top
      expect(fill >= .7 || landscape && fill >= .7 - PROJECT_VOID_TRADE, `${p.key}: fill ${fill.toFixed(3)}, ${Math.round(p.right - p.left)} × ${Math.round(p.bottom - p.top)}`).toBe(true)
    }
  })
  it('on a landscape screen the map is landscape and fills its bounding box (no lone frame beside empty map)', () => {
    const { cs } = drawn(fresh()), ps = cs.filter(c => c.kind === 'project')
    const box = { left: Math.min(...ps.map(p => p.left)), top: Math.min(...ps.map(p => p.top)), right: Math.max(...ps.map(p => p.right)), bottom: Math.max(...ps.map(p => p.bottom)) }
    expect((box.right - box.left) / (box.bottom - box.top)).toBeGreaterThan(1)
    expect(ps.reduce((n, p) => n + area(p), 0) / area(box)).toBeGreaterThanOrEqual(.8)
  })
  it('his real layout (anonymised capture): its projects are wider than one Mid screen, and the map still fills a landscape screen (was 1656 × 2810)', () => {
    const { layout, membership, projects } = captured266c
    const agents = membership.map(([key, project, group], i) => agent(JSON.parse(key.slice('node:'.length))[1], project, (layout.positions[key]?.parents ?? []).some(p => p.includes('::@leadership')) ? 'Lead' : group || null, i % 3 ? 'idle' : 'working', { title: `Agent ${i}`, projectName: projects[project] ?? project }))
    const real = scene({ runs: [], agents, receipts: [], options: { layoutWidth: 1272 }, layout: readLayout(JSON.stringify(layout)) }); mount(real)
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(real.layout))
    const raw = rawModel(real), { result } = renderHook(() => useHomeLayout(raw, true))
    act(() => result.current.autoArrange({ width: 1272, height: 845 }))
    const after = { ...real, layout: loadLayout() }; mount(after)
    const ps = drawn(after).cs.filter(c => c.kind === 'project')
    expect((Math.max(...ps.map(p => p.right)) - Math.min(...ps.map(p => p.left))) / (Math.max(...ps.map(p => p.bottom)) - Math.min(...ps.map(p => p.top)))).toBeGreaterThan(1)
  })
  it('inside a project no group floats below a gap: each sits under the leads band, or one gap under a group in its column', () => {
    const { cs } = drawn(fresh())
    for (const p of cs.filter(c => c.kind === 'project')) {
      const groups = cs.filter(c => c.kind === 'group' && c.projectKey === p.projectKey), top = Math.min(...groups.map(g => g.top))
      for (const g of groups) {
        const above = groups.filter(o => o !== g && o.left < g.right && g.left < o.right && o.bottom <= g.top + 1)
        const ref = above.length ? Math.max(...above.map(o => o.bottom)) : top
        expect(g.top - ref, `${g.key} in ${p.key}`).toBeLessThanOrEqual(TREE_GAPS.bandGap + TREE_GAPS.groupGap + 2)
      }
    }
  })
  it('a group\'s width follows its card count: from 5 cards at least ⌈√n⌉ across (Workspace Backend 10 → ≥ 4, Frontend 8 → ≥ 3)', () => {
    const { m } = drawn(fresh())
    const byGroup = new Map<string, number[]>()
    for (const n of m.nodes) if (n.kind === 'agent' && !n.leadership && n.agent?.group) { const k = `${n.projectKey}::${n.agent.group}`; byGroup.set(k, [...(byGroup.get(k) ?? []), Math.round(n.x)]) }
    for (const [k, xs] of byGroup) if (xs.length >= 5) expect(new Set(xs).size, k).toBeGreaterThanOrEqual(Math.ceil(Math.sqrt(xs.length)))
  })
})

describe('ruling 1: the root packing around what is kept (engine)', () => {
  const r = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h })
  const project = (key: string, rect: ReturnType<typeof r>, pinned = false): LayoutItem => ({ key, kind: 'project', rect, head: { ...rect, bottom: rect.top + 20 }, pinned, children: [] })
  it('s2: projects wider than one Mid screen still fill a landscape screen (the Mid-width bound only counts when the fleet could fit it)', () => {
    // Boxes of a project's drawn size (an engine project without children would measure as its header strip).
    const items: LayoutItem[] = Array.from({ length: 6 }, (_, i) => ({ key: `node:["pane","p${i}"]`, kind: 'agent', rect: r(0, i * 900, 1500, 800) }))
    const out = autoArrange({ items }, { width: 1272, height: 845 }, { mode: 'tree', origin: { x: 0, y: 0 } }).placements
    const rs = items.map(p => out[p.key].rect)
    expect((Math.max(...rs.map(q => q.right)) - Math.min(...rs.map(q => q.left))) / (Math.max(...rs.map(q => q.bottom)) - Math.min(...rs.map(q => q.top)))).toBeGreaterThan(1)
  })
  it('a kept project in the middle of the first row: the boxes fill the room above, beside and under it', () => {
    const kept = project('kept', r(500, 800, 600, 700), true)
    const tall = project('tall', r(0, 2000, 1400, 1100)), small = Array.from({ length: 8 }, (_, i) => project(`s${i}`, r(0, 3200 + i * 300, 300, 210)))
    const out = autoArrange({ items: [kept, tall, ...small] }, AREA, { mode: 'tree', origin: { x: 0, y: 0 } }).placements
    expect(out.kept.rect).toEqual(kept.rect)
    // Nothing is placed lower than it must: each box sits at the top or one gap under a box in its column.
    const placed = Object.entries(out).filter(([k]) => k !== 'kept').map(([, p]) => p.rect), all = [...placed, kept.rect]
    for (const b of placed) {
      const above = all.filter(o => o !== b && o.left < b.right && b.left < o.right && o.bottom <= b.top + 1e-6)
      expect(b.top - (above.length ? Math.max(...above.map(o => o.bottom)) : 0)).toBeLessThanOrEqual(TREE_GAPS.rootGap + 1e-6)
    }
  })
})

describe('ruling 3: a project dropped onto another', () => {
  function mountedHook(s: Scene) {
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
    const raw = rawModel(s), hook = renderHook(() => useHomeLayout(raw, true))
    return hook.result
  }
  it('lands where it was dropped and the neighbour it covers makes way along the drag; the readout and the toast name it', () => {
    const s = arranged(fleet()), boxes = projectBoxes(s)
    const [a, b] = [...boxes.values()].filter(c => c.key !== P('birdbite')).sort((x, y) => x.top - y.top || x.left - y.left)
    const result = mountedHook(s)
    act(() => result.current.selectContainer(a.key))
    const want = { x: b.left - a.left, y: b.top - a.top }
    act(() => { result.current.nudge(want.x, want.y) })
    const after = { ...s, layout: loadLayout() }; mount(after)
    const now = projectBoxes(after), na = now.get(a.key)!, nb = now.get(b.key)!
    expect([Math.round(na.left - a.left), Math.round(na.top - a.top)], 'the dropped project is where it was put').toEqual([Math.round(want.x), Math.round(want.y)])
    expect(na.left < nb.right && nb.left < na.right && na.top < nb.bottom && nb.top < na.bottom, 'the neighbour made way').toBe(false)
    expect(result.current.lastAction?.message).toMatch(/to make room/)
  })
  it('a pinned neighbour never moves: the drop lands clear of it', () => {
    const s = arranged(fleet()), boxes = projectBoxes(s)
    const [a, b] = [...boxes.values()].filter(c => c.key !== P('birdbite')).sort((x, y) => x.top - y.top || x.left - y.left)
    publishHomeConstraints({ pinned: [`project:${JSON.parse(b.key.slice('header:'.length))[1]}`] })
    const result = mountedHook(s)
    act(() => result.current.selectContainer(a.key))
    act(() => { result.current.nudge(b.left - a.left, b.top - a.top) })
    const after = { ...s, layout: loadLayout() }; mount(after)
    const nb = projectBoxes(after).get(b.key)!
    expect([nb.left, nb.top]).toEqual([b.left, b.top])
  })
})

describe('ruling 4: every frame shrinks to its content, which hangs from the header', () => {
  const lead = (s: Scene) => homeContainers(homeCompress(arrangeHome(rawModel(s), s.layout), s.layout).model, s.layout.sizes).find(c => c.kind === 'group' && c.key.includes('"mkt::'))!
  function marketing(): Scene {
    const s = scene({ runs: [], agents: [agent('uma', 'mkt', 'Lead'), agent('o1', 'other', 'Ops')], receipts: [], options: { layoutWidth: AREA.width } })
    mount(s); return arranged(s)
  }
  it('HomeroomMarketing (founder-screenshot-2): a saved floor that reached 900 px above the header no longer hangs the frame there', () => {
    const s = marketing(), natural = projectBoxes(s).get(P('mkt'))!
    // The stored picture of his frame: drawn 900 px above its header (the floor's `above`), its one card at the bottom.
    s.layout = { ...s.layout, geometry: { ...s.layout.geometry!, floors: { [P('mkt')]: { width: 270, height: 200, above: 900 } }, edits: '' } } as HomeLayout
    mount(s)
    const box = projectBoxes(s).get(P('mkt'))!, g = lead(s)
    expect(box.top, 'the frame starts at its header').toBeCloseTo(natural.top, 0)
    expect(g.top - box.top, 'its content hangs under the header').toBeLessThan(60)
  })
  it('Codex F3: a lone group left 1,600 px under its header: resizing the project smaller lifts it, and the frame shrinks to it', () => {
    const s = marketing(), natural = projectBoxes(s).get(P('mkt'))!, g0 = lead(s)
    const G = headerLayoutKey('group', 'mkt::Lead'), key = Object.keys(s.layout.positions).find(k => k.startsWith('header:["group","mkt::'))!
    s.layout = translateHomeLayout(s.layout, homeLayoutTree(rawModel(s), s.layout), [key ?? G], { x: 0, y: 1600 }); mount(s)
    const tall = projectBoxes(s).get(P('mkt'))!
    expect(tall.bottom - tall.top).toBeGreaterThan(1600)
    const r = reflowHomeContainer(rawModel(s), s.layout, homeLayoutTree(rawModel(s), s.layout), P('mkt'), { right: tall.left + 100, bottom: tall.top + 100 })
    s.layout = r.layout; mount(s)
    const box = projectBoxes(s).get(P('mkt'))!, g = lead(s)
    expect(box.bottom - box.top, 'as small as its content').toBeLessThanOrEqual(natural.bottom - natural.top + 1)
    expect(g.top, 'the group is back under the header').toBeCloseTo(g0.top, 0)
  })
})

describe('Codex F5: a width is never an implicit constraint', () => {
  it('a narrow project placed this session re-packs wider than its old column on Arrange', () => {
    const s = arranged(fleet())
    // Squeeze Workspace into a 264-wide column by hand-sizing nothing: just its old narrow arrangement, then a drag.
    const narrow = arrangeHomeLayout(rawModel(s), s.layout, { width: 300, height: 4000 }, { mode: 'tree' }).layout
    s.layout = narrow; mount(s)
    const w0 = (b => b.right - b.left)(projectBoxes(s).get(P('workspace'))!)
    move(s, 'workspace', { x: 3000, y: 0 }); placedThisSession([P('workspace')])
    const after = arrangeThroughHook(s), w1 = (b => b.right - b.left)(projectBoxes(after).get(P('workspace'))!)
    expect(w1).toBeGreaterThan(w0 + 100)
  })
})

describe('ruling 2: the pin is visible on the frame and toggled from the Layout menu', () => {
  it('Layout ▸ "Pin <project> in place" pins the selected project (saved), and "Unpin" releases it', () => {
    const layout = { autoArrange: () => {}, arrangement: undefined, undoArrange: () => {}, selectedKeys: new Set([P('core')]), fitMode: () => 'fit-content' as const, setFitMode: () => {} }
    const view = render(<LayoutItems layout={layout} area={AREA} containers={[{ key: P('core'), title: 'Core', kind: 'project' }]} onDone={() => {}} />)
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Pin Core in place' }))
    expect(useHomeConstraints.getState().pinned.has('project:core')).toBe(true)
    expect(JSON.parse(localStorage.getItem(PINS_KEY) ?? '[]')).toEqual(['project:core'])
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Unpin Core' }))
    expect(useHomeConstraints.getState().pinned.has('project:core')).toBe(false)
    view.unmount()
  })
  it.each([[false, 'Pin Core in place', true], [true, 'Unpin Core', false]] as const)('r1 review: a LOCKED project (pinned %s) offers "%s"; it toggles the pin only, the lock stays', (pinnedBefore, label, pinnedAfter) => {
    publishHomeConstraints({ locked: ['project:core'], pinned: pinnedBefore ? ['project:core'] : [] })
    const layout = { autoArrange: () => {}, arrangement: undefined, undoArrange: () => {}, selectedKeys: new Set([P('core')]), fitMode: () => 'fit-content' as const, setFitMode: () => {} }
    const view = render(<LayoutItems layout={layout} area={AREA} containers={[{ key: P('core'), title: 'Core', kind: 'project' }]} onDone={() => {}} />)
    const item = screen.getByRole('menuitemcheckbox', { name: label })
    expect(item.getAttribute('aria-checked')).toBe(String(pinnedBefore))
    fireEvent.click(item)
    expect(useHomeConstraints.getState().pinned.has('project:core'), 'the pin').toBe(pinnedAfter)
    expect(useHomeConstraints.getState().locked.has('project:core'), 'the lock').toBe(true)
    expect(JSON.parse(localStorage.getItem(PINS_KEY) ?? '[]')).toEqual(pinnedAfter ? ['project:core'] : [])
    view.unmount()
  })
  it('the real map draws a pin on a pinned project\'s frame; clicking it unpins', () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    publishHomeConstraints({ pinned: ['project:core'] })
    const s = fleet()
    render(<HomeActivityMap runs={[]} agents={s.agents} receipts={[]} query="" now={Date.now()} onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
    const pins = [...document.querySelectorAll('.home-project-pin')]
    expect(pins.map(p => p.getAttribute('aria-label'))).toEqual(['Core is pinned: Arrange keeps it here. Unpin'])
    fireEvent.click(pins[0])
    expect(useHomeConstraints.getState().pinned.has('project:core')).toBe(false)
    expect(document.querySelector('.home-project-pin')).toBeNull()
    vi.restoreAllMocks(); vi.unstubAllGlobals()
  })
})
