import { describe, expect, it } from 'vitest'
import { MOVE_GAP, clearOfProjects, contentEdge, moveFrame, resolveOverlaps, startMove, type MoveItem } from './move-session'

// BRIEF §13: one move model. Table-driven over a small world: two projects, a project with two groups of cards.
const R = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h })
const card = (key: string, left: number, top: number): MoveItem => ({ key, kind: 'agent', rect: R(left, top, 224, 88), anchor: { x: left + 112, y: top + 44 } })
function world(): MoveItem[] {
  const backend: MoveItem = { key: 'g:backend', kind: 'group', rect: R(20, 60, 520, 260), anchor: { x: 30, y: 72 }, children: [card('c:a', 40, 120), card('c:b', 290, 120), card('c:c', 40, 220)] }
  const infra: MoveItem = { key: 'g:infra', kind: 'group', rect: R(580, 60, 520, 160), anchor: { x: 590, y: 72 }, children: [card('c:d', 600, 120), card('c:e', 850, 120)] }
  return [
    { key: 'p:hw', kind: 'project', rect: R(0, 0, 1120, 400), anchor: { x: 10, y: 30 }, children: [backend, infra] },
    { key: 'p:billy', kind: 'project', rect: R(0, 460, 1120, 300), anchor: { x: 10, y: 490 } },
    { key: 'p:log', kind: 'project', rect: R(1200, 0, 600, 700), anchor: { x: 1210, y: 30 } },
  ]
}

describe('startMove: what moves and what it is measured against', () => {
  it.each([
    ['one project', ['p:hw'], ['p:hw'], ['p:billy', 'p:log']],
    ['a card and its own group: the group carries the card', ['g:backend', 'c:a'], ['g:backend'], ['g:infra']],
    ['cards from two groups move as one rigid set', ['c:a', 'c:d'], ['c:a', 'c:d'], ['c:b', 'c:c', 'c:e']],
    ['a project and a card inside another project', ['p:billy', 'c:e'], ['p:billy', 'c:e'], ['p:hw', 'p:log', 'c:d']],
  ])('%s', (_, keys, moved, siblings) => {
    const s = startMove(world(), keys)!
    expect(s.entities.map(e => e.key).sort()).toEqual([...moved].sort())
    expect(s.siblings.map(x => x.key).sort()).toEqual([...siblings].sort())
  })
  it('unknown keys start nothing', () => expect(startMove(world(), ['nope'])).toBeUndefined())
  it('the content edge of the parent: projects are free, a group stays right of/below its project header, a card of its group header', () => {
    const [hw] = world()
    expect(contentEdge(undefined)).toEqual({})
    expect(contentEdge(hw)).toEqual({ minLeft: -10, minTop: 38 })
    expect(contentEdge(hw.children![0])).toEqual({ minLeft: 10, minTop: 104 })
  })
})

