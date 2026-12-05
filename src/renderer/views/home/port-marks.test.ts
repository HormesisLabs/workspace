/** The port-mark rules, as rules rather than as a screenshot (founder, 21 Sep, `port-marks-stacked.png`).
 *  Pure: no DOM, so each rule is readable on its own. The rendered side is `PortMarks.test.tsx`. */
import { describe, expect, it } from 'vitest'
import { PORT_INSET } from '../home-layout-graph'
import { TRACE_PITCH_PX } from './trace-routing'
import {
  PORT_COUNT_FLOOR, PORT_GLYPH_FLOOR, PORT_ICON_CAP, PORT_MARK_TARGET_PX,
  portMarkPaintPx, fanMarkPx, fanOut, fanOverflows, markBox, markCentre, portGrid, portMarkPx, portSpan, rollUpEdgeMarks, sideOf,
  snapToPortGrid, usablePortGrid,
  type PortLink,
} from './port-marks'

const card = { left: 0, top: 0, right: 240, bottom: 120 }
/** 281 (ALIGN-BRIEF #1): a mark is centred ON the edge's border line across it, and never runs past a corner along it. */
const onEdge = (b: { left: number; top: number; right: number; bottom: number }, o: { left: number; top: number; right: number; bottom: number }, side: 'left' | 'right' | 'top' | 'bottom') => {
  const across = side === 'left' ? (b.left + b.right) / 2 - o.left : side === 'right' ? (b.left + b.right) / 2 - o.right : side === 'top' ? (b.top + b.bottom) / 2 - o.top : (b.top + b.bottom) / 2 - o.bottom
  const along = side === 'left' || side === 'right' ? b.top >= o.top - 1e-9 && b.bottom <= o.bottom + 1e-9 : b.left >= o.left - 1e-9 && b.right <= o.right + 1e-9
  return Math.abs(across) < 1e-9 && along
}

describe('rule 1: one mark per card edge, whatever the link count', () => {
  const link = (key: string, y: number, unresolved = 1, waiting = false): PortLink =>
    ({ key, ownerId: 'card', at: { x: card.left, y }, unresolved, waiting, title: key })

  it('five open links on one edge roll up to ONE mark that stands for all five', () => {
    const marks = rollUpEdgeMarks([link('a', 10), link('b', 30), link('c', 50), link('d', 70), link('e', 90)], () => card)
    expect(marks).toHaveLength(1)
    expect(marks[0].side).toBe('left')
    expect(marks[0].links.map(l => l.key)).toEqual(['a', 'b', 'c', 'd', 'e'])   // in edge order, for the fan-out
    expect(marks[0].unresolved).toBe(5)
  })

  it('one mark per EDGE, not per card: two edges of one card are two marks, and they never merge', () => {
    const right = { key: 'r', ownerId: 'card', at: { x: card.right, y: 60 }, unresolved: 2, waiting: false, title: 'r' }
    const marks = rollUpEdgeMarks([link('a', 10), link('b', 40), right], () => card)
    expect(marks.map(m => m.side).sort()).toEqual(['left', 'right'])
    expect(marks.find(m => m.side === 'left')!.links).toHaveLength(2)
    expect(marks.find(m => m.side === 'right')!.links).toHaveLength(1)
  })

  it('the count of marks does not grow with the count of links', () => {
    for (const n of [1, 2, 5, 12, 40]) {
      const links = Array.from({ length: n }, (_, i) => link(`k${i}`, 4 + (i * (120 - 8)) / Math.max(1, n - 1 || 1)))
      const marks = rollUpEdgeMarks(links, () => card)
      expect(marks, `${n} links`).toHaveLength(1)
      expect(marks[0].links, `${n} links`).toHaveLength(n)
    }
  })
})

describe('rule 2: a mark stays ON a line only when that line is the waited-on one', () => {
  it('a waited-on link is never rolled up — it keeps its own mark on its own line', () => {
    const links: PortLink[] = [
      { key: 'quiet', ownerId: 'card', at: { x: 0, y: 20 }, unresolved: 3, waiting: false, title: 'quiet' },
      { key: 'waited', ownerId: 'card', at: { x: 0, y: 60 }, unresolved: 1, waiting: true, title: 'waited' },
    ]
    const marks = rollUpEdgeMarks(links, () => card)
    expect(marks).toHaveLength(1)
    expect(marks[0].links.map(l => l.key)).toEqual(['quiet'])
    expect(marks[0].unresolved).toBe(3)
  })
  it('a link with nothing unanswered and no wait produces no mark at all', () => {
    expect(rollUpEdgeMarks([{ key: 'k', ownerId: 'card', at: { x: 0, y: 20 }, unresolved: 0, waiting: false, title: 'k' }], () => card)).toEqual([])
  })
  it('an owner with no box is skipped rather than drawn at the origin', () => {
    expect(rollUpEdgeMarks([{ key: 'k', ownerId: 'gone', at: { x: 0, y: 20 }, unresolved: 1, waiting: false, title: 'k' }], () => undefined)).toEqual([])
  })
})

