import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JudgeCard } from '../../../shared/judge'
import { JudgeViewer } from './JudgeViewer'
import { JudgeDecisions } from './JudgeDecisions'
import { ToastContainer } from '../shared/ToastContainer'
import { notificationCenter } from '../../stores/notificationCenter'
import { hydrateJudgeNotices, OPEN_DECISIONS_EVENT, OPEN_JUDGE_EVENT } from './JudgeHost'
import { workRows, type WorkPrompt } from '../../views/home-work-model'

/**
 * The founder surface: the pop-out shows the artifacts inline (a pair as a
 * slider), the choices as buttons, takes the keyboard contract, and sends
 * the decision through window.workspace.judge.decide. The Needs-you card
 * shows the thumbnail + choices and opens the viewer instead of navigating.
 */

const card = (over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'c1', key: 'export-menu', version: 2, supersedes: 'c0', supersededBy: null,
  title: 'Export quick menu', question: 'Approve the new export menu?',
  artifacts: [{ kind: 'pair', label: 'Export menu', before: { source: '/r/before.png', snapshot: '/ud/judge/c1/01-before.png' }, after: { source: '/r/after.png', snapshot: '/ud/judge/c1/01-after.png' } }],
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: true, expiresAt: null, createdAt: new Date(Date.now() - 60_000).toISOString(),
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'Ada F.', provider: 'claude', group: 'Frontend', projectId: 'bb', projectName: 'BirdBite', runId: null, nodeId: null, cwd: '/r', git: { branch: 'main', head: 'abcdef1234', dirty: false } },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})

let decide: ReturnType<typeof vi.fn>
beforeEach(() => {
  notificationCenter.reset()
  decide = vi.fn(async (p: { id: string; choice: string }) => ({ ok: true as const, card: card({ state: p.choice === 'approve' ? 'approved' : 'rejected' }) }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onToast: vi.fn(() => () => {}),
    settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true } })) },
    toastAction: vi.fn(async () => {}),
    readTextFile: vi.fn(async () => ({ ok: true, text: '# Judge\n\nlooks fine', size: 10 })),
    judge: { decide, viewed: vi.fn(async () => ({ card: null })), get: vi.fn(async () => ({ card: card() })), list: vi.fn(async () => ({ cards: [] })), onUpdated: vi.fn(() => () => {}) },
  }
})

