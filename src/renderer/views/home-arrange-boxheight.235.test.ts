/** 235 r2b (verifier F, VERDICT-235-r2 (d)): a tidied container is packed by its DRAWN extent — from its header's top, without
 *  the padding above the strip that the canvas never draws. A box one padding taller made groups that sit tight above a
 *  neighbour look like they no longer fit, so the first Tidy relocated them 200–360 px. Pinned on her case. */
import { expect, it } from 'vitest'
import { arrangeHomeSelection } from './home-layout-engine'
import { headerLayoutKey } from './home-layout'
import { drag, FIXTURES, frame, mount, rawModel } from './home-layout-invariants.fixtures'

const AREA = { width: 1272, height: 845 }
it('Home131 a::Docs, dragged by (21.25, −9.5) to y 208.5, is tidied in place at y 212 (not relocated: 516 with a one-padding taller box)', () => {
  let s = FIXTURES.find(f => f.id === 'home131')!.build(); const m = mount(s)
  const key = headerLayoutKey('group', 'a::Docs')
  s = drag(s, m.model, key, { x: 21.25, y: -9.5 }); mount(s)
  const dragged = s.layout.positions[key]!.y
  expect(dragged).toBe(208.5)
  const selected = new Set([key])
  // Exactly the hook's options (useHomeLayout.arrangeSelection).
  const { layout, result } = arrangeHomeSelection(rawModel(s), s.layout, selected, 'tidy', AREA, { mode: 'tree', pinned: k => selected.has(k) ? false : s.layout.positions[k]?.manual === true })
  if (result.count && result.changed) s.layout = layout
  frame(s); frame(s)
  expect(s.layout.positions[key]?.y).toBe(212)
  expect(Math.abs(s.layout.positions[key]!.y - dragged)).toBeLessThan(12)
})
