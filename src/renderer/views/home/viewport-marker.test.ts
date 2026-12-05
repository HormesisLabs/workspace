/** An off-screen target gets a marker on the viewport edge, with a direction — never a line running toward something
 *  that is not drawn (founder, 21 Sep, `related-diagonal.png`). Pure. */
import { describe, expect, it } from 'vitest'
import { DIRECTION_WORD, EDGE_MARKER_INSET_PX, isOffScreen, viewportEdgeMarker } from './viewport-marker'

const viewport = { left: 0, top: 0, right: 1000, bottom: 800 }
const box = (x: number, y: number, w = 100, h = 60) => ({ left: x, top: y, right: x + w, bottom: y + h })

describe('isOffScreen', () => {
  it('overlapping, containing and touching boxes are all on screen', () => {
    expect(isOffScreen(box(400, 400), viewport)).toBe(false)
    expect(isOffScreen(box(-50, -30), viewport)).toBe(false)       // straddling an edge is still visible
    expect(isOffScreen({ left: -500, top: -500, right: 1500, bottom: 1500 }, viewport)).toBe(false)
  })
  it('a box fully past any edge is off screen', () => {
    expect(isOffScreen(box(1200, 400), viewport)).toBe(true)
    expect(isOffScreen(box(-300, 400), viewport)).toBe(true)
    expect(isOffScreen(box(400, -300), viewport)).toBe(true)
    expect(isOffScreen(box(400, 1200), viewport)).toBe(true)
  })
})

describe('viewportEdgeMarker', () => {
  it('an on-screen target gets no marker — the router draws to the real card', () => {
    expect(viewportEdgeMarker(box(400, 400), viewport, 1)).toBeUndefined()
  })

  it.each([
    ['right', box(5000, 400)], ['left', box(-5000, 400)],
    ['down', box(400, 5000)], ['up', box(400, -5000)],
  ] as const)('a target far %s gives a marker on that edge, pointing at it', (direction, target) => {
    const m = viewportEdgeMarker(target, viewport, 1)!
    expect(m).toBeDefined()
    expect(m.direction).toBe(direction)
    expect(DIRECTION_WORD[m.direction]).toBeTruthy()
    // The marker sits ON the viewport, inset so it is never half-clipped.
    expect(m.at.x).toBeGreaterThanOrEqual(viewport.left + EDGE_MARKER_INSET_PX - 1e-6)
    expect(m.at.x).toBeLessThanOrEqual(viewport.right - EDGE_MARKER_INSET_PX + 1e-6)
    expect(m.at.y).toBeGreaterThanOrEqual(viewport.top + EDGE_MARKER_INSET_PX - 1e-6)
    expect(m.at.y).toBeLessThanOrEqual(viewport.bottom - EDGE_MARKER_INSET_PX + 1e-6)
  })

  it('the arrow points from the viewport centre toward the target, at any angle', () => {
    const o = { x: 500, y: 400 }
    for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-3, 1], [2, -5]]) {
      const c = { x: o.x + dx * 4000, y: o.y + dy * 4000 }
      const target = { left: c.x - 5, top: c.y - 5, right: c.x + 5, bottom: c.y + 5 }
      const m = viewportEdgeMarker(target, viewport, 1)!
      const wanted = Math.atan2(dy, dx) * 180 / Math.PI
      expect(Math.abs(m.angle - wanted), `${dx},${dy}`).toBeLessThan(2)
      // The marker lies on the ray from the centre to the target — it points AT it, not merely off-screen.
      expect(Math.sign(m.at.x - o.x) || 0, `${dx},${dy} x`).toBe(Math.sign(dx))
      expect(Math.sign(m.at.y - o.y) || 0, `${dx},${dy} y`).toBe(Math.sign(dy))
    }
  })

  it('the inset is screen-constant: zooming out does not grow it in world units into the middle of the map', () => {
    const a = viewportEdgeMarker(box(9000, 400), viewport, 1)!
    const b = viewportEdgeMarker(box(9000, 400), viewport, 0.25)!
    expect(viewport.right - a.at.x).toBeCloseTo(EDGE_MARKER_INSET_PX, 6)
    expect(viewport.right - b.at.x).toBeCloseTo(EDGE_MARKER_INSET_PX / 0.25, 6)
  })
})
