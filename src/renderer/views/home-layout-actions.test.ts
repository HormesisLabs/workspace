/** Home layout actions (founder.137 A5): Auto-arrange, fit modes and resize (founder.141: resize stores the size and
 *  cards compress in place; nothing reflows or hides), on the invariant-harness fleets and the pipeline HomeActivityMap renders. */
import { beforeEach, describe, expect, it } from 'vitest'
import { arrangeHome, headerLayoutKey, loadLayout, nodeLayoutKey, readLayout, saveLayout, type HomeLayout } from './home-layout'
import { captured140 } from './home-captured-140.data'
import { COMPRESS_MIN_SCALE, arrangeHomeLayout, compressLod, fitModeOf, homeCompress, homeLayoutTree, reflowHomeContainer, selectItems, setHomeFitMode, type LayoutItem } from './home-layout-engine'
import { homeContainers } from './home-containers'
import { CHIP_SCALE, importantMember } from './home-compress'
import { GROUP_HUG_MIN_RIGHT, contentBox, inlineSelectionModel, type Rect } from './home-traffic'
import type { HomeMapModel } from './home-map-model'
import { agent, birdBite, describe_, diff, drag, fortyAgents, mount, NOW, overlaps, rawModel, scene, sixProjects, anchorSixProjects, type Frame, type Scene } from './home-layout-invariants.fixtures'

const VIEWPORTS = [['full 1600×900', 1600, 900], ['docked 749×900', 749, 900], ['tall 700×1400', 700, 1400]] as const
const FLEETS: Array<[string, () => Scene]> = [
  ['BirdBite-like with Content collapsed', () => { const s = birdBite(); s.options.collapsedGroups = ['birdbite::Content']; return s }],
  ['40 agents with Docs collapsed', () => { const s = fortyAgents(); s.options.collapsedGroups = ['forge::Docs']; return s }],
  ['6 projects, runs, 3 collapsed groups, manual anchors', () => anchorSixProjects(sixProjects())],
]
beforeEach(() => localStorage.clear())

const withLayout = (s: Scene, layout: HomeLayout): Scene => ({ ...s, layout })
const inside = (outer: Rect, inner: Rect) => inner.left >= outer.left && inner.top >= outer.top && inner.right <= outer.right && inner.bottom <= outer.bottom
/** Drawn soundness: projects apart; inside each project its groups and top-level runs apart; no two cards overlap. */
function expectSound(f: Frame) {
  const all = [...f.rects]
  const hits = [...overlaps(all.filter(([k]) => k.startsWith('project:'))), ...overlaps(all.filter(([k]) => /^(agent|card|node|collapsed):/.test(k)))]
  for (const p of f.model.groups.filter(g => g.kind === 'project')) {
    const topRuns = f.model.nodes.filter(n => n.kind === 'run' && n.projectKey === p.key && !f.model.nodes.some(v => v.id === n.parentCard)).map(n => `run:${nodeLayoutKey(n)}`)
    const groups = f.model.groups.filter(g => g.kind === 'group' && g.projectKey === p.key).map(g => `group:${headerLayoutKey('group', g.key)}`)
    hits.push(...overlaps(all.filter(([k]) => topRuns.includes(k) || groups.includes(k))))
  }
  expect(hits, hits.map(h => h.join(' ∩ ')).join('\n')).toEqual([])
}
const columns = (model: HomeMapModel, group: string) => new Set(model.nodes.filter(n => n.kind === 'agent' && `${n.projectKey}::${n.agent?.group}` === group).map(n => n.x)).size
/** What useHomeLayout hands HomeActivityMap: arrangement, then display compression; plus the drawn containers. */
function render(s: Scene) { const shown = homeCompress(arrangeHome(rawModel(s), s.layout), s.layout), model = inlineSelectionModel(shown.model); return { ...shown, model, containers: homeContainers(model, s.layout.sizes) } }

