import { describe, expect, it } from 'vitest'
import { CARD_REACH, CULL_MARGIN, CULL_MIN_CARDS, cullBox, drawnInCull } from './viewport-cull'

describe('334 · viewport cull', () => {
  const size = { width: 1600, height: 1000 }
  it('draws everything for a small map or an unmeasured surface', () => {
    expect(cullBox({ x: 0, y: 0, zoom: 1 }, size, CULL_MIN_CARDS - 1)).toBeUndefined()
    expect(cullBox({ x: 0, y: 0, zoom: 1 }, { width: 0, height: 0 }, 800)).toBeUndefined()
    expect(drawnInCull(undefined, 1e6, 1e6)).toBe(true)
  })
  it('keeps the visible area plus the margin and a card reach, in world units at any zoom', () => {
    for (const zoom of [2, 1, .5, .1]) {
      const view = { x: 300, y: -200, zoom }, box = cullBox(view, size, 800)!
      const w = size.width / zoom, h = size.height / zoom
      expect(box.left).toBeCloseTo(view.x - w * CULL_MARGIN - CARD_REACH.x)
      expect(box.right).toBeCloseTo(view.x + w + w * CULL_MARGIN + CARD_REACH.x)
      expect(box.top).toBeCloseTo(view.y - h * CULL_MARGIN - CARD_REACH.y)
      expect(box.bottom).toBeCloseTo(view.y + h + h * CULL_MARGIN + CARD_REACH.y)
      // A card centred just outside the visible area by its own reach is still drawn; one far away is not.
      expect(drawnInCull(box, view.x - CARD_REACH.x, view.y + h / 2)).toBe(true)
      expect(drawnInCull(box, view.x + w * 3 + CARD_REACH.x * 2, view.y)).toBe(false)
    }
  })
})
