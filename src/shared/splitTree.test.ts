import { describe, it, expect } from 'vitest'
import { extractResumeSessionId, buildGridFromLeaves, balancedSplitPercent, leaves, isLeaf, type LeafNode, type SplitNode } from './splitTree'

describe('extractResumeSessionId', () => {
  // Regression: parsing `--resume <id>` was the missing piece that let
  // multiple Claude panes spawning into the same cwd race their detection
  // and all converge on whichever .jsonl had been written-to last. Locking
  // the parser shape so a typo in the regex doesn't reopen that hole.
  it('extracts id from `claude --resume <id>`', () => {
    expect(extractResumeSessionId('claude --resume f58a573e-7c28-4b9a-bd35-5a2daa32a3b6')).toBe(
      'f58a573e-7c28-4b9a-bd35-5a2daa32a3b6',
    )
  })

  it('extracts id when other flags follow', () => {
    expect(
      extractResumeSessionId('claude --resume f58a573e-7c28-4b9a-bd35-5a2daa32a3b6 --settings \'{"theme":"light"}\''),
    ).toBe('f58a573e-7c28-4b9a-bd35-5a2daa32a3b6')
  })

  it('extracts id with COLORFGBG env prefix', () => {
    expect(
      extractResumeSessionId('COLORFGBG="0;15" claude --resume f58a573e-7c28-4b9a-bd35-5a2daa32a3b6'),
    ).toBe('f58a573e-7c28-4b9a-bd35-5a2daa32a3b6')
  })

  it('handles --resume=<id> form', () => {
    expect(extractResumeSessionId('claude --resume=f58a573e-7c28-4b9a-bd35-5a2daa32a3b6')).toBe(
      'f58a573e-7c28-4b9a-bd35-5a2daa32a3b6',
    )
  })

  it('returns undefined when no --resume flag', () => {
    expect(extractResumeSessionId('claude')).toBeUndefined()
    expect(extractResumeSessionId('claude "fix the bug"')).toBeUndefined()
    expect(extractResumeSessionId('claude --continue')).toBeUndefined()
  })

  it('returns undefined when input is empty', () => {
    expect(extractResumeSessionId(undefined)).toBeUndefined()
    expect(extractResumeSessionId('')).toBeUndefined()
  })

  it('rejects non-UUID arguments to --resume (preserves invariant)', () => {
    // If a future caller passes a session label instead of a UUID, we'd
    // rather skip persistence than write garbage to the leaf.
    expect(extractResumeSessionId('claude --resume some-non-uuid-string')).toBeUndefined()
    expect(extractResumeSessionId('claude --resume "not a uuid"')).toBeUndefined()
  })
})

describe('buildGridFromLeaves', () => {
  const mkLeaf = (n: number): LeafNode => ({
    id: `p${n}`,
    kind: 'leaf',
    sessionId: `s${n}`,
    paneKind: 'claude',
    claudeSessionId: `conv-${n}`,
    fleetId: 'F',
    fleetRole: n === 1 ? 'chief' : 'worker',
  })

  it('returns the sole leaf unchanged for a single input', () => {
    const leaf = mkLeaf(1)
    expect(buildGridFromLeaves([leaf], () => 'b')).toBe(leaf)
  })

  it('preserves every leaf object (metadata intact) and keeps order', () => {
    let n = 0
    const input = [mkLeaf(1), mkLeaf(2), mkLeaf(3), mkLeaf(4)]
    const tree = buildGridFromLeaves(input, () => `b${n++}`)
    const out = leaves(tree)
    // Same leaf identities, same order — nothing rebuilt or dropped.
    expect(out).toEqual(input)
    expect(out[0].claudeSessionId).toBe('conv-1')
    expect(out[0].fleetRole).toBe('chief')
  })

  it('lays out a non-square count without losing leaves', () => {
    let n = 0
    const input = [mkLeaf(1), mkLeaf(2), mkLeaf(3)]
    const tree = buildGridFromLeaves(input, () => `b${n++}`)
    expect(leaves(tree).map((l) => l.id)).toEqual(['p1', 'p2', 'p3'])
  })

  it('throws on empty input', () => {
    expect(() => buildGridFromLeaves([], () => 'b')).toThrow()
  })
})

/** A3 (358): each leaf's box when the renderer draws the tree on a w × h area: a branch gives its `a` side `splitRatio`
 *  when set, else the equal-AREA default (`balancedSplitPercent`), exactly as TerminalSplitTree sizes its panels. */
function boxes(node: SplitNode, x: number, y: number, w: number, h: number, out = new Map<string, { x: number; y: number; w: number; h: number }>()) {
  if (isLeaf(node)) { out.set(node.id, { x, y, w, h }); return out }
  const a = node.splitRatio ?? balancedSplitPercent(node).a / 100
  if (node.direction === 'right') { boxes(node.a, x, y, w * a, h, out); boxes(node.b, x + w * a, y, w * (1 - a), h, out) }
  else { boxes(node.a, x, y, w, h * a, out); boxes(node.b, x, y + h * a, w, h * (1 - a), out) }
  return out
}

describe('A3 buildGridFromLeaves: equal rows, no strip pane', () => {
  const mk = (i: number): LeafNode => ({ id: `p${i}`, kind: 'leaf', sessionId: `s${i}`, paneKind: 'claude', fleetId: 'F', fleetRole: i ? 'worker' : 'chief' })
  // A1's 31-pane picture: 952 × 706 px of pane area at 1280 × 800; the 31st pane was 21 px tall and full width.
  it.each([5, 7, 12, 13, 31])('%i panes: rows of equal height, rows differ by one at most, each row split evenly', (n) => {
    let k = 0
    const tree = buildGridFromLeaves(Array.from({ length: n }, (_, i) => mk(i)), () => `b${k++}`)
    expect(leaves(tree).map(l => l.id)).toEqual(Array.from({ length: n }, (_, i) => `p${i}`))
    const W = 952, H = 706, rows = Math.ceil(Math.sqrt(n))
    const all = [...boxes(tree, 0, 0, W, H).values()]
    const byRow = new Map<number, typeof all>()
    for (const b of all) { const r = Math.round(b.y * 1000) / 1000; byRow.set(r, [...(byRow.get(r) ?? []), b]) }
    expect(byRow.size, 'row count').toBe(rows)
    for (const b of all) expect(b.h, 'every pane is one row tall').toBeCloseTo(H / rows, 6)
    const counts = [...byRow.values()].map(r => r.length)
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1)
    expect(counts, 'fuller rows first').toEqual([...counts].sort((a, b) => b - a))
    for (const row of byRow.values()) for (const b of row) expect(b.w).toBeCloseTo(W / row.length, 6)
  })

  it('31 panes: one row of 6 and five rows of 5, the last pane a sixth of the height, not a strip', () => {
    let k = 0
    const tree = buildGridFromLeaves(Array.from({ length: 31 }, (_, i) => mk(i)), () => `b${k++}`)
    const last = boxes(tree, 0, 0, 952, 706).get('p30')!
    expect(last.h).toBeCloseTo(706 / 6, 6)
    expect(last.w).toBeCloseTo(952 / 5, 6)
  })
})
