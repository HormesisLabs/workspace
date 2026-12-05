import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PaneHistoryOverlay } from './PaneHistoryOverlay'

/**
 * WHICH RECORD the overlay reads — the whole point of the fix.
 *
 * A claude pane's journal cannot answer "what happened earlier". Claude's TUI
 * runs on the alternate screen buffer, which has no scrollback by design, and
 * redraws with carriage returns instead of new lines. Measured on real panes:
 * a 59.3 MB journal with 2 line feeds against 25,260 carriage returns, entering
 * the alt screen 1,647 bytes in — a replay yields ~20 lines regardless of size
 * or configured cap. So an agent pane must read its transcript instead.
 *
 * Shell and ssh panes must NOT: their output is genuinely line-oriented, and
 * the journal is the correct record for them. Getting that backwards silently
 * empties the overlay for every non-agent pane, which is why it is pinned.
 */

const resolvePath = vi.fn()
const readConversation = vi.fn()
const readScrollback = vi.fn()

beforeEach(() => {
  resolvePath.mockReset()
  readConversation.mockReset()
  readScrollback.mockReset()
  readScrollback.mockResolvedValue({ data: 'JOURNAL BYTES' })
  ;(globalThis as unknown as { window: Window }).window.workspace = {
    conversation: { resolvePath, read: readConversation },
    readScrollback,
  } as unknown as Window['workspace']
})

const TRANSCRIPT = [
  JSON.stringify({ type: 'user', message: { content: 'the original brief' } }),
  JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'text', text: 'the reply' }] },
  }),
]

describe('PaneHistoryOverlay — source selection', () => {
  it('an agent pane reads its transcript, not its journal', async () => {
    resolvePath.mockResolvedValue('/p/sess.jsonl')
    readConversation.mockResolvedValue({
      lines: TRANSCRIPT,
      mtimeMs: 0,
      sizeBytes: 1,
      truncated: false,
    })
    render(
      <PaneHistoryOverlay
        paneId="pane-1"
        conversationId="sess-1"
        cwd="/w/BirdBite"
        onClose={() => {}}
      />,
    )
    await waitFor(() => expect(screen.getByText(/the original brief/)).toBeTruthy())
    expect(screen.getByText(/the reply/)).toBeTruthy()
    // The journal must not be consulted at all for an agent pane.
    expect(readScrollback).not.toHaveBeenCalled()
    // cwd is passed so the path resolves directly instead of scanning every
    // project folder on disk.
    expect(resolvePath).toHaveBeenCalledWith({ sessionId: 'sess-1', cwd: '/w/BirdBite' })
  })

  it('a shell pane still reads the journal', async () => {
    render(<PaneHistoryOverlay paneId="pane-2" onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText(/JOURNAL BYTES/)).toBeTruthy())
    expect(resolvePath).not.toHaveBeenCalled()
  })

  it('falls back to the journal when the transcript cannot be found', async () => {
    // Compacted away, deleted, or the pane was restored on another machine.
    // Showing an empty overlay would be worse than showing the bytes we have.
    resolvePath.mockResolvedValue(null)
    render(<PaneHistoryOverlay paneId="pane-3" conversationId="gone" onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText(/JOURNAL BYTES/)).toBeTruthy())
    expect(readScrollback).toHaveBeenCalledWith('pane-3')
  })

  it('falls back when the transcript resolves but cannot be read', async () => {
    resolvePath.mockResolvedValue('/p/sess.jsonl')
    readConversation.mockResolvedValue(null)
    render(<PaneHistoryOverlay paneId="pane-4" conversationId="sess-4" onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText(/JOURNAL BYTES/)).toBeTruthy())
  })
})
