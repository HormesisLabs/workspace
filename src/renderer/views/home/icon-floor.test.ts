import { describe, expect, it } from 'vitest'
import { GLYPH_EXTENT, glyphR, ICON_FLOOR_PX, iconPx, inlineGlyphBoxPx, screenPx } from './icon-floor'

describe('icon floor (§11a R1)', () => {
  it('a slot keeps its design size when it already reads 10 px, and grows to 10 px on screen when not', () => {
    expect(screenPx(11, 1)).toBe(11)
    expect(screenPx(11, 0.3 / 0.55) * (0.3 / 0.55)).toBeCloseTo(ICON_FLOOR_PX)
    expect(screenPx(12, 2)).toBe(12)
  })
  it('every state glyph draws at least 10 px wide, whatever its shape', () => {
    for (const [work, k] of Object.entries(GLYPH_EXTENT)) for (const f of [0.3, 0.545, 1, 2]) expect(2 * k * glyphR(work, 4.5, f) * f).toBeGreaterThanOrEqual(ICON_FLOOR_PX - 1e-9)
  })
  it('the inline glyph box is sized per state so its drawn shape holds the floor', () => {
    for (const [work, k] of Object.entries(GLYPH_EXTENT)) expect(inlineGlyphBoxPx(work) * (14 * k) / 18).toBeGreaterThanOrEqual(ICON_FLOOR_PX - 1e-9)
  })
})

describe('iconPx', () => {
  it("sizes the crown's box so its drawing (not the box) reads 10 px", () => {
    for (const f of [0.41, 0.545, 1]) expect(iconPx('lead', 11, f) * 0.745 * f).toBeGreaterThanOrEqual(ICON_FLOOR_PX - 1e-9)
    expect(iconPx('lead', 11, 2)).toBe(11)
  })
  it("the surfaces badge glyph (screen-constant, drawn window 16/24) holds the floor: 12 → 15", () => {
    expect(iconPx('surfaces', 12, 1) * (16 / 24)).toBeGreaterThanOrEqual(ICON_FLOOR_PX - 1e-9)
    expect(iconPx('surfaces', 12, 1)).toBe(15)
  })
})
