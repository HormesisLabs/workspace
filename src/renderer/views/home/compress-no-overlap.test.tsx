/** Verifier D's question (cards A, 196), asked again under r4 (199: `fitMembers`, R-FLOOR): when a human-sized group is
 *  pushed past its packed floor, only the quiet (idle) members step down, and none of them is drawn on top of an
 *  important one. r1 fitted the quiet members on their own, so they packed into the box's corner over the important
 *  cards. A drawn rect is the member's slot scaled by its compression about the slot's top-left (the SVG transform). */
import { afterEach, describe, expect, it } from 'vitest'
import { GROUP_HEAD, fitCardsOf, groupMembers, homeCompress, importantMember, membersFloor, packMembers } from '../home-compress'
import { contentBox, type Rect } from '../home-traffic'
import { headerLayoutKey, nodeLayoutKey } from '../home-layout'
import { TREE_GAPS } from '../home-tree-metrics'
import { agent, mount, scene } from '../home-layout-invariants.fixtures'

afterEach(() => localStorage.clear())
// One group, arranged two columns by three rows (asserted below): working w1 w2 / idle q1 q2 / working w3, idle q3.
// Under r4 a rung is taken only where it frees room for the full-size slots: every column holds an important card, so no
// width is freed, but the all-idle middle row is not the last row, so its two members step down and the bottom row moves up.
const cast = [agent('w1', 'p', 'Backend', 'working'), agent('w2', 'p', 'Backend', 'working'), agent('q1', 'p', 'Backend', 'idle'), agent('q2', 'p', 'Backend', 'idle'), agent('w3', 'p', 'Backend', 'working'), agent('q3', 'p', 'Backend', 'idle')]
const hit = (a: Rect, b: Rect) => a.left < b.right - .5 && b.left < a.right - .5 && a.top < b.bottom - .5 && b.top < a.bottom - .5
const KEY = headerLayoutKey('group', 'p::Backend'), pad = TREE_GAPS.cardPad

function compressedTo(size: (floor: { width: number; height: number }, packed: { width: number; height: number }) => { width: number; height: number }) {
  const s = scene({ agents: cast, runs: [], receipts: [] }), f = mount(s)
  const members = groupMembers(f.model).get('p::Backend') ?? [], fit = fitCardsOf(members), gap = TREE_GAPS.cardGap
  const at = packMembers(fit, gap), packed = { width: Math.max(...fit.map(c => at.get(c.key)!.x + c.rect.right - c.rect.left)), height: Math.max(...fit.map(c => at.get(c.key)!.y + c.rect.bottom - c.rect.top)) }
  const want = size(membersFloor(fit), packed)
  const layout = { ...s.layout, fit: { ...s.layout.fit, [KEY]: 'content-to-container' as const }, sizes: { ...s.layout.sizes, [`${KEY}:expanded`]: { ...want, pinned: true } } }
  const { model, compression } = homeCompress(f.model, layout)
  const drawn = model.nodes.filter(n => n.kind === 'agent').map(n => {
    const b = contentBox(n), k = compression.get(nodeLayoutKey(n))?.scale ?? 1
    return { id: n.agent!.paneId!, important: importantMember(n), scale: k, slot: b, r: { left: b.left, top: b.top, right: b.left + (b.right - b.left) * k, bottom: b.top + (b.bottom - b.top) * k } }
  })
  return { f, drawn, compression }
}

describe('r4 compression never draws a quiet member over an important one', () => {
  it('fixture: two columns by three rows, the middle row all idle, three important members, all apart before the push', () => {
    const f = mount(scene({ agents: cast, runs: [], receipts: [] })), agents = f.model.nodes.filter(n => n.kind === 'agent')
    expect(agents.filter(importantMember).map(n => n.agent!.paneId)).toEqual(['w1', 'w2', 'w3'])
    const at = Object.fromEntries(agents.map(n => [n.agent!.paneId, contentBox(n)]))
    for (const [a, b] of [['w1', 'w2'], ['q1', 'q2'], ['w3', 'q3']]) expect(at[a].top, `${a}/${b} share a row`).toBe(at[b].top)
    for (const [a, b, c] of [['w1', 'q1', 'w3'], ['w2', 'q2', 'q3']]) { expect(at[a].left).toBe(at[b].left); expect(at[b].left).toBe(at[c].left) }
    expect(at.w1.top < at.q1.top && at.q1.top < at.w3.top, 'rows in order').toBe(true)
    const pre = agents.map(contentBox)
    for (let i = 0; i < pre.length; i++) for (let j = i + 1; j < pre.length; j++) expect(hit(pre[i], pre[j]), `pre ${i}/${j}`).toBe(false)
  })

  it.each([
    // Half-way between the hard floor and the packed full-size extent (both axes): some rungs are taken, not all.
    ['between the hard floor and packed', (fl: { width: number; height: number }, pk: { width: number; height: number }) => ({ width: pad + (fl.width + pk.width) / 2 + pad, height: GROUP_HEAD + (fl.height + pk.height) / 2 + pad })],
    // Far past the floor: the members are drawn at the hard floor (q3's rung frees no room, so it stays a card).
    ['far past the hard floor', () => ({ width: 40, height: 40 })],
  ])('%s: quiet members step down, important ones stay full cards, no quiet one is drawn over an important one', (_name, size) => {
    const { drawn, compression } = compressedTo(size)
    const quiet = drawn.filter(d => !d.important), important = drawn.filter(d => d.important)
    expect(quiet.flatMap(q => important.filter(i => hit(q.r, i.r)).map(i => `${q.id}/${i.id}`)), 'quiet drawn over important').toEqual([])
    // And no two members at all are drawn on each other.
    expect(drawn.flatMap((a, i) => drawn.slice(i + 1).filter(b => hit(a.r, b.r)).map(b => `${a.id}/${b.id}`)), 'drawn overlaps').toEqual([])
    // Non-vacuous (asserted after the overlaps, so a regression reports the overlap itself): a real compression happened, and only to quiet members (R-FLOOR).
    expect(compression.size, 'something compressed').toBeGreaterThan(0)
    expect(quiet.filter(d => d.scale < 1).map(d => d.id), 'the all-idle middle row stepped down').toEqual(['q1', 'q2'])
    expect(important.map(d => d.scale), 'important members stay full size').toEqual([1, 1, 1])
  })
})
