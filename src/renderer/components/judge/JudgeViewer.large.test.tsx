import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JudgeCard } from '../../../shared/judge'
import { JudgeViewer } from './JudgeViewer'
import { JudgeHost, LARGE_HOLD_MS } from './JudgeHost'

/**
 * P-V5 / P-V6 (the payments demo is the first user): a judge card opened large shows two DOCUMENTS side by side
 * (ticket | draft, Release view | Hold view), and a decision animates in — the chosen side and button gain the
 * gold outline and check, the rest fade — before the card closes.
 */

const docs: Record<string, string> = {
  '/ud/judge/c1/01-before-release.md': '# Release view\n\nFunds release per ==D-008==.',
  '/ud/judge/c1/01-after-hold.md': '# Hold view\n\nHold 30 days.',
  '/ud/judge/c1/01-before-ticket.txt': 'Hi, my payout is late.\n  — Jo',
}

const card = (over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'c1', key: 'your-call', version: 1, supersedes: null, supersededBy: null,
  title: 'Funding hold: Prairie Smoke', question: 'Release or hold the batch?',
  artifacts: [{ kind: 'pair', format: 'document', label: 'Both views', beforeLabel: 'Release', afterLabel: 'Hold', before: { source: '/r/release.md', snapshot: '/ud/judge/c1/01-before-release.md' }, after: { source: '/r/hold.md', snapshot: '/ud/judge/c1/01-after-hold.md' } }],
  choices: { approve: false, reject: false, pick: ['Release', 'Hold'] }, commentRequired: false, blocking: true, expiresAt: null, createdAt: new Date(Date.now() - 60_000).toISOString(),
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'Desk', provider: 'claude', group: 'Ops', projectId: 'pay', projectName: 'Payments', runId: null, nodeId: null, cwd: '/r', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})