describe('moveFrame: Δ, snapping, guides', () => {
  it.each([
    // [keys, pointer Δ, zoom, free, expected Δ, snapped]
    ['project, free (⌘): exactly the pointer', ['p:hw'], { x: 13.4, y: -7.2 }, 1, true, { x: 13.4, y: -7.2 }, 'none'],
    ['project, grid: the top-left lands on the 8-unit grid', ['p:billy'], { x: 13.4, y: 5 }, 1, false, { x: 16, y: 4 }, 'grid'],
    ['project aligns its left edge to a sibling right edge within 6 screen px (1124 → 1120)', ['p:log'], { x: -76, y: 3 }, 1, false, { x: -80, y: 0 }, 'align'],
    ['zoomed out the alignment reach grows (6 px at zoom .25 = 24 world): 1140 → 1120', ['p:log'], { x: -60, y: 3 }, .25, false, { x: -80, y: 0 }, 'align'],
    ['zoomed in the same distance is out of reach: the left edge snaps to the grid (1140 → 1144), the top still aligns', ['p:log'], { x: -60, y: 3 }, 1, false, { x: -56, y: 0 }, 'align'],
  ] as const)('%s', (_, keys, pointer, zoom, free, delta, snapped) => {
    const f = moveFrame(startMove(world(), keys)!, pointer, { zoom, free })
    expect(f.delta.x).toBeCloseTo(delta.x, 5); expect(f.delta.y).toBeCloseTo(delta.y, 5)
    expect(f.snapped).toBe(snapped)
  })
  it('an alignment draws a guide through both edges and the readout says Δ', () => {
    const f = moveFrame(startMove(world(), ['p:log'])!, { x: -77, y: 3 }, { zoom: 1 })
    expect(f.guides).toEqual([{ axis: 'x', at: 1120, from: 0, to: 700 }, { axis: 'y', at: 0, from: 0, to: 1720 }])
    expect(f.readout).toBe('Δ −80, 0')
    expect(moveFrame(startMove(world(), ['p:log'])!, { x: -77, y: 3 }, { zoom: 1, free: true }).guides).toEqual([])
  })
  it('relative positions inside a multi-selection are rigid: one Δ for every entity', () => {
    const s = startMove(world(), ['c:a', 'c:e'])!
    const f = moveFrame(s, { x: 37, y: 91 }, { zoom: .5 })
    const moved = s.entities.map(e => ({ left: e.rect.left + f.delta.x, top: e.rect.top + f.delta.y }))
    expect(moved[1].left - moved[0].left).toBe(s.entities[1].rect.left - s.entities[0].rect.left)
    expect(moved[1].top - moved[0].top).toBe(s.entities[1].rect.top - s.entities[0].rect.top)
  })
})

// FOUNDER, 22 Sep: "there shouldn't be any space limit it should be infinite" / "no limits to where we can move
// shit". These cases used to assert the opposite — a drag past the parent's painted content edge bounced back and
// named the parent as `refused`. On a packed map the content edge sits flush against the card, so that clamp refused
// every move left or up and the map read as frozen. The landing is now the pointer, always; the parent grows to hold
// what lands in it. The cases are kept, with their expectations inverted, so the old rule cannot return unnoticed.
describe('the canvas is infinite: the set lands where the pointer put it, and nothing is refused for want of room', () => {
  it.each([
    // [keys, pointer Δ, free, drawn Δ, landing Δ]
    ['a card dragged far left past its group header', ['c:a'], { x: -500, y: 0 }, true, { x: -500, y: 0 }, { x: -500, y: 0 }],
    ['a group dragged far above its project header', ['g:infra'], { x: 0, y: -400 }, true, { x: 0, y: -400 }, { x: 0, y: -400 }],
    ['snapped, the landing is the snapped Δ and not a floor', ['g:infra'], { x: 0, y: -400 }, false, { x: 4, y: -396 }, { x: 4, y: -396 }],
    ['inside the parent, unchanged', ['c:a'], { x: 120, y: 40 }, true, { x: 120, y: 40 }, { x: 120, y: 40 }],
    ['projects have no parent edge', ['p:hw'], { x: -900, y: -900 }, true, { x: -900, y: -900 }, { x: -900, y: -900 }],
  ] as const)('%s', (_, keys, pointer, free, drawn, landing) => {
    const f = moveFrame(startMove(world(), keys)!, pointer, { zoom: 1, free })
    expect(f.delta).toEqual(drawn)
    expect(f.landing).toEqual(landing)
    // The landing ALWAYS equals the drawn Δ now: what you see under the pointer is what you get.
    expect(f.landing).toEqual(f.delta)
    expect(f.refused).toBeUndefined()
    expect(f.readout.includes('drops back at the edge')).toBe(false)
  })
  it('a set spanning two side-by-side groups follows the pointer on both axes — no clamp between its containers', () => {
    // backend (20..540) and infra (580..1100) sit side by side 40 apart; a card from each is selected.
    const s = startMove(world(), ['c:b', 'c:d'])!
    for (const pointer of [{ x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }]) {
      const f = moveFrame(s, pointer, { zoom: 1, free: true })
      expect(f.delta).toEqual(pointer); expect(f.landing).toEqual(pointer); expect(f.refused).toBeUndefined()
    }
  })
})

