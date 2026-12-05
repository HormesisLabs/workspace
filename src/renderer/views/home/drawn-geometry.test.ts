import { describe, expect, it } from 'vitest'
import { STOP_FAR, STOP_MID, STOP_NEAR } from '../../lib/home-lod'
import { drawnCardRect } from './drawn-geometry'

const base = { cx: 200, cy: 100, cardW: 258, cardH: 104 }
describe('drawnCardRect: the one geometry source for ring, related outline and badges', () => {
  it('is the saved slot at Near: the class box, never the inline-summary reserve below it (209, K13)', () => {
    expect(drawnCardRect({ ...base, stop: STOP_NEAR, zoom: 1 })).toEqual({ left: 71, top: 48, right: 329, bottom: 152 })
    expect(drawnCardRect({ ...base, stop: STOP_NEAR, zoom: 1, place: { x: 500, y: 500, rep: 'card' } }).bottom).toBe(152)
  })
  it('at Mid follows the pack point and the card scale, about the card centre', () => {
    const r = drawnCardRect({ ...base, stop: STOP_MID, zoom: 0.6, place: { x: 260, y: 140, rep: 'card', wpx: 160, hPx: 44 } })
    const s = Math.min(160 / (258 * .6), 44 / (104 * .6))
    expect((r.left + r.right) / 2).toBeCloseTo(260, 6); expect((r.top + r.bottom) / 2).toBeCloseTo(140, 6)
    expect(r.right - r.left).toBeCloseTo(258 * s, 6)
  })
  it('small reps are screen-sized around the pack point', () => {
    const r = drawnCardRect({ ...base, stop: STOP_FAR, zoom: 0.3, place: { x: 50, y: 60, rep: 'dot', wPx: 9 } })
    expect(r.right - r.left).toBeCloseTo(30, 6); expect((r.left + r.right) / 2).toBe(50)
  })
  it('applies the resize squeeze last, about the saved slot top-left (same order as the SVG transforms)', () => {
    const r = drawnCardRect({ ...base, stop: STOP_NEAR, zoom: 1, squeeze: { scale: .5 } })
    expect(r).toEqual({ left: 71, top: 48, right: 200, bottom: 100 })
  })
})
