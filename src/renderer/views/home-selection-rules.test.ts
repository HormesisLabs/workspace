/** §30.4 / GAPS item 4 (founder on 157: "multi-selection selects agents instead of their group containers"):
 *  selection is by the top-level object under the marquee unless you go deeper. Pure rules over a model. */
import { describe, expect, it } from 'vitest'
import { lassoSelect, marqueeSelect, normalizeSelection, toggleSelection } from './home-selection'
import { contentBox } from './home-traffic'
import { headerLayoutKey, nodeLayoutKey } from './home-layout'
import { homeMapModel } from './home-map-model'
import { homeContainers } from './home-containers'

const agents = [
  { paneId: 'a', sessionId: 's-a', title: 'Alpha', state: 'working', projectId: 'p', projectName: 'Project', group: 'Backend' },
  { paneId: 'b', sessionId: 's-b', title: 'Beta', state: 'working', projectId: 'p', projectName: 'Project', group: 'Backend' },
  { paneId: 'c', sessionId: 's-c', title: 'Gamma', state: 'idle', projectId: 'p', projectName: 'Project', group: 'Frontend' },
  { paneId: 'd', sessionId: 's-d', title: 'Delta', state: 'idle', projectId: 'q', projectName: 'Other', group: 'Ops' },
]
const m = homeMapModel([], agents as never, [], { now: Date.now() }), c = homeContainers(m, undefined)
const box = (key: string) => c.find(x => x.key === key)!
const G = (name: string, p = 'p') => headerLayoutKey('group', `${p}::${name}`), P = (p: string) => headerLayoutKey('project', p)
const node = (pane: string) => m.nodes.find(n => n.agent?.paneId === pane)!
const around = (keys: string[], pad = 20) => { const bs = keys.map(box); return { from: { x: Math.min(...bs.map(b => b.left)) - pad, y: Math.min(...bs.map(b => b.top)) - pad }, to: { x: Math.max(...bs.map(b => b.right)) + pad, y: Math.max(...bs.map(b => b.bottom)) + pad } } }

describe('marqueeSelect', () => {
  it('a marquee around two whole groups selects the two groups, none of their members', () => {
    const { from, to } = around([G('Backend'), G('Frontend')])
    expect([...marqueeSelect(m, c, from, to)].sort()).toEqual([G('Backend'), G('Frontend')].sort())
  })
  it('a marquee half over a group selects nothing inside it; with ⌥ the members it touches', () => {
    const b = box(G('Backend')), half = { from: { x: b.left - 10, y: b.top - 10 }, to: { x: (b.left + b.right) / 2, y: b.bottom + 10 } }
    expect(marqueeSelect(m, c, half.from, half.to).size).toBe(0)
    const members = marqueeSelect(m, c, half.from, half.to, { members: true })
    expect(members.size).toBeGreaterThan(0)
    for (const k of members) expect(k.startsWith('node:')).toBe(true)
    expect(members.has(G('Backend'))).toBe(false)
  })
  it('a marquee around a whole project selects the project only', () => {
    const { from, to } = around([P('p')])
    expect([...marqueeSelect(m, c, from, to)]).toEqual([P('p')])
  })
  it('a group and a loose card of another project may be selected together', () => {
    const { from, to } = around([G('Backend'), G('Ops', 'q')])
    const s = marqueeSelect(m, c, from, to)
    expect(s.has(G('Backend'))).toBe(true); expect(s.has(G('Ops', 'q'))).toBe(true)
  })
})

describe('normalizeSelection / toggleSelection', () => {
  it('a member and its own group never both: the group wins', () => {
    const s = normalizeSelection(new Set([G('Backend'), nodeLayoutKey(node('a')), nodeLayoutKey(node('c'))]), m, c)
    expect([...s].sort()).toEqual([G('Backend'), nodeLayoutKey(node('c'))].sort())
    expect([...normalizeSelection(new Set([P('p'), G('Backend'), nodeLayoutKey(node('c'))]), m, c)]).toEqual([P('p')])
  })
  it('⇧-click on a member of a selected group changes nothing; ⌘-click drills in (group out, member in); toggling off works', () => {
    const start = new Set([G('Backend')])
    expect([...toggleSelection(start, nodeLayoutKey(node('a')), m, c, false)]).toEqual([G('Backend')])
    const drilled = toggleSelection(start, nodeLayoutKey(node('a')), m, c, true)
    expect([...drilled]).toEqual([nodeLayoutKey(node('a'))])
    expect(toggleSelection(drilled, nodeLayoutKey(node('a')), m, c, true).size).toBe(0)
    // Adding the group to a selection holding one of its members drops the member.
    expect([...toggleSelection(new Set([nodeLayoutKey(node('a'))]), G('Backend'), m, c, false)]).toEqual([G('Backend')])
  })
})