describe('resolveOverlaps: the others move minimally, never the moved ones', () => {
  it('nothing overlaps → nothing moves', () => {
    const s = startMove(world(), ['p:log'])!
    expect(resolveOverlaps([R(3000, 0, 100, 100)], s.siblings).size).toBe(0)
  })
  it('a project dropped onto another: the other steps aside the shortest way (not to the bottom)', () => {
    const s = startMove(world(), ['p:hw'])!
    const dropped = R(0, 400, 1120, 400) // moved down 400: overlaps billy (460..760) by 340
    const out = resolveOverlaps([dropped], s.siblings)
    // Options for billy: down 340 (800+0−460, root gap 0); down first among ties.
    expect(out.get('p:billy')).toEqual({ x: 0, y: 340 }) // r6: root gap 0
    expect(out.has('p:log')).toBe(false)
  })
  it('the shortest way can be sideways, and displacement cascades only on new overlaps', () => {
    const siblings = [
      { key: 'a', kind: 'project' as const, rect: R(100, 0, 300, 1000) },
      { key: 'b', kind: 'project' as const, rect: R(440, 0, 300, 1000) },
      { key: 'far', kind: 'project' as const, rect: R(5000, 0, 100, 100) },
    ]
    const out = resolveOverlaps([R(0, 0, 150, 1000)], siblings)
    expect(out.get('a')).toEqual({ x: 50 + MOVE_GAP.root, y: 0 }) // right by 98
    expect(out.get('b')).toEqual({ x: 10, y: 0 }) // r6 gap 0
    expect(out.has('far')).toBe(false)
  })
  it('the real-layout case: a displaced sibling never lands on a spot another displaced sibling just took', () => {
    // HormesisWorkspace dropped onto a column of small projects (founder's layout, zoom 0.6, up 280 px).
    const col = (key: string, top: number, h = 212) => ({ key, kind: 'project' as const, rect: R(24, top, 632, h) })
    const siblings = [col('a', 2300, 180), col('b', 2528), col('c', 2788), col('d', 3048), { key: 'billy', kind: 'project' as const, rect: R(22, 24, 2942, 2228) }]
    const drop = R(22, 2840, 2372, 946)
    const out = resolveOverlaps([drop], siblings)
    const placed = siblings.map(x => { const d = out.get(x.key) ?? { x: 0, y: 0 }; return { key: x.key, r: { left: x.rect.left + d.x, top: x.rect.top + d.y, right: x.rect.right + d.x, bottom: x.rect.bottom + d.y } } })
    const hit = (a: { left: number; top: number; right: number; bottom: number }, b: typeof a) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0
    for (const p of placed) expect(hit(p.r, drop), `${p.key} vs drop`).toBe(false)
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) expect(hit(placed[i].r, placed[j].r), `${placed[i].key} vs ${placed[j].key}`).toBe(false)
  })

  it('a sibling never goes left of or above its content edge to get out of the way', () => {
    const out = resolveOverlaps([R(0, 100, 400, 100)], [{ key: 'g', kind: 'group', rect: R(20, 80, 400, 100), minLeft: 10, minTop: 70 }])
    const d = out.get('g')!
    expect(20 + d.x).toBeGreaterThanOrEqual(10); expect(80 + d.y).toBeGreaterThanOrEqual(70)
  })
  it('moved rects are never in the result, and a second pass over the result finds nothing to do', () => {
    const s = startMove(world(), ['c:a', 'c:d'])!
    const f = moveFrame(s, { x: 250, y: 0 }, { zoom: 1, free: true })
    const moved = s.entities.map(e => ({ left: e.rect.left + f.delta.x, top: e.rect.top + f.delta.y, right: e.rect.right + f.delta.x, bottom: e.rect.bottom + f.delta.y }))
    const out = resolveOverlaps(moved, s.siblings)
    for (const e of s.entities) expect(out.has(e.key)).toBe(false)
    const after = s.siblings.map(x => { const d = out.get(x.key) ?? { x: 0, y: 0 }; return { ...x, rect: { left: x.rect.left + d.x, top: x.rect.top + d.y, right: x.rect.right + d.x, bottom: x.rect.bottom + d.y } } })
    expect(resolveOverlaps(moved, after).size).toBe(0)
  })
})

