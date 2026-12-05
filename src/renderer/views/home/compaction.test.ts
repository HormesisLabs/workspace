import { describe, expect, it } from 'vitest'
import { collapseBands } from './compaction'
const u = (key: string, left: number, top: number, w = 100, h = 50, fixed = false) => ({ key, left, top, right: left + w, bottom: top + h, fixed })
describe('collapseBands', () => {
  it('closes empty bands to the gap and pulls the first unit to the floor', () => {
    const moves = collapseBands([u('a', 0, 100), u('b', 0, 400), u('c', 200, 420), u('d', 0, 900)], 'y', 12, 40, 0)
    expect(moves.get('a')).toBe(-60)   // 100 → 40 (floor)
    expect(moves.get('b')).toBe(-298)  // a ends at 90; b at 400 lands at 102 (gap 12)
    expect(moves.get('c')).toBe(-298)  // beside b: same band, same move
    expect(moves.get('d')).toBe(-(298 + (900 - 298) - (172 + 12))) // c ends at 172; d lands at 184
  })
  it('is a fixed point when no band is empty; keeps overlaps and side-by-side units as they are', () => {
    const units = [u('a', 0, 40), u('b', 112, 40), u('c', 0, 102), u('d', 0, 150)]
    expect(collapseBands(units, 'y', 12, 40).size).toBe(0)
    expect(collapseBands(units, 'x', 12, 0).size).toBe(0)
  })
  it('works along x with no floor: the first unit stays, later bands close', () => {
    const moves = collapseBands([u('a', 0, 0), u('b', 500, 0), u('c', 500, 200)], 'x', 12)
    expect(moves.get('a')).toBeUndefined(); expect(moves.get('b')).toBe(-388); expect(moves.get('c')).toBe(-388)
  })
})
describe('collapseBands slack', () => {
  it('a gutter up to one gap wider than the gap is not a void (an older arrangement\'s 16 px stays); a wider one closes to the gap', () => {
    expect(collapseBands([u('a', 0, 40), u('b', 0, 106)], 'y', 12, 40).size).toBe(0)   // 16 px gutter: kept
    expect(collapseBands([u('a', 0, 40), u('b', 0, 115)], 'y', 12, 40).get('b')).toBe(-(115 - 102)) // 25 px: closes to 12
    expect(collapseBands([u('a', 0, 52)], 'y', 12, 40, 8).size).toBe(0)               // first row within slack of the floor: kept
    expect(collapseBands([u('a', 0, 80)], 'y', 12, 40, 8).get('a')).toBe(-32)         // beyond it: pulled to floor + floorGap
  })
})
describe('collapseBands with a placed (fixed) unit', () => {
  it('a band the user placed stays; the bands after it close up toward it, the band before it is not pulled to it', () => {
    const moves = collapseBands([u('a', 0, 40), u('m', 0, 300, 100, 50, true), u('b', 0, 700)], 'y', 12, 40)
    expect(moves.get('a')).toBeUndefined()
    expect(moves.get('m')).toBeUndefined()          // placed: keeps its 300
    expect(moves.get('b')).toBe(-(700 - (350 + 12))) // closes up to the placed unit
  })
  it('units beside a placed unit share its band and stay too', () => {
    const moves = collapseBands([u('m', 0, 300, 100, 50, true), u('n', 120, 310), u('b', 0, 600)], 'y', 12, 40)
    expect(moves.get('n')).toBeUndefined(); expect(moves.get('b')).toBe(-(600 - 372))
  })
})

import { collapseBands as collapse319 } from './compaction'
describe('319 · a ghost opens its own band', () => {
  it('a live unit that starts above a held ghost still closes up to its floor; the ghost stays; what follows closes toward it', () => {
    // Backend raw at 280 under a floor of 212 (the rest pull); a folded group's held box 1096..1668 overlaps its bottom.
    const m = collapse319([{ key: 'backend', left: 0, top: 280, right: 500, bottom: 1140 }, { key: 'ghost', left: 0, top: 1096, right: 500, bottom: 1668, fixed: true, ghost: true }, { key: 'frontend', left: 0, top: 1860, right: 500, bottom: 2576 }], 'y', 12, 212)
    expect(m.get('backend')).toBe(-(280 - 212))
    expect(m.has('ghost')).toBe(false)
    expect(m.get('frontend')).toBe(-(1860 - 1668 - 12))
  })
  it('without the ghost flag a fixed unit still freezes its band (216c and hand-placed behaviour unchanged)', () => {
    const m = collapse319([{ key: 'a', left: 0, top: 280, right: 500, bottom: 1140 }, { key: 'pinned', left: 0, top: 1096, right: 500, bottom: 1668, fixed: true }], 'y', 12, 212)
    expect(m.has('a')).toBe(false)
  })
})
