import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventFeed, FADE_MS } from './EventFeed'
import { __resetFeedForTest, FEED_TTL_MS, pushFeed } from './event-stream'
import { ResourceStrip } from './ResourceStrip'

/** Cockpit lane 5: the resource strip (counters draw their count as is — 314 — and frame on click) and the event feed
 *  (icon · time · names, tone by kind, click jumps, fades in its last 1.5 s, gone after 30 s). */
afterEach(() => { cleanup(); __resetFeedForTest(); vi.useRealTimers() })
const NOW = 1_800_000_000_000
const counts = (working: number, needs = 0) => ({ working, waiting: 1, needs, shipped: 2 })

describe('ResourceStrip', () => {
  it('shows the four counters as controls; a change is drawn at once, with no glow (314); ✋ lights while > 0', () => {
    const onPick = vi.fn()
    const { rerender } = render(<ResourceStrip counts={counts(3)} onPick={onPick} />)
    const working = screen.getByRole('button', { name: /^3 working/ })
    expect(working.querySelector('.rts-num')).toHaveTextContent('3')
    expect(screen.getByRole('button', { name: /need you/ })).toHaveAttribute('data-zero')
    rerender(<ResourceStrip counts={counts(5, 1)} onPick={onPick} />)
    expect(screen.getByRole('button', { name: /^5 working/ }).querySelector('.rts-num')).toHaveTextContent('5')
    expect(screen.getByRole('button', { name: /^5 working/ })).toBe(working)
    expect(working).not.toHaveAttribute('data-changed')
    const needs = screen.getByRole('button', { name: /^1 need you/ })
    expect(needs).toHaveAttribute('data-lit'); expect(needs).not.toHaveAttribute('data-changed')
    fireEvent.click(working)
    expect(onPick).toHaveBeenCalledWith('working', expect.anything())
  })
})

describe('EventFeed', () => {
  it('renders each event as time · icon · names with its tone; a click jumps to the target; a line without a target is not a control', () => {
    vi.useFakeTimers({ now: NOW })
    const onJump = vi.fn()
    render(<EventFeed onJump={onJump} now={NOW} reducedMotion />)
    act(() => { pushFeed([
      { id: 'e1', at: NOW - 5000, kind: 'delivered', icon: 'sends-to', tone: 'ok', who: 'Ben G.', whom: 'Daniel A.', what: 'tree r2', target: { paneId: 'p-o', laneId: 'l' } },
      { id: 'e2', at: NOW - 3000, kind: 'failed', icon: 'failed', tone: 'bad', who: 'Daniel A.', whom: 'Ben G.', what: 'tree r2', target: { paneId: 'p-r' } },
      { id: 'e3', at: NOW - 1000, kind: 'built', icon: 'graph', tone: 'done', what: '165' },
    ], NOW) })
    const log = screen.getByRole('log', { name: 'Events' })
    const lines = [...log.querySelectorAll('li')]
    expect(lines.map(l => l.getAttribute('data-kind'))).toEqual(['delivered', 'failed', 'built'])   // oldest first, newest at the bottom
    expect(lines[1]).toHaveAttribute('data-tone', 'bad')
    expect(lines[0].textContent).toMatch(/Ben G\..*→.*Daniel A\..*tree r2/)
    expect(lines[0].querySelector('time')).toHaveAttribute('dateTime', new Date(NOW - 5000).toISOString())
    fireEvent.click(lines[1].querySelector('button')!)
    expect(onJump).toHaveBeenCalledWith({ paneId: 'p-r' })
    expect(lines[2].querySelector('button')).toBeDisabled()
  })
  it('a line fades in its last 1.5 s and is gone after 30 s, on its own clock', () => {
    vi.useFakeTimers({ now: NOW })
    render(<EventFeed onJump={() => {}} now={NOW} reducedMotion />)
    act(() => { pushFeed([{ id: 'e1', at: NOW, kind: 'delivered', icon: 'sends-to', tone: 'ok', what: 'x' }], NOW) })
    expect(screen.getByRole('log').querySelector('li')).not.toHaveAttribute('data-fading')
    act(() => { vi.advanceTimersByTime(FEED_TTL_MS - FADE_MS + 100) })
    expect(screen.getByRole('log').querySelector('li')).toHaveAttribute('data-fading')
    act(() => { vi.advanceTimersByTime(FADE_MS + 100) })
    expect(screen.queryByRole('log')).toBeNull()
  })
})
