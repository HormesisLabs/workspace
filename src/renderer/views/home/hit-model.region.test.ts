import { describe, expect, it } from 'vitest'
import { pointInPolygon, polygonContainsRect, polygonTouchesRect, rectContains, rectRegion, rectTouches, segmentsIntersect } from './hit-model'

/** Region geometry for marquee / lasso / ⌘A (L3 cad-selection-gestures): pure, over rects and polygons. */
const R = { left: 10, top: 10, right: 30, bottom: 20 }
const square = (l: number, t: number, r: number, b: number) => [{ x: l, y: t }, { x: r, y: t }, { x: r, y: b }, { x: l, y: b }]

describe('rect region', () => {
  it('contains / touches, edges inclusive; from/to in any order', () => {
    expect(rectContains({ left: 0, top: 0, right: 40, bottom: 40 }, R)).toBe(true)
    expect(rectContains({ left: 11, top: 0, right: 40, bottom: 40 }, R)).toBe(false)
    expect(rectTouches({ left: 30, top: 20, right: 50, bottom: 50 }, R)).toBe(true)
    expect(rectTouches({ left: 31, top: 21, right: 50, bottom: 50 }, R)).toBe(false)
    const r = rectRegion({ x: 40, y: 40 }, { x: 0, y: 0 })
    expect(r.contains(R)).toBe(true); expect(r.touches(R)).toBe(true)
  })
})

describe('polygon region', () => {
  const tri = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 0, y: 40 }]
  it('point in polygon: inside, outside, on an edge', () => {
    expect(pointInPolygon({ x: 5, y: 5 }, tri)).toBe(true)
    expect(pointInPolygon({ x: 30, y: 30 }, tri)).toBe(false)
    expect(pointInPolygon({ x: 20, y: 20 }, tri)).toBe(true)
  })
  it('segments intersect, including touching at an endpoint', () => {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toBe(true)
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 10 }, { x: 20, y: 0 })).toBe(true)
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 5 }, { x: 10, y: 5 })).toBe(false)
  })
  it('contains: every corner inside and no edge through the rect; a concave polygon that surrounds but cuts the rect does not contain it', () => {
    expect(polygonContainsRect(square(0, 0, 40, 40), R)).toBe(true)
    expect(polygonContainsRect(tri, R)).toBe(false)              // right-bottom corner of R is outside the triangle
    // A U shape around R whose inner notch runs through R: corners inside, but an edge crosses → not contained, touched.
    const U = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 25, y: 40 }, { x: 25, y: 15 }, { x: 15, y: 15 }, { x: 15, y: 40 }, { x: 0, y: 40 }]
    expect(polygonContainsRect(U, R)).toBe(false)
    expect(polygonTouchesRect(U, R)).toBe(true)
  })
  it('touches: a polygon entirely inside the rect, a rect corner inside the polygon, or crossing edges; disjoint is false', () => {
    expect(polygonTouchesRect(square(12, 12, 18, 18), R)).toBe(true)
    expect(polygonTouchesRect(square(25, 15, 60, 60), R)).toBe(true)
    expect(polygonTouchesRect([{ x: 20, y: 0 }, { x: 20, y: 40 }, { x: 22, y: 40 }], R)).toBe(true)
    expect(polygonTouchesRect(square(50, 50, 60, 60), R)).toBe(false)
    expect(polygonTouchesRect([{ x: 0, y: 0 }, { x: 1, y: 1 }], R)).toBe(false)
  })
})
