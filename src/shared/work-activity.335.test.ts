/** 335 r3 · genuineWorkAt reads the work-evidence clock only, never terminal output (verifier R2-F1). */
import { describe, expect, it } from 'vitest'
import { genuineWorkAt } from './work-activity'

const T = 1_800_000_000_000
describe('335 r3 · genuineWorkAt', () => {
  it("is the session's work evidence; no runtime or no evidence is no work", () => {
    expect(genuineWorkAt({ lastWorkEvidenceAt: T + 20 })).toBe(T + 20)
    expect(genuineWorkAt({ lastWorkEvidenceAt: 0 })).toBe(0)
    expect(genuineWorkAt({})).toBe(0)
    expect(genuineWorkAt(null)).toBe(0)
  })
  it('output clocks are never read, whatever their age (a repaint minutes after the spawn included)', () => {
    const rt = { lastAgentOutputAt: T + 120_000, lastOutputAt: T + 120_000, lastHumanInputAt: 0, lastWorkEvidenceAt: 0 }
    expect(genuineWorkAt(rt)).toBe(0)
  })
})
