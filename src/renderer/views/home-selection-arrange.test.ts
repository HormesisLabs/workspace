import { describe, expect, it } from 'vitest'
import { arrangeSelection, rectsOverlap, type LayoutItem, type LayoutRect, type LayoutTree } from './home-layout-engine'
import { headerLayoutKey } from './home-layout'

const rect = (left: number, top: number, width: number, height: number): LayoutRect => ({ left, top, right: left + width, bottom: top + height })
const agent = (key: string, x: number, y: number, extra: Partial<LayoutItem> = {}): LayoutItem => ({ key: `node:["pane","${key}"]`, kind: 'agent', rect: rect(x, y, 224, 88), ...extra })
const key = (k: string) => `node:["pane","${k}"]`
/** One project, one group, six agents scattered (overlapping each other) plus one neat pair at the top. */
function scene(): LayoutTree {
  const members = [agent('a', 16, 110), agent('b', 316, 110), agent('c', 40, 300), agent('d', 90, 320), agent('e', 140, 340), agent('f', 400, 400)]
  const group: LayoutItem = { key: headerLayoutKey('group', 'p::Ops'), kind: 'group', rect: rect(8, 60, 640, 500), head: rect(8, 60, 240, 44), children: members }
  const other: LayoutItem = { key: headerLayoutKey('group', 'p::QA'), kind: 'group', rect: rect(8, 600, 640, 200), head: rect(8, 600, 240, 44), children: [agent('q', 16, 660)] }
  const p: LayoutItem = { key: headerLayoutKey('project', 'p'), kind: 'project', rect: rect(0, 0, 660, 820), head: rect(0, 0, 280, 56), children: [group, other] }
  const p2: LayoutItem = { key: headerLayoutKey('project', 'p2'), kind: 'project', rect: rect(800, 0, 660, 300), head: rect(800, 0, 280, 56), children: [{ key: headerLayoutKey('group', 'p2::Ops'), kind: 'group', rect: rect(808, 60, 640, 200), head: rect(808, 60, 240, 44), children: [agent('z', 816, 110)] }] }
  return { items: [p, p2] }
}
const all = (items: LayoutItem[], out: LayoutItem[] = []) => { for (const i of items) { out.push(i); all(i.children ?? [], out) } return out }

