import { describe, it, expect } from 'vitest'
import { assembleWrappedCandidates, type LinkHit } from './link-wrap'

/**
 * The wrapped-path bug, reduced: claude hard-wraps a long absolute path at
 * the pane edge; clicking the tail row parsed the fragment as a RELATIVE
 * path, silently resolved it against the wrong cwd, and previewed a file
 * that doesn't exist. Candidates must put the reassembled reading first —
 * the caller opens the longest one that exists on disk.
 */

function hit(path: string, over: Partial<LinkHit> = {}): LinkHit {
  return { path, startIdx: 0, endIdx: path.length, ...over }
}

function rows(map: Record<number, string>) {
  return (r: number) => map[r] ?? null
}

describe('assembleWrappedCandidates', () => {
  it('reassembles the exact reported case — tail fragment joined to the row above', () => {
    // Row 9 ended with the path's head; row 10 carried the tail the human
    // clicked. The broken behavior opened cwd + the fragment.
    const fragment = 'tests/e2e/screenshots/settings-3-unlocked-panel.png'
    const cands = assembleWrappedCandidates({
      getRowText: rows({
        9: 'Screenshot saved to /Users/x/Work/app/web/',
      }),
      rowAbs: 10,
      rowText: fragment,
      hit: hit(fragment),
    })
    expect(cands[0].path).toBe(
      '/Users/x/Work/app/web/tests/e2e/screenshots/settings-3-unlocked-panel.png',
    )
    // The bare fragment stays LAST — still reachable if the join was wrong.
    expect(cands[cands.length - 1].path).toBe(fragment)
  })

  it('walks multiple fully-spanned rows back to the path head', () => {
    const fragment = 'shot.png'
    const cands = assembleWrappedCandidates({
      getRowText: rows({
        7: 'saved /Users/a/very-long-',
        8: 'segment/of/path/',
      }),
      rowAbs: 9,
      rowText: fragment,
      hit: hit(fragment),
    })
    expect(cands[0].path).toBe('/Users/a/very-long-segment/of/path/shot.png')
  })

  it('joins FORWARD when the clicked fragment is the extensionless head', () => {
    const head = '/Users/a/screenshots/settings'
    const cands = assembleWrappedCandidates({
      getRowText: rows({ 6: 'page-3.png and more text' }),
      rowAbs: 5,
      rowText: head,
      hit: hit(head),
    })
    expect(cands[0].path).toBe('/Users/a/screenshots/settingspage-3.png')
  })

  it('never joins backward for a path that starts mid-row (nothing wrapped into it)', () => {
    const text = 'edited src/app.ts just now'
    const cands = assembleWrappedCandidates({
      getRowText: rows({ 3: '/some/other/path/that-should-not-' }),
      rowAbs: 4,
      rowText: text,
      hit: hit('src/app.ts', { startIdx: 7, endIdx: 17 }),
    })
    expect(cands).toHaveLength(1)
    expect(cands[0].path).toBe('src/app.ts')
  })

  it('a :line target proves the fragment complete — no forward join', () => {
    const text = 'src/app.ts:42'
    const cands = assembleWrappedCandidates({
      getRowText: rows({ 2: 'garbage-that-would-append' }),
      rowAbs: 1,
      rowText: text,
      hit: hit('src/app.ts', { line: 42, startIdx: 0, endIdx: text.length }),
    })
    expect(cands.some((c) => c.path.includes('garbage'))).toBe(false)
    expect(cands[cands.length - 1]).toEqual({ path: 'src/app.ts', line: 42, col: undefined })
  })

  it('keeps line/col on the backward-joined candidate', () => {
    const fragment = 'deep/file.ts'
    const cands = assembleWrappedCandidates({
      getRowText: rows({ 0: 'at /repo/src/' }),
      rowAbs: 1,
      rowText: `${fragment}:12:3`,
      hit: hit(fragment, { line: 12, col: 3, startIdx: 0, endIdx: `${fragment}:12:3`.length }),
    })
    expect(cands[0]).toEqual({ path: '/repo/src/deep/file.ts', line: 12, col: 3 })
  })
})
