import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InboxChip, clickNotice } from './InboxChip'
import { __resetInboxStore, pollInbox, type InboxEntry } from '../../stores/inboxStore'
import { FOCUS_TERMINAL_EVENT } from '../../lib/terminal-focus'
import type { DeliverNowOutcome } from '../../../shared/inbox-outcome'

// 287: founder-172 — "4 messages waiting · waiting for 'answer a prompt' — Deliver now", and clicking did nothing. The
// chip now shows the screen row that holds the pane, and answers every click on the chip itself.

afterEach(() => __resetInboxStore())

const PROMPT_ENTRY: InboxEntry = {
  count: 4, oldestAt: 1, parkedSince: 1, dialog: 'answer a prompt',
  reason: 'Claude is showing a prompt in this pane (a permission, a question or a plan to approve), and typing would answer it',
  prompt: { rule: 'select', line: '❯ 1. ship the hotfix 2. then the suite' },
}

function stub(entries: Record<string, InboxEntry>, outcome: DeliverNowOutcome | (() => Promise<never>)) {
  const deliver = vi.fn(typeof outcome === 'function' ? outcome : async () => outcome)
  Object.assign(window.workspace, { terminalInbox: vi.fn(async () => entries), deliverTerminalInbox: deliver, keepTerminalInbox: vi.fn(async () => 1), touchTerminalInbox: vi.fn() })
  return deliver
}

async function click() {
  await act(async () => { fireEvent.click(screen.getByTestId('inbox-chip')) })
  await act(async () => { await Promise.resolve() })
}

describe('287 · InboxChip', () => {
  it('shows the row that holds the pane, and its rule in the tooltip', async () => {
    stub({ 'pty-1': PROMPT_ENTRY }, { outcome: 'empty' })
    render(<InboxChip sessionIds={['pty-1']} variant="pane" paneId="pane-1" />)
    await act(async () => { await pollInbox() })
    expect(screen.getByTestId('inbox-chip')).toHaveTextContent('4 messages waiting · waiting for "answer a prompt"')
    expect(screen.getByTestId('inbox-prompt-row')).toHaveTextContent('❯ 1. ship the hotfix 2. then the suite')
    expect(screen.getByTestId('inbox-chip').getAttribute('title')).toMatch(/rule select\): "❯ 1\. ship the hotfix/)
  })

  it('Deliver now on a real prompt: says "Answer the prompt in this pane first" and focuses that pane', async () => {
    stub({ 'pty-1': PROMPT_ENTRY }, { outcome: 'held', reason: PROMPT_ENTRY.reason, dialog: 'answer a prompt', prompt: { rule: 'select', line: '❯ 1. Yes' } })
    const focused = vi.fn()
    const onFocus = (e: Event) => focused((e as CustomEvent<{ paneId: string }>).detail.paneId)
    window.addEventListener(FOCUS_TERMINAL_EVENT, onFocus)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'Date'] })
    try {
      render(<InboxChip sessionIds={['pty-1']} variant="pane" paneId="pane-1" />)
      await act(async () => { await pollInbox() })
      await click()
      expect(screen.getByTestId('inbox-notice')).toHaveTextContent('answer the prompt first')
      expect(screen.getByTestId('inbox-notice')).toHaveAttribute('title', 'Answer the prompt in this pane first: "❯ 1. Yes"')
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(focused).toHaveBeenCalledWith('pane-1')
    } finally {
      vi.useRealTimers()
      window.removeEventListener(FOCUS_TERMINAL_EVENT, onFocus)
    }
  })

  it('Deliver now after a false hold clears: "Delivered", even once the chip\'s messages are gone', async () => {
    const deliver = stub({ 'pty-1': PROMPT_ENTRY }, { outcome: 'delivered', count: 4 })
    render(<InboxChip sessionIds={['pty-1']} variant="pane" paneId="pane-1" />)
    await act(async () => { await pollInbox() })
    Object.assign(window.workspace, { terminalInbox: vi.fn(async () => ({})) }) // main delivered them
    await click()
    await act(async () => { await pollInbox() })
    expect(deliver).toHaveBeenCalledWith('pty-1')
    expect(screen.queryByTestId('inbox-chip')).toBeNull()
    expect(screen.getByTestId('inbox-notice')).toHaveTextContent('Delivered')
  })

  it('a failure is shown, not swallowed — including the IPC call itself failing', async () => {
    stub({ 'pty-1': { count: 1, oldestAt: 1, reason: 'someone has used this pane' } }, async () => { throw new Error('ipc closed') })
    render(<InboxChip sessionIds={['pty-1']} variant="pane" paneId="pane-1" />)
    await act(async () => { await pollInbox() })
    await click()
    expect(screen.getByTestId('inbox-notice')).toHaveTextContent('Not delivered: Workspace could not deliver it (ipc closed)')
  })
})

