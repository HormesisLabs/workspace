import { describe, it, expect } from 'vitest'
import { findMatches } from './PaneHistoryOverlay'

describe('findMatches (searchable scrollback)', () => {
  it('returns no matches for an empty query', () => {
    expect(findMatches('hello world', '')).toEqual([])
  })

  it('finds every occurrence, case-insensitively', () => {
    // "Error" appears at 0 and 18 ("...an ERROR here"); match is case-folded.
    const text = 'error and another ERROR here'
    expect(findMatches(text, 'error')).toEqual([0, 18])
    expect(findMatches(text, 'ERROR')).toEqual([0, 18])
  })

  it('handles overlapping-free sequential matches (advances past the hit)', () => {
    // "aa" in "aaaa" → matches at 0 and 2 (non-overlapping), not 0/1/2.
    expect(findMatches('aaaa', 'aa')).toEqual([0, 2])
  })

  it('returns [] when the needle is absent', () => {
    expect(findMatches('nothing to see', 'zzz')).toEqual([])
  })

  it('caps the match count so a pathological query cannot jank the overlay', () => {
    // 20k single-char hits, but the scan stops at MAX_MATCHES (5000).
    const text = 'x'.repeat(20000)
    expect(findMatches(text, 'x')).toHaveLength(5000)
  })
})
