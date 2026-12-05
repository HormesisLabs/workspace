import { describe, it, expect } from 'vitest'
import {
  sortRecentRows,
  stableKey,
  activityBucket,
  isRecentSortMode,
  ACTIVITY_BUCKET_MS,
  RECENT_SORT_DEFAULT,
  type SortableRecentRow,
} from './recent-sort'

/**
 * TASK AT — three sort modes for the Recent list.
 *
 * The two properties that decide whether this feels good, and neither is
 * visible in a screenshot:
 *   1. The mode changes the ORDER and never the MEMBERSHIP. A sort control that
 *      quietly changed the contents would make the list impossible to reason
 *      about.
 *   2. "Last activity" does not reorder on every byte. An agent's output
 *      timestamp moves continuously; sorting on it raw produces a list that
 *      never holds still, which is worse than any of the three modes done well.
 */

function row(over: Partial<SortableRecentRow> & { tabId: string }): SortableRecentRow {
  return {
    domainId: 'd1',
    projectName: 'BirdBite',
    title: over.tabId,
    lastInteractionAt: 0,
    sessionIds: [`s-${over.tabId}`],
    ...over,
  }
}

const ids = (rows: readonly SortableRecentRow[]) => rows.map((r) => r.tabId)

describe('membership is never touched', () => {
  const rows = [
    row({ tabId: 'a', lastInteractionAt: 30 }),
    row({ tabId: 'b', lastInteractionAt: 10 }),
    row({ tabId: 'c', lastInteractionAt: 20 }),
  ]

  it('returns exactly the same rows in every mode', () => {
    for (const mode of ['stable', 'interaction', 'activity'] as const) {
      const out = sortRecentRows(rows, mode, { 's-b': 999 })
      expect(out).toHaveLength(rows.length)
      expect(ids(out).slice().sort()).toEqual(['a', 'b', 'c'])
    }
  })

  it('does not mutate the input', () => {
    const input = [...rows]
    sortRecentRows(input, 'interaction')
    expect(ids(input)).toEqual(['a', 'b', 'c'])
  })
})

describe('stable — main’s order, untouched', () => {
  it('passes main’s order straight through', () => {
    // Main owns project-then-title ordering. Re-sorting here would be a second
    // copy of one rule, and two copies drift.
    const given = [row({ tabId: 'zeta' }), row({ tabId: 'alpha' })]
    expect(ids(sortRecentRows(given, 'stable'))).toEqual(['zeta', 'alpha'])
  })

  it('is the default', () => {
    expect(RECENT_SORT_DEFAULT).toBe('stable')
  })
})

describe('interaction — most recently touched by the HUMAN', () => {
  it('puts the most recently used first', () => {
    const rows = [
      row({ tabId: 'old', lastInteractionAt: 10 }),
      row({ tabId: 'newest', lastInteractionAt: 900 }),
      row({ tabId: 'mid', lastInteractionAt: 500 }),
    ]
    expect(ids(sortRecentRows(rows, 'interaction'))).toEqual(['newest', 'mid', 'old'])
  })

  it('ignores agent output entirely — this mode is about YOU', () => {
    const rows = [
      row({ tabId: 'you-touched', lastInteractionAt: 100 }),
      row({ tabId: 'chatty', lastInteractionAt: 1 }),
    ]
    // The chatty one has been streaming for hours; it still sorts last.
    const out = sortRecentRows(rows, 'interaction', { 's-chatty': 9_999_999 })
    expect(ids(out)).toEqual(['you-touched', 'chatty'])
  })

  it('breaks ties on the stable key so equal stamps never jitter', () => {
    const rows = [
      row({ tabId: 'b', title: 'beta', lastInteractionAt: 5 }),
      row({ tabId: 'a', title: 'alpha', lastInteractionAt: 5 }),
    ]
    expect(ids(sortRecentRows(rows, 'interaction'))).toEqual(['a', 'b'])
  })
})