describe('287 · clickNotice: every outcome has words', () => {
  it.each<[DeliverNowOutcome[], RegExp, boolean]>([
    [[{ outcome: 'held', reason: 'r', dialog: 'answer a prompt' }], /^Answer the prompt in this pane first$/, true],
    [[{ outcome: 'held', reason: 'r', dialog: 'trust this folder' }], /^Answer Claude's "trust this folder" screen/, true],
    [[{ outcome: 'held', reason: 'the human started typing before it could be delivered' }], /The input contains a draft.*Send or clear it/, false],
    [[{ outcome: 'failed', reason: 'the pane closed' }], /^Not delivered: the pane closed/, false],
    [[{ outcome: 'inserted', count: 1, reason: 'inserted into the composer without Enter, because your draft may be there: press Enter to send it' }], /^Inserted into the composer without Enter/, false],
    [[{ outcome: 'busy', reason: 'a message is being typed into this pane right now' }], /^A message is being typed/, false],
    [[{ outcome: 'delivered', count: 2 }], /^Delivered$/, false],
    [[{ outcome: 'empty' }], /^Nothing was waiting any more$/, false],
    [[{ outcome: 'delivered', count: 1 }, { outcome: 'failed', reason: 'x' }], /^Not delivered: x$/, false],
  ])('%j', (outcomes, text, focus) => {
    const n = clickNotice(outcomes)
    expect(n.text).toMatch(text)
    expect(n.focus).toBe(focus)
    expect(n.short.length).toBeGreaterThan(0)
  })
})

// 287 r2 (F1): the sidebar badge is the second entry point; a held click must be visible there too, and take the
// keyboard to the pane whose prompt held it (its tab shown first).
describe('287 r2 · the sidebar badge answers its click', () => {
  it('a prompt hold: visible "answer the prompt first", held status, the tab revealed and the HELD pane focused', async () => {
    const deliver = vi.fn(async (id: string): Promise<DeliverNowOutcome> => id === 'b'
      ? { outcome: 'held', reason: 'r', dialog: 'answer a prompt', prompt: { rule: 'select', line: '❯ 1. Yes' } }
      : { outcome: 'empty' })
    Object.assign(window.workspace, { terminalInbox: vi.fn(async () => ({ a: { count: 1, oldestAt: 2, reason: 'x' }, b: PROMPT_ENTRY })), deliverTerminalInbox: deliver, keepTerminalInbox: vi.fn(), touchTerminalInbox: vi.fn() })
    const focused = vi.fn()
    const onFocus = (e: Event) => focused((e as CustomEvent<{ paneId: string }>).detail.paneId)
    window.addEventListener(FOCUS_TERMINAL_EVENT, onFocus)
    const reveal = vi.fn()
    const row = vi.fn()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'Date'] })
    try {
      render(<button onClick={row}><InboxChip sessionIds={['a', 'b']} variant="badge" paneIds={{ a: 'pane-a', b: 'pane-b' }} onReveal={reveal} /></button>)
      await act(async () => { await pollInbox() })
      await act(async () => { fireEvent.click(screen.getByTestId('inbox-badge')) })
      await act(async () => { await Promise.resolve() })
      const note = screen.getByTestId('inbox-badge-notice')
      expect(note).toBeVisible()
      expect(note).toHaveTextContent('answer the prompt first')
      expect(note.getAttribute('title')).toBe('Answer the prompt in this pane first: "❯ 1. Yes"')
      expect(screen.getByTestId('inbox-badge').getAttribute('data-inbox-status')).toBe('held')
      expect(reveal).toHaveBeenCalledTimes(1)
      expect(row).not.toHaveBeenCalled()
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(focused).toHaveBeenCalledWith('pane-b')
      expect(focused).not.toHaveBeenCalledWith('pane-a')
    } finally {
      vi.useRealTimers()
      window.removeEventListener(FOCUS_TERMINAL_EVENT, onFocus)
    }
  })

  it('a failure: visible "not delivered", and no reveal', async () => {
    stub({ a: { count: 1, oldestAt: 1, reason: 'x' } }, { outcome: 'failed', reason: 'the pane closed' })
    const reveal = vi.fn()
    render(<InboxChip sessionIds={['a']} variant="badge" paneIds={{ a: 'pane-a' }} onReveal={reveal} />)
    await act(async () => { await pollInbox() })
    await act(async () => { fireEvent.click(screen.getByTestId('inbox-badge')) })
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId('inbox-badge-notice')).toHaveTextContent('not delivered')
    expect(screen.getByTestId('inbox-badge').getAttribute('data-inbox-status')).toBe('failed')
    expect(reveal).not.toHaveBeenCalled()
  })

  it('delivered: the badge\'s messages are gone, and "delivered" still shows where it was', async () => {
    stub({ a: { count: 1, oldestAt: 1, reason: 'x' } }, { outcome: 'delivered', count: 1 })
    render(<InboxChip sessionIds={['a']} variant="badge" paneIds={{ a: 'pane-a' }} />)
    await act(async () => { await pollInbox() })
    Object.assign(window.workspace, { terminalInbox: vi.fn(async () => ({})) })
    await act(async () => { fireEvent.click(screen.getByTestId('inbox-badge')) })
    await act(async () => { await pollInbox() })
    expect(screen.queryByTestId('inbox-badge')).toBeNull()
    expect(screen.getByTestId('inbox-badge-notice')).toHaveTextContent('delivered')
  })
})
