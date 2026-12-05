import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JudgeCard } from '../../../shared/judge'
import { notificationCenter } from '../../stores/notificationCenter'
import { JudgeViewer } from './JudgeViewer'
import { JudgeHost, OPEN_JUDGE_EVENT, openDecisions } from './JudgeHost'
import { judgeReplayNotification } from './judge-model'
import { judgeItemData } from '../../views/home/needs-you-data'

/**
 * 226 · "the agent — Agent wants to run a command" showed "No picture attached": the command lived only in the collapsed
 * details. The founder must never approve blind, and a card resolved elsewhere must leave the stack at once.
 */
const COMMAND = 'rm -rf build && git clean -fdx'
const approval = (over: Partial<JudgeCard> = {}, command: string | null = COMMAND): JudgeCard => ({
  id: 'a1', key: 'approval:803e9538', version: 1, supersedes: null, supersededBy: null,
  title: 'Mila E. — Agent wants to run a command', question: 'Mila E. · pane "Mila E." · HormesisWorkspace — allow it?',
  artifacts: [
    { kind: 'command', command, tool: 'Bash', cwd: '/w/hw', intent: 'Clean the build before the release' } as never,
    { kind: 'markdown', label: 'The prompt', source: 'inline', snapshot: '/ud/judge/a1/01-inline.md' },
  ],
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: true, expiresAt: null, createdAt: new Date(Date.now() - 32_000).toISOString(),
  provenance: { paneId: 'p-mila', sessionId: 's', tabId: 't', agentName: 'Mila E. — Agent', provider: 'claude', group: 'Testing', projectId: 'hw', projectName: 'HormesisWorkspace', runId: null, nodeId: null, cwd: '/w/hw', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], answerChannel: 'permission-hook', ...over,
} as JudgeCard)

let decide: ReturnType<typeof vi.fn>
let updated: ((p: { card: JudgeCard }) => void) | undefined
let cards: JudgeCard[]
const writeText = vi.fn(async () => {})
beforeEach(() => {
  notificationCenter.reset(); updated = undefined; writeText.mockClear()
  cards = [approval()]
  decide = vi.fn(async () => ({ ok: true as const, card: approval({ state: 'approved' }) }))
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    readTextFile: vi.fn(async () => ({ ok: true, text: '# The prompt\n\nMila E. wants to run it.', size: 10 })),
    judge: {
      decide, viewed: vi.fn(async () => ({ card: null })),
      get: vi.fn(async (id: string) => ({ card: cards.find(c => c.id === id) ?? null })),
      list: vi.fn(async (f: { state?: string }) => ({ cards: f?.state === 'pending' ? cards.filter(c => c.state === 'pending') : cards })),
      onUpdated: vi.fn((cb) => { updated = cb; return () => {} }),
      onOpen: vi.fn(() => () => {}),
    },
  }
})
const view = (c: JudgeCard) => render(<JudgeViewer card={c} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)

describe('226 · the command body', () => {
  it('V1 · shows the exact command up front (monospace, copyable), the tool, cwd and why — never "No picture attached"', async () => {
    view(approval())
    expect(screen.queryByText('No picture attached')).toBeNull()
    const cmd = screen.getByRole('region', { name: 'Command' })
    expect(within(cmd).getByText(COMMAND).tagName).toBe('CODE')
    expect(within(cmd).getByText('Bash')).toBeTruthy()
    expect(within(cmd).getByText('/w/hw')).toBeTruthy()
    expect(within(cmd).getByText('Clean the build before the release')).toBeTruthy()
    fireEvent.click(within(cmd).getByRole('button', { name: 'Copy command' }))
    expect(writeText).toHaveBeenCalledWith(COMMAND)
  })

  it('V2 · a command that could not be named: said plainly, Approve disabled (button AND ↵), "Open the agent" offered', async () => {
    view(approval({}, null))
    const cmd = screen.getByRole('region', { name: 'Command' })
    expect(within(cmd).getByText(/could not be named/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Allow (this time)' })).toBeDisabled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' })
    expect(decide).not.toHaveBeenCalled()
    expect(within(cmd).getByRole('button', { name: /Open the agent/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Reject/ })).toBeEnabled()
  })

  it('V3 · any card with no picture but a written artifact shows the text in its place, not "No picture attached"', async () => {
    view(approval({ artifacts: [{ kind: 'markdown', label: 'The request', source: 'inline', snapshot: '/ud/judge/a1/01-inline.md' }], answerChannel: undefined }))
    expect(screen.queryByText('No picture attached')).toBeNull()
    await waitFor(() => expect(screen.getAllByText(/Mila E. wants to run it./).length).toBeGreaterThan(0))
  })
})