describe('rule 3: the mark is on the same port grid the router uses', () => {
  it('the grid is the lane pitch off the edge midpoint, inset PORT_INSET from both corners', () => {
    for (const zoom of [0.3, 1, 2]) {
      const grid = portGrid(card, 'left', zoom)
      const { lo, hi, mid } = portSpan(card, 'left')
      expect(lo).toBe(card.top + PORT_INSET); expect(hi).toBe(card.bottom - PORT_INSET)
      expect(grid).toContain(mid)
      for (const v of grid) expect(v, `zoom ${zoom}`).toBeGreaterThanOrEqual(lo - 1e-9)
      for (const v of grid) expect(v, `zoom ${zoom}`).toBeLessThanOrEqual(hi + 1e-9)
      const pitch = TRACE_PITCH_PX / zoom
      for (let i = 1; i < grid.length; i++) expect(grid[i] - grid[i - 1], `zoom ${zoom}`).toBeCloseTo(pitch, 6)
    }
  })
  it('a mark snaps to a grid slot, so it and its trace agree about where the port is', () => {
    for (const zoom of [0.3, 1, 2]) for (const pos of [3, 17, 61, 99, 200]) {
      const v = snapToPortGrid(card, 'left', zoom, pos)
      expect(portGrid(card, 'left', zoom), `${zoom}/${pos}`).toContain(v)
    }
  })
  it('an edge shorter than twice the inset still yields one usable slot rather than an empty grid', () => {
    const chip = { left: 0, top: 0, right: 296, bottom: 8 }
    expect(portGrid(chip, 'left', 1).length).toBeGreaterThanOrEqual(1)
    expect(portGrid(chip, 'top', 1).length).toBeGreaterThanOrEqual(1)
  })
})