describe('arrangeSelection', () => {
  it('packs only the selected siblings; every other item keeps its place and nothing lands on it', () => {
    const tree = scene(), chosen = ['c', 'd', 'e', 'f'].map(key)
    const r = arrangeSelection(tree, chosen, 'arrange')
    expect(r.count).toBe(4)
    const rects = chosen.map(k => r.placements[k].rect)
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(rectsOverlap(rects[i], rects[j])).toBe(false)
    // Not selected: no placement at all (nothing outside the selection moves).
    for (const item of all(tree.items)) if (!chosen.includes(item.key)) expect(r.placements[item.key], item.key).toBeUndefined()
    // The neat pair above is an obstacle: the packed block never covers it.
    for (const other of ['a', 'b'].map(key)) for (const rc of rects) expect(rectsOverlap(rc, tree.items[0].children![0].children!.find(i => i.key === other)!.rect)).toBe(false)
    // The block starts at the selection's own top-left corner: it does not jump across the map.
    expect(Math.min(...rects.map(x => x.left))).toBe(40); expect(Math.min(...rects.map(x => x.top))).toBe(300)
    expect(r.moved.length).toBeGreaterThan(0)
  })
  it('a selected container moves as one block with its members; a selected member of a selected container rides along', () => {
    const tree = scene(), groups = [headerLayoutKey('group', 'p::Ops'), headerLayoutKey('group', 'p::QA')]
    const r = arrangeSelection(tree, [...groups, key('a')], 'arrange')
    expect(r.count).toBe(2)
    for (const g of groups) { const p = r.placements[g]; expect(p).toBeDefined(); for (const m of tree.items[0].children!.find(i => i.key === g)!.children!) { expect(r.placements[m.key].dx).toBe(p.dx); expect(r.placements[m.key].dy).toBe(p.dy) } }
    expect(rectsOverlap(r.placements[groups[0]].rect, r.placements[groups[1]].rect)).toBe(false)
    expect(r.placements[headerLayoutKey('project', 'p2')]).toBeUndefined()
  })
  it('tidy re-packs the interior of a selected container and keeps its members off its header', () => {
    const tree = scene(), g = headerLayoutKey('group', 'p::Ops')
    const r = arrangeSelection(tree, [g], 'tidy')
    const members = tree.items[0].children![0].children!.map(m => r.placements[m.key].rect)
    for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) expect(rectsOverlap(members[i], members[j])).toBe(false)
    for (const m of members) { expect(rectsOverlap(m, r.placements[g].head!)).toBe(false); expect(m.left >= r.placements[g].rect.left && m.right <= r.placements[g].rect.right && m.bottom <= r.placements[g].rect.bottom).toBe(true) }
    expect(r.placements[headerLayoutKey('group', 'p::QA')]).toBeUndefined()
  })
  it('a pinned selected item is an obstacle: it stays and the others pack around it', () => {
    const tree = scene(); tree.items[0].children![0].children![2].pinned = true // c
    const r = arrangeSelection(tree, ['c', 'd', 'e'].map(key), 'arrange')
    expect(r.placements[key('c')].dx).toBe(0); expect(r.placements[key('c')].dy).toBe(0)
    for (const k of ['d', 'e'].map(key)) expect(rectsOverlap(r.placements[k].rect, r.placements[key('c')].rect)).toBe(false)
  })
  /** the agent's R1 cases: a neat 2×2 (224×104 cards, gap 16) with one or two members not selected. */
  function grid(): { tree: LayoutTree; group: LayoutItem; a: Record<string, LayoutItem> } {
    const card = (k: string, x: number, y: number): LayoutItem => ({ key: key(k), kind: 'agent', rect: rect(x, y, 224, 104) })
    const a = { a2: card('a2', 16, 60), a3: card('a3', 256, 60), a4: card('a4', 16, 180), a5: card('a5', 256, 180) }
    const group: LayoutItem = { key: headerLayoutKey('group', 'p::Leads'), kind: 'group', rect: rect(0, 0, 528, 300), head: rect(8, 8, 240, 44), children: Object.values(a) }
    const project: LayoutItem = { key: headerLayoutKey('project', 'p'), kind: 'project', rect: rect(-8, -60, 560, 380), head: rect(-8, -60, 280, 56), children: [group] }
    return { tree: { items: [project] }, group, a }
  }
  const inside = (r: LayoutRect, box: LayoutRect) => r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom
  it('R1: three of a tight 2×2 selected (the free corner stays free) — the selection packs around the unselected card and does not grow', () => {
    const { tree, group, a } = grid()
    const r = arrangeSelection(tree, [a.a2.key, a.a3.key, a.a4.key], 'arrange', { aspect: 1.6 })
    const before = { left: 16, top: 60, right: 480, bottom: 284 }
    expect(r.bounds).toEqual(before) // union unchanged: nothing pushed below or beside a5
    for (const k of [a.a2.key, a.a3.key, a.a4.key]) { expect(inside(r.placements[k].rect, group.rect)).toBe(true); expect(rectsOverlap(r.placements[k].rect, a.a5.rect)).toBe(false) }
    expect(r.moved).toEqual([]) // already tight: a no-op
    expect(r.placements[a.a5.key]).toBeUndefined(); expect(r.placements[group.key]).toBeUndefined()
  })
  it('R1: the top row selected with the row below occupied stays in its row', () => {
    const { tree, a } = grid()
    const r = arrangeSelection(tree, [a.a2.key, a.a3.key], 'arrange', { aspect: 1.6 })
    expect(r.placements[a.a2.key].rect).toEqual(a.a2.rect); expect(r.placements[a.a3.key].rect).toEqual(a.a3.rect)
    expect(r.moved).toEqual([])
    const t = arrangeSelection(tree, [a.a2.key, a.a3.key], 'tidy', { aspect: 1.6 })
    expect(t.moved).toEqual([])
  })
  it('R1: a scattered pair fills the free cells next to the unselected cards instead of a new row below them', () => {
    const { tree, a } = grid()
    // a3 and a5 sit on top of each other at the far right; a2 and a4 (unselected) hold the left column.
    a.a3.rect = rect(300, 90, 224, 104); a.a5.rect = rect(320, 120, 224, 104)
    const r = arrangeSelection(tree, [a.a3.key, a.a5.key], 'arrange', { aspect: 1.6 })
    const p3 = r.placements[a.a3.key].rect, p5 = r.placements[a.a5.key].rect
    expect(rectsOverlap(p3, p5)).toBe(false)
    for (const p of [p3, p5]) { expect(rectsOverlap(p, a.a2.rect)).toBe(false); expect(rectsOverlap(p, a.a4.rect)).toBe(false); expect(p.left).toBeGreaterThanOrEqual(256) }
    // Both fit in the right column beside the unselected pair: no row below 284 is needed.
    expect(Math.max(p3.bottom, p5.bottom)).toBeLessThanOrEqual(300 + 104)
    expect(r.placements[a.a2.key]).toBeUndefined(); expect(r.placements[a.a4.key]).toBeUndefined()
  })
  it('the full 2×2 is a no-op: Arrange is idempotent on a tight block', () => {
    const { tree, a } = grid()
    const r = arrangeSelection(tree, Object.values(a).map(i => i.key), 'arrange', { aspect: 1.6 })
    expect(r.moved).toEqual([])
    for (const i of Object.values(a)) expect(r.placements[i.key].rect).toEqual(i.rect)
  })
  it('an empty or unknown selection is a no-op', () => {
    expect(arrangeSelection(scene(), [], 'arrange')).toEqual({ placements: {}, moved: [], changed: false, count: 0 })
    expect(arrangeSelection(scene(), ['node:["pane","nope"]'], 'tidy').count).toBe(0)
  })
})