// 226-r2 · Verifier G F1: a command over 4000 characters was shown cut, unmarked, with Approve enabled.
const TAIL = ' ; rm -rf /private/tmp/vg226-danger-TAIL'
const withCommand = (c: Record<string, unknown>) => approval({ artifacts: [
  { kind: 'command', tool: 'Bash', cwd: '/w/hw', intent: 'Clean the build before the release', ...c } as never,
  { kind: 'markdown', label: 'The prompt', source: 'inline', snapshot: '/ud/judge/a1/01-inline.md' },
] })
describe('226-r2 · a long command', () => {
  it('V5 · is shown WHOLE (scrollable): the tail is on the card, Copy copies all of it, Approve stays', () => {
    const long = `echo ${'A'.repeat(4100)}${TAIL}`
    view(withCommand({ command: long }))
    const cmd = screen.getByRole('region', { name: 'Command' })
    expect(cmd.querySelector('code')!.textContent).toBe(long)
    expect(within(cmd).queryByText(/characters are shown/)).toBeNull()
    fireEvent.click(within(cmd).getByRole('button', { name: 'Copy command' }))
    expect(writeText).toHaveBeenCalledWith(long)
    expect(screen.getByRole('button', { name: 'Allow (this time)' })).toBeEnabled()
  })

  it('V6 · cut to fit the card: it says so plainly, Approve is disabled (button AND ↵) — "Open the agent to see the whole command"', () => {
    const shown = `echo ${'A'.repeat(100)}`
    view(withCommand({ command: shown, total: 70_046 }))
    const cmd = screen.getByRole('region', { name: 'Command' })
    expect(within(cmd).getByRole('alert').textContent).toMatch(/Only the first 105 of 70,046 characters are shown/)
    expect(within(cmd).getByRole('button', { name: /Open the agent/ })).toBeTruthy()
    const approve = screen.getByRole('button', { name: 'Allow (this time)' })
    expect(approve).toBeDisabled()
    expect(approve.getAttribute('title')).toMatch(/Open the agent to see the whole command/)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' })
    expect(decide).not.toHaveBeenCalled()
    // Copy never passes the start off as the command.
    fireEvent.click(within(cmd).getByRole('button', { name: /Copy the first 105 characters/ }))
    expect(writeText).toHaveBeenCalledWith(shown)
    expect(screen.getByRole('button', { name: /Reject/ })).toBeEnabled()
  })

  it('V7 · the map\'s Needs-you list has no Approve for a cut command either', () => {
    const offer = (c: JudgeCard) => judgeItemData({ judgeCardId: c.id }, [judgeReplayNotification(c, Date.now()) as never], async () => ({ ok: true as const }))!
    expect(offer(withCommand({ command: 'echo A', total: 70_000 })).canApprove).toBe(false)
    expect(offer(withCommand({ command: `echo ${'A'.repeat(4100)}${TAIL}` })).canApprove).toBe(true)
  })
})

describe('226 · no surface offers a blind Approve', () => {
  it('V4 · the map\'s Needs-you list (badge popover) has no Approve for a command that could not be named; a named one keeps it', () => {
    const offer = (c: JudgeCard) => judgeItemData({ judgeCardId: c.id }, [judgeReplayNotification(c, Date.now()) as never], async () => ({ ok: true as const }))!
    expect(offer(approval({}, null)).canApprove).toBe(false)
    expect(offer(approval({}, null)).canReject).toBe(true)
    expect(offer(approval()).canApprove).toBe(true)
  })
})

describe('226 · a resolved card leaves the stack at once', () => {
  it('S1 · the single viewer closes the moment its card is withdrawn (answered in the pane), with no hold', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<JudgeHost />)
    await act(async () => { window.dispatchEvent(new CustomEvent(OPEN_JUDGE_EVENT, { detail: { cardId: 'a1' } })) })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    await act(async () => { updated?.({ card: approval({ state: 'expired' }) }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    vi.useRealTimers()
  })

  it('S2 · in the deck, a card resolved elsewhere drops out of the count at once; the one in front moves on at once', async () => {
    cards = [approval({ id: 'a1' }), approval({ id: 'a2', key: 'approval:2' }), approval({ id: 'a3', key: 'approval:3' })]
    render(<JudgeHost />)
    await act(async () => { openDecisions({}) })
    await waitFor(() => expect(screen.getByText('1 / 3')).toBeInTheDocument())
    await act(async () => { updated?.({ card: { ...cards[2], state: 'expired' } }) }) // behind: the pane answered it
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
    await act(async () => { updated?.({ card: { ...cards[0], state: 'superseded' } }) }) // in front
    expect(screen.queryByText(/\/ 2/)).toBeNull() // one card left: no counter, and it is a2
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toMatch(/Judge|Decision/)
    expect(screen.getAllByText(COMMAND).length).toBeGreaterThan(0)
  })

  // 226-r2 · Verifier G F2: a card approved here (↵) and one rejected through judge.decide (the Work rail's call) stayed in
  // the open deck as "Approved" / "Rejected", the counter reading "1 / 3" with one card pending.
  it('S3 (r2) · a decided card leaves the deck and its counter: decided elsewhere at once, decided here after its one-second confirmation', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    cards = [approval({ id: 'a1' }), approval({ id: 'a2', key: 'approval:2' }), approval({ id: 'a3', key: 'approval:3' })]
    render(<JudgeHost />)
    await act(async () => { openDecisions({}) })
    await waitFor(() => expect(screen.getByText('1 / 3')).toBeInTheDocument())
    await act(async () => { updated?.({ card: { ...cards[2], state: 'rejected' } }) }) // behind: rejected from the Work rail
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
    await act(async () => { updated?.({ card: { ...cards[0], state: 'approved' } }) }) // in front: approved here
    expect(screen.getByText('1 / 2')).toBeInTheDocument() // its confirmation holds for a second…
    await act(async () => { await vi.advanceTimersByTimeAsync(1_100) })
    expect(screen.queryByText(/\/ 2/)).toBeNull() // …then it leaves: one card, pending, no counter
    expect(screen.getByRole('button', { name: 'Allow (this time)' })).toBeEnabled()
    vi.useRealTimers()
  })
})
