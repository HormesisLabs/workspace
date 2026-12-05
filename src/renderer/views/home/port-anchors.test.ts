/** Slice B (`tmp/next177/PLAN-mock-parity.md`, from SPEC §3.4 of the 14 Sep mock): a port may anchor to a ROW, not
 *  only to a card. Slice A owns the rows and has not landed, so these pin the MODEL against the shapes the agent
 *  committed in INBOX 10:22 — including the one rule that had to be scoped, his fallback ladder, and the promise that
 *  with no rows drawn nothing changes. */
import { describe, expect, it } from 'vitest'
import {
  PORT_DOT_PX, TASKS_HEAD_ROW_ID, TASKS_MORE_ROW_ID, facingSide, markBox, markCentre, portCollisions, portGrid,
  portMarkPx, resolvePort, rowPortRungs,
  type PortAnchor, type PortBox, type TaskRowPort,
} from './port-marks'

const card: PortBox = { left: 0, top: 0, right: 240, bottom: 120 }
/** 281 (ALIGN-BRIEF #1): a mark is centred ON the edge's border line across it, and never runs past a corner along it. */
const onEdge = (b: PortBox, o: PortBox, side: 'left' | 'right' | 'top' | 'bottom') => {
  const across = side === 'left' ? (b.left + b.right) / 2 - o.left : side === 'right' ? (b.left + b.right) / 2 - o.right : side === 'top' ? (b.top + b.bottom) / 2 - o.top : (b.top + b.bottom) / 2 - o.bottom
  const along = side === 'left' || side === 'right' ? b.top >= o.top - 1e-9 && b.bottom <= o.bottom + 1e-9 : b.left >= o.left - 1e-9 && b.right <= o.right + 1e-9
  return Math.abs(across) < 1e-9 && along
}
const size = portMarkPx(240, 120).size
const cardAnchor: PortAnchor = { kind: 'card', cardId: 'c' }
/** Slice A's ids are content-derived and never an index (the agent, INBOX 10:22). */
const rowAnchor = (id: string): PortAnchor => ({ kind: 'row', cardId: 'c', rowId: id })
const row = (rowId: string, centre: number, height = 18): TaskRowPort => ({ rowId, centre, height })
const drawn = [row(TASKS_HEAD_ROW_ID, 20, 14), row('run:R1', 44), row('lane:L2', 68), row(TASKS_MORE_ROW_ID, 92, 14)]

describe('with no rows drawn, nothing changes — this is why it can ship before slice A', () => {
  it('a row anchor resolves exactly as the card anchor does, with rows omitted or empty', () => {
    for (const rows of [undefined, [] as TaskRowPort[]]) {
      for (const side of ['left', 'right', 'top', 'bottom'] as const) for (const zoom of [0.45, 1, 2]) {
        const asCard = resolvePort(cardAnchor, { box: card }, side, zoom, size, 60)
        const asRow = resolvePort(rowAnchor('run:R1'), { box: card, rows }, side, zoom, size, 60)
        expect(asRow.centre, `${side} z${zoom}`).toEqual(asCard.centre)
        expect(asRow.rung, 'the last rung always exists, so a circuit is never dropped').toBe('card')
        expect(asRow.onRow, 'it says so, so the caller draws one port for the card').toBe(false)
      }
    }
  })
  it('a card anchor is still grid-snapped, exactly as before — and drawn rows do not change that', () => {
    for (const zoom of [0.45, 1, 2]) {
      const p = resolvePort(cardAnchor, { box: card, rows: drawn }, 'left', zoom, size, 37)
      expect(portGrid(card, 'left', zoom)).toContain(p.centre.y)
      expect(p.centre).toEqual(markCentre(card, 'left', zoom, 37, size))
      expect(p.rung).toBe('card')
    }
  })
})

describe('a ROW port sits level with its row — the scoped rule', () => {
  it('it is at the row centre, NOT at the nearest grid slot', () => {
    // A row centre deliberately chosen to fall between two grid slots.
    const grid = portGrid(card, 'left', 1)
    const between = (grid[2] + grid[3]) / 2
    const p = resolvePort(rowAnchor('run:R1'), { box: card, rows: [row('run:R1', between)] }, 'left', 1, size)
    expect(p.rung).toBe('row')
    expect(p.onRow).toBe(true)
    expect(p.centre.y).toBeCloseTo(between, 6)
    expect(grid, 'a row port is not snapped — that is the point of the mock').not.toContain(p.centre.y)
  })
  it('but it still sits on the border and cannot run past a corner, on any edge at any zoom (281)', () => {
    for (const side of ['left', 'right', 'top', 'bottom'] as const) for (const zoom of [0.2, 0.45, 1, 2, 4]) {
      const span = side === 'left' || side === 'right' ? [card.top, card.bottom] : [card.left, card.right]
      // Rows pushed hard against both corners, and past them.
      for (const centre of [span[0] - 50, span[0], span[0] + 1, (span[0] + span[1]) / 2, span[1] - 1, span[1], span[1] + 50]) {
        const p = resolvePort(rowAnchor('run:R1'), { box: card, rows: [row('run:R1', centre)] }, side, zoom, size)
        expect(onEdge(markBox(p.centre, zoom, size), card, side), `${side} z${zoom} row@${centre}`).toBe(true)
      }
    }
  })
  it('the port dot is the mock\'s 3.6 px, independent of the mark size', () => {
    expect(PORT_DOT_PX).toBe(3.6)
    expect(PORT_DOT_PX).toBeLessThan(size)
  })
  it('a re-order moves the port with its row, because the id is not an index', () => {
    const before = resolvePort(rowAnchor('lane:L2'), { box: card, rows: drawn }, 'left', 1, size)
    const after = resolvePort(rowAnchor('lane:L2'), { box: card, rows: [...drawn].reverse() }, 'left', 1, size)
    expect(after.centre).toEqual(before.centre)
    expect(after.rung).toBe('row')
  })
})

