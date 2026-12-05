import { describe, it, expect } from 'vitest'
import { TAB_COLORS, pickFreshColor, swatchForColorId } from './tabColors'

describe('swatchForColorId', () => {
  it('returns the matching swatch for a known id', () => {
    expect(swatchForColorId('sage')).toBe('#9DAF6B')
  })

  it('falls back to the first palette color for unknown / undefined ids', () => {
    expect(swatchForColorId(undefined)).toBe(TAB_COLORS[0].swatch)
    expect(swatchForColorId('does-not-exist')).toBe(TAB_COLORS[0].swatch)
  })
})

describe('pickFreshColor', () => {
  it('avoids ids already in use when capacity allows', () => {
    const used = TAB_COLORS.slice(0, 3).map((c) => c.id)
    for (let i = 0; i < 20; i++) {
      expect(used).not.toContain(pickFreshColor(used))
    }
  })

  it('returns SOME id when all colors are exhausted', () => {
    const allIds = TAB_COLORS.map((c) => c.id)
    const picked = pickFreshColor([...allIds])
    expect(allIds).toContain(picked)
  })

  it('cycles deterministically once every palette color is taken', () => {
    // Exhaust the palette — every distinct id is in `used`
    const used = TAB_COLORS.map((c) => c.id)
    // Repeat the used set so length > palette and we hit the modulo branch
    const usedDoubled = [...used, ...used]
    const next = pickFreshColor(usedDoubled)
    expect(next).toBe(TAB_COLORS[usedDoubled.length % TAB_COLORS.length].id)
  })

  it('handles undefined entries in the used list gracefully', () => {
    const picked = pickFreshColor([undefined, undefined])
    expect(TAB_COLORS.map((c) => c.id)).toContain(picked)
  })
})
