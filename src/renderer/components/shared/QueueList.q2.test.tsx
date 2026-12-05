import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueueList, queueOrder } from './QueueList'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

/** Q2 (358): the queued tally lists the queue in start order with place, level, why and who, and Start next raises a pane
 *  through the same reveal its map card uses. */
const row = (title: string, budget: Record<string, unknown> | undefined): AgentPaneRow =>
  ({ title, sessionId: `s-${title}`, paneId: `p-${title}`, tabId: `t-${title}`, projectId: 'hw', projectName: 'HW', provider: 'claude', state: 'queued', availability: 'launch-deferred', ...(budget ? { budget: { live: 30, budget: 30, ...budget } } : {}) }) as unknown as AgentPaneRow
const rows = [
  row('Mila', { position: 3, level: 'normal', priority: 'fifo' }),
  row('Perma', undefined),
  row('Oscar', { position: 2, level: 'urgent', priority: 'fifo', why: 'deadline 14:00Z', by: 'Lena T.' }),
  row('Mine', { position: 1, level: 'normal', priority: 'human' }),
]
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('Q2: the queue list', () => {
  it('is in start order (place unknown last), each row its place, level, why and who', () => {
    expect(queueOrder(rows).map(r => r.title)).toEqual(['Mine', 'Oscar', 'Mila', 'Perma'])
    render(<QueueList rows={rows} onOpen={() => {}} />)
    const items = screen.getAllByRole('listitem').map(li => li.textContent)
    expect(items).toEqual([
      '1stHW · Minerequested by youNext',
      '2ndHW · Oscarurgent · deadline 14:00Z (Lena T.)Start next',
      '3rdHW · MilanormalStart next',
      '–HW · Permalive-agent budget fullStart next',
    ])
  })

  it('Start next asks main to reveal that pane (a human waiter), once; the row says Next only once main took it; the name opens the pane', async () => {
    let answer!: (r: { ok: boolean; action: 'queued' }) => void
    const revealPane = vi.fn(() => new Promise<{ ok: boolean; action: 'queued' }>((r) => { answer = r }))
    Object.assign(window.workspace as object, { tabs: { revealPane } })
    const onOpen = vi.fn()
    render(<QueueList rows={rows} onOpen={onOpen} />)
    const [oscar] = screen.getAllByText('Start next')
    fireEvent.click(oscar)
    expect(revealPane).toHaveBeenCalledWith('p-Oscar')
    // r2 (review 6): not yet "Next" while main has not answered: a pending, disabled button.
    expect(screen.getAllByText('Next')).toHaveLength(1)
    expect((screen.getByText('…') as HTMLButtonElement).disabled).toBe(true)
    answer({ ok: true, action: 'queued' })
    await waitFor(() => expect(screen.getAllByText('Next')).toHaveLength(2))
    expect((screen.getAllByText('Next')[1] as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByTitle('HW · Mila'))
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ paneId: 'p-Mila' }))
    expect(revealPane).toHaveBeenCalledTimes(1)
  })

  it('r2 (review 6): a reveal that failed or changed nothing gives the button back and says why; the human can retry', async () => {
    const revealPane = vi.fn()
      .mockResolvedValueOnce({ ok: true, action: 'none' })
      .mockRejectedValueOnce(new Error('main is busy'))
      .mockResolvedValueOnce({ ok: true, action: 'queued' })
    Object.assign(window.workspace as object, { tabs: { revealPane } })
    render(<QueueList rows={rows} onOpen={() => {}} />)
    const oscarButton = () => screen.getAllByRole('listitem')[1].querySelector('button.queue-list-next') as HTMLButtonElement
    fireEvent.click(oscarButton())
    await waitFor(() => expect(screen.getByText('Start next did not take: it was not waiting any more')).toBeTruthy())
    expect(oscarButton().disabled).toBe(false)
    expect(oscarButton().textContent).toBe('Start next')
    fireEvent.click(oscarButton())
    await waitFor(() => expect(screen.getByText('Start next did not take: main is busy')).toBeTruthy())
    fireEvent.click(oscarButton())
    await waitFor(() => expect(oscarButton().textContent).toBe('Next'))
    expect(revealPane).toHaveBeenCalledTimes(3)
  })
})
