import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { notificationCenter } from '../../stores/notificationCenter'
import { PanePendingAsk } from './PanePendingAsk'
import { openDecisions } from '../judge/JudgeHost'
vi.mock('../judge/JudgeHost', () => ({ openDecisions: vi.fn() }))
const record = (overrides: Record<string, unknown> = {}) => notificationCenter.record({
  id: 'ask', createdAt: Date.now(), severity: 'info', title: 'Agent needs you', pending: true,
  source: { paneId: 'p1', tabId: 't1' }, intendedResponder: { kind: 'human', reason: 'question' }, ...overrides,
} as never)
beforeEach(() => {
  notificationCenter.reset()
  window.workspace = { agentLastMessage: vi.fn(async () => ({ found: true, text: 'Choose Monday or Friday?' })) } as never
})
afterEach(() => { notificationCenter.reset(); vi.clearAllMocks() })
it('542 hides resolved requests without resolving them merely by showing them', async () => {
  record()
  render(<PanePendingAsk paneId="p1" sessionId="s1" />)
  await screen.findByText('Choose Monday or Friday?')
  expect(notificationCenter.getState().pending).toHaveLength(1)
  act(() => notificationCenter.resolve('ask'))
  expect(screen.queryByLabelText('Needs your answer')).toBeNull()
})
it('542 excludes foreign panes and requests assigned to agents', () => {
  record({ source: { paneId: 'p2' } })
  record({ id: 'delegated', intendedResponder: { kind: 'agent', paneId: 'p1' } })
  render(<PanePendingAsk paneId="p1" sessionId="s1" />)
  expect(screen.queryByLabelText('Needs your answer')).toBeNull()
  expect(window.workspace.agentLastMessage).not.toHaveBeenCalled()
})
it('542 opens the actual pending decision and retains its question', () => {
  record({ detail: 'Publish this page?', judge: { cardId: 'card-542' } })
  render(<PanePendingAsk paneId="p1" sessionId="s1" />)
  expect(screen.getByText('Publish this page?')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Open decision' }))
  expect(openDecisions).toHaveBeenCalledWith({ cardId: 'card-542' })
  expect(notificationCenter.getState().pending).toHaveLength(1)
  expect(window.workspace.agentLastMessage).not.toHaveBeenCalled()
})
it('542 never shows an old session answer after rebinding the same pane', async () => {
  record()
  const view = render(<PanePendingAsk paneId="p1" sessionId="s1" />)
  await screen.findByText('Choose Monday or Friday?')
  vi.mocked(window.workspace.agentLastMessage).mockImplementation(() => new Promise(() => {}))
  view.rerender(<PanePendingAsk paneId="p1" sessionId="s2" />)
  await waitFor(() => expect(window.workspace.agentLastMessage).toHaveBeenCalledWith('s2'))
  expect(screen.queryByText('Choose Monday or Friday?')).toBeNull()
})
