/** N4 (359, founder on founder.358: "also this suggestion should be closable", tmp/next191/359/founder-freshstart-chip.png):
 *  the Fresh start band has a × while it is a suggestion; it asks main to close it for this conversation
 *  (`contextCaps.freshStartClose`, FreshStartHost.close) and the band goes when main stops listing it. A start on its way has
 *  no ×. */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FreshStartRow } from '../../../shared/context-caps'
import { FreshStartChip, FreshStartChipView } from './FreshStartChip'

const row = (over: Partial<FreshStartRow> = {}): FreshStartRow => ({ paneId: 'p1', name: 'Lena T.', phase: 'suggested', chip: 'Fresh start suggested · each reply re-reads 252k tokens', why: 're-reads 252k tokens a reply', auto: false, conversationId: 'c1', ...over })
const closeButton = () => screen.queryByRole('button', { name: 'Close the fresh start suggestion for Lena T.' })

afterEach(() => { vi.unstubAllGlobals() })

describe('N4 · the Fresh start suggestion can be closed', () => {
  it('a suggestion has a × that calls onClose; a start on its way (queued, writing, failed, unconfirmed) has none', () => {
    const onClose = vi.fn()
    const v = render(<FreshStartChipView row={row()} onStart={vi.fn()} onAuto={vi.fn()} onClose={onClose} />)
    fireEvent.click(closeButton()!)
    expect(onClose).toHaveBeenCalledTimes(1)
    for (const phase of ['queued', 'writing', 'clearing', 'failed', 'unconfirmed'] as const) {
      v.rerender(<FreshStartChipView row={row({ phase })} onStart={vi.fn()} onAuto={vi.fn()} onClose={onClose} />)
      expect(closeButton(), phase).toBeNull()
    }
  })
  it('the pane\'s band asks main to close it, and is gone once main no longer lists it', async () => {
    let rows = [row()]
    const freshStartClose = vi.fn(async () => { rows = []; return { ok: true as const } })
    vi.stubGlobal('workspace', { contextCaps: { freshStarts: vi.fn(async () => rows), freshStart: vi.fn(), freshStartAuto: vi.fn(), freshStartClose } })
    render(<FreshStartChip paneId="p1" />)
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(screen.getByTestId('fresh-start-chip')).toBeTruthy()
    await act(async () => { fireEvent.click(closeButton()!); await new Promise((r) => setTimeout(r, 0)) })
    // r3: the row's own conversation goes with the click.
    expect(freshStartClose).toHaveBeenCalledWith('p1', 'c1')
    expect(screen.queryByTestId('fresh-start-chip')).toBeNull()
  })
})
