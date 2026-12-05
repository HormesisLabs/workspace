import { describe, it, expect } from 'vitest'
import { fuzzyScore, fuzzyFilter } from './fuzzy'

describe('fuzzyScore', () => {
  it('empty query matches everything with score 1', () => {
    expect(fuzzyScore('', 'anything')).toBe(1)
  })

  it('exact match scores high', () => {
    const s = fuzzyScore('hello', 'hello')
    expect(s).toBeGreaterThan(0)
  })

  it('no match returns 0', () => {
    expect(fuzzyScore('xyz', 'hello world')).toBe(0)
  })

  it('out-of-order characters do not match', () => {
    // 'lh' cannot be found in order in 'hello'
    expect(fuzzyScore('lh', 'hello')).toBe(0)
  })

  it('is case-insensitive', () => {
    expect(fuzzyScore('HELLO', 'hello')).toBeGreaterThan(0)
    expect(fuzzyScore('hello', 'HELLO')).toBeGreaterThan(0)
  })

  it('prefix matches score higher than scattered matches', () => {
    const prefix = fuzzyScore('dom', 'domorbit')
    const scattered = fuzzyScore('dom', 'dxoxm')
    expect(prefix).toBeGreaterThan(scattered)
  })

  it('contiguous runs score higher than scattered chars', () => {
    const contig = fuzzyScore('abc', 'abcdef')
    const scattered = fuzzyScore('abc', 'a_b_c_')
    expect(contig).toBeGreaterThan(scattered)
  })

  it('partial subsequence match works', () => {
    expect(fuzzyScore('hwk', 'HormesisWorkspace')).toBeGreaterThan(0)
  })
})

describe('fuzzyFilter', () => {
  const projects = [
    { name: 'HormesisWorkspace' },
    { name: 'DomOrbit' },
    { name: 'HomeroomFIN' },
    { name: 'Sentinel' },
    { name: 'HomeroomMarketing' },
  ]

  it('returns only matching items', () => {
    const results = fuzzyFilter('horm', projects, (p) => p.name)
    expect(results.length).toBe(3)
    expect(results.map((r) => r.item.name)).toContain('HormesisWorkspace')
    expect(results.map((r) => r.item.name)).toContain('HomeroomFIN')
    expect(results.map((r) => r.item.name)).toContain('HomeroomMarketing')
  })

  it('sorts results by descending score', () => {
    const results = fuzzyFilter('horm', projects, (p) => p.name)
    for (let i = 1; i < results.length; i++) {
      expect(results[i - 1].score).toBeGreaterThanOrEqual(results[i].score)
    }
  })

  it('empty query returns all items with score 1', () => {
    const results = fuzzyFilter('', projects, (p) => p.name)
    expect(results.length).toBe(projects.length)
    expect(results.every((r) => r.score === 1)).toBe(true)
  })

  it('no match returns empty array', () => {
    expect(fuzzyFilter('zzz', projects, (p) => p.name)).toEqual([])
  })
})
