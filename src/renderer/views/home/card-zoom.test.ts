/** 273 (founder, 1 Oct 19:05; A picked on judge 59c77dae; r2 rulings, the agent, 2 Oct): zooming out never reflows a card. A
 *  card is ONE picture: its box, interior, rows, counters and port marks are the same world geometry at every zoom, and
 *  the camera scales it. Above 70 % only its text grows, to read ≥ 11 px (F3: the status too), each span capped by
 *  281's row. At 70 % the layout freezes and the camera scales it below (F4). 316 r2 (founder picked "A · scaled card" on
 *  judge 316-compact-essentials): no compact variant replaces the card below 70 %, so it keeps every element. Headers and
 *  arrowheads: zoom-ramp.test.ts; rendered anchors: card-zoom.anchors.test.tsx. */
import { describe, expect, it } from 'vitest'
import { CARD_PX } from './card-layout'
import * as cardZoom from './card-zoom'
import { CARD_TEXT_ROWS, CARD_ZOOM, STATUS_MIN_PX, TEXT_SCALE_STEP, cardTextScales, statusMinScale } from './card-zoom'

const sweep = (from: number, to: number, step = .01) => { const out: number[] = []; for (let z = from; z >= to - 1e-9; z -= step) out.push(+z.toFixed(4)); return out }
const ROWS = ['name', 'subject', 'state'] as const

describe('273 A · card text grows inside its rows, down to 70 %, where it freezes', () => {
  it('every card text reads on screen from 140 % down to 70 % (332: the name ≥ 11 px, subject and status ≥ 10 px, 11/12 of it), never past its 281 row', () => {
    expect(CARD_TEXT_ROWS.name.rowPx).toBe(CARD_PX.name); expect(CARD_TEXT_ROWS.subject.rowPx).toBe(CARD_PX.subject); expect(CARD_TEXT_ROWS.state.rowPx).toBe(CARD_PX.statusRow)
    for (const z of sweep(1.4, CARD_ZOOM.freezeBelow)) {
      const k = cardTextScales(z)
      for (const row of ROWS) {
        const { fontPx, rowPx } = CARD_TEXT_ROWS[row], at = `${row} at z ${z}`
        expect(fontPx * k[row] * z, at).toBeGreaterThanOrEqual((row === 'name' ? CARD_ZOOM.minTextPx : 10) - 1e-9)
        expect(fontPx * k[row], at).toBeLessThanOrEqual(rowPx + 1e-9)
        expect(k[row], at).toBeGreaterThanOrEqual(1)
        if (fontPx * z >= CARD_ZOOM.minTextPx) expect(k[row], `${at}: already readable, drawn as designed`).toBe(1)
      }
    }
  })
  it('F3 as amended by 332 (founder, 5 Oct: "the state word reads BIGGER than the name"): one multiplier, so the status is 11/12 of the name at every zoom (10.6 px at 70 %, k 1.375) and never larger', () => {
    const k = cardTextScales(CARD_ZOOM.freezeBelow)
    expect(k.state).toBe(1.375); expect(k.state).toBe(k.name)
    expect(CARD_TEXT_ROWS.state.fontPx * k.state * CARD_ZOOM.freezeBelow).toBeCloseTo(10.59, 2)
    for (const z of sweep(1.4, .1)) { const s = cardTextScales(z); expect(CARD_TEXT_ROWS.state.fontPx * s.state, `z ${z}`).toBeLessThan(CARD_TEXT_ROWS.name.fontPx * s.name) }
  })
  it('V1 (r3): text grows in 1/8 steps (or at its row cap), so between 140 % and 70 % each row changes size at most 6 times, not every tick', () => {
    for (const row of ROWS) {
      const ks = sweep(1.4, CARD_ZOOM.freezeBelow, .001).map(z => cardTextScales(z)[row])
      for (const k of ks) expect(Number.isInteger(k / TEXT_SCALE_STEP) || k === CARD_TEXT_ROWS[row].rowPx / CARD_TEXT_ROWS[row].fontPx, `${row} k ${k}`).toBe(true)
      expect(ks.filter((k, i) => i && k !== ks[i - 1]).length, row).toBeLessThanOrEqual(6)
    }
  })
  it('F4: below 70 % nothing grows any more — every ramp holds its 70 % value, so the camera scales the card as a unit', () => {
    const at = cardTextScales(CARD_ZOOM.freezeBelow)
    for (const z of sweep(.69, .1)) expect(cardTextScales(z), `z ${z}`).toEqual(at)
  })
  it('316 r2 (PM ruling): the smallest status step reads ≥ 9 px down to 70 %, is never over the ramp, and holds below 70 %', () => {
    for (const z of sweep(1.4, CARD_ZOOM.freezeBelow)) {
      const k = statusMinScale(z)
      expect(CARD_TEXT_ROWS.state.fontPx * k * z, `z ${z}`).toBeGreaterThanOrEqual(STATUS_MIN_PX - 1e-9)
      expect(k, `z ${z}`).toBeLessThanOrEqual(cardTextScales(z).state)
      expect(Number.isInteger(k / TEXT_SCALE_STEP), `z ${z}`).toBe(true)
    }
    for (const z of sweep(.69, .1)) expect(statusMinScale(z)).toBe(statusMinScale(CARD_ZOOM.freezeBelow))
    expect(statusMinScale(CARD_ZOOM.freezeBelow)).toBe(1.25)
  })
  it('316 r2: no compact variant: card-zoom has no tier and no compact-row helpers, so no zoom swaps a card for a bare row', () => {
    for (const gone of ['cardZoomTier', 'compactFontPx', 'compactShowsSince', 'COMPACT_INSET', 'COMPACT_SINCE_MIN_PX']) expect(cardZoom, gone).not.toHaveProperty(gone)
    expect(CARD_ZOOM).not.toHaveProperty('compactBelow')
  })
})
