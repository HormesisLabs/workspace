import { describe, expect, it } from 'vitest'
import { captured140 } from '../home-captured-140.data'
import { homeContainers } from '../home-containers'
import { mount, scene } from '../home-layout-invariants.fixtures'
import { contentBox } from '../home-traffic'
import { TREE_GAPS } from '../home-tree-metrics'
import { nodeLayoutKey, readLayout } from '../home-layout'
import { CARD_BASE_H } from './card-width'
import { REST } from './reserve-hug.rest-positions.data'

/**
 * 209 r2 (PM ruling (a) on VERDICT-209-type-ramp, D1 206 → 1,384): the card is painted at its class box (K13), so the
 * slot it reserves in pack and hug is the class box too. The inline-summary reserve below it (`detailHeight`, up to 32)
 * no longer widens any slot: auto-sized boxes hug the smaller cards, founder-sized (pinned) boxes keep his size, and no
 * card moves at rest (only box extents and fresh arranges follow the new sizes).
 */
function founder() {
  const s = scene({ runs: [], agents: structuredClone(captured140.agents), receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [], expandedGroups: [...captured140.expandedGroups] } })
  const f = mount(s)
  return { s, f, containers: homeContainers(f.model, s.layout.sizes) }
}
const isLead = (n: { leadership?: unknown; lead?: { roles: Array<{ kind: string }> } }) => !!n.leadership || !!n.lead?.roles.some(r => r.kind === 'lead-group' || r.kind === 'coordinator')

describe('209 r2 · the reserve is not part of any slot (D1)', () => {
  it('the fixture carries real reserves, so the checks below can fail', () => {
    const { f } = founder()
    expect(f.model.nodes.filter(n => n.kind === 'agent' && (n.detailHeight ?? 0) > 0).length).toBeGreaterThan(10)
  })
  it('a card slot is its class box, whatever reserve was saved below it', () => {
    const { f } = founder()
    for (const n of f.model.nodes.filter(n => n.kind === 'agent')) {
      const b = contentBox(n)
      expect(b.bottom - b.top, nodeLayoutKey(n)).toBe(isLead(n) ? CARD_BASE_H.lead : CARD_BASE_H.worker)
    }
  })
  it('an auto-sized group hugs its cards: its bottom is the lowest card + the card pad (or its header floor), never + the reserve', () => {
    const { s, f, containers } = founder()
    let checked = 0
    // Only boxes with no stored size at all: a stored size (pinned or an arrangement's) holds by GAPS 23.
    for (const c of containers.filter(c => c.kind === 'group' && !s.layout.sizes?.[c.sizeKey] && !c.sizeKey.endsWith(':collapsed'))) {
      const cards = f.model.nodes.filter(n => n.kind === 'agent' && n.x >= c.left && n.x <= c.right && n.y >= c.top && n.y <= c.bottom)
      if (!cards.length) continue
      const lowest = Math.max(...cards.map(n => n.y + (isLead(n) ? CARD_BASE_H.lead : CARD_BASE_H.worker) / 2))
      // The header floor: a group's box reaches its header strip (g.y + 36 = box top + 44) however few cards it holds.
      expect(c.bottom, c.key).toBeLessThanOrEqual(Math.max(lowest + TREE_GAPS.cardPad, c.top + 44) + 0.5)
      checked++
    }
    expect(checked).toBeGreaterThan(3)
  })
  it('founder-sized (pinned) boxes keep his size', () => {
    const { s, containers } = founder()
    const pinned = containers.filter(c => s.layout.sizes?.[c.sizeKey]?.pinned)
    for (const c of pinned) expect([c.right - c.left, c.bottom - c.top], c.key).toEqual([Math.max(c.minWidth, s.layout.sizes![c.sizeKey].width), Math.max(c.minHeight, s.layout.sizes![c.sizeKey].height)])
  })
  it('no card moves at rest: the founder fixture settles exactly where release210 settled it (cards and groups)', () => {
    // `reserve-hug.rest-positions.json`: captured-140's settled positions on release210 + 209 r1 (before this change),
    // taken with this same pipeline (mount). The at-rest settle stacks on `restingSlot`, so none of them may change.
    const { f } = founder()
    const pos = Object.fromEntries(f.model.nodes.map(n => [nodeLayoutKey(n) + ' ' + n.kind, [+n.x.toFixed(1), +n.y.toFixed(1), n.projectKey]]))
    const groups = Object.fromEntries(f.model.groups.map(g => [g.kind + ':' + g.key, [g.x, g.y]]))
    expect(Object.keys(REST.pos).length).toBeGreaterThan(80)
    expect(pos).toEqual(REST.pos)
    expect(groups).toEqual(REST.groups)
  })

})
