import { describe, it, expect, afterEach, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { StatusBoard, boardAge } from './StatusBoard'
import { boardGroups, changedRows, headerLine, rowAge, rowGlyph, rowLabel, rowProgress, rowTone, rowTooltip } from './board-model'
import type { BoardRow, StatusBoardData } from '../../../shared/lanes'

/** Status board v2 (lanes Addendum 2, VIEWER-CONTRACT.md): the header line + train strip, release groups, glyph + label
 *  rows with owner → reviewer, a progress bar, "live" ages and a one-shot flash; a click opens the lane, never the agent;
 *  boards published before v2 render from derived glyphs. */
const NOW = 1_800_000_000_000
const row = (id: string, state: BoardRow['state'], over: Partial<BoardRow> = {}): BoardRow => ({
  id, title: `Lane ${id}`, state, round: 1, maxRounds: 3, owner: { paneId: 'p-o', name: 'Nils Y.' }, reviewer: { paneId: 'p-r', name: 'Priya Z.' }, integrator: { paneId: 'p-i', name: 'Sam' },
  waitingOn: state === 'reviewing' ? 'reviewer' : state === 'escalated' ? 'human' : 'owner', since: NOW - 15 * 60_000, stalled: null, gate: 'green', patch: '/p', report: '/R', review: null, required: [], ...over,
})
const v1 = (): StatusBoardData => ({
  kind: 'lane-board', updatedAt: NOW - 30_000, project: 'hw', release: 153, lead: { paneId: 'p-lead', name: 'Orchestrator' }, note: 'freeze at 11:15',
  counts: { assigned: 0, working: 1, delivered: 0, reviewing: 1, passed: 0, failed: 0, staged: 0, shipped: 0, escalated: 1, dropped: 0 } as StatusBoardData['counts'],
  rows: [row('a', 'reviewing'), row('b', 'working', { since: NOW - 3 * 3_600_000 }), row('c', 'escalated', { round: 3, required: ['toast 5 s', 'Esc restores'], stalled: null })],
  decisions: [{ laneId: 'c', kind: 'escalated', since: NOW - 60_000, text: 'Lane c: failed 3 rounds — another round, a different owner, or drop?' }],
})
const v2 = (): StatusBoardData => ({
  ...v1(), release: 158,
  rows: [
    row('158/deck', 'staged', { title: 'decision-deck', release: 158, glyph: 'staged', label: 'staged', progress: { step: 4, of: 4 }, tone: 'done', changedAt: NOW - 20_000 }),
    row('158/icons', 'failed', { title: 'card-icons', release: 158, glyph: 'fail', label: 'fail r1', round: 2, progress: { step: 2, of: 4 }, tone: 'bad', required: ['icon floor 10 px'], changedAt: NOW - 600_000 }),
    row('158/move', 'working', { title: 'move', release: 158, glyph: 'building', label: 'building', progress: { step: 1, of: 4 }, tone: 'warn', stalled: 'no output for 25 min', changedAt: NOW - 3_000_000 }),
    row('157/login', 'shipped', { title: 'login-isolation', release: 157, glyph: 'shipped', label: 'shipped', progress: { step: 4, of: 4 }, tone: 'done', changedAt: NOW - 86_400_000, patch: null, report: null }),
    row('remote', 'assigned', { title: 'remote-hosts-r1', release: null, glyph: 'queued', label: 'queued', progress: { step: 0, of: 4 }, tone: 'muted', patch: null, report: null }),
  ],
  decisions: [],
  header: { installable: 157, nextBuildAt: NOW + 30 * 60_000, needYou: 0, release: 158, train: [{ stage: 'lanes', count: 3, state: 'active' }, { stage: 'review', count: 1, state: 'active' }, { stage: 'staged', count: 1, state: 'done' }, { stage: 'gate', count: null, state: 'unknown' }, { stage: 'dmg', count: null, state: 'idle' }] },
  groups: [{ release: 158, rowIds: ['158/deck', '158/icons', '158/move'], open: 2, collapsed: false }, { release: 157, rowIds: ['157/login'], open: 0, collapsed: true }, { release: null, rowIds: ['remote'], open: 1, collapsed: false }],
})

afterEach(cleanup)

describe('board-model', () => {
  it('derives glyph, label, tone and progress for a v1 row; keeps the published ones on a v2 row', () => {
    const r = row('x', 'failed', { round: 2 })
    expect([rowGlyph(r), rowLabel(r), rowTone(r), rowProgress(r).step]).toEqual(['fail', 'fail r2', 'bad', 2])
    const s = row('y', 'working', { stalled: 'quiet 20 min' }); expect(rowTone(s)).toBe('warn')
    const j = row('z', 'passed', { judge: 'open' }); expect([rowGlyph(j), rowLabel(j)]).toEqual(['judge', 'judge card'])
    const p = v2().rows[1]; expect([rowGlyph(p), rowLabel(p), rowTone(p)]).toEqual(['fail', 'fail r1', 'bad'])
  })
  it('the header line: installable · next build · need you; the build segment hides when unknown', () => {
    expect(headerLine(v2(), () => '10:00')).toBe('Installable 157 · next build 10:00 · 0 need you')
    expect(headerLine(v1(), () => '10:00')).toBe('Installable — · 1 needs you')
  })
  it('groups: published, else one per release newest first then Unreleased', () => {
    expect(boardGroups(v2()).map(g => g.release)).toEqual([158, 157, null])
    const d = v1(); d.rows[1].release = 154
    expect(boardGroups(d).map(g => [g.release, g.rowIds.length])).toEqual([[154, 1], [153, 2]])
  })
  it('age says "live" under a minute after a change; changedRows flags only rows whose changedAt advanced', () => {
    expect(rowAge(row('a', 'working', { changedAt: NOW - 10_000 }), NOW)).toBe('live')
    expect(rowAge(row('a', 'working', { since: NOW - 5 * 60_000, changedAt: NOW - 5 * 60_000 }), NOW)).toBe('5m')
    expect(boardAge(NOW - 2 * 86_400_000, NOW)).toBe('2d')
    const prev = new Map([['a', 1], ['b', 5]]); expect([...changedRows(prev, [row('a', 'working', { changedAt: 2 }), row('b', 'working', { changedAt: 5 }), row('c', 'working', { changedAt: 9 })])]).toEqual(['a'])
  })
  it('the tooltip carries the id, the state, the round, the wait, the stall and the FAIL lines', () => {
    expect(rowTooltip(v2().rows[1])).toBe('158/icons — fail r1 (round 2 of 3) · waits on the owner\nrequired: icon floor 10 px')
    expect(rowTooltip(v2().rows[2])).toContain('stalled: no output for 25 min')
  })
})

describe('StatusBoard viewer (v2)', () => {
  it.each([0, 1, 2, 3, undefined] as const)('keeps the state label beside tier %s (legacy defaults to T1)', (tier) => {
    const data = v1()
    data.rows = [row('tier', 'reviewing', { tier })]
    render(<StatusBoard data={data} now={NOW} />)
    const lane = screen.getByText('Lane tier').closest('[role="row"]') as HTMLElement
    expect(within(lane).getByText(`review · T${tier ?? 1}`)).toBeInTheDocument()
    expect(lane).toHaveAttribute('data-glyph', 'review')
  })

  it('shows the path suggestion and explicit lead override on the lane row', () => {
    const data = v1()
    data.rows = [row('suggestion', 'reviewing', { tier: 1, suggestedTier: 2, tierOverride: true })]
    render(<StatusBoard data={data} now={NOW} />)
    const lane = screen.getByText('Lane suggestion').closest('[role="row"]') as HTMLElement
    expect(within(lane).getByText('review · T1').closest('[title]')).toHaveAttribute('title', expect.stringContaining('T1 (lead override) · suggested T2 from diff paths'))
  })

  it('renders the header line, the five-stage train, release groups (a released group starts collapsed), and glyph + label rows with avatars, progress and age', () => {
    render(<StatusBoard data={v2()} now={NOW} />)
    expect(screen.getByLabelText('Release status')).toHaveTextContent(/Installable 157 · next build \d\d:\d\d · 0 need you/)
    const train = screen.getByRole('list', { name: 'Release train 158' })
    expect(within(train).getAllByRole('listitem').map(li => li.getAttribute('data-state'))).toEqual(['active', 'active', 'done', 'unknown', 'idle'])
    expect(screen.getByRole('button', { name: /^158/ })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: /^157/ })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('login-isolation')).toBeNull()
    const icons = screen.getByText('card-icons').closest('[role="row"]') as HTMLElement
    expect(icons).toHaveAttribute('data-glyph', 'fail'); expect(icons).toHaveAttribute('data-tone', 'bad')
    expect(within(icons).getByText('fail r1 · T1')).toBeInTheDocument()
    expect(within(icons).getByTitle('owner: Nils Y.')).toHaveTextContent('NY'); expect(within(icons).getByTitle('reviewer: Priya Z.')).toHaveTextContent('PZ')
    expect((within(icons).getByRole('button', { name: /card-icons: fail r1/ }).querySelector('.lane-board-progress i') as HTMLElement).style.width).toBe('50%')
    const move = screen.getByText('move').closest('[role="row"]') as HTMLElement
    expect(move).toHaveAttribute('data-stalled'); expect(move).toHaveAttribute('data-tone', 'warn')
    expect(within(screen.getByText('decision-deck').closest('[role="row"]') as HTMLElement).getByText('live')).toBeInTheDocument()
    // No sentences in cells: the FAIL line and the stall live in the tooltip.
    expect(icons.textContent).not.toContain('icon floor 10 px')
    expect(within(icons).getByRole('button', { name: /card-icons/ })).toHaveAttribute('title', expect.stringContaining('required: icon floor 10 px'))
    fireEvent.click(screen.getByRole('button', { name: /^157/ }))
    expect(screen.getByText('login-isolation')).toBeInTheDocument()
  })
  it('a click on a row opens the lane (its latest file in Preview), never the agent; rows without files are not clickable', () => {
    const opened: string[] = []; const nav = vi.fn()
    window.addEventListener('workspace-open-preview', e => opened.push((e as CustomEvent).detail.path)); window.addEventListener('workspace-navigate', nav)
    render(<StatusBoard data={v2()} now={NOW} />)
    fireEvent.click(screen.getByRole('button', { name: /card-icons: fail r1 — open the lane/ }))
    expect(opened).toEqual(['/R'])
    fireEvent.click(within(screen.getByText('card-icons').closest('[role="row"]') as HTMLElement).getByRole('button', { name: 'Open patch' }))
    expect(opened).toEqual(['/R', '/p'])
    expect(nav).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /remote-hosts-r1: queued$/ })).toBeDisabled()
  })
  it('a newer version of the surface flashes the rows whose changedAt advanced', () => {
    vi.useFakeTimers()
    const d = v2(); const { rerender } = render(<StatusBoard data={d} now={NOW} />)
    expect(document.querySelectorAll('[data-flash]').length).toBe(0)
    const next = v2(); next.updatedAt = NOW; next.rows[1] = { ...next.rows[1], changedAt: NOW - 1000, glyph: 'review', label: 'review', tone: 'ok' }
    rerender(<StatusBoard data={next} now={NOW} />)
    const icons = screen.getByText('card-icons').closest('[role="row"]') as HTMLElement
    expect(icons).toHaveAttribute('data-flash'); expect(within(icons).getByText('live')).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(1500) })
    expect(icons).not.toHaveAttribute('data-flash')
    vi.useRealTimers()
  })
  it('a v1 board (no header / groups) renders the same rows from derived glyphs, one group per release', () => {
    render(<StatusBoard data={v1()} now={NOW} />)
    expect(screen.getByLabelText('Release status')).toHaveTextContent('Installable — · 1 needs you')
    expect(screen.queryByRole('list', { name: /Release train/ })).toBeNull()
    expect(screen.getByRole('button', { name: /^153/ })).toBeInTheDocument()
    const c = screen.getByText('Lane c').closest('[role="row"]') as HTMLElement
    expect(c).toHaveAttribute('data-glyph', 'escalated'); expect(within(c).getByText('needs you · T1')).toBeInTheDocument()
    expect(screen.getByLabelText('Decisions for you')).toHaveTextContent('Lane c: failed 3 rounds')
  })
})