describe('clearOfProjects (368): a dragged project never moves another; it lands at the nearest free spot', () => {
  const proj = (key: string, left: number, top: number, w = 300, h = 200) => ({ key, kind: 'project' as const, rect: R(left, top, w, h) })
  const hit = (a: ReturnType<typeof R>, b: ReturnType<typeof R>) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .01 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .01
  const at = (r: ReturnType<typeof R>, d: { x: number; y: number }) => R(r.left + d.x, r.top + d.y, r.right - r.left, r.bottom - r.top)
  it('a clear Δ is kept as asked, and nothing is named', () => {
    expect(clearOfProjects([R(0, 0, 300, 200)], [proj('b', 400, 0)], { x: 50, y: 7 })).toEqual({ delta: { x: 50, y: 7 }, clearOf: [] })
  })
  it('A dragged 120 into B (20 apart): A stops flush against B, B is untouched', () => {
    const out = clearOfProjects([R(0, 0, 300, 200)], [proj('b', 320, 40)], { x: 120, y: 9 })
    expect(out).toEqual({ delta: { x: 20, y: 9 }, clearOf: ['b'] })
  })
  it('dropped mostly past B: A lands on the far side (the nearer free spot), not back where it came from', () => {
    expect(clearOfProjects([R(0, 0, 300, 200)], [proj('b', 320, 0)], { x: 560, y: 0 }).delta).toEqual({ x: 620, y: 0 })
  })
  it('the nearest free spot may be below or above, and never overlaps a third project', () => {
    // B wide with C right below it; A dropped over B's lower half.
    const others = [proj('b', 0, 300, 900, 200), proj('c', 0, 500, 900, 200)]
    const out = clearOfProjects([R(0, 0, 300, 200)], others, { x: 100, y: 380 })
    expect(out.clearOf).toEqual(['b', 'c'])
    for (const o of others) expect(hit(at(R(0, 0, 300, 200), out.delta), o.rect)).toBe(false)
    expect(out.delta).toEqual({ x: 100, y: 100 }) // above B: 280 up; below C: 320 down; beside: 700+ right
  })
  it('exact on a dense field: the result is clear, and no clear Δ on a fine grid is nearer', () => {
    const others = [proj('b', 320, 0), proj('c', 0, 220), proj('d', 320, 220), proj('e', 640, 100, 200, 400)]
    const me = R(0, 0, 300, 200)
    for (const want of [{ x: 300, y: 150 }, { x: 500, y: 60 }, { x: 160, y: 260 }, { x: 640, y: 300 }]) {
      const out = clearOfProjects([me], others, want)
      expect(others.some(o => hit(at(me, out.delta), o.rect)), JSON.stringify(want)).toBe(false)
      const best = Math.hypot(out.delta.x - want.x, out.delta.y - want.y)
      for (let x = -600; x <= 1400; x += 10) for (let y = -600; y <= 1000; y += 10)
        if (!others.some(o => hit(at(me, { x, y }), o.rect))) expect(Math.hypot(x - want.x, y - want.y), `${JSON.stringify(want)} vs ${x},${y}`).toBeGreaterThanOrEqual(best - 1e-9)
    }
  })
  it('a multi-project selection moves rigidly: every moved rect ends clear', () => {
    const moved = [R(0, 0, 300, 200), R(0, 240, 300, 200)], others = [proj('b', 400, 300)]
    const out = clearOfProjects(moved, others, { x: 300, y: 0 })
    for (const m of moved) expect(hit(at(m, out.delta), others[0].rect)).toBe(false)
    expect(out.delta).toEqual({ x: 300, y: -140 }) // the lower one flush above B (140) is nearer than both left of it (200)
  })
})
