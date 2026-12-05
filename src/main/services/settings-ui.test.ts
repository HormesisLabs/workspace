import { describe, it, expect } from 'vitest'
import {
  clampRecentVisibleRows,
  clampScrollbackMB,
  readUiPrefs,
  RECENT_VISIBLE_ROWS_MIN,
  RECENT_VISIBLE_ROWS_MAX,
  SCROLLBACK_MB_MIN,
  SCROLLBACK_MB_MAX,
  SCROLLBACK_MB_DEFAULT,
} from './settings'

/**
 * The Recent list's visible size is one value with two controls (a drag handle
 * and a settings field). Main owns the bounds so neither control can persist
 * something the other would reject.
 */
describe('clampRecentVisibleRows', () => {
  it('holds the bounds', () => {
    expect(clampRecentVisibleRows(RECENT_VISIBLE_ROWS_MIN - 1)).toBe(RECENT_VISIBLE_ROWS_MIN)
    expect(clampRecentVisibleRows(RECENT_VISIBLE_ROWS_MAX + 1)).toBe(RECENT_VISIBLE_ROWS_MAX)
    expect(clampRecentVisibleRows(RECENT_VISIBLE_ROWS_MIN)).toBe(RECENT_VISIBLE_ROWS_MIN)
    expect(clampRecentVisibleRows(RECENT_VISIBLE_ROWS_MAX)).toBe(RECENT_VISIBLE_ROWS_MAX)
  })

  it('falls back to the default for anything unusable', () => {
    // A hand-edited settings.json can contain anything at all.
    expect(clampRecentVisibleRows(undefined)).toBe(7)
    expect(clampRecentVisibleRows(NaN)).toBe(7)
    // Infinity is garbage input, not "as many as possible" — fall back rather
    // than honouring it.
    expect(clampRecentVisibleRows(Infinity)).toBe(7)
  })

  it('rounds to whole rows', () => {
    expect(clampRecentVisibleRows(6.6)).toBe(7)
  })

  it('keeps a cap, but with enough travel for the drag to feel like a control', () => {
    // A cap is right — Recent is a shortlist. 3-12 was too narrow: the drag hit
    // its stop almost immediately, which is what "the range feels limited"
    // meant. The range is also what the drag spans, so it has to be real.
    expect(RECENT_VISIBLE_ROWS_MAX).toBeLessThanOrEqual(40) // still a shortlist
    expect(RECENT_VISIBLE_ROWS_MAX - RECENT_VISIBLE_ROWS_MIN).toBeGreaterThanOrEqual(15)
  })
})

/**
 * TASK AM — auto-reveal defaults. These are a product decision, not an
 * implementation detail: the two lists cost different things, so they default
 * apart, and a change to either should have to argue with this test.
 */
describe('auto-reveal defaults', () => {
  it('follows the active tab in the PROJECT TREE by default', () => {
    // Was OFF (a tree the human arranges shouldn't move on its own), but with
    // dozens of agents across many projects the active tab gets lost
    // constantly and the human asked for this explicitly. The guards in
    // lib/auto-reveal — change-only, human-navigation-only, 'nearest', manual
    // scroll wins — are what make ON tolerable.
    expect(readUiPrefs(undefined).revealActiveInProjects).toBe(true)
  })

  it('follows the active tab in RECENT by default', () => {
    // A short flat list whose whole job is "where am I". Scrolling it a row or
    // two moves nothing the human placed.
    expect(readUiPrefs(undefined).revealActiveInRecent).toBe(true)
  })

  it('runs every sort in its natural direction by default, and only a real true reverses', () => {
    // The direction flags follow the same clamping philosophy as the modes:
    // anything but a literal true means natural order.
    expect(readUiPrefs(undefined).recentSortReversed).toBe(false)
    expect(readUiPrefs(undefined).projectsSortReversed).toBe(false)
    expect(readUiPrefs({ recentSortReversed: true }).recentSortReversed).toBe(true)
    expect(readUiPrefs({ projectsSortReversed: 'yes' as unknown as boolean }).projectsSortReversed).toBe(false)
  })

  it('orders the Projects tree manually by default, and survives junk values', () => {
    // The tree is the human's arrangement; every other mode is opt-in.
    expect(readUiPrefs(undefined).projectsSort).toBe('manual')
    expect(readUiPrefs({ projectsSort: 'by-vibes' }).projectsSort).toBe('manual')
    expect(readUiPrefs({ projectsSort: 'attention' }).projectsSort).toBe('attention')
  })

  it('sidebarAutoCollapse (§15 accordion) is off unless explicitly true', () => {
    expect(readUiPrefs(undefined).sidebarAutoCollapse).toBe(false)
    expect(readUiPrefs({ sidebarAutoCollapse: true }).sidebarAutoCollapse).toBe(true)
  })

  it('honours an explicit choice in either direction', () => {
    const on = readUiPrefs({ revealActiveInProjects: true, revealActiveInRecent: false })
    expect(on.revealActiveInProjects).toBe(true)
    expect(on.revealActiveInRecent).toBe(false)
  })

  it('reads every ui flag through one function, so none can be half-wired', () => {
    // The failure this prevents: a flag added to the async read and forgotten
    // in the sync one, so the setting works until something reads it early.
    const prefs = readUiPrefs({ recentVisibleRows: 9 })
    expect(Object.keys(prefs).sort()).toEqual(
      [
        'projectsSort',
        'projectsSortReversed',
        'recentSort',
        'recentSortReversed',
        'recentVisibleRows',
        'revealActiveInProjects',
        'revealActiveInRecent',
        'showGroupsInTabStrip',
        'sidebarAutoCollapse',
      ],
    )
    expect(prefs.recentVisibleRows).toBe(9)
  })
})

