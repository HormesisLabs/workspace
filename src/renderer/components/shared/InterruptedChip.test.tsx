import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContinueResult, InterruptedAgent, InterruptedReport } from '../../../shared/restart-resume'
import { interruptedStore } from '../../stores/interruptedAgents'
import { InterruptedChip } from './InterruptedChip'

/**
 * The Interrupted chip's contract (D38):
 *   1. absent until main pushes interrupted agents; then the glyph and a count;
 *   2. the card lists each agent with Continue, and Continue all;
 *   3. Continue goes through main (draft-safe); a parked one shows the chip
 *      text and offers the pane instead of a Continue button.
 */

const BOOT = Date.parse('2026-09-15T06:20:00Z')
const agent = (over: Partial<InterruptedAgent> = {}): InterruptedAgent => ({
  paneId: 'p1', sessionId: 's1', tabId: 't1', projectId: 'proj', group: 'Backend', kind: 'claude', title: 'Ada', conversationId: 'c1',
  cutAt: BOOT - 5 * 60_000, reason: 'stopped at a tool call with no result', detectedAt: BOOT + 30_000, source: 'transcript', ...over,
})
const report = (agents: InterruptedAgent[], over: Partial<InterruptedReport> = {}): InterruptedReport => ({ bootAt: BOOT, scannedAt: BOOT + 30_000, agents, runs: [], ...over })

let push: ((r: InterruptedReport) => void) | null
const api = {
  report: vi.fn(async () => report([])),
  continue: vi.fn(async (paneId: string): Promise<ContinueResult> => ({ paneId, status: 'typed', detail: 'typed "continue"' })),
  continueAll: vi.fn(async (paneIds?: string[]) => (paneIds ?? []).map((paneId) => ({ paneId, status: 'typed' as const, detail: 'typed "continue"' }))),
  onUpdated: vi.fn((cb: (r: InterruptedReport) => void) => { push = cb; return () => { push = null } }),
}

