import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { QueueHolders, groupHolds } from './QueueHolders'
import type { SlotHold, SlotHolds } from '../../../shared/slot-holds'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

/** 709: the queued tally's hover: who waits, who holds what (grouped), one-click actions only where safe. */
const hold = (o: Partial<SlotHold> & { name: string; reason: string }): SlotHold => ({ state: 'idle', why: `${o.name} why`, paneId: o.name, tabId: `t-${o.name}`, sessionId: `s-${o.name}`, ...o })
const held: SlotHold[] = [
  hold({ name: 'Amira', reason: 'hung', state: 'hung', projectId: 'project-B' }),
  hold({ name: 'Oscar', reason: 'unknown', state: 'unknown' }),
  hold({ name: 'Sara', reason: 'idle-under-timer' }),
  hold({ name: 'Nora', reason: 'kept:human-input' }),
  hold({ name: 'Nils', reason: 'working', state: 'working' }),
]
const snapshot: SlotHolds = { live: 5, budget: 30, queued: 2, stopped: [], held, byReason: {} }
const api = { tabs: { slotHolds: vi.fn(async () => snapshot) } }
beforeEach(() => { Object.assign(window.workspace as object, { tabs: api.tabs }) })
const queued = [{ title: 'Felix', displayName: 'Felix' }, { title: 'Ada', displayName: 'Ada' }] as unknown as AgentPaneRow[]
afterEach(cleanup)

describe('709 r3: QueueHolders is read-only', () => {
  it('groups holders by reason, in the order a human can free them', () => {
    expect(groupHolds(held).map((g) => [g.title.split(':')[0], g.holds.map((h) => h.name)])).toEqual([
      ['Stuck', ['Amira']], ['Idle or unreadable', ['Oscar']], ['Idle', ['Sara']], ['Kept', ['Nora']], ['Working, monitoring or on screen', ['Nils']],
    ])
  })

  it('offers only Open: no Sleep, no Restart, no call that acts; Open navigates to the pane', async () => {
    const seen: unknown[] = []
    const on = (e: Event) => seen.push((e as CustomEvent).detail)
    window.addEventListener('workspace-navigate', on)
    try {
      render(<QueueHolders queued={queued} />)
      await waitFor(() => expect(screen.getByText('2 waiting · 5 of 30 slots held by')).toBeTruthy(), { timeout: 8000 })
      expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Open', 'Open', 'Open', 'Open', 'Open'])
      expect(screen.queryByText('Sleep')).toBeNull()
      expect(screen.queryByText('Restart')).toBeNull()
      fireEvent.click(screen.getAllByText('Open')[0])
      // Like the status-bar jump: the holder's project rides as `domainId`, so a holder in project B selects B, its tab and its pane.
      expect(seen).toEqual([{ domainId: 'project-B', tabId: 't-Amira', paneId: 'Amira' }])
      expect(Object.keys(api.tabs)).toEqual(['slotHolds'])
    } finally { window.removeEventListener('workspace-navigate', on) }
  })

  it('every holder of a group is rendered with its name, reason and Open link: no static "+N more"', async () => {
    const many = Array.from({ length: 9 }, (_, i) => hold({ name: `Idle${i}`, reason: 'idle-under-timer', why: `why ${i}`, projectId: 'p' }))
    api.tabs.slotHolds.mockResolvedValueOnce({ ...snapshot, live: 9, held: many })
    render(<QueueHolders queued={queued} />)
    await waitFor(() => expect(screen.getByText('Idle8')).toBeTruthy(), { timeout: 8000 })
    for (let i = 0; i < 9; i++) expect(screen.getByText(`Idle${i}`)).toBeTruthy()
    expect(screen.getAllByRole('button')).toHaveLength(9)
    expect(screen.queryByText(/\+\d+ more/)).toBeNull()
  })

  it('716: stopped panes are listed under their own title with Open, and are not counted among the slot holders', async () => {
    api.tabs.slotHolds.mockResolvedValueOnce({ ...snapshot, stopped: [hold({ name: 'Ravi', reason: 'stopped', why: 'stopped: gone' })] })
    render(<QueueHolders queued={queued} />)
    await waitFor(() => expect(screen.getByText('Stopped: holds no slot · 1')).toBeTruthy(), { timeout: 8000 })
    expect(screen.getByText('2 waiting · 5 of 30 slots held by')).toBeTruthy()
    expect(screen.getByText('stopped: gone')).toBeTruthy()
    expect(screen.getAllByRole('button')).toHaveLength(6)
  })
})
