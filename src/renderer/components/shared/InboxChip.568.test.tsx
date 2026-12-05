import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { InboxChip, clickNotice } from './InboxChip'
import { __resetInboxStore, pollInbox } from '../../stores/inboxStore'

afterEach(() => __resetInboxStore())

it.each([
  ['the human started typing before it could be delivered', 'send or clear draft'],
  ['new turns are paused', 'wait for turns to resume'],
  ['delivery is waiting for a newer screen snapshot', 'delivery is waiting for a newer screen snapshot'],
  ['no wake hook is listening, and its composer has text in it (a draft): send or clear it', 'send or clear draft'],
  ['no wake hook is listening, and Claude is showing its "trust" screen: answer it first', 'answer its screen'],
  ['no wake hook is listening, and the agent is working', 'wait for this turn'],
  ['previous brief is still in the composer; submit or clear it before another delivery', 'check input, press Enter'],
  ['no wake hook is listening, and its composer is not on screen', 'open agent input'],
])('names an action for %s', (reason, short) => {
  expect(clickNotice([{ outcome: 'held', reason }]).short).toBe(short)
})

it('answers a click immediately while IPC is unresolved, without sending twice', async () => {
  let finish!: (value: { outcome: 'held'; reason: string }) => void
  const deliver = vi.fn(() => new Promise(resolve => { finish = resolve }))
  Object.assign(window.workspace, {
    terminalInbox: vi.fn(async () => ({ p: { count: 1, oldestAt: 1, reason: 'waiting' } })),
    deliverTerminalInbox: deliver,
  })
  render(<InboxChip sessionIds={['p']} variant="pane" />)
  await act(async () => { await pollInbox() })
  fireEvent.click(screen.getByTestId('inbox-chip'))
  expect(screen.getByTestId('inbox-notice')).toHaveTextContent('Checking delivery')
  fireEvent.click(screen.getByTestId('inbox-chip'))
  expect(deliver).toHaveBeenCalledTimes(1)
  await act(async () => { finish({ outcome: 'held', reason: 'the agent is working' }) })
  const notice = screen.getByTestId('inbox-notice')
  expect(notice).toHaveTextContent('wait for this turn')
  expect(notice.className).not.toContain('truncate')
  expect(notice.title).toMatch(/working/i)
})
