import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FounderMessages } from './FounderMessages'
import type { BroadcastSnapshot } from '../../shared/founder-broadcast'

const snapshot: BroadcastSnapshot = { leads: [
  { paneId: 'p1', name: 'Lead one', project: 'One' }, { paneId: 'p2', name: 'Lead two', project: 'Two' },
], messages: [] }
const api = { list: vi.fn(), send: vi.fn(), retry: vi.fn() }
beforeEach(() => {
  api.list.mockReset().mockResolvedValue({ ok: true, snapshot })
  api.send.mockReset().mockResolvedValue({ ok: true, snapshot })
  api.retry.mockReset().mockResolvedValue({ ok: true, snapshot })
  Object.assign(window.workspace, { founderBroadcast: api })
})
describe('531 founder messages UI', () => {
  it('sends only checked leads and does not choose recipients by default', async () => {
    render(<FounderMessages visible />)
    await screen.findByText('One')
    fireEvent.change(screen.getByLabelText('Your message'), { target: { value: 'Review the plan' } })
    expect(screen.getByRole('button', { name: 'Send to 0 leads' })).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'One · Lead one' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send to 1 lead' }))
    await waitFor(() => expect(api.send).toHaveBeenCalledWith(expect.objectContaining({ text: 'Review the plan', paneIds: ['p1'] })))
  })
  it.each(['lost reply', 'storage error'])('reuses the dispatch id after a %s', async (failure) => {
    if (failure === 'lost reply') api.send.mockRejectedValueOnce(new Error('connection lost'))
    else api.send.mockResolvedValueOnce({ ok: false, error: 'Storage interrupted', retrySame: true })
    render(<FounderMessages visible />)
    await screen.findByText('One')
    fireEvent.click(screen.getByRole('checkbox', { name: 'All leads shown below (2)' }))
    fireEvent.change(screen.getByLabelText('Your message'), { target: { value: 'Review the plan' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send to 2 leads' }))
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: 'Send to 2 leads' }))
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2))
    expect(api.send.mock.calls[0][0]).toEqual(api.send.mock.calls[1][0])
  })
  it('shows each receipt and retries only the waiting recipient', async () => {
    api.list.mockResolvedValue({ ok: true, snapshot: { ...snapshot, messages: [{ id: 'message-id', text: 'Review', createdAt: 100,
      receipts: snapshot.leads.map((l, i) => ({ ...l, status: i ? 'parked' : 'delivered', reason: i ? 'Waiting for a hook.' : 'Received.', updatedAt: 100 })) }] } })
    render(<FounderMessages visible />)
    await screen.findByText('Delivered')
    expect(screen.getByText('Waiting')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry delivery to Lead two' }))
    expect(api.retry).toHaveBeenCalledWith({ id: 'message-id', paneId: 'p2' })
    expect(api.send).not.toHaveBeenCalled()
  })
})
