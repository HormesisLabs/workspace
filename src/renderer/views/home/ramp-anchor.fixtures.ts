/** Test support for the 209 anchor contract (ramp-anchor.test.ts, settle-rest.test.ts); not imported by production code.
 *  Both files mock `cardWidth` through a hoisted switch (`Widths`), so an arrangement can be laid out and SAVED at one set
 *  of widths (as a real saved layout was) and then drawn at another: that is what "at rest after a width change" means. */
import { expect } from 'vitest'
import { agent, drag, mount, scene } from '../home-layout-invariants.fixtures'
import { nodeLayoutKey, readLayout, type HomeLayout } from '../home-layout'
import { anchorWidth, contentBox } from '../home-traffic'
import { legacyCardWidth } from './card-width'
import type { HomeAgent, HomeMapNode } from '../home-map-model'

type WidthFn = (name: string, lead: boolean, runGlyph: boolean) => number
/** The hoisted switch each test file's `vi.mock('./card-width')` reads: `fn` unset = that file's "now" widths. */
export type Widths = { fn?: WidthFn }

export const names = ['Priya Y. — Card System Type Ramp Agent', 'Kip — Harness Verification Specialist', 'Docs', 'Lena T. — PM']
export const fleet = (title = (i: number) => names[i]): HomeAgent[] => names.map((_, i) => agent(`pane${i}`, 'a', 'Work', 'working', { title: title(i) }))
export const cards = (nodes: HomeMapNode[]) => nodes.filter(n => n.kind === 'agent')
export const topLeft = (n: HomeMapNode) => { const b = contentBox(n); return [b.left, b.top] }
export const width = (n: HomeMapNode) => { const b = contentBox(n); return b.right - b.left }
export const mountWith = (layout: HomeLayout, agents = fleet()) => { const s = scene({ runs: [], agents, receipts: [], layout }); return { s, f: mount(s) } }
/** founder ≤ 219's widths: every saved entry without `w` was drawn this wide. */
export const LEGACY: WidthFn = (name, lead) => legacyCardWidth(name, lead, false)

/** The fleet arranged and SAVED while cards are `saved` wide: a zero-delta explicit write stores where everything is drawn
 *  (as every write does), so the layout is a settle fixed point and its drawn top-lefts are the saved ones (`expected`).
 *  `legacy`: the card entries lose `w`, as founder ≤ 219 saved them. `delta`: today's width − the saved width, per card. */
export function savedAs(W: Widths, saved: WidthFn, legacy = false) {
  W.fn = saved
  try {
    const s0 = scene({ runs: [], agents: fleet(), receipts: [] }), f0 = mount(s0)
    const s = drag(s0, f0.model, nodeLayoutKey(cards(f0.model.nodes)[0]), { x: 0, y: 0 }), f = mount(s)
    const expected = new Map(cards(f.model.nodes).map(n => [nodeLayoutKey(n), topLeft(n)]))
    for (const n of cards(f.model.nodes)) expect(topLeft(n), 'the saved arrangement is a settle fixed point').toEqual(topLeft(cards(f0.model.nodes).find(c => c.id === n.id)!))
    const positions = JSON.parse(JSON.stringify(s.layout.positions)) as Record<string, Record<string, unknown>>
    if (legacy) for (const n of cards(f.model.nodes)) delete positions[nodeLayoutKey(n)].w
    else for (const n of cards(f.model.nodes)) expect(positions[nodeLayoutKey(n)].w).toBe(width(n))
    const was = new Map(cards(f.model.nodes).map(n => [nodeLayoutKey(n), width(n)]))
    W.fn = undefined
    const delta = new Map(cards(f.model.nodes).map(n => [nodeLayoutKey(n), anchorWidth(n)! - was.get(nodeLayoutKey(n))!]))
    return { layout: readLayout(JSON.stringify({ version: 1, positions, sizes: s.layout.sizes, fit: s.layout.fit })), expected, delta }
  } finally { W.fn = undefined }
}
export const expectTopLefts = (nodes: HomeMapNode[], expected: Map<string, number[]>) => {
  for (const n of cards(nodes)) {
    const [x, y] = expected.get(nodeLayoutKey(n))!, [left, top] = topLeft(n)
    expect(left, nodeLayoutKey(n)).toBeCloseTo(x, 6)
    expect(top, nodeLayoutKey(n)).toBeCloseTo(y, 6)
  }
}
