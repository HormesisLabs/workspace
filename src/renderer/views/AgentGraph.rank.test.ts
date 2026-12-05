import { describe, it, expect } from 'vitest'
import { rankNodes } from './AgentGraph'

/**
 * The column a node lands in IS the claim the view makes about execution order,
 * so it is worth pinning. Longest path, not shortest: a node must sit to the
 * right of EVERYTHING it waits on, including via a long branch.
 */
const n = (ids: string[]) => Object.fromEntries(ids.map((i) => [i, { state: 'pending', attempts: 0 }]))

describe('rankNodes', () => {
  it('puts roots first and dependents after', () => {
    const cols = rankNodes(n(['a', 'b']), { a: [], b: ['a'] })
    expect(cols[0]).toEqual(['a'])
    expect(cols[1]).toEqual(['b'])
  })

  it('uses the LONGEST path, so a late-joining branch does not pull a node left', () => {
    // d depends on both a (rank 0) and c (rank 2). Shortest path would place it
    // at 1, drawn as if it could run before c.
    const cols = rankNodes(n(['a', 'b', 'c', 'd']), { a: [], b: ['a'], c: ['b'], d: ['a', 'c'] })
    expect(cols[3]).toEqual(['d'])
  })

  it('keeps independent nodes in the same column', () => {
    const cols = rankNodes(n(['a', 'b', 'c']), { a: [], b: [], c: [] })
    expect(cols[0]).toEqual(['a', 'b', 'c'])
    expect(cols).toHaveLength(1)
  })

  it('does not hang on a cycle', () => {
    // The schema rejects cycles before a run starts, but the view also renders
    // persisted state it did not validate.
    const cols = rankNodes(n(['a', 'b']), { a: ['b'], b: ['a'] })
    expect(cols.flat().sort()).toEqual(['a', 'b'])
  })
})
