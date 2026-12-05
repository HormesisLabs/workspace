import { describe, expect, it } from 'vitest'
import { cameraAt, dotTone, MINI_H, MINI_W, miniFit, toMini, toWorld, viewportRect, worldBounds } from './minimap-model'

describe('minimap model (cockpit addendum 2 §4)', () => {
  const bounds = { left: 0, top: 0, right: 2000, bottom: 1000 }
  it('bounds cover every container and unit, with a fallback for an empty map', () => {
    expect(worldBounds([{ left: 10, top: 20, right: 300, bottom: 200 }], [{ x: 500, y: 50 }])).toEqual({ left: 10, top: 20, right: 540, bottom: 200 })
    expect(worldBounds([], [])).toEqual({ left: 0, top: 0, right: 1000, bottom: 600 })
  })
  it('fits the world into the box keeping the aspect; world ↔ mini round-trips', () => {
    const f = miniFit(bounds)
    expect(f.scale).toBeCloseTo((MINI_W - 12) / 2000, 6)
    const m = toMini(f, { x: 1000, y: 500 }); expect(m.x).toBeCloseTo(MINI_W / 2, 6); expect(m.y).toBeCloseTo(MINI_H / 2, 6)
    const w = toWorld(f, m); expect(w.x).toBeCloseTo(1000, 6); expect(w.y).toBeCloseTo(500, 6)
  })
  it('the viewport rectangle follows the camera and stays inside the box; a click re-centres the camera at the same zoom', () => {
    const f = miniFit(bounds), size = { width: 1000, height: 500 }
    const r = viewportRect(f, { x: 0, y: 0, zoom: 1 }, size)
    expect(r.x).toBeCloseTo(6, 6); expect(r.width).toBeCloseTo(1000 * f.scale, 6)
    const far = viewportRect(f, { x: 5000, y: 5000, zoom: 1 }, size); expect(far.x).toBe(MINI_W); expect(far.width).toBe(2)
    const cam = cameraAt(f, toMini(f, { x: 800, y: 300 }), { zoom: 2 }, size)
    expect(cam.zoom).toBe(2); expect(cam.x).toBeCloseTo(800 - 250, 6); expect(cam.y).toBeCloseTo(300 - 125, 6)
  })
  it('dot tones: live for working, amber for waiting / needs you, red for failed, dim otherwise', () => {
    expect(['working', 'waiting', 'needs-you', 'failed', 'idle', 'unknown'].map(w => dotTone(w as never))).toEqual(['live', 'amber', 'amber', 'red', 'dim', 'dim'])
  })
})
