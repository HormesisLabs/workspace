import { describe, it, expect } from 'vitest'
import {
  deriveProjectOrderSignals,
  isProjectsSortMode,
  rollUpSignals,
  sortProjectRoots,
  PROJECTS_SORT_REVERSIBLE,
} from './projects-sort'
import { ACTIVITY_BUCKET_MS } from './recent-sort'

/**
 * TASK AW — ordering the Projects tree's TOP LEVEL, and only that.
 *
 * The invariants worth locking: manual order is a passthrough (the human's
 * arrangement is data, not a sort key we recompute); recency is bucketed so a
 * project never moves on a single byte of output; ties everywhere fall back to
 * the manual order (stable sort), so the tree only ever moves when a mode has
 * a real reason.
 */

const roots = [
  { id: 'c', name: 'Charlie' },
  { id: 'a', name: 'alpha' },
  { id: 'b', name: 'Bravo' },
]

const none = { activityBucketByProject: {}, attentionProjects: new Set<string>() }

describe('projects sort', () => {
  it('validates modes (a hand-edited settings.json must not crash the menu)', () => {
    expect(isProjectsSortMode('manual')).toBe(true)
    expect(isProjectsSortMode('attention')).toBe(true)
    expect(isProjectsSortMode('stable')).toBe(false) // Recent's mode, not ours
    expect(isProjectsSortMode(undefined)).toBe(false)
  })

  it('manual is a passthrough — same rows, same order, new array', () => {
    const out = sortProjectRoots(roots, 'manual', none)
    expect(out.map((r) => r.id)).toEqual(['c', 'a', 'b'])
    expect(out).not.toBe(roots) // callers may mutate their copy safely
  })

  it('name sorts case-insensitively', () => {
    expect(sortProjectRoots(roots, 'name', none).map((r) => r.id)).toEqual(['a', 'b', 'c'])
  })

  it('activity puts the most recently active first, manual order for ties', () => {
    const signals = deriveProjectOrderSignals([
      { projectId: 'b', state: 'working', lastOutputAt: 10 * ACTIVITY_BUCKET_MS },
      { projectId: 'a', state: 'idle', lastOutputAt: 5 * ACTIVITY_BUCKET_MS },
    ])
    // c has no agents at all → sinks; a and b ordered by recency.
    expect(sortProjectRoots(roots, 'activity', signals).map((r) => r.id)).toEqual(['b', 'a', 'c'])
  })

  it('activity is damped: output within one bucket does not reorder anything', () => {
    const at = 7 * ACTIVITY_BUCKET_MS
    const early = deriveProjectOrderSignals([
      { projectId: 'a', state: 'working', lastOutputAt: at + 1000 },
      { projectId: 'b', state: 'working', lastOutputAt: at + 2000 },
    ])
    // Same bucket → tie → a and b keep their manual arrangement; c (no
    // agents) sinks.
    expect(sortProjectRoots(roots, 'activity', early).map((r) => r.id)).toEqual(['a', 'b', 'c'])
  })

  it('attention floats blocked-agent projects, keeps manual order otherwise', () => {
    const signals = deriveProjectOrderSignals([
      { projectId: 'b', state: 'blocked', lastOutputAt: 0 },
      { projectId: 'a', state: 'working', lastOutputAt: 999 },
    ])
    expect(sortProjectRoots(roots, 'attention', signals).map((r) => r.id)).toEqual(['b', 'c', 'a'])
  })

  it('rolls child signals up to the folder the tree shows', () => {
    // A folder has no agents of its own; without the roll-up it would sink
    // below its own busy projects.
    const signals = deriveProjectOrderSignals([
      { projectId: 'child-1', state: 'blocked', lastOutputAt: 4 * ACTIVITY_BUCKET_MS },
    ])
    const rolled = rollUpSignals(signals, { folder: ['folder', 'child-1'], b: ['b'] })
    expect(rolled.attentionProjects.has('folder')).toBe(true)
    expect(rolled.activityBucketByProject['folder']).toBe(4)
    expect(rolled.attentionProjects.has('b')).toBe(false)
  })
})

describe('direction (reversed)', () => {
  it('name reversed runs Z→A', () => {
    expect(sortProjectRoots(roots, 'name', none, true).map((r) => r.id)).toEqual(['c', 'b', 'a'])
  })

  it('activity reversed puts the stalest first — never-active on top', () => {
    // The stale-hunt reading: reversed activity is how you find projects to
    // close, and a project with NO agents is the stalest there is.
    const signals = deriveProjectOrderSignals([
      { projectId: 'b', state: 'working', lastOutputAt: 10 * ACTIVITY_BUCKET_MS },
      { projectId: 'a', state: 'idle', lastOutputAt: 5 * ACTIVITY_BUCKET_MS },
    ])
    expect(sortProjectRoots(roots, 'activity', signals, true).map((r) => r.id)).toEqual([
      'c',
      'a',
      'b',
    ])
  })

  it('reversed ties still hold the manual arrangement (no mirrored ties)', () => {
    const at = 7 * ACTIVITY_BUCKET_MS
    const signals = deriveProjectOrderSignals([
      { projectId: 'a', state: 'working', lastOutputAt: at + 1000 },
      { projectId: 'b', state: 'working', lastOutputAt: at + 2000 },
    ])
    // c (never active) floats in reversed mode; a and b tie in one bucket and
    // keep their manual relative order, NOT a mirror of it.
    expect(sortProjectRoots(roots, 'activity', signals, true).map((r) => r.id)).toEqual([
      'c',
      'a',
      'b',
    ])
  })

  it('manual and attention ignore the flag — they are not reversible', () => {
    expect(PROJECTS_SORT_REVERSIBLE).toEqual(['name', 'activity'])
    expect(sortProjectRoots(roots, 'manual', none, true).map((r) => r.id)).toEqual(['c', 'a', 'b'])
    const signals = deriveProjectOrderSignals([
      { projectId: 'b', state: 'blocked', lastOutputAt: 0 },
    ])
    // Blocked stays FIRST even when someone passes reversed=true — burying the
    // agents that need a human is never a view option.
    expect(sortProjectRoots(roots, 'attention', signals, true).map((r) => r.id)).toEqual([
      'b',
      'c',
      'a',
    ])
  })
})