describe('JudgeViewer (decision card, §14 addendum 2)', () => {
  it('media first: the pair as a slider; a one-line headline with its why; details folded; big choices with keys', () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(screen.getByRole('dialog', { name: /Approve the new export menu/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Approve the new export menu?' })).toBeInTheDocument()
    expect(screen.getByText('Export quick menu')).toHaveClass('jd-why')
    expect(screen.getByText(/Ada F\. · BirdBite · Frontend · export-menu v2 · main @ abcdef1/).closest('details')).not.toHaveAttribute('open')
    expect(screen.getByAltText('Before')).toHaveAttribute('src', 'hw-file://local/ud/judge/c1/01-before.png')
    expect(screen.getByAltText('After')).toHaveAttribute('src', 'hw-file://local/ud/judge/c1/01-after.png')
    expect(screen.getByRole('slider', { name: /Before \/ after position/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveTextContent('↵')
    expect(screen.getByRole('button', { name: 'Reject' })).toHaveTextContent('⌫')
    expect(screen.getByTitle(/blocked on it/)).toBeInTheDocument()
    // 343 (founder, 6 Oct): every open card has its answer box, empty, beside the choices; no reject comment until asked
    expect(screen.getByRole('textbox', { name: 'Answer or note' })).toHaveValue('')
    expect(screen.queryByRole('textbox', { name: 'Why reject' })).toBeNull()
  })

  it('↵ approves; the card confirms for a second, then the host is told', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onDecided = vi.fn()
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} onDecided={onDecided} />)
    await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' }) })
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ choice: 'approve', comment: undefined }))
    expect(screen.getByRole('status')).toHaveTextContent('Approved')
    expect(onDecided).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(onDecided).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('Reject opens the comment first; ↵ in it sends the reject with the comment; ↵ outside it never approves meanwhile', async () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Backspace' }) })
    const box = screen.getByRole('textbox', { name: 'Why reject' })
    expect(box).toHaveFocus()
    expect(decide).not.toHaveBeenCalled()
    fireEvent.change(box, { target: { value: 'old one looks better' } })
    await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' }) })
    expect(decide).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(decide).toHaveBeenCalledWith({ id: 'c1', choice: 'reject', pick: undefined, comment: 'old one looks better' })
  })

  it('Esc backs out of the reject comment before it closes the card', async () => {
    const onClose = vi.fn()
    render(<JudgeViewer card={card()} now={Date.now()} onClose={onClose} onOpenCard={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Why reject' }), { key: 'Escape' })
    // 343: the reject comment closes back to the card's answer box (the box stays; the reject mode is gone)
    expect(screen.queryByRole('textbox', { name: 'Why reject' })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Answer or note' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a required comment blocks a bare reject and says so', async () => {
    render(<JudgeViewer card={card({ commentRequired: true })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send reject' })) })
    expect(decide).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('A comment is required to reject')
  })

  it('A · B: 1 · 2 pick directly, buttons show their keys', async () => {
    render(<JudgeViewer card={card({ choices: { approve: false, reject: false, pick: ['A', 'B'] } })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(screen.getByRole('button', { name: 'B' })).toHaveTextContent('2')
    await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: '2' }) })
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ choice: 'pick', pick: 'B' }))
    expect(screen.getByRole('status')).toHaveTextContent('Picked B')
  })

  it('158 login card: two account tiles with quota gauges and the fact, outcomes as buttons, the recommended one on ↵, a disabled one with its reason', async () => {
    const to = { id: 'acct_default_claude', label: 'Default Claude', email: 'new@example.com', plan: 'Hormesis Labs', weekLeftPercent: 95, resetsAt: Date.now() + 3 * 86_400_000, stale: false, agents: 30, signedInJustNow: true, signedInNowhere: false }
    const from = { ...to, id: 'acct_max2', label: 'Claude MAX2', email: 'old@example.com', plan: null, weekLeftPercent: 0, agents: 0, signedInJustNow: false }
    const use = 'Use new@example.com · 95 % left (recommended)', back = 'Go back to old@example.com · 0 % left, agents will stall'
    render(<JudgeViewer card={card({
      title: 'You just signed in to new@example.com in a pane that 30 agents share.', question: 'Which Claude account should these 30 agents use?',
      artifacts: [{ kind: 'accounts', from, to, fact: 'You just signed in to new@example.com in a pane that 30 agents share.' }],
      choices: { approve: false, reject: false, pick: [use, back, 'Keep both'], disabled: { [back]: 'old@example.com has 0 % left: the 30 agents would stall' }, defaultPick: use },
      provenance: { ...card().provenance, paneId: null, agentName: 'Workspace · accounts' },
      key: 'login:acct_default_claude:5m24aaaaaa->ldc3bbbbbb',
    })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(screen.getByRole('dialog').textContent).not.toMatch(/5m24|ldc3|acct_/)
    expect(screen.getByRole('dialog')).toHaveTextContent('Workspace · accounts')
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Which Claude account should these 30 agents use?')
    const tiles = screen.getByTestId('judge-accounts')
    expect(tiles).toHaveTextContent('new@example.com'); expect(tiles).toHaveTextContent('signed in just now'); expect(tiles).toHaveTextContent('95 %'); expect(tiles).toHaveTextContent('30 agents on it')
    expect(tiles).toHaveTextContent('old@example.com'); expect(tiles).toHaveTextContent('0 %')
    expect(tiles.textContent).not.toMatch(/acct_|profile|5m24/)
    const disabled = screen.getByRole('button', { name: back })
    expect(disabled).toBeDisabled(); expect(disabled).toHaveAttribute('title', expect.stringMatching(/would stall/))
    expect(screen.getByRole('button', { name: use })).toHaveTextContent('↵')
    expect(screen.queryByText('Agent not recorded')).toBeNull()
    await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: '2' }) })
    expect(decide).not.toHaveBeenCalled()
    await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' }) })
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ choice: 'pick', pick: use }))
  })

  it('Z zooms the picture full-screen; Esc closes the zoom, not the card', () => {
    const onClose = vi.fn()
    render(<JudgeViewer card={card()} now={Date.now()} onClose={onClose} onOpenCard={() => {}} />)
    fireEvent.keyDown(screen.getByRole('dialog', { name: /Approve the new export menu/ }), { key: 'z' })
    expect(screen.getByRole('dialog', { name: 'Zoomed picture' })).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('dialog', { name: /Approve the new export menu/ }), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Zoomed picture' })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Esc closes; a decided card is read-only with the outcome and delivery shown', () => {
    const onClose = vi.fn()
    render(<JudgeViewer card={card({ state: 'rejected', decision: { choice: 'reject', comment: 'old one looks better', decidedAt: new Date().toISOString(), source: 'viewer' }, delivery: { state: 'inbox', detail: 'waiting for the human to deliver it' } })} now={Date.now()} onClose={onClose} onOpenCard={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.getByText('Rejected')).toBeInTheDocument()
    expect(screen.getByText(/old one looks better/)).toBeInTheDocument()
    expect(screen.getByText(/Reply in Ada F\.'s inbox/)).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('a superseded card offers the newer version; markdown artifacts render in the details', async () => {
    const onOpenCard = vi.fn()
    render(<JudgeViewer card={card({ state: 'superseded', supersededBy: 'c2', artifacts: [{ kind: 'markdown', source: '/r/JUDGE.md', snapshot: '/ud/judge/c1/01-JUDGE.md' }] })} now={Date.now()} onClose={() => {}} onOpenCard={onOpenCard} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open the newer version' }))
    expect(onOpenCard).toHaveBeenCalledWith('c2')
    expect(await screen.findByText('looks fine')).toBeInTheDocument()
  })

  it('never goes to the agent unless asked: the agent is a small button inside the details', () => {
    const nav = vi.fn(); window.addEventListener('workspace-navigate', nav)
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(nav).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Ada F\./ }))
    expect(nav).toHaveBeenCalledTimes(1)
    window.removeEventListener('workspace-navigate', nav)
  })
})

