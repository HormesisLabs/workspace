import { describe, it, expect } from 'vitest'
import {
  unseenLineCount,
  hasUnseenOutput,
  isBoundaryInView,
  isBoundaryUsable,
  evaluateUnseen,
  canRecordBoundary,
  type UnseenBoundary,
} from './unseen'

describe('unseenLineCount', () => {
  it('counts lines added past the boundary', () => {
    expect(unseenLineCount(100, 137)).toBe(37)
  })
  it('is zero when nothing new arrived', () => {
    expect(unseenLineCount(100, 100)).toBe(0)
  })
  it('never goes negative if the buffer shrank (e.g. clear)', () => {
    expect(unseenLineCount(100, 80)).toBe(0)
  })
})

describe('hasUnseenOutput', () => {
  it('is true when the bottom moved past the boundary', () => {
    expect(hasUnseenOutput(100, 101)).toBe(true)
  })
  it('is false at or above the boundary', () => {
    expect(hasUnseenOutput(100, 100)).toBe(false)
    expect(hasUnseenOutput(100, 99)).toBe(false)
  })
})

describe('isBoundaryInView', () => {
  // viewport shows rows [viewportY, viewportY + rows - 1]
  it('true when the boundary is the top visible row', () => {
    expect(isBoundaryInView(50, 50, 24)).toBe(true)
  })
  it('true when the boundary is the bottom visible row', () => {
    expect(isBoundaryInView(73, 50, 24)).toBe(true) // 50 + 24 - 1 = 73
  })
  it('false when the boundary is just above the viewport', () => {
    expect(isBoundaryInView(49, 50, 24)).toBe(false)
  })
  it('false when the boundary is just below the viewport', () => {
    expect(isBoundaryInView(74, 50, 24)).toBe(false)
  })
})

/**
 * TASK AP — the "N new" chip got stuck: click did nothing, and it never went
 * away. Two independent faults, both of which reduce to a boundary that stopped
 * being valid while the indicator kept pointing at it.
 *
 * Confirmed against xterm's own source rather than guessed:
 *   - `registerMarker` anchors to whichever buffer is ACTIVE (Terminal.ts:928),
 *     not always the normal one as the typings claim.
 *   - `BufferSet.activateNormalBuffer` calls `_alt.clearAllMarkers()`, so every
 *     alt-screen marker is disposed the moment the app exits. Claude lives on
 *     the alt screen.
 */
describe('boundary validity', () => {
  const boundary = (over: Partial<UnseenBoundary> = {}): UnseenBoundary => ({
    line: 100,
    disposed: false,
    buffer: 'normal',
    ...over,
  })

  it('accepts a live boundary on the buffer being shown', () => {
    expect(isBoundaryUsable(boundary(), 'normal')).toBe(true)
  })

  it('rejects a disposed marker', () => {
    // Trimmed out of scrollback, reset, or destroyed by an alt app exiting.
    expect(isBoundaryUsable(boundary({ disposed: true }), 'normal')).toBe(false)
  })

  it('rejects a normal-buffer boundary while an alt app is on top', () => {
    // The line numbers index a buffer nobody is looking at, and the alt buffer
    // has no scrollback to scroll — the jump could only ever be a no-op.
    expect(isBoundaryUsable(boundary({ buffer: 'normal' }), 'alternate')).toBe(false)
  })

  it('rejects an alt-buffer boundary once the pane is back on the normal one', () => {
    expect(isBoundaryUsable(boundary({ buffer: 'alternate' }), 'normal')).toBe(false)
  })

  it('rejects a missing boundary', () => {
    expect(isBoundaryUsable(null, 'normal')).toBe(false)
    expect(isBoundaryUsable(undefined, 'normal')).toBe(false)
  })

  it('refuses to record a boundary on the alt screen at all', () => {
    // Fixing it at the source: no scrollback to jump through, and the marker
    // would be destroyed on exit. No indicator beats a broken one.
    expect(canRecordBoundary('normal')).toBe(true)
    expect(canRecordBoundary('alternate')).toBe(false)
  })
})

describe('what the unseen indicator should do', () => {
  const at = (over: Partial<Parameters<typeof evaluateUnseen>[0]> = {}) =>
    evaluateUnseen({
      boundary: { line: 100, disposed: false, buffer: 'normal' },
      activeBuffer: 'normal',
      bottomLine: 142,
      viewportY: 300,
      rows: 40,
      boundarySeen: false,
      atBottom: false,
      ...over,
    })

  it('offers the jump when there is unseen output below a valid boundary', () => {
    expect(at()).toEqual({ kind: 'pending', count: 42 })
  })

  it('DROPS the indicator when the marker has been disposed', () => {
    // The stuck case. Previously the scroll handler early-returned here, so
    // the count sat there forever above a button that could not fire.
    expect(at({ boundary: { line: 100, disposed: true, buffer: 'normal' } })).toEqual({
      kind: 'drop',
    })
  })

  it('DROPS the indicator when an alt-screen app takes over the pane', () => {
    expect(at({ activeBuffer: 'alternate' })).toEqual({ kind: 'drop' })
  })

  it('drops it when the boundary is gone entirely', () => {
    expect(at({ boundary: null })).toEqual({ kind: 'drop' })
  })

  it('retires the chip once the seam is scrolled into view', () => {
    // Located, not finished: the divider stays so the boundary is still
    // legible while they read down from it.
    expect(at({ viewportY: 90 })).toEqual({ kind: 'located' })
  })

  it('retires everything once they are back at the tail having seen it', () => {
    expect(at({ boundarySeen: true, atBottom: true })).toEqual({ kind: 'caught-up' })
  })

  it('does not retire on reaching the tail if they never saw the seam', () => {
    // Scrolling past without looking is not the same as having seen it.
    expect(at({ boundarySeen: false, atBottom: true })).toEqual({ kind: 'pending', count: 42 })
  })

  it('drops a boundary with nothing past it', () => {
    expect(at({ bottomLine: 100 })).toEqual({ kind: 'drop' })
    expect(at({ bottomLine: 80 })).toEqual({ kind: 'drop' })
  })

  it('has an exit from every state it can enter', () => {
    // The shape this bug shares with the spawn curtain and the boot-pool slot:
    // a state with an entry and no exit. Enumerated here so a future edit that
    // removes one has to delete a test to do it.
    const exits = [
      at({ boundary: { line: 100, disposed: true, buffer: 'normal' } }), // marker died
      at({ activeBuffer: 'alternate' }), // buffer swapped under it
      at({ boundarySeen: true, atBottom: true }), // caught up
      at({ bottomLine: 100 }), // nothing past it
      at({ boundary: null }), // never recorded
    ]
    for (const e of exits) expect(['drop', 'caught-up']).toContain(e.kind)
  })
})
