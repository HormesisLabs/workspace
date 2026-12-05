import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ModelDialog } from './ModelDialog'
import { TerminalContextMenu } from './TerminalContextMenu'
afterEach(cleanup)
it('the Claude pane menu exposes Model… and routes the action', () => {
  const onAction = vi.fn()
  render(<TerminalContextMenu x={0} y={0} selection="" canViewSubagents onAction={onAction} onClose={() => {}} />)
  fireEvent.click(screen.getByText('Model…'))
  expect(onAction).toHaveBeenCalledWith({ kind: 'changeModel' })
})
it('submits the requested model for the same pane; keeps a refusal visible', async () => {
  const changeModel = vi.fn().mockResolvedValueOnce({ ok: false, error: 'pane is working' }).mockResolvedValueOnce({ ok: true })
  window.workspace = { accounts: { changeModel } } as never
  const onClose = vi.fn()
  render(<ModelDialog paneId="pane-1" onClose={onClose} />)
  fireEvent.change(screen.getByRole('textbox', { name: 'Model' }), { target: { value: 'claude-fable-5-1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Change model' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('pane is working')
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Change model' }))
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(changeModel).toHaveBeenLastCalledWith('pane-1', 'claude-fable-5-1')
})

it('defaults to Fable 5.2 and submits it without editing', async () => {
  const changeModel = vi.fn().mockResolvedValue({ ok: true })
  window.workspace = { accounts: { changeModel } } as never
  const onClose = vi.fn()
  render(<ModelDialog paneId="pane-52" onClose={onClose} />)
  expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('claude-fable-5-2')
  fireEvent.click(screen.getByRole('button', { name: 'Change model' }))
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(changeModel).toHaveBeenCalledWith('pane-52', 'claude-fable-5-2')
})
