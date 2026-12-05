import { describe, expect, it } from 'vitest'
import { ZOOM_MAX, ZOOM_MIN, frameBox, screenAt, unionBox, wheelZoomFactor, worldAt, zoomAbout, zoomAtCentre } from './home-camera'

const size = { width: 1512, height: 945 }
const anchors = [{ x: 0, y: 0 }, { x: 1512, y: 945 }, { x: 137, y: 811 }, { x: 1300, y: 60 }]

describe('home camera (GAPS 22, §30.9)', () => {
  it('a 200-step wheel zoom at 4 pointer positions never moves the world point under the pointer (drift 0, in and out, across the clamps)', () => {
    for (const anchor of anchors) {
      let view = { x: 1234.5, y: -321.25, zoom: .73 }
      const pinned = worldAt(view, anchor)
      let worst = 0
      for (let i = 0; i < 200; i++) {
        // A trackpad burst: uneven deltas, both directions, hitting both clamps along the way.
        const deltaY = i < 120 ? -(7 + (i % 5) * 3) : 9 + (i % 7) * 2
        view = zoomAbout(view, view.zoom * wheelZoomFactor(deltaY, 0, size.height), anchor)
        const now = screenAt(view, pinned)
        worst = Math.max(worst, Math.hypot(now.x - anchor.x, now.y - anchor.y))
      }
      expect(worst).toBeLessThan(1e-9)
      expect(view.zoom).toBeGreaterThanOrEqual(ZOOM_MIN); expect(view.zoom).toBeLessThanOrEqual(ZOOM_MAX)
    }
  })

  it('at a clamp the camera is returned unchanged (the same object), so a folded frame has nothing to render', () => {
    const top = { x: 0, y: 0, zoom: ZOOM_MAX }
    expect(zoomAbout(top, 4, { x: 10, y: 10 })).toBe(top)
    expect(zoomAbout({ x: 0, y: 0, zoom: ZOOM_MIN }, .01, { x: 10, y: 10 })).toEqual({ x: 0, y: 0, zoom: ZOOM_MIN })
  })

  it('wheel factor: px, lines (16 px) and pages (the viewport height); zoom in on a negative delta', () => {
    expect(wheelZoomFactor(-100, 0, 945)).toBeCloseTo(Math.exp(.15))
    expect(wheelZoomFactor(1, 1, 945)).toBeCloseTo(Math.exp(-.024))
    expect(wheelZoomFactor(1, 2, 945)).toBeCloseTo(Math.exp(-945 * .0015))
  })

  it('keyboard / toolbar zoom keeps the viewport centre fixed', () => {
    let view = { x: 500, y: 200, zoom: .6 }
    const centre = worldAt(view, { x: size.width / 2, y: size.height / 2 })
    for (let i = 0; i < 30; i++) view = zoomAtCentre(view, view.zoom * (i % 2 ? .8 : 1.25), size)
    view = zoomAtCentre(view, 1, size)
    expect(view.zoom).toBe(1)
    const now = screenAt(view, centre)
    expect(now.x).toBeCloseTo(size.width / 2, 6); expect(now.y).toBeCloseTo(size.height / 2, 6)
  })

  it('frameBox centres a box with screen padding, within the zoom limits; unionBox of nothing is null', () => {
    const box = { left: 100, top: 100, right: 900, bottom: 500 }
    const v = frameBox(box, size, { pad: 48 })
    expect(v.zoom).toBeCloseTo(Math.min((1512 - 96) / 800, (945 - 96) / 400))
    const c = screenAt(v, { x: 500, y: 300 })
    expect(c.x).toBeCloseTo(756); expect(c.y).toBeCloseTo(472.5)
    expect(frameBox({ left: 0, top: 0, right: 10, bottom: 10 }, size, { max: 1 }).zoom).toBe(1)
    expect(unionBox([])).toBeNull()
    expect(unionBox([box, { left: -5, top: 300, right: 200, bottom: 900 }])).toEqual({ left: -5, top: 100, right: 900, bottom: 900 })
  })
})
