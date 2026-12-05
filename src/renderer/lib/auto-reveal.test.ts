import { describe, it, expect } from 'vitest'
import { shouldReveal, MANUAL_SCROLL_GRACE_MS } from './auto-reveal'

/**
 * TASK AM — auto-reveal, and everything it must NOT do.
 *
 * A sidebar that moves on its own is help right up until it is wrong, and then
 * it is an irritation you cannot turn off without finding the setting. Each
 * rule below is invisible when it works; the only way it ever shows itself is
 * the list moving when the human did not ask.
 */

const BASE = {
  enabled: true,
  activeTabId: 'billy-2',
  previousTabId: 'billy-1',
  present: true,
  lastManualScrollAt: 0,
  now: 1_000_000,
}

describe('auto-reveal policy', () => {
  it('reveals when the active tab changes', () => {
    expect(shouldReveal(BASE)).toBe(true)
  })

  it('does nothing when the setting is off', () => {
    // Both flags are opt-in per list; off must mean genuinely inert.
    expect(shouldReveal({ ...BASE, enabled: false })).toBe(false)
  })

  it('does NOT fire when the active tab has not changed', () => {
    // The trap: firing on render. A re-render happens for output arriving, a
    // poll refreshing, a theme change — and each one would yank the list.
    expect(shouldReveal({ ...BASE, previousTabId: BASE.activeTabId })).toBe(false)
  })

  it('does nothing when the row is not in this list', () => {
    // Recent holds a shortlist; the active tab is often not in it.
    expect(shouldReveal({ ...BASE, present: false })).toBe(false)
  })

  it('does nothing when the row is inside something the human collapsed', () => {
    // A collapsed project renders no rows, so `present` is false and nothing
    // happens. This is how "never collapse, never force-expand" is enforced:
    // there is no code path that could expand anything, by construction.
    expect(shouldReveal({ ...BASE, present: false })).toBe(false)
  })

  it('yields to the human mid-scroll', () => {
    // While they are scrolling, that list is theirs.
    expect(shouldReveal({ ...BASE, lastManualScrollAt: BASE.now - 200 })).toBe(false)
    expect(shouldReveal({ ...BASE, lastManualScrollAt: BASE.now })).toBe(false)
  })

  it('resumes once the human has stopped scrolling', () => {
    expect(
      shouldReveal({ ...BASE, lastManualScrollAt: BASE.now - MANUAL_SCROLL_GRACE_MS - 1 }),
    ).toBe(true)
  })

  it('does not queue a suppressed reveal for later', () => {
    // Purely a function of the CURRENT change — there is nowhere to stash a
    // pending reveal, so one dropped mid-scroll cannot fire after the human
    // has settled somewhere else.
    const suppressed = { ...BASE, lastManualScrollAt: BASE.now - 100 }
    expect(shouldReveal(suppressed)).toBe(false)
    // Same tab, later: still nothing, because the tab did not change again.
    expect(
      shouldReveal({ ...suppressed, now: BASE.now + 10_000, previousTabId: BASE.activeTabId }),
    ).toBe(false)
  })

  it('does nothing when there is no active tab at all', () => {
    expect(shouldReveal({ ...BASE, activeTabId: null })).toBe(false)
  })

  it('fires on the first activation after launch', () => {
    // No previous tab is still a change — but only once.
    expect(shouldReveal({ ...BASE, previousTabId: null })).toBe(true)
  })

  it('a RESTORE-sourced first activation reveals — launch positioning', () => {
    // At boot the source is 'restore', but showing the human where they
    // landed is the point of restoring. The bypass is restore-only: an agent
    // never scrolls the human's lists, first activation or not.
    expect(shouldReveal({ ...BASE, previousTabId: null, source: 'restore' })).toBe(true)
    expect(shouldReveal({ ...BASE, previousTabId: null, source: 'agent' })).toBe(false)
    // …and never against the human's own scroll, even at launch.
    expect(
      shouldReveal({ ...BASE, previousTabId: null, source: 'restore', lastManualScrollAt: BASE.now - 100 }),
    ).toBe(false)
  })

  it('reveals only for HUMAN navigation — agent and restore moves never scroll', () => {
    // An agent's activateTab or a boot-time restore changes the active tab,
    // but the human didn't go anywhere; scrolling their tree for it is the
    // "sidebar moving on its own" failure that kept this OFF by default.
    // Same source distinction the visit stack draws (297bea1).
    expect(shouldReveal({ ...BASE, source: 'human' })).toBe(true)
    expect(shouldReveal({ ...BASE, source: 'history' })).toBe(true) // Back/Forward IS the human navigating
    expect(shouldReveal({ ...BASE, source: 'agent' })).toBe(false)
    expect(shouldReveal({ ...BASE, source: 'restore' })).toBe(false)
  })

  it('treats a missing source as a click (every caller without the signal is one)', () => {
    expect(shouldReveal({ ...BASE, source: undefined })).toBe(true)
  })
})