describe('JudgeDecisions', () => {
  it('lists cards with outcome, agent, commit and thumbnail; Open filter keeps only pending', () => {
    const cards = [card({ id: 'a', state: 'approved', decision: { choice: 'approve', decidedAt: new Date().toISOString(), source: 'viewer' }, delivery: { state: 'acknowledged' } }), card({ id: 'b', question: 'Second one?' })]
    const onOpenCard = vi.fn()
    render(<JudgeDecisions cards={cards} projectName="BirdBite" now={Date.now()} onClose={() => {}} onOpenCard={onOpenCard} />)
    expect(screen.getByRole('dialog', { name: 'Decisions · BirdBite' })).toBeInTheDocument()
    expect(screen.getByText('Approved')).toBeInTheDocument()
    expect(screen.getByText('Agent acknowledged')).toBeInTheDocument()
    expect(screen.getAllByText(/Ada F\. · v2 · main @ abcdef1/).length).toBe(2)
    fireEvent.click(screen.getByRole('radio', { name: 'Open' }))
    expect(screen.queryByText('Approved')).toBeNull()
    fireEvent.click(screen.getByTitle('Open the card'))
    expect(onOpenCard).toHaveBeenCalledWith('b')
  })
})

describe('Needs-you card for a judge notification', () => {
  it('shows the thumbnail and choices, and its Judge… action opens the viewer instead of navigating', async () => {
    const opened: string[] = []
    const navigated: unknown[] = []
    for (const ev of [OPEN_JUDGE_EVENT, OPEN_DECISIONS_EVENT]) window.addEventListener(ev, (e) => opened.push((e as CustomEvent<{ cardId?: string; scope?: { cardId?: string } }>).detail.cardId ?? (e as CustomEvent<{ scope?: { cardId?: string } }>).detail.scope?.cardId ?? ''))
    window.addEventListener('workspace-navigate', (e) => navigated.push((e as CustomEvent).detail))
    render(<ToastContainer currentTabId="other" activeDomain={null} />)
    act(() => {
      window.dispatchEvent(new CustomEvent('workspace-local-toast', { detail: {
        id: 'n1', createdAt: Date.now(), severity: 'warn', ttlMs: 0, title: 'Ada F. needs your answer: Approve the new export menu?',
        source: { domainId: 'bb', tabId: 't1', domainName: 'BirdBite' },
        judge: { cardId: 'c1', version: 2, thumbnail: '/ud/judge/c1/01-after.png', choices: ['Approve', 'Reject'] },
        actions: [{ label: 'Judge…', action: 'judge:open:c1', accent: true }],
      } }))
    })
    const row = await screen.findByTestId('judge-card-row')
    expect(row.querySelector('img')).toHaveAttribute('src', 'hw-file://local/ud/judge/c1/01-after.png')
    expect(row).toHaveTextContent('Approve')
    expect(row).toHaveTextContent('Reject')
    fireEvent.click(screen.getByRole('button', { name: 'Judge…' }))
    expect(opened).toEqual(['c1'])
    expect(navigated).toEqual([])
    // Still pending in the bell: the decision is made in the viewer.
    expect(notificationCenter.getState().pending.some((n) => n.judge?.cardId === 'c1')).toBe(true)
  })
})

