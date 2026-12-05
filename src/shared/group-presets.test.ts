import { describe, it, expect } from 'vitest'
import { GROUP_PRESETS, groupPresetIcon, canonicalGroupName } from './group-presets'

describe('group presets', () => {
  it('resolves icons case-insensitively, and only for presets', () => {
    expect(groupPresetIcon('Frontend')).toBe('🎨')
    expect(groupPresetIcon('frontend')).toBe('🎨')
    expect(groupPresetIcon(' LEAD ')).toBe('👑')
    expect(groupPresetIcon('Market research')).toBeNull() // custom stays custom
    expect(groupPresetIcon(null)).toBeNull()
    expect(groupPresetIcon('')).toBeNull()
  })

  it('preset names are unique — two presets sharing a name would fight over the icon', () => {
    const names = GROUP_PRESETS.map((p) => p.name.toLowerCase())
    expect(new Set(names).size).toBe(names.length)
  })
})

describe('canonicalGroupName', () => {
  it('folds any casing of a preset into its canonical spelling', () => {
    // An agent passing 'frontend' or 'FRONTEND' must still land in the
    // preset — the glyph match is by name, and near-miss spellings would
    // silently create a second, glyphless group.
    expect(canonicalGroupName('frontend')).toBe('Frontend')
    expect(canonicalGroupName(' LEAD ')).toBe('Lead')
    expect(canonicalGroupName('ops')).toBe('Ops')
  })

  it('passes custom names through trimmed, untouched otherwise', () => {
    expect(canonicalGroupName(' Market research ')).toBe('Market research')
    expect(canonicalGroupName('')).toBe('')
  })
})
