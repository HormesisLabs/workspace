import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MoveAgentsDialog } from './MoveAgentsDialog'
const panes = [
  { paneId: 'opus', name: 'Opus worker', provider: 'claude', model: 'claude-opus-4-6', project: 'hw', projectName: 'Workspace', group: 'Backend', role: 'worker', state: 'working', account: 'a', accountLabel: 'Main' },
  { paneId: 'sonnet', name: 'Sonnet worker', provider: 'claude', model: 'claude-sonnet-4-6', project: 'hw', projectName: 'Workspace', group: 'Backend', role: 'worker', state: 'idle', account: 'a', accountLabel: 'Main' },
]
const move = vi.fn(), undo = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }; HTMLDialogElement.prototype.close = vi.fn()
  Object.defineProperty(window, 'workspace', { configurable: true, value: { accounts: {
    filteredMovePreview: vi.fn(async () => ({ panes, targets: [{ id: 'b', label: 'Work', weekLeft: 70, fiveHourLeft: 80, stale: false }, { id: 'empty', label: 'Empty', weekLeft: 0, fiveHourLeft: 0, stale: false, reason: 'Empty has 0 % capacity left.' }] })),
    moveFiltered: move.mockResolvedValue({ ok: true, batch: { id: 'batch', target: 'b', busy: false, undoing: false, rows: [{ paneId: 'opus', name: 'Opus worker', from: 'a', to: 'b', status: 'waiting' }] } }),
    filteredMoveStatus: vi.fn(async () => null), undoFilteredMove: undo.mockResolvedValue({ ok: true, batch: { id: 'batch', target: 'b', busy: false, undoing: true, rows: [{ paneId: 'opus', name: 'Opus worker', status: 'cancelled' }] } }),
  } } })
})
afterEach(cleanup)
it('previews a model filter, submits only checked panes and shows progress/Undo', async () => {
  render(<MoveAgentsDialog onClose={() => {}} />)
  await screen.findByText('2 matching · 2 selected')
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'opus' } })
  expect(screen.queryByText('Sonnet worker')).toBeNull()
  fireEvent.change(screen.getByLabelText('Move to'), { target: { value: 'b' } })
  fireEvent.click(screen.getByRole('button', { name: 'Move 1 agents to Work' }))
  await waitFor(() => expect(move).toHaveBeenCalledWith({ account: '', model: 'opus' }, ['opus'], 'b'))
  await screen.findByText('Waiting for turn to finish')
  fireEvent.click(screen.getByText('Undo moves'))
  await screen.findByText('Cancelled')
  expect(undo).toHaveBeenCalledWith('batch')
})
it('keeps row exclusions and refuses an empty target with a visible reason', async () => {
  render(<MoveAgentsDialog onClose={() => {}} />)
  await screen.findByText('2 matching · 2 selected')
  fireEvent.click(screen.getByLabelText('Move Opus worker'))
  expect(screen.getByText('2 matching · 1 selected')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Move to'), { target: { value: 'empty' } })
  expect(screen.getByRole('button', { name: 'Move 1 agents to Empty' })).toBeDisabled()
  expect(screen.getByRole('alert').textContent).toContain('0 %')
  expect(move).not.toHaveBeenCalled()
})
