import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JudgeCard } from '../../../shared/judge'
import { notificationCenter } from '../../stores/notificationCenter'
import { SvgDependencyBadges } from '../../views/home/Badges'
import type { HumanAction } from '../../views/home/human-actions'
import { DecisionsPill } from './DecisionsPill'
import { JudgeHost, OPEN_DECISIONS_EVENT, openDecisions } from './JudgeHost'

/**
 * §14: "3 agents need a decision" opens them. The deck steps through every pending card (counter, ←/→,
 * ↵ approves, moves on by itself, closes with one line); the status-bar pill, the map's hand pill and
 * main's judge.onOpen all get there in one click.
 */
const card = (id: string, question: string, over: Partial<JudgeCard> = {}): JudgeCard => ({
  id, key: id, version: 1, supersedes: null, supersededBy: null, title: question, question,
  artifacts: [{ kind: 'image', snapshot: `/ud/judge/${id}/a.png`, source: `/r/${id}.png` }],
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: true, expiresAt: null, createdAt: `2026-09-17T06:0${id.slice(-1)}:00.000Z`,
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'Omar A.', provider: 'claude', group: 'Design', projectId: 'hw', projectName: 'HormesisWorkspace', runId: null, nodeId: null, cwd: '/r', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})
const three = () => [card('c1', 'Approve ghost selection?'), card('c2', 'Approve the card icons?'), card('c3', 'Approve the cockpit direction?')]

let cards: JudgeCard[]
let updated: ((p: { card: JudgeCard }) => void) | undefined
let opened: ((scope: { cardId?: string | null }) => void) | undefined
let decide: ReturnType<typeof vi.fn>
beforeEach(() => {
  notificationCenter.reset()
  cards = three(); updated = undefined; opened = undefined
  decide = vi.fn(async (p: { id: string; choice: 'approve' | 'reject' }) => {
    const next = { ...cards.find(c => c.id === p.id)!, state: (p.choice === 'approve' ? 'approved' : 'rejected') as JudgeCard['state'] }
    cards = cards.map(c => c.id === p.id ? next : c)
    return { ok: true as const, card: next }
  })
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    readTextFile: vi.fn(async () => ({ ok: false })),
    judge: {
      decide, viewed: vi.fn(async () => ({ card: null })),
      get: vi.fn(async (id: string) => ({ card: cards.find(c => c.id === id) ?? null })),
      list: vi.fn(async (f: { state?: string }) => ({ cards: f?.state === 'pending' ? cards.filter(c => c.state === 'pending') : cards })),
      onUpdated: vi.fn((cb) => { updated = cb; return () => {} }),
      onOpen: vi.fn((cb) => { opened = cb; return () => {} }),
    },
  }
})

const decideAndBroadcast = async (key: string) => {
  await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key }) })
  const last = decide.mock.results.at(-1)!.value as Promise<{ card: JudgeCard }>
  const { card: c } = await last
  await act(async () => { updated?.({ card: c }) })
}

describe('decision deck', () => {
  it('opens all three, steps with ←/→, approves with ↵, moves on by itself and closes with a summary', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<JudgeHost />)
    await act(async () => { openDecisions({}) })
    await waitFor(() => expect(screen.getByText('1 / 3')).toBeInTheDocument())
    expect(screen.getByRole('dialog', { name: /Decision 1 \/ 3: Approve ghost selection/ })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /c1\.png/ })).toHaveAttribute('src', 'hw-file://local/ud/judge/c1/a.png')

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' })
    expect(screen.getByText('2 / 3')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Previous decision' }))
    expect(screen.getByText('1 / 3')).toBeInTheDocument()

    await decideAndBroadcast('Enter')
    expect(decide).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'c1', choice: 'approve' }))
    await act(async () => { vi.advanceTimersByTime(1100) })
    // 226-r2 (Verifier G F2): after its confirmation a decided card LEAVES the deck and its counter — c2 is now 1 of 2.
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: /Decision 1 \/ 2/ })).toBeInTheDocument()

    await decideAndBroadcast('Enter')
    await act(async () => { vi.advanceTimersByTime(1100) })
    expect(screen.queryByText(/\/ /)).toBeNull() // c3 alone: no counter
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send reject' })) })
    const { card: c3 } = await (decide.mock.results.at(-1)!.value as Promise<{ card: JudgeCard }>)
    await act(async () => { updated?.({ card: c3 }) })
    await act(async () => { vi.advanceTimersByTime(1100) })

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getAllByRole('status').at(-1)).toHaveTextContent('3 decided · 2 approved · 1 rejected')
    vi.useRealTimers()
  })

  it('a toast for one card opens the deck on that card; one pending card opens just the card', async () => {
    render(<JudgeHost />)
    await act(async () => { openDecisions({ cardId: 'c3' }) })
    await waitFor(() => expect(screen.getByText('3 / 3')).toBeInTheDocument())
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    cards = [cards[0]]
    await act(async () => { openDecisions({}) })
    await waitFor(() => expect(screen.getByRole('dialog', { name: /Judge: Approve ghost selection/ })).toBeInTheDocument())
    expect(screen.queryByText(/\/ /)).toBeNull()
  })

  it('main opens it (API, MCP, native notification click) through judge.onOpen', async () => {
    render(<JudgeHost />)
    await act(async () => { opened?.({ cardId: 'c2' }) })
    await waitFor(() => expect(screen.getByText('2 / 3')).toBeInTheDocument())
  })
})

describe('one click from the surfaces that show decisions', () => {
  it('the status-bar pill counts pending cards and opens the deck', async () => {
    const seen: unknown[] = []
    window.addEventListener(OPEN_DECISIONS_EVENT, e => seen.push((e as CustomEvent).detail.scope))
    render(<DecisionsPill />)
    const pill = await screen.findByRole('button', { name: /3 decisions wait on you/ })
    fireEvent.click(pill)
    expect(seen.at(-1)).toEqual({})
  })

  it('the hand pill on a card opens its judge cards, not a list', () => {
    const seen: Array<{ scope: unknown; anchor?: unknown }> = []
    window.addEventListener(OPEN_DECISIONS_EVENT, e => seen.push((e as CustomEvent).detail))
    const human: HumanAction[] = [
      { id: 'h1', kind: 'decision', text: 'Omar A. needs a decision: icons', at: 0, paneId: 'p1', judgeCardId: 'c2' } as HumanAction,
      { id: 'h2', kind: 'decision', text: 'Omar A. needs a decision: cockpit', at: 0, paneId: 'p1', judgeCardId: 'c3' } as HumanAction,
    ]
    render(<svg><SvgDependencyBadges x={100} y={10} human={human} waits={[]} scope="Omar A." now={0} /></svg>)
    fireEvent.click(screen.getByRole('button', { name: /Press Enter to decide/ }))
    expect(seen.at(-1)?.scope).toEqual({ cardIds: ['c2', 'c3'] })
    expect(seen.at(-1)?.anchor).toBeTruthy()
    expect(document.querySelector('.home-badge-list')).toBeNull()
  })
})