describe('Auto-arrange', () => {
  for (const [fleet, build] of FLEETS) for (const [name, width, height] of VIEWPORTS) {
    it(`${fleet} at ${name}: one write, re-render lands on the plan, no overlaps, idempotent, exact undo, expanding afterwards stays sound`, () => {
      const s = build(), base = mount(s), before = structuredClone(s.layout)
      // GAPS 23: the tree is the mode the app writes (Reset / Auto-arrange) and the one the canvas compacts to.
      const tree = homeLayoutTree(rawModel(s), s.layout), { layout, result } = arrangeHomeLayout(rawModel(s), s.layout, { width, height }, { mode: 'tree' })
      expect(result.conflicts).toEqual([])
      const arranged = withLayout(s, layout), after = mount(arranged)
      // Every visible anchor is drawn exactly where the engine planned it.
      const planned = new Map<string, { x: number; y: number }>()
      const visit = (items: LayoutItem[]) => { for (const i of items) { if (!i.hidden && i.anchor) planned.set(i.key, { x: i.anchor.x + result.placements[i.key].dx, y: i.anchor.y + result.placements[i.key].dy }); visit(i.children ?? []) } }
      visit(tree.items)
      const drawn = new Map([...after.model.nodes.filter(n => n.kind !== 'group').map(n => [nodeLayoutKey(n), { x: n.x, y: n.y }] as const), ...after.model.groups.map(g => [headerLayoutKey(g.kind, g.key), { x: g.x ?? 0, y: g.y }] as const)])
      const missed = [...planned].filter(([k, p]) => drawn.has(k) && (Math.abs(drawn.get(k)!.x - p.x) > 1e-6 || Math.abs(drawn.get(k)!.y - p.y) > 1e-6)).map(([k]) => k)
      expect(missed).toEqual([])
      expect([...drawn.keys()].filter(k => !planned.has(k))).toEqual([])
      expectSound(after)
      expect(Object.values(layout.positions).filter(p => p.manual).length).toBe(Object.values(before.positions).filter(p => p.manual).length)
      // A second Auto-arrange is a no-op.
      const again = arrangeHomeLayout(rawModel(arranged), arranged.layout, { width, height }, { mode: 'tree' }).layout
      expect(describe_(diff(after, mount(withLayout(s, again))).changed)).toBe('')
      // Undo restores every rect exactly.
      expect(describe_(diff(base, mount(withLayout(s, before))).changed)).toBe('')
      // Collapsed groups kept their expanded room: opening them draws no overlaps.
      expectSound(mount({ ...arranged, options: { ...arranged.options, collapsedGroups: [] } }))
    })
  }

  it('makes the BirdBite Marketing group less vertical', () => {
    const s = birdBite(), base = mount(s), key = `group:${headerLayoutKey('group', 'birdbite::Marketing')}`
    const after = mount(withLayout(s, arrangeHomeLayout(rawModel(s), s.layout, { width: 1600, height: 900 }).layout))
    const aspect = (r: Rect) => (r.right - r.left) / (r.bottom - r.top)
    expect(columns(base.model, 'birdbite::Marketing')).toBe(2)
    expect(columns(after.model, 'birdbite::Marketing')).toBeGreaterThan(2)
    expect(aspect(after.rects.get(key)!)).toBeGreaterThan(aspect(base.rects.get(key)!) * 2)
  })
})

describe('Fit modes', () => {
  const marketing = headerLayoutKey('group', 'birdbite::Marketing'), project = headerLayoutKey('project', 'birdbite')

  it('persist across reload and redraw identically', () => {
    const s = birdBite(); mount(s)
    let layout = setHomeFitMode(rawModel(s), s.layout, marketing, 'content-to-container')
    layout = setHomeFitMode(rawModel(s), layout, project, 'fit-content')
    const drawn = mount(withLayout(s, layout))
    expect(saveLayout(layout)).toBe(true)
    const reloaded = loadLayout()
    expect([fitModeOf(reloaded, marketing), fitModeOf(reloaded, project), fitModeOf(reloaded, headerLayoutKey('group', 'birdbite::Content'))]).toEqual(['content-to-container', 'fit-content', 'fit-content'])
    expect(reloaded.sizes?.[`${marketing}:expanded`]).toEqual(layout.sizes?.[`${marketing}:expanded`])
    expect(describe_(diff(drawn, mount(withLayout(s, reloaded))).changed)).toBe('')
  })

  it('fit-content drops saved bounds so the container follows its visible children again', () => {
    const s = birdBite(), tree = homeLayoutTree(rawModel(s), s.layout), rect = selectItems(tree, [marketing])[0].rect
    const grown = reflowHomeContainer(rawModel(s), s.layout, tree, marketing, { right: rect.right + 900, bottom: rect.bottom }).layout
    const fitted = setHomeFitMode(rawModel(s), grown, marketing, 'fit-content')
    expect(fitted.sizes?.[`${marketing}:expanded`]).toBeUndefined()
    const f = mount(withLayout(s, fitted)), box = f.rects.get(`group:${marketing}`)!
    const cards = f.model.nodes.filter(n => n.kind === 'agent' && n.agent?.group === 'Marketing').map(contentBox)
    const header = f.model.groups.find(g => g.key === 'birdbite::Marketing')!
    // GAPS 23: the container hugs its cards (8 px, the tree's card pad) — never its layout column.
    expect(box.right).toBe(Math.max(box.left + 240, ...cards.map(c => c.right + 8)))
    expect(box.bottom).toBe(Math.max(...cards.map(c => c.bottom)) + 8)
    void header
  })
})

