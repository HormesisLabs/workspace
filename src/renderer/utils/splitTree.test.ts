import { describe, it, expect } from 'vitest'
import {
  makeLeaf,
  splitPane,
  closePane,
  findLeaf,
  leaves,
  paneOrder,
  neighborPane,
  isLeaf,
  buildGrid,
  balancedSplitPercent,
  type SplitNode,
  type BranchNode,
} from './splitTree'

describe('makeLeaf', () => {
  it('creates a leaf wrapping a session', () => {
    const leaf = makeLeaf('p1', 's1')
    expect(leaf.kind).toBe('leaf')
    expect(leaf.id).toBe('p1')
    expect(leaf.sessionId).toBe('s1')
  })

  it('preserves optional meta (paneKind, cwd, sshTarget)', () => {
    const leaf = makeLeaf('p1', 's1', { paneKind: 'claude', cwd: '/tmp/x' })
    expect(leaf.paneKind).toBe('claude')
    expect(leaf.cwd).toBe('/tmp/x')
    expect(leaf.sshTarget).toBeUndefined()
  })

  it('omits undefined meta fields', () => {
    const leaf = makeLeaf('p1', 's1')
    expect(leaf.paneKind).toBeUndefined()
    expect(leaf.cwd).toBeUndefined()
  })
})

describe('splitPane meta', () => {
  it('passes meta to the new leaf only', () => {
    const tree = splitPane(
      makeLeaf('p1', 's1', { paneKind: 'claude', cwd: '/a' }),
      'p1',
      'right',
      'p2',
      's2',
      'br1',
      { paneKind: 'shell', cwd: '/b' },
    )
    if (isLeaf(tree)) throw new Error('unreachable')
    expect(isLeaf(tree.a) && tree.a.paneKind).toBe('claude')
    expect(isLeaf(tree.a) && tree.a.cwd).toBe('/a')
    expect(isLeaf(tree.b) && tree.b.paneKind).toBe('shell')
    expect(isLeaf(tree.b) && tree.b.cwd).toBe('/b')
  })

  it('omits meta when not provided', () => {
    const tree = splitPane(makeLeaf('p1', 's1'), 'p1', 'right', 'p2', 's2', 'br1')
    if (isLeaf(tree)) throw new Error('unreachable')
    expect(isLeaf(tree.b) && tree.b.paneKind).toBeUndefined()
  })
})

describe('findLeaf', () => {
  it('returns the leaf for the matching paneId', () => {
    const tree = makeLeaf('p1', 's1')
    const found = findLeaf(tree, 'p1')
    expect(found?.sessionId).toBe('s1')
  })

  it('returns null when the pane is not present', () => {
    expect(findLeaf(makeLeaf('p1', 's1'), 'p2')).toBeNull()
  })

  it('searches nested branches', () => {
    const tree = splitPane(makeLeaf('p1', 's1'), 'p1', 'right', 'p2', 's2', 'br1')
    expect(findLeaf(tree, 'p1')?.sessionId).toBe('s1')
    expect(findLeaf(tree, 'p2')?.sessionId).toBe('s2')
  })
})

describe('splitPane', () => {
  it('replaces a leaf with a branch holding the original + new leaf', () => {
    const tree = splitPane(makeLeaf('p1', 's1'), 'p1', 'right', 'p2', 's2', 'br1')
    expect(isLeaf(tree)).toBe(false)
    if (isLeaf(tree)) throw new Error('unreachable')
    expect(tree.direction).toBe('right')
    expect(isLeaf(tree.a) && tree.a.id).toBe('p1')
    expect(isLeaf(tree.b) && tree.b.id).toBe('p2')
  })

  it('supports nested splits', () => {
    let tree: SplitNode = makeLeaf('p1', 's1')
    tree = splitPane(tree, 'p1', 'right', 'p2', 's2', 'br1')
    tree = splitPane(tree, 'p2', 'down', 'p3', 's3', 'br2')
    expect(leaves(tree).map((l) => l.id)).toEqual(['p1', 'p2', 'p3'])
  })

  it('throws if pane not found', () => {
    expect(() =>
      splitPane(makeLeaf('p1', 's1'), 'nope', 'right', 'p2', 's2', 'br1'),
    ).toThrow(/not found/)
  })

  it('preserves unrelated branches as the same reference (structural sharing)', () => {
    let tree: SplitNode = splitPane(makeLeaf('p1', 's1'), 'p1', 'right', 'p2', 's2', 'br1')
    if (isLeaf(tree)) throw new Error('unreachable')
    const originalA = tree.a
    tree = splitPane(tree, 'p2', 'down', 'p3', 's3', 'br2')
    if (isLeaf(tree)) throw new Error('unreachable')
    expect(tree.a).toBe(originalA)
  })
})