describe('the fallback ladder: row → +N more → tasks:head → card (Ravi H., SPEC §2.5)', () => {
  it('an undrawn row falls to `+N more`, which is where the founder clicks to see it', () => {
    const p = resolvePort(rowAnchor('obligation:O9'), { box: card, rows: drawn }, 'left', 1, size)
    expect(p.rung).toBe('more')
    expect(p.centre.y).toBeCloseTo(92, 6)
    expect(p.onRow, 'it IS drawn on a row — just not the one asked for').toBe(true)
  })
  it('with no `+N more` row it falls to the Tasks header', () => {
    const rows = drawn.filter(r => r.rowId !== TASKS_MORE_ROW_ID)
    const p = resolvePort(rowAnchor('obligation:O9'), { box: card, rows }, 'left', 1, size)
    expect(p.rung).toBe('head')
    expect(p.centre.y).toBeCloseTo(20, 6)
  })
  it('a collapsed card draws the header alone, and every circuit lands on it', () => {
    const rows = [row(TASKS_HEAD_ROW_ID, 20, 14)]
    for (const id of ['run:R1', 'lane:L2', 'delivery:D3', 'needs-you:W4']) {
      expect(resolvePort(rowAnchor(id), { box: card, rows }, 'right', 1, size).rung).toBe('head')
    }
  })
  it('the header itself resolves to itself, not to `+N more` above it', () => {
    const p = resolvePort(rowAnchor(TASKS_HEAD_ROW_ID), { box: card, rows: drawn }, 'left', 1, size)
    expect(p.rung).toBe('row')
    expect(p.centre.y).toBeCloseTo(20, 6)
  })
  it('rowPortRungs reports the whole ladder, so a caller can ask without drawing', () => {
    expect(rowPortRungs(drawn, 'run:R1').map(r => r.rung)).toEqual(['row', 'more', 'head'])
    expect(rowPortRungs(drawn, 'obligation:O9').map(r => r.rung)).toEqual(['more', 'head'])
    expect(rowPortRungs(drawn.filter(r => r.rowId !== TASKS_MORE_ROW_ID), 'obligation:O9').map(r => r.rung)).toEqual(['head'])
    expect(rowPortRungs(undefined, 'run:R1'), 'no section drawn — the caller uses the card').toEqual([])
    expect(rowPortRungs(drawn, TASKS_MORE_ROW_ID).map(r => r.rung), 'never the same row twice').toEqual(['row', 'head'])
  })
})

describe('facingSide: a row\'s link leaves the edge that faces its target (SPEC 3.4)', () => {
  it.each([
    ['right', { left: 600, top: 40, right: 700, bottom: 100 }],
    ['left', { left: -600, top: 40, right: -500, bottom: 100 }],
    ['bottom', { left: 100, top: 600, right: 200, bottom: 700 }],
    ['top', { left: 100, top: -600, right: 200, bottom: -500 }],
  ] as const)('a target %s of the card', (side, target) => expect(facingSide(card, target)).toBe(side))
  it('a diagonal target picks the axis it is further along, never a corner', () => {
    expect(facingSide(card, { left: 900, top: 300, right: 1000, bottom: 400 })).toBe('right')
    expect(facingSide(card, { left: 300, top: 900, right: 400, bottom: 1000 })).toBe('bottom')
  })
})

describe('portCollisions reports crowding rather than hiding it', () => {
  const at = (centre: number, height = 8) => resolvePort(rowAnchor('r'), { box: card, rows: [row('r', centre, height)] }, 'left', 1, size)
  it('rows closer together than a mark collide, and it says which', () => {
    expect(portCollisions([10, 14, 60].map(c => at(c)), 1, size)).toEqual([[0, 1]])
  })
  it('well-spaced rows do not collide, and ports on different edges never do', () => {
    expect(portCollisions([20, 60, 100].map(c => at(c, 18)), 1, size)).toEqual([])
    const a = at(60, 18)
    const b = resolvePort(rowAnchor('r2'), { box: card, rows: [row('r2', 60)] }, 'right', 1, size)
    expect(portCollisions([a, b], 1, size), 'same y, opposite edges').toEqual([])
  })
  it('it never MOVES a port off its row — crowding is the card class\'s problem, not this module\'s', () => {
    const rows = [10, 12].map(c => at(c, 6))
    expect(portCollisions(rows, 1, size)).toHaveLength(1)
    expect(rows[0].centre.y).toBeCloseTo(10, 6)   // still on its row
    expect(rows[1].centre.y).toBeCloseTo(12, 6)
  })
})
