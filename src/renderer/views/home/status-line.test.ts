import { describe, expect, it } from 'vitest'
import { clipWhat, sinceShort, statusLine } from './status-line'

const NOW = 1_800_000_000_000
describe('§18.4 status line — the glyph is never alone', () => {
  it('idle reads the word and the time (○ Idle · 12m); working the tool and the time; needs-you the ask; waiting the name; failed the reason', () => {
    expect(statusLine({ work: 'idle', since: NOW - 12 * 60_000 }, NOW)).toEqual({ word: 'Idle', text: '', since: '12m', full: 'Idle · 12m' })
    expect(statusLine({ work: 'working', what: 'Bash', since: NOW - 12_000 }, NOW)).toEqual({ word: 'Working', text: 'Bash', since: '12s', full: 'Working · Bash · 12s' })
    expect(statusLine({ work: 'needs-you', what: 'approve', since: NOW - 3 * 60_000 }, NOW).full).toBe('Needs you · approve · 3m')
    expect(statusLine({ work: 'needs-you', since: NOW - 3 * 60_000 }, NOW).full).toBe('Needs you · 3m')
    expect(statusLine({ work: 'waiting', what: 'Daniel A.', since: NOW - 14 * 60_000 }, NOW).full).toBe('Waiting · Daniel A. · 14m')
    expect(statusLine({ work: 'failed', what: 'tests red', since: NOW - 2 * 60_000 }, NOW).full).toBe('Failed · tests red · 2m')
    expect(statusLine({ work: 'failed', label: 'Failed', since: NOW - 2 * 60_000 }, NOW)).toMatchObject({ word: 'Failed', text: '' })
    expect(statusLine({ work: 'review', label: 'In review', since: NOW - 60_000 }, NOW).full).toBe('In review · 1m')
  })
  it('R-FLOOR: every state paints a word — its own, or the label for a state the work state does not name', () => {
    for (const work of ['working', 'needs-you', 'waiting', 'failed', 'idle', 'accepted', 'review', 'pending', 'unknown'] as const)
      expect(statusLine({ work }, NOW).word, work).not.toBe('')
    expect(statusLine({ work: 'unknown', label: 'Starting' }, NOW).word).toBe('Starting')
    // A suspended (or archived) pane is asleep whatever work state it last reported: no process runs to be working
    // (270 r2, PM ruling 1 Oct: live words and glyphs only for panes with a running process).
    expect(statusLine({ work: 'idle', asleep: true }, NOW).word).toBe('Asleep')
    expect(statusLine({ work: 'unknown', label: 'Suspended', asleep: true }, NOW).word).toBe('Asleep')
    expect(statusLine({ work: 'working', asleep: true }, NOW).word).toBe('Asleep')
    // A label never replaces the word of a state that has one: a working card is "Working", whatever its label says.
    expect(statusLine({ work: 'working', label: 'Last tool · Bash' }, NOW).word).toBe('Working')
  })
  it('a since that is only the last output reads as a moment ("5s ago"), not a duration', () => {
    expect(statusLine({ work: 'working', since: NOW - 5_000, sinceAgo: true }, NOW).full).toBe('Working · 5s ago')
    expect(statusLine({ work: 'working', since: null, sinceAgo: true }, NOW).since).toBe('')
  })
  it('clips the subject at 24 characters with an ellipsis and keeps the full line for the hover; an unknown since is blank', () => {
    const long = 'Integrate specialist changes into the release'
    const l = statusLine({ work: 'working', what: long, since: null }, NOW)
    expect(l.text).toBe('Integrate specialist ch…'); expect(l.text.length).toBe(24); expect(l.since).toBe(''); expect(l.full).toBe(`Working · ${long}`)
    expect(clipWhat('short')).toBe('short')
  })
  it('sinceShort: s → m → h → d; unknown (null, or the 0 of "never produced output") is blank', () => {
    expect([sinceShort(NOW - 5_000, NOW), sinceShort(NOW - 90_000, NOW), sinceShort(NOW - 3 * 3_600_000, NOW), sinceShort(NOW - 2 * 86_400_000, NOW), sinceShort(null, NOW), sinceShort(0, NOW)]).toEqual(['5s', '1m', '3h', '2d', '', ''])
  })
})