describe('rule 4: a mark is never outside its card, at any class and any stop', () => {
  // Every class in the ladder the agent is landing, plus the chip and micro forms, at every LOD zoom.
  const classes: Array<[string, number, number]> = [
    ['needs-you', 463, 187], ['working', 420, 170], ['lead', 356, 140], ['coordinator', 300, 120],
    ['worker', 224, 88], ['chip', 160, 44], ['micro', 102, 28], ['sliver', 72, 20], ['dot', 16, 16],
  ]
  it('the mark is centred on the border on every edge, every class, every zoom, and never past a corner (281)', () => {
    for (const [name, w, h] of classes) for (const zoom of [0.1, 0.2, 0.45, 1, 2, 4]) {
      const box = { left: 0, top: 0, right: w / zoom, bottom: h / zoom }   // a class is a SCREEN size; world = /zoom
      const { size, show } = portMarkPx(w, h)
      if (show === 'none') continue
      for (const side of ['left', 'right', 'top', 'bottom'] as const) {
        const centre = markCentre(box, side, zoom, side === 'left' || side === 'right' ? box.top : box.left, size)
        expect(onEdge(markBox(centre, zoom, size), box, side), `${name} ${side} z${zoom}`).toBe(true)
      }
    }
  })
  it('the fanned-out links sit on the border too, and the expansion cannot push one past a corner', () => {
    for (const n of [2, 5, 12]) for (const zoom of [0.45, 1, 2]) {
      const links: PortLink[] = Array.from({ length: n }, (_, i) => ({ key: `k${i}`, ownerId: 'card', at: { x: card.left, y: 10 + i * 8 }, unresolved: 1, waiting: false, title: `k${i}` }))
      const mark = rollUpEdgeMarks(links, () => card)[0]
      const { size } = portMarkPx((card.right - card.left) * zoom, (card.bottom - card.top) * zoom)
      const fan = fanOut(card, 'left', zoom, mark, size)
      const px = fanMarkPx(card, 'left', zoom, mark, size)
      for (const { centre } of fan) expect(onEdge(markBox(centre, zoom, px), card, 'left'), `${n} links z${zoom}`).toBe(true)
      // Containment is not the promise — the card promises every link is REACHABLE, which needs its own centre.
      // This loop asserted containment only, which is how the fan came to stack two marks on one slot unnoticed.
      expect(new Set(fan.map(f => f.centre.y)).size, `${n} links z${zoom}`).toBe(fan.length)
      if (!fanOverflows(card, 'left', zoom, mark, size)) expect(fan.map(f => f.centre.y), `${n} links z${zoom}`).toHaveLength(n)
      else expect(fan, `${n} links z${zoom}`).toHaveLength(0)   // all or nothing; never a partial, never a stack
    }
  })

  it('every link a mark stands for gets its OWN centre — the 101 configurations that used to stack', () => {
    // The reviewer's sweep (REVIEW-connections.md): 7 card classes × 7 zooms × 7 fan sizes, all four edges.
    const sizes: Array<[number, number]> = [[463, 187], [420, 170], [356, 140], [300, 120], [224, 88], [160, 44], [102, 28]]
    let seated = 0
    for (const [w, h] of sizes) for (const zoom of [0.25, 0.3, 0.35, 0.5, 0.6, 0.784, 1]) for (const n of [2, 3, 4, 5, 7, 9, 12]) {
      const box = { left: 0, top: 0, right: w, bottom: h }
      const { size, show } = portMarkPx(w * zoom, h * zoom)
      if (show === 'none') continue
      for (const side of ['left', 'right', 'top', 'bottom'] as const) {
        const alongLo = side === 'left' || side === 'right' ? box.top : box.left
        const links: PortLink[] = Array.from({ length: n }, (_, i) => ({
          key: `k${i}`, ownerId: 'card',
          at: side === 'left' ? { x: box.left, y: alongLo + 10 + i * 8 } : side === 'right' ? { x: box.right, y: alongLo + 10 + i * 8 }
            : side === 'top' ? { x: alongLo + 10 + i * 8, y: box.top } : { x: alongLo + 10 + i * 8, y: box.bottom },
          unresolved: 1, waiting: false, title: `k${i}`,
        }))
        const mark = rollUpEdgeMarks(links, () => box)[0]
        if (!mark || mark.side !== side) continue
        const fan = fanOut(box, side, zoom, mark, size)
        const px = fanMarkPx(box, side, zoom, mark, size)
        const where = `${w}x${h} ${side} z${zoom} n${n}`
        const key = (c: { x: number; y: number }) => `${c.x.toFixed(6)},${c.y.toFixed(6)}`
        expect(new Set(fan.map(f => key(f.centre))).size, where).toBe(fan.length)   // no two marks on one centre
        expect(fan.length === n || fan.length === 0, where).toBe(true)
        for (const { centre } of fan) expect(onEdge(markBox(centre, zoom, px), box, side), where).toBe(true)
        for (let i = 1; i < fan.length; i++) {
          const a = fan[i-1].centre, b = fan[i].centre
          expect(Math.hypot(a.x-b.x,a.y-b.y)*zoom, where).toBeGreaterThanOrEqual(portMarkPaintPx(px)+1-1e-6)
        }
        if (fan.length) seated++
      }
    }
    expect(seated, 'the sweep has to actually fan somewhere or it proves nothing').toBeGreaterThan(100)
  })

  it('the fan respects its glyph floor and declares crowding when separated paint cannot fit', () => {
    // The founder's own lead card at the fleet-overview stop: the right edge rolls up 4 links (CARD-connections.md).
    const lead = { left: 0, top: 0, right: 356, bottom: 140 }
    const links: PortLink[] = Array.from({ length: 4 }, (_, i) => ({ key: `k${i}`, ownerId: 'card', at: { x: lead.right, y: 30 + i * 20 }, unresolved: 1, waiting: false, title: `k${i}` }))
    const mark = rollUpEdgeMarks(links, () => lead)[0]
    for (const zoom of [0.25, 0.3, 0.784]) {
      const { size } = portMarkPx(356 * zoom, 140 * zoom)
      const px = fanMarkPx(lead, 'right', zoom, mark, size)
      expect(px, `z${zoom} floor`).toBeGreaterThanOrEqual(PORT_GLYPH_FLOOR)
      expect(px, `z${zoom} ceiling`).toBeLessThanOrEqual(size)
      // At .25/.3 distinct slots exist, but their full painted discs cannot fit.
      expect(fanOut(lead, 'right', zoom, mark, size), `z${zoom} complete paint fits or explicit crowded state`).toHaveLength(zoom < .5 ? 0 : 4)
    }
    // At 12 px that edge has only three slots at 0.25; shrinking cannot make four separated discs fit.
    expect(usablePortGrid(lead, 'right', 0.25, 12).length).toBeLessThan(4)
    expect(fanMarkPx(lead, 'right', 0.25, mark, 12)).toBeLessThan(12)
  })
  it('281: the mark is centred ON the border line — one anchor on every card, where its wire ends', () => {
    // 21 Sep inset it by half itself (`card.left + size / 2`) against an overhang; on release259 that read as a disc
    // straddling the frame at an arbitrary offset (ALIGN-BRIEF #1). It is now on the line, and drawn on hover only.
    const { size } = portMarkPx(240, 120)
    const centre = markCentre(card, 'left', 1, 60, size)
    expect(centre.x).toBeCloseTo(card.left, 6)
    expect(markBox(centre, 1, size).left).toBeCloseTo(card.left - size / 2, 6)
  })
})

