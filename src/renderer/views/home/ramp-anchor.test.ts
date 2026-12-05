import { describe, expect, it, vi } from 'vitest'
import { drag, mount, scene } from '../home-layout-invariants.fixtures'
import { nodeLayoutKey, readLayout } from '../home-layout'
import { anchoredCardX, anchorWidth, contentBox, restingSlot } from '../home-traffic'
import { fitCardsOf } from '../home-compress'
import { cardWidth } from './card-width'
import { cards, expectTopLefts, fleet, LEGACY, mountWith, names, savedAs, topLeft, width } from './ramp-anchor.fixtures'

/**
 * 209 anchor contract (PM rulings 25 Sep, tmp/next191/209-type-ramp/RULING-REST.md + addendum + RULING-r4.md): a saved
 * card's TOP-LEFT never changes at rest. ANY width change (the 12 px type ramp, a reserved run-glyph slot, a rename) keeps
 * the left and top edges; only the right edge moves, and settle never moves a saved card. A saved anchor is a centre stored
 * with the width it was drawn at (`w`); legacy entries (no `w`) were drawn at `legacyCardWidth` (no glyph).
 * Each case lays the arrangement out and saves it at the OLD widths (`savedAs`), then draws it at today's.
 */
const W = vi.hoisted(() => ({}) as import('./ramp-anchor.fixtures').Widths)
vi.mock('./card-width', async importOriginal => {
  const actual = await importOriginal<typeof import('./card-width')>()
  return { ...actual, cardWidth: (name: string, lead: boolean, runGlyph = false) => W.fn ? W.fn(name, lead, runGlyph) : actual.cardWidth(name, lead, runGlyph) }
})
/** Today's width (the unmocked `cardWidth`), callable while a saved regime is switched on. */
const today = (name: string, lead: boolean, runGlyph: boolean) => { const keep = W.fn; W.fn = undefined; try { return cardWidth(name, lead, runGlyph) } finally { W.fn = keep } }

describe('209 · a saved card keeps its top-left through any width change', () => {
  it('a legacy card at a saved top-left, narrowed 13 → 12 px names, keeps the same top-left', () => {
    const { layout, expected, delta } = savedAs(W, LEGACY, true)
    expect([...delta.values()].filter(d => d < -1).length, 'names narrow some cards, so the check can fail').toBeGreaterThanOrEqual(2)
    expect([...delta.values()].some(d => d === 0), 'a class-floor card too').toBe(true)
    const { f } = mountWith(layout)
    expectTopLefts(f.model.nodes, expected)
    for (const n of cards(f.model.nodes)) expect(width(n)).toBe(anchorWidth(n)) // only the right edge moved
  })

  it.each([37, -23, 16, -16, 0.5])('any width delta (saved %s px wider than drawn) keeps the saved top-left', d => {
    const { layout, expected, delta } = savedAs(W, (name, lead, g) => today(name, lead, g) + d)
    expect([...delta.values()].every(x => x === -d)).toBe(true)
    expectTopLefts(mountWith(layout).f.model.nodes, expected)
  })

  it('a rename that changes the width keeps the top-left (nothing here is specific to the type ramp)', () => {
    const { layout, expected } = savedAs(W, today)
    const renamed = fleet(i => i === 0 ? 'Priya' : i === 1 ? 'Kip — Harness' : names[i])
    expectTopLefts(mountWith(layout, renamed).f.model.nodes, expected)
  })

  it('loading never rewrites the saved entry (C1); a save and reload draws the same top-left', () => {
    const { layout, expected } = savedAs(W, LEGACY, true), saved = JSON.stringify(layout.positions)
    const { s } = mountWith(layout)
    expect(JSON.stringify(s.layout.positions)).toBe(saved)
    expectTopLefts(mountWith(readLayout(JSON.stringify(s.layout))).f.model.nodes, expected)
  })

  it('a drag writes the drawn centre with the drawn width, and moves the card by exactly the drag', () => {
    const { layout, expected, delta } = savedAs(W, LEGACY, true)
    const { s, f } = mountWith(layout)
    const n = cards(f.model.nodes).find(c => delta.get(nodeLayoutKey(c))! < -1)!, key = nodeLayoutKey(n)
    const moved = drag(s, f.model, key, { x: 40, y: 0 })
    expect(moved.layout.positions[key].w).toBe(anchorWidth(n))
    const after = cards(mount(moved).model.nodes).find(c => nodeLayoutKey(c) === key)!
    expect(topLeft(after)[0]).toBeCloseTo(expected.get(key)![0] + 40, 6)
    expect(topLeft(after)[1]).toBeCloseTo(expected.get(key)![1], 6)
  })

  it('a new card stores the width it is drawn at and is never shifted; `w: 0` (placed before drawn) draws at its centre', () => {
    const s = scene({ runs: [], agents: fleet(), receipts: [] }), first = mount(s)
    for (const n of cards(first.model.nodes)) expect(s.layout.positions[nodeLayoutKey(n)].w).toBe(anchorWidth(n))
    const again = mountWith(readLayout(JSON.stringify(s.layout))).f
    for (const n of cards(again.model.nodes)) expect(n.x).toBe(cards(first.model.nodes).find(c => c.id === n.id)!.x)
    const n = cards(first.model.nodes)[0]
    expect(anchoredCardX(n, 500, 0)).toBe(500)
    expect(anchoredCardX(n, 500, anchorWidth(n)! + 10)).toBe(495)
  })

  it('r4 · a legacy card keeps its left edge when its run step starts or ends: the legacy width is a constant (no glyph)', () => {
    const f = mount(scene({ runs: [], agents: fleet(), receipts: [] }))
    const glyph = { runId: 'r', nodeId: 'n', graph: 'g', title: 'step' }
    for (const n of cards(f.model.nodes)) {
      const on = { ...n, runGlyph: glyph }, off = { ...n, runGlyph: undefined }
      const leftOf = (c: typeof n) => anchoredCardX(c, 500, undefined) - anchorWidth(c)! / 2
      expect(leftOf(on), nodeLayoutKey(n)).toBeCloseTo(leftOf(off), 9)
    }
  })

  it('r4 · a group\'s resize floor and display pack use the DRAWN widths (R1); only settle uses the saved width', () => {
    const { layout, delta } = savedAs(W, LEGACY, true)
    expect([...delta.values()].some(d => d < -1)).toBe(true)
    const f = mountWith(layout).f
    for (const c of fitCardsOf(cards(f.model.nodes))) {
      const n = cards(f.model.nodes).find(x => nodeLayoutKey(x) === c.key)!
      expect(c.rect.left).toBe(contentBox(n).left)
      expect(c.rect.right, c.key).toBe(contentBox(n).right)
      expect(restingSlot(n).right - restingSlot(n).left).toBe(width(n) - delta.get(c.key)!) // settle's slot: the saved width
    }
  })
})

