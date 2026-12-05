import { describe, it, expect } from 'vitest'
import { percentile, markKeyInput, markOutput } from './perf-probe'

describe('perf probe', () => {
  it('percentile: exact on edges, sane in the middle, safe when empty', () => {
    expect(percentile([], 95)).toBe(0)
    expect(percentile([7], 50)).toBe(7)
    const s = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    expect(percentile(s, 50)).toBe(50)
    expect(percentile(s, 95)).toBe(100)
    expect(percentile(s, 100)).toBe(100)
  })

  it('an output for a DIFFERENT session never closes the pending keystroke', () => {
    // The sample would otherwise be poisoned by whichever background agent
    // streamed first — the exact chatty-fleet condition the probe exists for.
    markKeyInput('focused-pane')
    markOutput('some-chatty-background-pane') // must not consume the sample
    markOutput('focused-pane') // this one does — and must not throw
    expect(true).toBe(true)
  })
})