describe('rule 5: the size comes from the card class, with the legibility floors', () => {
  it('a mark is at most ICON_CAP of the card height and a quarter of its width', () => {
    for (const [w, h] of [[463, 187], [356, 140], [224, 88], [160, 44], [102, 28], [72, 20], [16, 16]]) {
      const { size } = portMarkPx(w, h)
      expect(size, `${w}x${h}`).toBeLessThanOrEqual(h * PORT_ICON_CAP + 1e-9)
      expect(size, `${w}x${h}`).toBeLessThanOrEqual(w / 4 + 1e-9)
    }
  })
  it('a smaller card never carries a larger mark', () => {
    let previous = Infinity
    for (const [w, h] of [[463, 187], [420, 170], [356, 140], [300, 120], [224, 88], [160, 44], [102, 28], [72, 20], [16, 16]]) {
      const { size } = portMarkPx(w, h)
      expect(size, `${w}x${h}`).toBeLessThanOrEqual(previous)
      previous = size
    }
  })
  it('a card that can hold one gets the 12 px target; the class only ever takes size away', () => {
    expect(portMarkPx(2000, 2000).size).toBe(PORT_MARK_TARGET_PX)   // a huge card does not get a huge port
    expect(portMarkPx(463, 187).size).toBe(PORT_MARK_TARGET_PX)
    expect(portMarkPx(100, 25).size).toBeLessThan(PORT_MARK_TARGET_PX)   // 25 * .4 = 10
    for (const [w, h] of [[463, 187], [160, 44], [102, 28], [72, 20]]) expect(portMarkPx(w, h).size).toBeLessThanOrEqual(PORT_MARK_TARGET_PX)
  })
  it('below the glyph floor nothing is drawn — the mark never becomes a smudge', () => {
    expect(portMarkPx(400, PORT_GLYPH_FLOOR / PORT_ICON_CAP).show).toBe('glyph')
    expect(portMarkPx(400, (PORT_GLYPH_FLOOR - 1) / PORT_ICON_CAP).show).toBe('none')
    expect(portMarkPx(400, (PORT_GLYPH_FLOOR - 1) / PORT_ICON_CAP).size).toBe(0)
    // A 12 px mark is under the class's count floor, so a port mark never carries a number at all.
    expect(PORT_MARK_TARGET_PX).toBeLessThan(PORT_COUNT_FLOOR)
  })
})

describe('sideOf picks the nearest edge and never a side the point is not on', () => {
  it.each([
    [{ x: 0, y: 60 }, 'left'], [{ x: 240, y: 60 }, 'right'],
    [{ x: 120, y: 0 }, 'top'], [{ x: 120, y: 120 }, 'bottom'],
  ] as const)('%o → %s', (p, side) => expect(sideOf(card, p)).toBe(side))
})

describe('187 rendered fan paint regression', () => {
  it('does not mistake distinct six-pixel grid centers for non-overlapping twelve-pixel discs', () => {
    const box = { left: 0, top: 0, right: 112, bottom: 50 }
    const links: PortLink[] = Array.from({ length: 5 }, (_, i) => ({ key: `r${i}`, ownerId: 'lead', at: { x: 0, y: 13 + i * 6 }, unresolved: 1, waiting: false, title: `r${i}` }))
    const mark = rollUpEdgeMarks(links, () => box)[0]
    const size = portMarkPx(112, 50).size
    const fan = fanOut(box, 'left', 1, mark, size)
    const painted = fanMarkPx(box, 'left', 1, mark, size) * 17.5 / 16
    for (let i = 1; i < fan.length; i++) expect(fan[i].centre.y - fan[i - 1].centre.y).toBeGreaterThanOrEqual(painted + 1)
    if (!fan.length) expect(fanOverflows(box, 'left', 1, mark, size)).toBe(true)
  })
})
