import { describe, it, expect } from 'vitest'
import { FEATURES } from './feature-flags'

/**
 * TASK AI — Tasks and Daily are switched OFF, not deleted.
 *
 * The requirement that matters is reversibility: no table dropped, no row
 * removed, and turning either back on is one line here. These tests exist so
 * that "one line" stays true — if someone starts deleting the code behind a
 * flag, the flag stops being a switch and becomes a lie.
 */
describe('feature flags', () => {
  it('has Tasks and Daily off', () => {
    expect(FEATURES.tasks).toBe(false)
    expect(FEATURES.daily).toBe(false)
  })

  it('keeps every flag a plain boolean, so a flip is a one-line edit', () => {
    for (const [name, value] of Object.entries(FEATURES)) {
      expect(typeof value, `${name} must be a boolean`).toBe('boolean')
    }
  })
})
