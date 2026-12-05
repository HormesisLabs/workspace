import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { GROUP_PRESETS } from '../../../shared/group-presets'
import { GroupPresetIcon, hasGroupPresetGlyph } from './Icons'

describe('group preset glyphs', () => {
  it('every preset has a stroke glyph — no preset ever falls back to emoji', () => {
    // The first cut used emoji, which violated DESIGN_PRINCIPLES §7 and were
    // the only full-colour pixels in a muted sidebar. A preset added without
    // a glyph would silently regress to the folder icon and lose its meaning.
    for (const p of GROUP_PRESETS) {
      expect(hasGroupPresetGlyph(p.name), `${p.name} has no glyph`).toBe(true)
      const { container } = render(<GroupPresetIcon name={p.name} />)
      const svg = container.querySelector('svg')
      expect(svg, `${p.name} renders no svg`).toBeTruthy()
      // House icon language: currentColor stroke, no fill — the group's tint
      // does the colouring, exactly like the folder these stand in for.
      expect(svg!.getAttribute('stroke')).toBe('currentColor')
      expect(svg!.getAttribute('fill')).toBe('none')
    }
  })

  it('custom names get no glyph (the folder keeps them honest)', () => {
    expect(hasGroupPresetGlyph('Market research')).toBe(false)
    const { container } = render(<GroupPresetIcon name="Market research" />)
    expect(container.querySelector('svg')).toBeNull()
  })
})