beforeEach(() => {
  vi.clearAllMocks()
  push = null
  interruptedStore.__set(report([], { scannedAt: null }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { interrupted: api }
})

describe('InterruptedChip', () => {
  it('renders nothing until main pushes interrupted agents, then the count', async () => {
    const { container } = render(<InterruptedChip />)
    await waitFor(() => expect(api.onUpdated).toHaveBeenCalledTimes(1))
    expect(container.querySelector('.interrupted-chip')).toBeNull()
    act(() => push!(report([agent(), agent({ paneId: 'p2', sessionId: 's2', title: 'Ben' })])))
    const chip = await screen.findByRole('button', { name: '2 interrupted by the restart' })
    expect(chip.getAttribute('data-count')).toBe('2')
    act(() => push!(report([])))
    expect(container.querySelector('.interrupted-chip')).toBeNull()
  })

  it('the card lists each agent with Continue; Continue calls main and the row clears on the next push', async () => {
    render(<InterruptedChip />)
    await waitFor(() => expect(api.onUpdated).toHaveBeenCalled())
    act(() => push!(report([agent(), agent({ paneId: 'p2', sessionId: 's2', title: 'Ben', kind: 'codex', reason: 'the task never completed' })])))
    fireEvent.click(await screen.findByRole('button', { name: /2 interrupted/ }))
    const card = await screen.findByRole('dialog', { name: 'Interrupted agents' })
    expect(card.textContent).toContain('2 interrupted by the restart')
    expect(card.textContent).toContain('Ada')
    expect(card.textContent).toContain('the task never completed')
    const rows = card.querySelectorAll('.interrupted-row')
    expect(rows).toHaveLength(2)
    fireEvent.click(rows[0].querySelector('button[data-accent]')!)
    await waitFor(() => expect(api.continue).toHaveBeenCalledWith('p1'))
    act(() => push!(report([agent({ paneId: 'p2', sessionId: 's2', title: 'Ben' })])))
    expect(card.querySelectorAll('.interrupted-row')).toHaveLength(1)
    expect(card.textContent).toContain('1 interrupted')
  })

  it('Continue all sends every continuable pane, not the parked ones', async () => {
    render(<InterruptedChip />)
    await waitFor(() => expect(api.onUpdated).toHaveBeenCalled())
    act(() => push!(report([agent(), agent({ paneId: 'p2', sessionId: 's2', title: 'Ben' }), agent({ paneId: 'p3', sessionId: 's3', title: 'Kim', continue: { at: BOOT + 40_000, status: 'parked', detail: 'you typed in this pane since the restart; send "continue" yourself', via: 'ui' } })])))
    fireEvent.click(await screen.findByRole('button', { name: /3 interrupted/ }))
    const card = await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('button', { name: 'Continue all' }))
    await waitFor(() => expect(api.continueAll).toHaveBeenCalledWith(['p1', 'p2']))
    expect(card.textContent).toContain('1 parked')
  })

  it('a parked agent shows why and offers the pane, never a Continue button; a graph node shows its step', async () => {
    render(<InterruptedChip />)
    await waitFor(() => expect(api.onUpdated).toHaveBeenCalled())
    const parked = agent({ continue: { at: BOOT + 40_000, status: 'parked', detail: 'you have a draft in this pane; send "continue" yourself', via: 'auto' } })
    const node = agent({ paneId: 'p2', sessionId: 's2', title: 'Reporter', source: 'graph', cutAt: null, run: { runId: 'r1', nodeId: 'daily_report', graph: 'prod-daily-report', scheduled: true } })
    act(() => push!(report([parked, node])))
    fireEvent.click(await screen.findByRole('button', { name: /2 interrupted/ }))
    const card = await screen.findByRole('dialog')
    const rows = card.querySelectorAll('.interrupted-row')
    expect(rows[0].getAttribute('data-parked')).toBe('')
    expect(rows[0].textContent).toContain('you have a draft in this pane')
    expect(rows[0].querySelector('button[data-accent]')).toBeNull()
    expect(rows[0].textContent).toContain('Open pane')
    expect(rows[1].textContent).toContain('daily report · prod-daily-report')
    expect(rows[1].querySelector('button[data-accent]')).not.toBeNull()
    // Open pane navigates through the workspace channel.
    const nav = vi.fn()
    window.addEventListener('workspace-navigate', nav)
    fireEvent.click(rows[0].querySelector('.interrupted-action-quiet')!)
    expect(nav).toHaveBeenCalled()
    expect((nav.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ tabId: 't1', paneId: 'p1', domainId: 'proj' })
    window.removeEventListener('workspace-navigate', nav)
  })

  it('a Continue that comes back parked stays in the card with its reason', async () => {
    api.continue.mockResolvedValueOnce({ paneId: 'p1', status: 'parked', detail: 'you typed in this pane since the restart; send "continue" yourself' })
    render(<InterruptedChip />)
    await waitFor(() => expect(api.onUpdated).toHaveBeenCalled())
    act(() => push!(report([agent()])))
    fireEvent.click(await screen.findByRole('button', { name: /1 interrupted/ }))
    const card = await screen.findByRole('dialog')
    fireEvent.click(card.querySelector('button[data-accent]')!)
    await waitFor(() => expect(card.textContent).toContain('you typed in this pane since the restart'))
  })

  it('a queued Continue (the inbox is delivering it) shows as continuing, with no Continue button, and Continue all skips it', async () => {
    render(<InterruptedChip />)
    await waitFor(() => expect(api.onUpdated).toHaveBeenCalled())
    act(() => push!(report([agent({ continue: { at: BOOT + 40_000, status: 'queued', detail: "in the pane's inbox: typed once the agent is reading input", via: 'ui' } }), agent({ paneId: 'p2', sessionId: 's2', title: 'Ben' })])))
    fireEvent.click(await screen.findByRole('button', { name: /2 interrupted/ }))
    const card = await screen.findByRole('dialog')
    const rows = card.querySelectorAll('.interrupted-row')
    expect(rows[0].getAttribute('data-continue')).toBe('queued')
    expect(rows[0].textContent).toContain("Continuing — in the pane's inbox")
    expect(rows[0].querySelector('button[data-accent]')).toBeNull()
    expect(rows[1].querySelector('button[data-accent]')).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Continue all' })).toBeNull() // one continuable pane: no "all"
    expect(card.textContent).not.toContain('parked')
  })

  it('Escape closes the card', async () => {
    render(<InterruptedChip />)
    await waitFor(() => expect(api.onUpdated).toHaveBeenCalled())
    act(() => push!(report([agent()])))
    fireEvent.click(await screen.findByRole('button', { name: /1 interrupted/ }))
    await screen.findByRole('dialog')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('154: while the automatic Continue works, the chip reads "↻ N continuing" and counts down, then shows what is left or clears', async () => {
    const { container } = render(<InterruptedChip />)
    await waitFor(() => expect(api.onUpdated).toHaveBeenCalledTimes(1))
    const three = [agent(), agent({ paneId: 'p2', sessionId: 's2', title: 'Ben' }), agent({ paneId: 'p3', sessionId: 's3', title: 'Cy' })]
    act(() => push!(report(three, { continuing: ['p1', 'p2', 'p3'] })))
    const chip = await screen.findByRole('button', { name: '3 continuing after the restart' })
    expect(chip).toHaveTextContent('↻3 continuing')
    expect(chip.getAttribute('data-continuing')).toBe('3')
    act(() => push!(report(three.slice(1), { continuing: ['p2'] })))
    expect(await screen.findByRole('button', { name: '1 continuing after the restart' })).toHaveAttribute('title', '1 continuing after the restart — 1 more needs you')
    // Done: one was refused (still interrupted), the chip turns back into the plain count.
    act(() => push!(report([three[2]], { continuing: [] })))
    expect(await screen.findByRole('button', { name: '1 interrupted by the restart' })).not.toHaveAttribute('data-continuing')
    act(() => push!(report([], { continuing: [] })))
    expect(container.querySelector('.interrupted-chip')).toBeNull()
  })
})