/**
 * TASK AS — scrollback retention is a setting because its cost is invisible
 * from the label: the journal is held per pane in main, so the bill is
 * panes x cap. At ~35 panes that is ~600 MB at the default and ~4.5 GB at the
 * ceiling, which is exactly why the UI states the arithmetic.
 */
describe('clampScrollbackMB', () => {
  it('holds the bounds, so a typo cannot eat all of RAM', () => {
    expect(clampScrollbackMB(SCROLLBACK_MB_MAX + 1000)).toBe(SCROLLBACK_MB_MAX)
    expect(clampScrollbackMB(0)).toBe(SCROLLBACK_MB_MIN)
    expect(clampScrollbackMB(-5)).toBe(SCROLLBACK_MB_MIN)
  })

  it('falls back to the default for anything unusable', () => {
    expect(clampScrollbackMB(undefined)).toBe(SCROLLBACK_MB_DEFAULT)
    expect(clampScrollbackMB(NaN)).toBe(SCROLLBACK_MB_DEFAULT)
    expect(clampScrollbackMB(Infinity)).toBe(SCROLLBACK_MB_DEFAULT)
  })

  it('defaults generously — measured, not guessed', () => {
    // Claude's own uncapped transcripts: p90 1.8 MB, p95 8.5 MB, p99 82 MB.
    // 16 MB keeps 96.4% of real sessions whole; the old 2 MB kept ~90% and had
    // 20 of 38 live journals pinned against it.
    expect(SCROLLBACK_MB_DEFAULT).toBeGreaterThanOrEqual(16)
  })

  it('keeps a floor that still works on a small machine', () => {
    expect(SCROLLBACK_MB_MIN).toBeLessThanOrEqual(2)
  })

  it('rounds to whole MB', () => {
    expect(clampScrollbackMB(15.6)).toBe(16)
  })
})

/** TASK AT — the sort mode is a PREFERENCE, so it persists; and a hand-edited
 *  settings.json must not be able to put the list into an unknown order. */
describe('recent sort persistence', () => {
  it('defaults to the stable order', () => {
    // Rows holding their position is what lets the human reach for a PLACE
    // rather than reading the list every time (1736c59).
    expect(readUiPrefs(undefined).recentSort).toBe('stable')
  })

  it('round-trips a chosen mode', () => {
    expect(readUiPrefs({ recentSort: 'activity' }).recentSort).toBe('activity')
    expect(readUiPrefs({ recentSort: 'interaction' }).recentSort).toBe('interaction')
  })

  it('falls back to stable for anything it does not recognise', () => {
    expect(readUiPrefs({ recentSort: 'by-vibes' }).recentSort).toBe('stable')
    expect(readUiPrefs({ recentSort: '' }).recentSort).toBe('stable')
  })
})

/**
 * Tab groups in the strip is a SETTING, not a verdict — and it defaults off.
 *
 * Groups were in the strip, then removed (eeacc54) because the pills ate
 * horizontal width. The counter-argument is equally real: the sidebar draws a
 * group folder while the strip shows the same tabs flat, so a project with an
 * open group reads as ungrouped up top. Off-by-default keeps the look that was
 * chosen deliberately; the flag is what lets the other view exist without
 * re-opening the argument.
 */
describe('groups in the tab strip', () => {
  it('is off unless the human turns it on', () => {
    expect(readUiPrefs(undefined).showGroupsInTabStrip).toBe(false)
    expect(readUiPrefs({}).showGroupsInTabStrip).toBe(false)
  })

  it('honours an explicit choice in either direction', () => {
    expect(readUiPrefs({ showGroupsInTabStrip: true }).showGroupsInTabStrip).toBe(true)
    expect(readUiPrefs({ showGroupsInTabStrip: false }).showGroupsInTabStrip).toBe(false)
  })
})