describe('Resize compresses in place', () => {
  const marketing = headerLayoutKey('group', 'birdbite::Marketing')
  const resize = (s: Scene, right: (r: Rect) => number, bottom: (r: Rect) => number) => {
    const shown = render(s), c = shown.containers.find(v => v.key === marketing)!, tree = homeLayoutTree(rawModel(s), s.layout)
    return reflowHomeContainer(rawModel(s), s.layout, tree, marketing, { right: right(c), bottom: bottom(c) })
  }
  const cardsOf = (m: HomeMapModel) => m.nodes.filter(n => n.kind === 'agent' && n.agent?.group === 'Marketing')
  const order = (m: HomeMapModel) => cardsOf(m).toSorted((a, b) => a.y - b.y || a.x - b.x).map(n => n.id)

  it('stores the size only: nothing moves before compression, and every card stays drawn inside the box in the same order', () => {
    const s = birdBite(); mount(s)
    const base = render(s), box0 = base.containers.find(c => c.key === marketing)!
    const narrow = resize(s, c => c.left + (c.right - c.left) * .6, c => c.top + (c.bottom - c.top) * .45)
    // Saved anchors may only change to what is already drawn (settled drift materialised); the arrangement is identical.
    const anchors = (layout: HomeLayout) => { const m = arrangeHome(rawModel(s), layout); return [...m.nodes.map(n => [n.id, n.x, n.y]), ...m.groups.map(g => [g.key, g.x, g.y])] }
    expect(anchors(narrow.layout)).toEqual(anchors(s.layout))
    expect(fitModeOf(narrow.layout, marketing)).toBe('content-to-container')
    const shown = render(withLayout(s, narrow.layout)), box = shown.containers.find(c => c.key === marketing)!
    expect(box.bottom - box.top).toBeCloseTo((box0.bottom - box0.top) * .45, 5)
    expect(cardsOf(shown.model).length).toBe(cardsOf(base.model).length)
    expect(order(shown.model)).toEqual(order(base.model))
    // R-FLOOR (196): each idle card is on a rung (full, chip, dot); some stepped down; every full-size slot is inside.
    const scaleOf = (n: HomeMapModel['nodes'][number]) => shown.compression.get(nodeLayoutKey(n))?.scale ?? 1
    expect(cardsOf(shown.model).every(n => [1, CHIP_SCALE, COMPRESS_MIN_SCALE].includes(scaleOf(n)))).toBe(true)
    expect(cardsOf(shown.model).some(n => scaleOf(n) < 1)).toBe(true)
    for (const n of cardsOf(shown.model)) expect(inside(box, contentBox(n)), n.id).toBe(true)
    // Drawn (scaled) cards never overlap.
    const drawnRects = cardsOf(shown.model).map(n => { const b = contentBox(n), scale = scaleOf(n); return [n.id, { left: b.left, top: b.top, right: b.left + (b.right - b.left) * scale, bottom: b.top + (b.bottom - b.top) * scale }] as [string, Rect] })
    expect(overlaps(drawnRects)).toEqual([])
  })

  it('scale and level of detail follow the size, and the round trip back to full size is exact', () => {
    const s = birdBite(); mount(s)
    const base = render(s), box0 = base.containers.find(c => c.key === marketing)!, h0 = box0.bottom - box0.top
    // R-FLOOR (196): members step down one rung at a time, least relevant first, so the group's drawn total shrinks with
    // the box while any single card may still be full.
    let previous = Infinity
    for (const f of [.6, .5, .4, .3]) {
      const shown = render(withLayout(s, resize(s, c => c.right, c => c.top + h0 * f).layout)), cards = cardsOf(shown.model)
      const total = cards.reduce((sum, n) => sum + (shown.compression.get(nodeLayoutKey(n))?.scale ?? 1), 0)
      expect(total).toBeLessThan(previous); previous = total
      for (const n of cards) { const sq = shown.compression.get(nodeLayoutKey(n)); if (sq) expect(sq.lod).toBe(compressLod(sq.scale)) }
    }
    expect(compressLod(.8)).toBe('full'); expect(compressLod(.5)).toBe('chip'); expect(compressLod(.35)).toBe('dot'); expect(compressLod(.35, true)).toBe('chip')
    const small = withLayout(s, resize(s, c => c.right, c => c.top + h0 * .4).layout)
    const back = render(withLayout(small, resize(small, c => c.left + (box0.right - box0.left), c => c.top + h0).layout))
    expect(back.compression.size).toBe(0)
    expect(back.model.nodes.map(n => [n.id, n.x, n.y])).toEqual(base.model.nodes.map(n => [n.id, n.x, n.y]))
    expect(back.containers.map(c => [c.key, c.left, c.top, c.right, c.bottom])).toEqual(base.containers.map(c => [c.key, c.left, c.top, c.right, c.bottom]))
  })

  it('the minimum is the header plus every card at its smallest, width and height independently, with a plain reason; growing has no limit', () => {
    const s = birdBite(); mount(s)
    const tree = homeLayoutTree(rawModel(s), s.layout), c = render(s).containers.find(v => v.key === marketing)!
    const tiny = reflowHomeContainer(rawModel(s), s.layout, tree, marketing, { right: c.left + 10, bottom: c.top + 10 })
    const shown = render(withLayout(s, tiny.layout)), box = shown.containers.find(v => v.key === marketing)!
    const header = shown.model.groups.find(g => g.key === 'birdbite::Marketing')!
    // §11b: never narrower than the header's own content (a collapsed strip's width), no longer its layout column.
    // GAPS 23: the floor is the header's own content (one card + pads, from the box's own left) or the cards at their
    // smallest, whichever is wider — never the layout column; the readout's minimum is what is drawn.
    expect(box.right - box.left).toBeGreaterThanOrEqual(Math.min((header.width ?? 320) - 24, GROUP_HUG_MIN_RIGHT - 16))
    expect(box.right - box.left).toBeCloseTo(tiny.min!.width, 5)
    expect(tiny.limit?.width).toMatch(/^Minimum width: the header/)
    expect(tiny.limit?.height).toMatch(/^Minimum height: the header, and every card at its smallest/)
    expect(cardsOf(shown.model).length).toBe(cardsOf(render(s).model).length)
    // At the floor every idle card that frees room is a dot; the last slot of a row or column frees none and stays full.
    const floorScales = new Set(cardsOf(shown.model).map(n => shown.compression.get(nodeLayoutKey(n))?.scale))
    expect(floorScales.has(COMPRESS_MIN_SCALE)).toBe(true)
    expect([...floorScales].every(v => v === COMPRESS_MIN_SCALE || v === undefined)).toBe(true)
    const widthOnly = reflowHomeContainer(rawModel(s), s.layout, tree, marketing, { right: c.left + 10, bottom: c.bottom })
    expect(widthOnly.limit).toEqual({ width: expect.stringMatching(/^Minimum width/) })
    const huge = reflowHomeContainer(rawModel(s), s.layout, tree, marketing, { right: c.right + 50_000, bottom: c.bottom + 50_000 })
    expect(huge.limit).toBeUndefined()
    expect(render(withLayout(s, huge.layout)).containers.find(v => v.key === marketing)!.right).toBe(c.right + 50_000)
  })

  it('a project is never drawn smaller than its content: the minimum says to resize a group inside it', () => {
    const s = birdBite(); mount(s)
    const key = headerLayoutKey('project', 'birdbite'), tree = homeLayoutTree(rawModel(s), s.layout), c = render(s).containers.find(v => v.key === key)!
    const r = reflowHomeContainer(rawModel(s), s.layout, tree, key, { right: c.left + 10, bottom: c.top + 10 })
    expect(r.limit?.width).toMatch(/Resize a group inside it to compress its cards/)
    expect(render(withLayout(s, r.layout)).containers.find(v => v.key === key)).toMatchObject({ left: c.left, top: c.top, right: c.right, bottom: c.bottom })
  })

  it('on the founder\'s installed-140 layout, a group resized smaller than its content keeps its place, and so do its siblings', () => {
    // Legacy saved anchors overlap and are only settled on display; a sized group is firm in settling, so the resize
    // must store the drawn anchors or the group would jump to its stale saved place (workspace::Testing 3610 → 1292).
    const s = scene({ runs: [], agents: captured140.agents, receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [], expandedGroups: [...captured140.expandedGroups], recent: Object.fromEntries(captured140.agents.map(a => [a.tabId!, NOW - 3_600_000])) } })
    mount(s)
    const ys = (layout: HomeLayout) => new Map(arrangeHome(rawModel(s), layout).groups.map(g => [g.key, Math.round(g.y)]))
    for (const name of ['Testing', 'Frontend']) {
      const key = headerLayoutKey('group', `workspace::${name}`), c = homeContainers(arrangeHome(rawModel(s), s.layout), s.layout.sizes).find(v => v.key === key)!
      const resized = reflowHomeContainer(rawModel(s), s.layout, homeLayoutTree(rawModel(s), s.layout), key, { right: c.right, bottom: c.top + (c.bottom - c.top) * .4 }).layout
      expect(ys(resized)).toEqual(ys(s.layout))
    }
  })

  it('writes nothing to the caller\'s layout until the result is committed', () => {
    const s = birdBite(); mount(s)
    const snapshot = JSON.stringify(s.layout)
    resize(s, r => r.left + 1400, r => r.top + 200)
    expect(JSON.stringify(s.layout)).toBe(snapshot)
  })
})