describe('closePane', () => {
  it('returns null when closing the only pane', () => {
    expect(closePane(makeLeaf('p1', 's1'), 'p1')).toBeNull()
  })

  it('collapses the branch to the surviving sibling', () => {
    let tree: SplitNode = makeLeaf('p1', 's1')
    tree = splitPane(tree, 'p1', 'right', 'p2', 's2', 'br1')

    const collapsed = closePane(tree, 'p2')
    expect(collapsed && isLeaf(collapsed) && collapsed.id).toBe('p1')
  })

  it('keeps unaffected branches intact', () => {
    let tree: SplitNode = makeLeaf('p1', 's1')
    tree = splitPane(tree, 'p1', 'right', 'p2', 's2', 'br1')
    tree = splitPane(tree, 'p2', 'down', 'p3', 's3', 'br2')

    const after = closePane(tree, 'p3')
    expect(after && leaves(after).map((l) => l.id).sort()).toEqual(['p1', 'p2'])
  })

  it('handles closing a pane in deeply nested tree', () => {
    let tree: SplitNode = makeLeaf('p1', 's1')
    tree = splitPane(tree, 'p1', 'right', 'p2', 's2', 'br1')
    tree = splitPane(tree, 'p2', 'down', 'p3', 's3', 'br2')
    tree = splitPane(tree, 'p3', 'right', 'p4', 's4', 'br3')

    expect(leaves(tree).length).toBe(4)
    const after = closePane(tree, 'p4')
    expect(after && leaves(after).map((l) => l.id).sort()).toEqual(['p1', 'p2', 'p3'])
  })

  it('returns same tree (or original) when paneId not present', () => {
    const tree = splitPane(makeLeaf('p1', 's1'), 'p1', 'right', 'p2', 's2', 'br1')
    const after = closePane(tree, 'nope')
    expect(after && leaves(after).map((l) => l.id).sort()).toEqual(['p1', 'p2'])
  })
})

describe('buildGrid', () => {
  let counter = 0
  const nextBranchId = () => `br${counter++}`
  const panes = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ paneId: `p${i}`, sessionId: `s${i}` }))

  it('1x1 grid is just a leaf', () => {
    counter = 0
    const tree = buildGrid(1, 1, panes(1), nextBranchId)
    expect(isLeaf(tree)).toBe(true)
    expect(leaves(tree)).toHaveLength(1)
  })

  it('1x4 grid is a row of leaves', () => {
    counter = 0
    const tree = buildGrid(1, 4, panes(4), nextBranchId)
    expect(leaves(tree)).toHaveLength(4)
    expect(leaves(tree).map((l) => l.id)).toEqual(['p0', 'p1', 'p2', 'p3'])
  })

  it('4x1 grid is a column of leaves', () => {
    counter = 0
    const tree = buildGrid(4, 1, panes(4), nextBranchId)
    expect(leaves(tree)).toHaveLength(4)
  })

  it('2x2 grid has 4 leaves in row-major order', () => {
    counter = 0
    const tree = buildGrid(2, 2, panes(4), nextBranchId)
    expect(leaves(tree).map((l) => l.id)).toEqual(['p0', 'p1', 'p2', 'p3'])
  })

  it('3x3 grid has 9 leaves', () => {
    counter = 0
    const tree = buildGrid(3, 3, panes(9), nextBranchId)
    expect(leaves(tree)).toHaveLength(9)
  })

  it('4x4 grid has 16 leaves', () => {
    counter = 0
    const tree = buildGrid(4, 4, panes(16), nextBranchId)
    expect(leaves(tree)).toHaveLength(16)
  })

  it('throws when pane count does not match rows*cols', () => {
    expect(() => buildGrid(2, 2, panes(3), nextBranchId)).toThrow(/expected 4/)
  })

  it('throws when rows or cols < 1', () => {
    expect(() => buildGrid(0, 2, [], nextBranchId)).toThrow()
    expect(() => buildGrid(2, 0, [], nextBranchId)).toThrow()
  })
})

describe('balancedSplitPercent', () => {
  it('returns 50/50 when both sides have one leaf', () => {
    const tree = splitPane(makeLeaf('p1', 's1'), 'p1', 'right', 'p2', 's2', 'br1') as BranchNode
    const { a, b } = balancedSplitPercent(tree)
    expect(a).toBeCloseTo(50)
    expect(b).toBeCloseTo(50)
  })

  it('weights by leaf count when one side is larger', () => {
    // p1 | (p2 / p3)  →  a should be ~33%, b ~67%
    let tree: SplitNode = makeLeaf('p1', 's1')
    tree = splitPane(tree, 'p1', 'right', 'p2', 's2', 'br1')
    tree = splitPane(tree, 'p2', 'down', 'p3', 's3', 'br2')
    if (isLeaf(tree)) throw new Error('unreachable')

    const { a, b } = balancedSplitPercent(tree)
    expect(a).toBeCloseTo(100 / 3, 1)
    expect(b).toBeCloseTo(200 / 3, 1)
    expect(a + b).toBeCloseTo(100)
  })
})

describe('paneOrder + neighborPane', () => {
  it('paneOrder returns leaves in left-to-right depth-first order', () => {
    let tree: SplitNode = makeLeaf('p1', 's1')
    tree = splitPane(tree, 'p1', 'right', 'p2', 's2', 'br1')
    tree = splitPane(tree, 'p2', 'down', 'p3', 's3', 'br2')
    expect(paneOrder(tree)).toEqual(['p1', 'p2', 'p3'])
  })

  it('neighborPane wraps around', () => {
    let tree: SplitNode = makeLeaf('p1', 's1')
    tree = splitPane(tree, 'p1', 'right', 'p2', 's2', 'br1')
    expect(neighborPane(tree, 'p1', 'next')).toBe('p2')
    expect(neighborPane(tree, 'p2', 'next')).toBe('p1') // wrap
    expect(neighborPane(tree, 'p1', 'prev')).toBe('p2') // wrap
  })

  it('neighborPane returns first leaf when current paneId not present', () => {
    const tree = makeLeaf('p1', 's1')
    expect(neighborPane(tree, 'unknown', 'next')).toBe('p1')
  })
})
