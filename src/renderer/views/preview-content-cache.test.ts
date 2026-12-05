import { describe, it, expect, beforeEach } from 'vitest'
import { needsRead, putCachedFile, getCachedFile, clearPreviewCache } from './preview-content-cache'

/**
 * The dock unmounts the previews of tabs you are not looking at (TASK AN —
 * another agent's documents must not be present at all, not merely hidden).
 * That is only affordable if coming back does not re-read the file, so this
 * pins the rule that decides it.
 *
 * The failure mode to guard against is silent: a cache that always says "read"
 * looks identical on screen and pays the disk on every tab switch — which is
 * the cost the scoping was supposed to avoid.
 */

const STAT = { mtimeMs: 1000, size: 42 }

beforeEach(() => clearPreviewCache())

describe('needsRead', () => {
  it('reads when nothing is remembered', () => {
    expect(needsRead(null, STAT, false)).toBe(true)
  })

  it('does NOT read when the file is byte-for-byte the one we cached', () => {
    // The whole point: switching back to a tab costs a stat, not a read.
    expect(needsRead({ text: 'x', ...STAT }, STAT, false)).toBe(false)
  })

  it('reads when mtime moved', () => {
    expect(needsRead({ text: 'x', ...STAT }, { mtimeMs: 2000, size: 42 }, false)).toBe(true)
  })

  it('reads when the size moved but mtime did not', () => {
    // Same-second writes happen; size is the cheap second opinion.
    expect(needsRead({ text: 'x', ...STAT }, { mtimeMs: 1000, size: 99 }, false)).toBe(true)
  })

  it('reads when the live-refresh poller says the file changed', () => {
    // A version bump is proof of a change — never serve stale bytes over it.
    expect(needsRead({ text: 'x', ...STAT }, STAT, true)).toBe(true)
  })

  it('reads when the file cannot be stat-ed, so the error surfaces', () => {
    // Deleted, permissions, a path the handler refuses: fall through to the
    // read and let it report properly rather than showing cached bytes for a
    // file that is no longer there.
    expect(needsRead({ text: 'x', ...STAT }, null, false)).toBe(true)
  })
})

describe('preview content cache', () => {
  it('keeps text per path so two documents do not overwrite each other', () => {
    putCachedFile('/w/a.md', { text: 'AAA', ...STAT })
    putCachedFile('/w/b.md', { text: 'BBB', ...STAT })
    expect(getCachedFile('/w/a.md')?.text).toBe('AAA')
    expect(getCachedFile('/w/b.md')?.text).toBe('BBB')
  })

  it('returns null for a path never loaded', () => {
    expect(getCachedFile('/w/never.md')).toBeNull()
  })
})