describe('Work row for a judge prompt', () => {
  it('lands in Needs you with a decision state and the card id', () => {
    const { rows } = workRows({ runs: [], agents: [], receipts: [], prompts: [{ id: 'n1', title: 'Approve the new export menu?', createdAt: Date.now(), pending: true, intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'Approve the new export menu?' }, agentNotice: { kind: 'question', paneId: 'p1' }, judge: { cardId: 'c1' } }], now: Date.now() })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ group: 'Needs you', state: 'Needs you', judgeCardId: 'c1', task: 'Approve the new export menu?' })
  })
})

describe('U1: pending cards survive a reload / restart', () => {
  it('hydrate rebuilds the Needs-you notice from the store, once, and the Work row exists', async () => {
    const pending = card()
    ;(window.workspace.judge.list as ReturnType<typeof vi.fn>).mockResolvedValue({ cards: [pending] })
    expect(await hydrateJudgeNotices(5_000)).toBe(1)
    expect(await hydrateJudgeNotices(6_000)).toBe(0)
    const state = notificationCenter.getState()
    const n = state.pending.find((x) => x.judge?.cardId === 'c1')!
    expect(n).toBeDefined()
    expect(n.agentNotice?.delivery).toBe('replay')
    expect(state.latest).toBeNull() // quiet: nothing on the bar, nothing native
    const { rows } = workRows({ runs: [], agents: [], receipts: [], prompts: [...(state.history ?? []), ...state.pending] as WorkPrompt[], now: 6_000 })
    expect(rows.some((r) => r.group === 'Needs you' && r.judgeCardId === 'c1')).toBe(true)
    // Main resolves it after the decision: same attentionKey clears it.
    notificationCenter.resolveWaiting(n.attentionKey!)
    expect(notificationCenter.getState().pending.some((x) => x.judge?.cardId === 'c1')).toBe(false)
  })
})
