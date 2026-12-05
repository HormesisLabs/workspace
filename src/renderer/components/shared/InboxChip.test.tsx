import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InboxChip } from './InboxChip'
import { __resetInboxStore, focusInboxChip, pollInbox } from '../../stores/inboxStore'

// WS-027: the "message waiting" chip is the human's only view of a message
// that was not typed into their pane — and their way to take it now.

afterEach(() => __resetInboxStore())

function stubInbox(entries: Record<string, { count: number; oldestAt: number; reason: string; parkedSince?: number; redeliverAt?: number; draft?: boolean; kept?: boolean }>) {
  const deliver = vi.fn(async () => 1)
  const keep = vi.fn(async () => 1)
  const touch = vi.fn()
  Object.assign(window.workspace, { terminalInbox: vi.fn(async () => entries), deliverTerminalInbox: deliver, keepTerminalInbox: keep, touchTerminalInbox: touch })
  return Object.assign(deliver, { keep, touch })
}

describe('InboxChip', () => {
  it('renders nothing when no message waits', async () => {
    stubInbox({})
    const { container } = render(<InboxChip sessionIds={['pty-1']} variant="pane" />)
    await act(async () => { await pollInbox() })
    expect(container.innerHTML).toBe('')
  })

  it('shows the waiting count with the reason, and delivers on click', async () => {
    const deliver = stubInbox({ 'pty-1': { count: 2, oldestAt: 1, reason: "the composer holds the human's unsent draft" } })
    render(<InboxChip sessionIds={['pty-1']} variant="pane" />)
    await act(async () => { await pollInbox() })
    const chip = screen.getByTestId('inbox-chip')
    expect(chip).toHaveTextContent('2 messages waiting')
    expect(chip.getAttribute('title')).toMatch(/not typed because the composer holds the human's unsent draft/)
    await act(async () => { fireEvent.click(chip) })
    expect(deliver).toHaveBeenCalledWith('pty-1')
  })

  it('the sidebar badge sums a tab of panes and does not trigger the row', async () => {
    const deliver = stubInbox({ a: { count: 1, oldestAt: 5, reason: 'x' }, b: { count: 2, oldestAt: 3, reason: 'y' } })
    const row = vi.fn()
    render(<button onClick={row}><InboxChip sessionIds={['a', 'b', 'c']} variant="badge" /></button>)
    await act(async () => { await pollInbox() })
    const badge = screen.getByTestId('inbox-badge')
    expect(badge).toHaveTextContent('3')
    await act(async () => { fireEvent.click(badge) })
    expect(row).not.toHaveBeenCalled()
    expect(deliver).toHaveBeenCalledTimes(2)
  })

  it('r8 #2: a touched pane counts down to delivery and offers Keep parked; the pointer over the pane resets the wait', async () => {
    vi.useFakeTimers()
    try {
      const now = Date.now()
      const deliver = stubInbox({ 'pty-1': { count: 1, oldestAt: now - 60_000, reason: 'someone has used this pane', parkedSince: now - 60_000, redeliverAt: now + 272_000 } })
      render(<div data-testid="pane"><InboxChip sessionIds={['pty-1']} variant="pane" /></div>)
      await act(async () => { await pollInbox() })
      const chip = screen.getByTestId('inbox-chip')
      expect(chip).toHaveTextContent('1 message waiting · delivers in 4:32 — Deliver now')
      expect(chip.getAttribute('data-inbox-status')).toBe('countdown')
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
      expect(chip).toHaveTextContent('delivers in 4:30')
      fireEvent.pointerEnter(screen.getByTestId('pane'))
      expect(deliver.touch).toHaveBeenCalledWith('pty-1')
      await act(async () => { fireEvent.click(screen.getByTestId('inbox-keep')) })
      expect(deliver.keep).toHaveBeenCalledWith('pty-1')
      expect(deliver).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('r8 #4 / 595: a likely draft shows its two ways on (no dead-end Deliver now), no countdown and no Keep parked', async () => {
    const deliver = stubInbox({ 'pty-1': { count: 1, oldestAt: 1, reason: 'someone is writing in this pane', parkedSince: 1, draft: true } })
    render(<InboxChip sessionIds={['pty-1']} variant="pane" />)
    await act(async () => { await pollInbox() })
    const chip = screen.getByTestId('inbox-chip')
    expect(chip).toHaveTextContent('1 message waiting · your draft is in the composer')
    expect(chip).not.toHaveTextContent('Deliver now')
    expect(chip.getAttribute('data-inbox-status')).toBe('draft')
    expect(screen.queryByTestId('inbox-keep')).toBeNull()
    expect(screen.getByTestId('inbox-send-draft')).toHaveTextContent('Send my draft first, then deliver')
    expect(screen.getByTestId('inbox-after-draft')).toHaveTextContent('Keep my draft, deliver after it')
    await act(async () => { fireEvent.click(screen.getByTestId('inbox-send-draft')) })
    expect(deliver).toHaveBeenCalledWith('pty-1', 'send-draft')
  })

  it('595: "Keep my draft, deliver after it" sends that choice; once chosen the chip says so and offers only sending the draft', async () => {
    const deliver = stubInbox({ 'pty-1': { count: 1, oldestAt: 1, reason: 'someone is writing in this pane', parkedSince: 1, draft: true } })
    const { unmount } = render(<InboxChip sessionIds={['pty-1']} variant="pane" />)
    await act(async () => { await pollInbox() })
    await act(async () => { fireEvent.click(screen.getByTestId('inbox-after-draft')) })
    expect(deliver).toHaveBeenCalledWith('pty-1', 'after-draft')
    unmount()
    __resetInboxStore()
    stubInbox({ 'pty-1': { count: 1, oldestAt: 1, reason: 'someone is writing in this pane', parkedSince: 1, draft: true, afterDraft: true } as never })
    render(<InboxChip sessionIds={['pty-1']} variant="pane" />)
    await act(async () => { await pollInbox() })
    expect(screen.getByTestId('inbox-chip')).toHaveTextContent('1 message waiting · goes after your draft')
    expect(screen.getByTestId('inbox-send-draft')).toBeTruthy()
    expect(screen.queryByTestId('inbox-after-draft')).toBeNull()
  })

  it('595: Workspace\'s own typed message still in the composer: it says Workspace is sending it, and asks nothing', async () => {
    stubInbox({ 'pty-1': { count: 2, oldestAt: 1, reason: 'Workspace typed the previous message into this composer and sends it itself', parkedSince: 1, own: true } as never })
    render(<InboxChip sessionIds={['pty-1']} variant="pane" />)
    await act(async () => { await pollInbox() })
    const chip = screen.getByTestId('inbox-chip')
    expect(chip).toHaveTextContent('2 messages waiting · sending the earlier one')
    expect(chip).not.toHaveTextContent('Deliver now')
    expect(chip).not.toHaveTextContent('draft')
  })

  it('r8 #2: "Keep parked" shows as kept, without the control', async () => {
    stubInbox({ 'pty-1': { count: 1, oldestAt: 1, reason: 'someone has used this pane', parkedSince: 1, kept: true } })
    render(<><InboxChip sessionIds={['pty-1']} variant="pane" /><InboxChip sessionIds={['pty-1']} variant="badge" /></>)
    await act(async () => { await pollInbox() })
    expect(screen.getByTestId('inbox-chip')).toHaveTextContent('kept parked')
    expect(screen.queryByTestId('inbox-keep')).toBeNull()
    expect(screen.getByTestId('inbox-badge').getAttribute('aria-label')).toBe('1 message waiting, kept parked')
  })

  it('r8 #3: Home\'s Needs-you item focuses the pane\'s chip', async () => {
    stubInbox({ 'pty-1': { count: 1, oldestAt: 1, reason: 'x', parkedSince: 1 } })
    render(<InboxChip sessionIds={['pty-1']} variant="pane" />)
    await act(async () => { await pollInbox() })
    focusInboxChip('pty-1')
    expect(document.activeElement).toBe(screen.getByTestId('inbox-chip'))
  })
})
