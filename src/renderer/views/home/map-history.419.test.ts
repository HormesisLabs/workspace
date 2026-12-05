import { describe, expect, it } from 'vitest'
import { MAX_MAP_VIEWS, currentMapView, mapBack, mapForward, pushMapView, sameView, startMapHistory } from './map-history'

/** 419: the map's own back/forward — where the human has LOOKED, one entry per deliberate view. */
const v = (x: number, zoom = 1) => ({ x, y: 0, zoom })

describe('419: map history (pure)', () => {
  it('back and forward walk the views; at either end nothing happens (the same history comes back)', () => {
    let h = startMapHistory(v(0))
    h = pushMapView(h, v(100))
    h = pushMapView(h, v(200))
    expect(currentMapView(h)).toEqual(v(200))
    h = mapBack(h); expect(currentMapView(h)).toEqual(v(100))
    h = mapBack(h); expect(currentMapView(h)).toEqual(v(0))
    expect(mapBack(h), 'the start: no step, never a jump elsewhere').toBe(h)
    h = mapForward(mapForward(h)); expect(currentMapView(h)).toEqual(v(200))
    expect(mapForward(h), 'the end').toBe(h)
  })

  it('a new view after a back drops the forward branch (browser rule)', () => {
    let h = pushMapView(pushMapView(startMapHistory(v(0)), v(100)), v(200))
    h = mapBack(mapBack(h))
    h = pushMapView(h, v(50))
    expect(h.entries).toEqual([v(0), v(50)])
    expect(mapForward(h)).toBe(h)
  })

  it('an unchanged view is not a step (a Fit when already fitted)', () => {
    const h = startMapHistory(v(0))
    expect(pushMapView(h, { x: .2, y: -.3, zoom: 1.0004 })).toBe(h)
    expect(sameView(v(0), v(1))).toBe(false)
    expect(sameView(v(0, 1), v(0, 1.01))).toBe(false)
  })

  it(`keeps the last ${MAX_MAP_VIEWS} views`, () => {
    let h = startMapHistory(v(0))
    for (let i = 1; i <= MAX_MAP_VIEWS + 10; i++) h = pushMapView(h, v(i * 10))
    expect(h.entries).toHaveLength(MAX_MAP_VIEWS)
    expect(currentMapView(h)).toEqual(v((MAX_MAP_VIEWS + 10) * 10))
    expect(h.entries[0]).toEqual(v(11 * 10))
  })
})