let decide: ReturnType<typeof vi.fn>
let openFromMain: ((scope: { cardId?: string | null; projectId?: string | null; size?: 'default' | 'large' }) => void) | null
beforeEach(() => {
  openFromMain = null
  decide = vi.fn(async (p: { id: string; choice: string; pick?: string }) => ({ ok: true as const, card: card({ state: 'picked', decision: { choice: 'pick', pick: p.pick, decidedAt: new Date().toISOString(), source: 'viewer' } }) }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    readTextFile: vi.fn(async (path: string) => (docs[path] !== undefined ? { ok: true, text: docs[path], size: docs[path].length } : { ok: false, error: 'missing' })),
    judge: {
      decide, viewed: vi.fn(async () => ({ card: null })), get: vi.fn(async () => ({ card: card() })),
      list: vi.fn(async () => ({ cards: [card()] })), onUpdated: vi.fn(() => () => {}),
      onOpen: vi.fn((cb: typeof openFromMain) => { openFromMain = cb; return () => {} }),
    },
  }
})

describe('P-V5: a document pair renders side by side', () => {
  it('both documents render, labelled, with the highlight; no image slider', async () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const release = document.querySelector('.jd-doc[data-side="before"]') as HTMLElement
    const hold = document.querySelector('.jd-doc[data-side="after"]') as HTMLElement
    expect(within(release).getByText('Release')).toBeInTheDocument()
    expect(within(hold).getByText('Hold')).toBeInTheDocument()
    expect((await within(release).findByText('D-008')).tagName).toBe('MARK')
    expect(await within(hold).findByText('Hold 30 days.')).toBeInTheDocument()
    expect(screen.queryByRole('slider')).toBeNull()
    expect(document.querySelectorAll('img:not([aria-hidden])')).toHaveLength(0)
  })

  it('a .txt side keeps its lines as plain text', async () => {
    const c = card({ artifacts: [{ kind: 'pair', format: 'document', beforeLabel: 'Ticket', afterLabel: 'Draft reply', before: { source: '/r/t.txt', snapshot: '/ud/judge/c1/01-before-ticket.txt' }, after: { source: '/r/h.md', snapshot: '/ud/judge/c1/01-after-hold.md' } }] })
    render(<JudgeViewer card={c} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const pre = await screen.findByText(/my payout is late/)
    expect(pre.tagName).toBe('PRE')
    expect(pre.textContent).toBe('Hi, my payout is late.\n  — Jo')
  })

  it('an image side next to a document renders as a picture, side by side (founder: "some image as well")', async () => {
    const c = card({ artifacts: [{ kind: 'pair', format: 'document', beforeLabel: 'Chargeback ratio', afterLabel: 'Hold', before: { source: '/r/chart.png', snapshot: '/ud/judge/c1/01-before-chart.png' }, after: { source: '/r/h.md', snapshot: '/ud/judge/c1/01-after-hold.md' } }] })
    render(<JudgeViewer card={c} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(document.querySelector('.jd-doc[data-side="before"] img')).toHaveAttribute('src', 'hw-file://local/ud/judge/c1/01-before-chart.png')
    expect(await screen.findByText('Hold 30 days.')).toBeInTheDocument()
    expect(screen.queryByRole('slider')).toBeNull()
  })

  it('an image pair posted before P-V5 (no format) is still the slider', () => {
    const c = card({ artifacts: [{ kind: 'pair', before: { source: '/r/b.png', snapshot: '/ud/b.png' }, after: { source: '/r/a.png', snapshot: '/ud/a.png' } }] })
    render(<JudgeViewer card={c} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(screen.getByRole('slider', { name: /Before \/ after position/ })).toBeInTheDocument()
    expect(document.querySelector('.jd-doc')).toBeNull()
  })

  it("size 'large' marks the centred card large; the default open is unchanged", () => {
    const { unmount } = render(<JudgeViewer card={card()} now={Date.now()} size="large" onClose={() => {}} onOpenCard={() => {}} />)
    expect(screen.getByRole('dialog')).toHaveAttribute('data-size', 'large')
    unmount()
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-size')
  })

  it("main's judge.open({ size: 'large' }) opens the card large; a plain open does not", async () => {
    const { unmount } = render(<JudgeHost />)
    await act(async () => { openFromMain?.({ cardId: 'c1', size: 'large' }) })
    expect(await screen.findByRole('dialog')).toHaveAttribute('data-size', 'large')
    unmount()
    render(<JudgeHost />)
    await act(async () => { openFromMain?.({ cardId: 'c1' }) })
    expect(await screen.findByRole('dialog')).not.toHaveAttribute('data-size')
  })
})

describe('P-V6: the decision animates in', () => {
  it('picking "Hold": the Hold side and button are chosen (gold + check), Release and its button fade; the confirmation leaves the side visible', async () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(document.querySelector('[data-choice-state]')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Hold' })) })
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ choice: 'pick', pick: 'Hold' }))
    expect(document.querySelector('.jd-doc[data-side="after"]')).toHaveAttribute('data-choice-state', 'chosen')
    expect(document.querySelector('.jd-doc[data-side="before"]')).toHaveAttribute('data-choice-state', 'faded')
    expect(screen.getByRole('button', { name: 'Hold' })).toHaveAttribute('data-chosen')
    expect(screen.getByRole('button', { name: 'Release' })).toHaveAttribute('data-faded')
    expect(screen.getByRole('button', { name: 'Release' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Picked Hold')
    expect(screen.getByRole('status')).toHaveAttribute('data-over', 'pill')
  })

  it('an explicit afterChoice links a side to approve (ticket | draft: Send approves the draft)', async () => {
    decide.mockResolvedValueOnce({ ok: true, card: card({ state: 'approved' }) })
    const c = card({ choices: { approve: true, reject: true, pick: [] }, artifacts: [{ kind: 'pair', format: 'document', beforeLabel: 'Ticket', afterLabel: 'Draft reply', afterChoice: 'approve', before: { source: '/r/t.txt', snapshot: '/ud/judge/c1/01-before-ticket.txt' }, after: { source: '/r/h.md', snapshot: '/ud/judge/c1/01-after-hold.md' } }] })
    render(<JudgeViewer card={c} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Approve' })) })
    expect(document.querySelector('.jd-doc[data-side="after"]')).toHaveAttribute('data-choice-state', 'chosen')
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveAttribute('data-chosen')
    expect(screen.getByRole('button', { name: 'Reject' })).toHaveAttribute('data-faded')
  })

  it('a second key during the hold never decides again', async () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Hold' })) })
    await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: '1' }) })
    expect(decide).toHaveBeenCalledTimes(1)
  })

  it('a large card holds long enough for the animation before it closes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onDecided = vi.fn()
    render(<JudgeViewer card={card()} now={Date.now()} size="large" holdMs={LARGE_HOLD_MS} onClose={() => {}} onOpenCard={() => {}} onDecided={onDecided} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Hold' })) })
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(onDecided).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(LARGE_HOLD_MS - 1000) })
    expect(onDecided).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('a card decided earlier shows its chosen side, without the fade on buttons it no longer has', () => {
    render(<JudgeViewer card={card({ state: 'picked', decision: { choice: 'pick', pick: 'Release', decidedAt: new Date().toISOString(), source: 'api' } })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(document.querySelector('.jd-doc[data-side="before"]')).toHaveAttribute('data-choice-state', 'chosen')
    expect(screen.queryByRole('button', { name: 'Hold' })).toBeNull()
  })
})
