import { describe, expect, it, vi } from 'vitest'
import { mount, scene } from '../home-layout-invariants.fixtures'
import { nodeLayoutKey, readLayout } from '../home-layout'
import { anchoredCardX, anchorWidth } from '../home-traffic'
import { cardWidth } from './card-width'
import { cards, expectTopLefts, fleet, LEGACY, mountWith, names, savedAs, topLeft } from './ramp-anchor.fixtures'

/**
 * 209 r4 (PM ruling 25 Sep 23:50, tmp/next191/209-type-ramp/RULING-r4.md), under Cards C-like widths: every card reserves
 * the run-glyph slot in its name row (+16 on a card whose name sets its width), whether or not a step is running.
 * (1) Settle never moves a card that has a saved entry, whether its width grows or shrinks. (2) A legacy width is a
 * constant of the saved entry, never live state. Arrangements are laid out and saved at their own widths (`savedAs`).
 */
const W = vi.hoisted(() => ({}) as import('./ramp-anchor.fixtures').Widths)
vi.mock('./card-width', async importOriginal => {
  const actual = await importOriginal<typeof import('./card-width')>()
  return { ...actual, cardWidth: (name: string, lead: boolean, runGlyph = false) => W.fn ? W.fn(name, lead, runGlyph) : actual.cardWidth(name, lead, true) }
})
const cardsC = (name: string, lead: boolean) => { const keep = W.fn; W.fn = undefined; try { return cardWidth(name, lead, true) } finally { W.fn = keep } }

describe('209 r4 · under Cards C widths (+16 reserved on long names)', () => {
  it('the mock is live: a long-named card reserves the glyph slot with no step running', () => {
    const f = mount(scene({ runs: [], agents: fleet(), receipts: [] }))
    const n = cards(f.model.nodes)[0]
    expect(n.runGlyph).toBeUndefined()
    expect(anchorWidth(n)).toBe(cardsC(n.agent!.title!, false))
    expect(cardsC(n.agent!.title!, false) - cardWidth(n.agent!.title!, false, false)).toBe(0) // the switch reads the C widths
    expect(anchorWidth(n)).not.toBe(LEGACY(n.agent!.title!, false, false)) // 13 → 12 px narrows by more than the +16 slot widens
  })

  it('a rename that SHRINKS saved cards moves no card: settle does not re-pack the saved group', () => {
    const { layout, expected } = savedAs(W, cardsC)
    const renamed = fleet(i => i === 0 ? 'Priya' : i === 1 ? 'Kip — Harness' : names[i])
    expectTopLefts(mountWith(layout, renamed).f.model.nodes, expected)
  })

  it('automatic entries as first saved (no explicit write, not a settle fixed point): a rename that SHRINKS moves no card', () => {
    // Cards C's RED on r3 (fix-C/PROGRESS.md 23:3x): pane1 246 → 102, settle re-packed the saved group upward.
    const s = scene({ runs: [], agents: fleet(), receipts: [] }), f = mount(s)
    const expected = new Map(cards(f.model.nodes).map(n => [nodeLayoutKey(n), topLeft(n)]))
    const renamed = fleet(i => i === 0 ? 'Priya' : i === 1 ? 'Kip — Harness' : names[i])
    const after = mountWith(readLayout(JSON.stringify(s.layout)), renamed).f
    expectTopLefts(after.model.nodes, expected)
  })

  it('Cards C\'s r3 case verbatim (entries at the DRAWN centre with the drawn width, first-frame y): a SHRINK moves no card', () => {
    const s = scene({ runs: [], agents: fleet(), receipts: [] }), f = mount(s), positions = JSON.parse(JSON.stringify(s.layout.positions))
    for (const n of cards(f.model.nodes)) { const e = positions[nodeLayoutKey(n)], w = anchorWidth(n)!; e.x = topLeft(n)[0] + w / 2; e.w = w }
    const expected = new Map(cards(mountWith(readLayout(JSON.stringify({ version: 1, positions }))).f.model.nodes).map(n => [nodeLayoutKey(n), topLeft(n)]))
    const renamed = fleet(i => i === 0 ? 'Priya' : i === 1 ? 'Kip — Harness' : names[i])
    expectTopLefts(mountWith(readLayout(JSON.stringify({ version: 1, positions })), renamed).f.model.nodes, expected)
  })

  it('a rename that GROWS a saved card moves no saved card', () => {
    const { layout, expected } = savedAs(W, cardsC)
    const renamed = fleet(i => i === 2 ? 'Docs — Documentation and Release Notes' : names[i])
    expectTopLefts(mountWith(layout, renamed).f.model.nodes, expected)
  })

  it('founder ≤ 219 legacy layout drawn at Cards C widths: every saved top-left holds', () => {
    const { layout, expected, delta } = savedAs(W, LEGACY, true)
    expect([...delta.values()].filter(d => Math.abs(d) > 1).length, 'widths change, so the check can fail').toBeGreaterThanOrEqual(2)
    expectTopLefts(mountWith(layout).f.model.nodes, expected)
  })

  it('a legacy entry: anchoredCardX is the same with the run glyph set and unset', () => {
    const f = mount(scene({ runs: [], agents: fleet(), receipts: [] }))
    const glyph = { runId: 'r', nodeId: 'n', graph: 'g', title: 'step' }
    for (const n of cards(f.model.nodes)) expect(anchoredCardX({ ...n, runGlyph: glyph }, 500, undefined)).toBe(anchoredCardX({ ...n, runGlyph: undefined }, 500, undefined))
  })
})
