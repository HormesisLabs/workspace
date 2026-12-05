import { describe, expect, it } from 'vitest'
import { CHROME_GAP_PX, chromeInsets, edgeCost, edgeDepth, membersUnder, minimapRect, MIN_SAFE_PX, reservedEdge, safeRect } from './chrome-insets'
import { centreOn, fitBox, frameBox } from '../home-camera'
import { MINI_H, MINI_W } from './minimap-model'

/** The founder's own surface, from the render rig's smoke: svg 1488 × 756. */
const SURFACE = { width: 1488, height: 756 }
const mini = minimapRect(SURFACE, { width: MINI_W, height: MINI_H })!
/** The resource strip AS IT WAS — an overlay at top 8, height 30. Kept so the regression cannot come back unseen. */
const OLD_STRIP = { left: 12, top: 8, right: SURFACE.width - 12, bottom: 38 }

describe('chrome insets', () => {
  it('puts the minimap on the RIGHT edge, not the bottom — 95 % of the map height instead of 78.6 %', () => {
    // Same widget, same corner. Only the aspect ratio decides, and nothing about the widget hints at it.
    expect(edgeDepth(SURFACE, mini, 'bottom')).toBe(CHROME_GAP_PX + MINI_H)   // 124
    expect(edgeDepth(SURFACE, mini, 'right')).toBe(CHROME_GAP_PX + MINI_W)    // 180
    expect(edgeCost(SURFACE, mini, 'right')).toBeLessThan(edgeCost(SURFACE, mini, 'bottom'))
    expect(reservedEdge(SURFACE, mini)).toBe('right')

    const safe = safeRect(SURFACE, chromeInsets(SURFACE, [mini]))
    expect(safe.height).toBe(SURFACE.height)                                   // 100 % of the height
    expect(safe.width).toBe(SURFACE.width - (CHROME_GAP_PX + MINI_W))
    expect(safe.height / SURFACE.height).toBeGreaterThan(0.94)
  })

  it('reserves a full-width band for the strip when the strip IS an overlay — the state this fix leaves behind', () => {
    expect(reservedEdge(SURFACE, OLD_STRIP)).toBe('top')
    expect(chromeInsets(SURFACE, [OLD_STRIP]).top).toBe(38)
  })

  it('reserves nothing for an empty list, and never lets chrome eat the surface', () => {
    expect(chromeInsets(SURFACE, [])).toEqual({ top: 0, right: 0, bottom: 0, left: 0 })
    const tiny = { width: 120, height: 90 }
    const hog = minimapRect(tiny, { width: MINI_W, height: MINI_H })!
    const safe = safeRect(tiny, chromeInsets(tiny, [hog]))
    // Framing into a sliver is worse than framing under a HUD, and a zero-width safe rect would divide by zero.
    expect(safe.width).toBeGreaterThanOrEqual(MIN_SAFE_PX)
    expect(safe.height).toBeGreaterThanOrEqual(MIN_SAFE_PX)
  })

  it('counts the cards the minimap is sitting on, in world coordinates', () => {
    const camera = { x: 0, y: 0, zoom: 1 }
    const under = { left: mini.left + 10, top: mini.top + 10, right: mini.left + 60, bottom: mini.top + 60 }
    const clear = { left: 0, top: 0, right: 100, bottom: 100 }
    expect(membersUnder(mini, camera, [under, clear])).toBe(1)
    expect(membersUnder(mini, camera, [clear])).toBe(0)
    // Zoomed out the box covers a LARGER world region — but a DIFFERENT one, further from the camera origin.
    // (My first draft of this test asserted the same card stayed underneath. It does not: at z = 0.25 the card
    //  above sits at screen x ≈ 329, nowhere near the minimap. The count is honest; the intuition was not.)
    const far = { x: 0, y: 0, zoom: 0.25 }
    expect(membersUnder(mini, far, [under, clear])).toBe(0)
    const underAtQuarter = { left: mini.left / 0.25 + 10, top: mini.top / 0.25 + 10, right: mini.left / 0.25 + 60, bottom: mini.top / 0.25 + 60 }
    expect(membersUnder(mini, far, [underAtQuarter])).toBe(1)
  })
})

describe('the camera frames into the safe rect', () => {
  const world = { left: 0, top: 0, right: 2000, bottom: 1200 }
  const insets = chromeInsets(SURFACE, [mini])
  const screenOf = (cam: { x: number; y: number; zoom: number }, p: { x: number; y: number }) =>
    ({ x: (p.x - cam.x) * cam.zoom, y: (p.y - cam.y) * cam.zoom })

  it('resetView no longer puts the top of the world under the old strip band', () => {
    // THE REGRESSION, pinned. Before: pad 24 world px, anchored at the SURFACE top-left, zoom capped at 1.3 —
    // content was hidden whenever 24·z < 38, i.e. at every zoom the app allows.
    const withStrip = chromeInsets(SURFACE, [OLD_STRIP, mini])
    const cam = fitBox(world, SURFACE, { pad: 24, max: 1.3, insets: withStrip })
    const top = screenOf(cam, { x: world.left, y: world.top }).y
    expect(top).toBeGreaterThanOrEqual(38)
    expect(24 * cam.zoom).toBeLessThan(38) // the old anchor would still have failed at this very zoom
  })

  it('a framed selection no longer lands inside the minimap band', () => {
    const box = { left: 0, top: 0, right: 1600, bottom: 900 }
    const cam = frameBox(box, SURFACE, { max: 2, insets })
    const right = screenOf(cam, { x: box.right, y: box.bottom }).x
    expect(right).toBeLessThanOrEqual(mini.left)
  })

  it('centreOn puts the box centre at the SAFE centre, which is left of the surface centre', () => {
    const box = { left: 100, top: 100, right: 200, bottom: 200 }
    const cam = centreOn(box, SURFACE, 1, insets)
    const safe = safeRect(SURFACE, insets)
    const at = screenOf(cam, { x: 150, y: 150 })
    expect(at.x).toBeCloseTo(safe.x + safe.width / 2, 6)
    expect(at.y).toBeCloseTo(safe.y + safe.height / 2, 6)
    expect(at.x).toBeLessThan(SURFACE.width / 2)
  })

  it('with no insets every framing function is exactly what it was before 182', () => {
    // The safe rect must be a no-op when there is no chrome, or this patch changes maps that have none.
    const box = { left: 0, top: 0, right: 800, bottom: 600 }
    const before = frameBox(box, SURFACE, { max: 2 })
    expect(before).toEqual(frameBox(box, SURFACE, { max: 2, insets: { top: 0, right: 0, bottom: 0, left: 0 } }))
    expect(before.x).toBeCloseTo((box.left + box.right) / 2 - SURFACE.width / before.zoom / 2, 6)
    expect(before.y).toBeCloseTo((box.top + box.bottom) / 2 - SURFACE.height / before.zoom / 2, 6)
  })
})
