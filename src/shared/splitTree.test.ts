import { describe, it, expect } from 'vitest'
import { extractResumeSessionId, buildGridFromLeaves, leaves, type LeafNode } from './splitTree'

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