describe('activity — human OR agent, damped', () => {
  it('bubbles up a pane whose AGENT is producing output', () => {
    const rows = [
      row({ tabId: 'you-touched', lastInteractionAt: 60_000 }),
      row({ tabId: 'agent-busy', lastInteractionAt: 0 }),
    ]
    const out = sortRecentRows(rows, 'activity', { 's-agent-busy': 5_000_000 })
    expect(ids(out)).toEqual(['agent-busy', 'you-touched'])
  })

  it('never sinks the pane you are typing in below a chatty one', () => {
    // Activity is the LATER of the two signals, so your own use always counts.
    const rows = [
      row({ tabId: 'yours', lastInteractionAt: 5_000_000 }),
      row({ tabId: 'chatty', lastInteractionAt: 0 }),
    ]
    const out = sortRecentRows(rows, 'activity', { 's-chatty': 4_000_000 })
    expect(ids(out)).toEqual(['yours', 'chatty'])
  })

  it('DOES NOT re-sort on every output event — the damping', () => {
    // THE property that makes this mode usable, and it has to be tested with
    // panes that TRADE PLACES on the raw timestamps: two agents both emitting
    // will overtake each other constantly, and an undamped sort flips the list
    // every time. Inside one bucket they tie, and the stable key holds them
    // still. (An earlier version of this test only ever moved one pane
    // forward, so the raw order never flipped and it passed against an
    // undamped sort — proving nothing.)
    const rows = [
      row({ tabId: 'a', title: 'alpha' }),
      row({ tabId: 'b', title: 'beta' }),
    ]
    const base = 10 * ACTIVITY_BUCKET_MS
    const first = ids(sortRecentRows(rows, 'activity', { 's-a': base + 1_000, 's-b': base + 2_000 }))
    // Now they take turns being the most recent, within the same bucket.
    const turns: Array<[number, number]> = [
      [3_000, 2_000], // a overtakes b
      [3_000, 4_000], // b overtakes a
      [9_000, 4_000], // a again
      [9_000, 14_000], // b again
    ]
    for (const [aAt, bAt] of turns) {
      const next = ids(sortRecentRows(rows, 'activity', { 's-a': base + aAt, 's-b': base + bAt }))
      expect(next, `a=+${aAt} b=+${bAt} must not reorder the list`).toEqual(first)
    }
  })

  it('DOES reorder once a pane crosses a bucket', () => {
    // Damped, not frozen: real movement still surfaces.
    const rows = [
      row({ tabId: 'a', title: 'alpha' }),
      row({ tabId: 'b', title: 'beta' }),
    ]
    const base = 10 * ACTIVITY_BUCKET_MS
    expect(ids(sortRecentRows(rows, 'activity', { 's-a': base, 's-b': base }))).toEqual(['a', 'b'])
    const later = { 's-a': base, 's-b': base + ACTIVITY_BUCKET_MS }
    expect(ids(sortRecentRows(rows, 'activity', later))).toEqual(['b', 'a'])
  })

  it('is deterministic — the same inputs always give the same order', () => {
    // No timer, no stored order: re-rendering cannot change the result, which
    // is what stops the list twitching on every poll.
    const rows = [row({ tabId: 'a' }), row({ tabId: 'b' }), row({ tabId: 'c' })]
    const out = { 's-a': 1_000, 's-b': 1_000, 's-c': 90_000 }
    const once = ids(sortRecentRows(rows, 'activity', out))
    for (let i = 0; i < 5; i++) expect(ids(sortRecentRows(rows, 'activity', out))).toEqual(once)
  })

  it('treats a pane with no agent output as its interaction time', () => {
    const rows = [row({ tabId: 'quiet', lastInteractionAt: 77_000 })]
    expect(ids(sortRecentRows(rows, 'activity', {}))).toEqual(['quiet'])
  })
})

describe('helpers', () => {
  it('buckets timestamps coarsely', () => {
    expect(activityBucket(0)).toBe(0)
    expect(activityBucket(ACTIVITY_BUCKET_MS - 1)).toBe(0)
    expect(activityBucket(ACTIVITY_BUCKET_MS)).toBe(1)
  })

  it('validates a persisted mode, so a hand-edited settings.json cannot break it', () => {
    expect(isRecentSortMode('activity')).toBe(true)
    expect(isRecentSortMode('nonsense')).toBe(false)
    expect(isRecentSortMode(undefined)).toBe(false)
  })

  it('sorts a missing project name last rather than crashing', () => {
    expect(stableKey(row({ tabId: 'x', projectName: null, domainId: null }))).toContain('~')
  })
})

describe('direction (reversed)', () => {
  // Every Recent mode is a total order, so every one reverses meaningfully —
  // least-recently-touched first is how you find panes worth closing.
  it('stable reversed is the exact mirror (a total order has no ties)', () => {
    const rows = [row({ tabId: 'a' }), row({ tabId: 'b' }), row({ tabId: 'c' })]
    expect(ids(sortRecentRows(rows, 'stable', {}, undefined, true))).toEqual(['c', 'b', 'a'])
  })

  it('interaction reversed puts the least-recently-touched first', () => {
    const rows = [
      row({ tabId: 'old', lastInteractionAt: 10 }),
      row({ tabId: 'fresh', lastInteractionAt: 9000 }),
    ]
    expect(ids(sortRecentRows(rows, 'interaction', {}, undefined, true))).toEqual([
      'old',
      'fresh',
    ])
  })

  it('reversed recency keeps ties in ascending stable order — not mirrored', () => {
    // The reversal flips the PRIMARY key only; equal timestamps still render
    // in stable-key order, so a reversed list is deterministic, not an
    // accident of input order.
    const rows = [
      row({ tabId: 'b', lastInteractionAt: 500 }),
      row({ tabId: 'a', lastInteractionAt: 500 }),
    ]
    expect(ids(sortRecentRows(rows, 'interaction', {}, undefined, true))).toEqual(['a', 'b'])
    expect(ids(sortRecentRows(rows, 'interaction', {}, undefined, false))).toEqual(['a', 'b'])
  })

  it('activity reversed surfaces the quietest panes', () => {
    const rows = [row({ tabId: 'loud' }), row({ tabId: 'quiet' })]
    const out = sortRecentRows(
      rows,
      'activity',
      { 's-loud': 100 * ACTIVITY_BUCKET_MS, 's-quiet': 1 * ACTIVITY_BUCKET_MS },
      undefined,
      true,
    )
    expect(ids(out)).toEqual(['quiet', 'loud'])
  })
})