describe('No "+N more": content-to-container never hides a card', () => {
  const marketing = headerLayoutKey('group', 'birdbite::Marketing')

  it('arrivals in a sized group are drawn compressed inside its bounds, never hidden', () => {
    const s = birdBite(); mount(s)
    const fixed = withLayout(s, setHomeFitMode(rawModel(s), s.layout, marketing, 'content-to-container'))
    const bounds = render(fixed).containers.find(c => c.key === marketing)!
    const arrivals = Array.from({ length: 18 }, (_, i) => agent(`bb-new-${i}`, 'birdbite', 'Marketing'))
    const busy: Scene = { ...fixed, agents: [...fixed.agents, ...arrivals] }
    const drawn = render(busy)
    expect(arrivals.every(a => drawn.model.nodes.some(n => n.agent?.paneId === a.paneId))).toBe(true)
    const box = drawn.containers.find(c => c.key === marketing)!
    expect([box.left, box.top, box.right - box.left, box.bottom - box.top]).toEqual([bounds.left, bounds.top, busy.layout.sizes![`${marketing}:expanded`].width, busy.layout.sizes![`${marketing}:expanded`].height])
    const cards = drawn.model.nodes.filter(n => n.kind === 'agent' && n.agent?.group === 'Marketing')
    expect(cards.filter(n => !inside(box, contentBox(n)))).toEqual([])
    // R-FLOOR (196): the arrivals are working, so they stay full cards; the room comes from the idle members.
    const scaleOf = (n: HomeMapModel['nodes'][number]) => drawn.compression.get(nodeLayoutKey(n))?.scale
    expect(cards.filter(importantMember).map(scaleOf)).toEqual(arrivals.map(() => undefined))
    expect(cards.filter(n => scaleOf(n) !== undefined).every(n => !importantMember(n))).toBe(true)
    expect(cards.some(n => scaleOf(n) !== undefined)).toBe(true)
  })

  it('a card dragged out of the container stays drawn where it was dropped', () => {
    const s = birdBite(); mount(s)
    const fixed = withLayout(s, setHomeFitMode(rawModel(s), s.layout, marketing, 'content-to-container'))
    const dragged = drag(fixed, mount(fixed).model, 'node:["pane","bb-mkt-0"]', { x: 0, y: 2400 })
    expect(render(dragged).model.nodes.find(n => n.agent?.paneId === 'bb-mkt-0')).toBeDefined()
  })

  it('costs nothing when no group is drawn smaller than its content', () => {
    const s = birdBite(), model = arrangeHome(rawModel(s), s.layout)
    expect(homeCompress(model, s.layout).model).toBe(model)
    const sized = setHomeFitMode(rawModel(s), s.layout, marketing, 'content-to-container')
    expect(homeCompress(model, sized).model).toBe(model)
  })
})