// ── L3 cad-selection-gestures: painted rects, ⌘ contain, lasso ─────────────────────────────────────────────────
describe('marqueeSelect — hit = paint (audit item 1) and ⌘ contain', () => {
  const b = box(G('Backend')), half = { from: { x: b.left - 10, y: b.top - 10 }, to: { x: (b.left + b.right) / 2, y: b.bottom + 10 } }
  it('with ⌥, members are hit where they are PAINTED, not at their layout box; an unpainted member is never selected', () => {
    const byLayout = marqueeSelect(m, c, half.from, half.to, { members: true })
    expect(byLayout.size).toBeGreaterThan(0)
    // Every member painted far to the right of its layout box: the half marquee reaches none of them.
    const shifted = (n: typeof m.nodes[number]) => { const r = contentBox(n); const w = r.right - r.left; return { left: b.right + 500, right: b.right + 500 + w, top: r.top, bottom: r.bottom } }
    expect(marqueeSelect(m, c, half.from, half.to, { members: true, boxOf: shifted }).size).toBe(0)
    // Painted at their layout box again but one member draws nothing (massed follower): it is left out.
    const [first] = [...byLayout]
    const hidden = (n: typeof m.nodes[number]) => nodeLayoutKey(n) === first ? undefined : contentBox(n)
    const s = marqueeSelect(m, c, half.from, half.to, { members: true, boxOf: hidden })
    expect(s.has(first)).toBe(false); expect(s.size).toBe(byLayout.size - 1)
  })
  it('⌘ (contain): a member only partly inside the region is not selected; wholly inside it is', () => {
    const a = node('a'), r = contentBox(a), group = box(G('Backend'))
    const partly = { from: { x: group.left - 10, y: group.top - 10 }, to: { x: (r.left + r.right) / 2, y: r.bottom + 10 } }
    expect(marqueeSelect(m, c, partly.from, partly.to, { members: true }).has(nodeLayoutKey(a))).toBe(true)
    expect(marqueeSelect(m, c, partly.from, partly.to, { members: true, contain: true }).has(nodeLayoutKey(a))).toBe(false)
    const whole = { from: { x: group.left - 10, y: group.top - 10 }, to: { x: r.right + 2, y: r.bottom + 2 } }
    expect(marqueeSelect(m, c, whole.from, whole.to, { members: true, contain: true }).has(nodeLayoutKey(a))).toBe(true)
  })
  it('containers still select by their own box whatever boxOf says', () => {
    const { from, to } = around([G('Backend'), G('Frontend')])
    expect([...marqueeSelect(m, c, from, to, { boxOf: () => undefined })].sort()).toEqual([G('Backend'), G('Frontend')].sort())
  })
})

describe('lassoSelect (polygon region, Isaac\'s lasso tool)', () => {
  const b = box(G('Backend')), f = box(G('Frontend'))
  const ring = (r: { left: number; top: number; right: number; bottom: number }, pad = 20) => [{ x: r.left - pad, y: r.top - pad }, { x: r.right + pad, y: r.top - pad }, { x: r.right + pad, y: r.bottom + pad }, { x: r.left - pad, y: r.bottom + pad }]
  it('a polygon around a whole group selects the group; fewer than three points selects nothing', () => {
    expect([...lassoSelect(m, c, ring(b))]).toEqual([G('Backend')])
    expect(lassoSelect(m, c, ring(b).slice(0, 2)).size).toBe(0)
  })
  it('an L-shaped lasso around two groups that a rectangle would join with a third selects exactly the two', () => {
    // A bounding rectangle of Backend + Frontend would also swallow anything between; the L hugs each group.
    const L = [...ring(b).slice(0, 2), { x: b.right + 20, y: b.bottom + 20 }, { x: f.right + 20, y: f.top - 20 }, { x: f.right + 20, y: f.bottom + 20 }, { x: Math.min(b.left, f.left) - 20, y: f.bottom + 20 }]
    const s = lassoSelect(m, c, L)
    expect(s.has(G('Backend'))).toBe(true); expect(s.has(G('Frontend'))).toBe(true)
    for (const k of s) expect([G('Backend'), G('Frontend')]).toContain(k)
  })
  it('a polygon cutting through a group selects nothing inside it; with ⌥ the members it reaches', () => {
    const cut = [{ x: b.left - 10, y: b.top - 10 }, { x: (b.left + b.right) / 2, y: b.top - 10 }, { x: (b.left + b.right) / 2, y: b.bottom + 10 }, { x: b.left - 10, y: b.bottom + 10 }]
    expect(lassoSelect(m, c, cut).size).toBe(0)
    const members = lassoSelect(m, c, cut, { members: true })
    expect(members.size).toBeGreaterThan(0); for (const k of members) expect(k.startsWith('node:')).toBe(true)
  })
})
