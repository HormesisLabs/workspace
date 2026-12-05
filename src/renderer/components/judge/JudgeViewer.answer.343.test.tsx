import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JudgeCard } from '../../../shared/judge'
import { cardKey, deckSummary } from './judge-deck-model'
import { judgeOutcomeLabel } from './judge-model'
import { JudgeViewer } from './JudgeViewer'

/**
 * 343 (founder, 6 Oct, on a pick-only card: "this kind of question I need to be able to give text input as well"): every
 * open card has a text box beside its choices. A choice carries the text as its note; ↵ in the box sends the text alone as
 * the answer (a decision: "answered in text", never a hold); ⇧↵ is a new line; T focuses the box; Esc leaves it.
 */
const card = (over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'c343a', key: 'gallery', version: 1, supersedes: null, supersededBy: null,
  title: 'Gallery page', question: 'Build and ship the gallery layout page this week?', artifacts: [],
  choices: { approve: false, reject: false, pick: ['Ship this week', 'Wait for index'] }, commentRequired: false, blocking: true, expiresAt: null, createdAt: new Date(Date.now() - 60_000).toISOString(),
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'PM Roboshop', provider: 'claude', group: 'Lead', projectId: 'rb', projectName: 'Roboshop', runId: null, nodeId: null, cwd: '/r', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})
let decide: ReturnType<typeof vi.fn>
beforeEach(() => {
  decide = vi.fn(async (p: { choice: string; pick?: string; comment?: string }) => ({ ok: true as const, card: card({ state: p.choice === 'answer' ? 'answered' : 'picked' }) }))
  ;(window as unknown as { workspace: unknown }).workspace = { judge: { decide, viewed: vi.fn(async () => ({ card: null })) }, readTextFile: vi.fn(async () => ({ ok: true, text: '', size: 0 })) }
})
afterEach(() => cleanup())
const dialog = () => screen.getByRole('dialog', { name: /Judge:/ })
const box = () => screen.getByRole('textbox', { name: 'Answer or note' })

describe('343: a text answer on every card', () => {
  it('a pick-only card shows the box beside its choices; ↵ sends the text alone as the answer', async () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.change(box(), { target: { value: 'Use the gallery first and the index tomorrow.' } })
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }) })
    expect(decide).toHaveBeenCalledWith({ id: 'c343a', choice: 'answer', pick: undefined, comment: 'Use the gallery first and the index tomorrow.' })
    expect(await screen.findByText('Answered in text')).toBeInTheDocument()
  })

  it('⇧↵ is a new line, an empty box sends nothing, and Send does what ↵ does', async () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }) })
    expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull()
    fireEvent.change(box(), { target: { value: 'line one' } })
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true }) })
    expect(decide).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send answer' })) })
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ choice: 'answer', comment: 'line one' }))
  })

  it('a pick with text typed carries the text as its note', async () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.change(box(), { target: { value: 'but only after the hub is live' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Wait for index' })) })
    expect(decide).toHaveBeenCalledWith({ id: 'c343a', choice: 'pick', pick: 'Wait for index', comment: 'but only after the hub is live' })
  })

  it('T focuses the box; letters typed there never fire card keys; Esc leaves the box, then closes the card', () => {
    const onClose = vi.fn()
    render(<JudgeViewer card={card()} now={Date.now()} onClose={onClose} onOpenCard={() => {}} />)
    fireEvent.keyDown(dialog(), { key: 't' })
    expect(document.activeElement).toBe(box())
    fireEvent.keyDown(box(), { key: '1' })
    fireEvent.keyDown(box(), { key: 'z' })
    expect(decide).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'Zoomed picture' })).toBeNull()
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(box())
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('an approve/reject card has the box too; ↵ outside it still approves, with the note', async () => {
    render(<JudgeViewer card={card({ choices: { approve: true, reject: true, pick: [] } })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.change(box(), { target: { value: 'nice' } })
    await act(async () => { fireEvent.keyDown(dialog(), { key: 'Enter' }) })
    expect(decide).toHaveBeenCalledWith({ id: 'c343a', choice: 'approve', pick: undefined, comment: 'nice' })
  })

  it('a decided card has no box', () => {
    render(<JudgeViewer card={card({ state: 'answered', decision: { choice: 'answer', comment: 'later', decidedAt: new Date().toISOString(), source: 'viewer' } })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText('Answered in text')).toBeInTheDocument()
  })

  it('model: ↵ in the idle box answers only with text; the outcome and deck summary name it', () => {
    const c = card()
    expect(cardKey(c, 'idle', { key: 'Enter', inComment: true, textTyped: true })).toEqual({ kind: 'decide', intent: { choice: 'answer' } })
    expect(cardKey(c, 'idle', { key: 'Enter', inComment: true, textTyped: false })).toEqual({ kind: 'none' })
    expect(cardKey(c, 'idle', { key: 'Enter', shiftKey: true, inComment: true, textTyped: true })).toEqual({ kind: 'none' })
    expect(cardKey(c, 'idle', { key: 'Escape', inComment: true })).toEqual({ kind: 'cancel-mode' })
    expect(cardKey(c, 'idle', { key: 't', inComment: false })).toEqual({ kind: 'focus-text' })
    expect(judgeOutcomeLabel(card({ state: 'answered' }))).toBe('Answered in text')
    expect(deckSummary(['answered', 'picked'])).toBe('2 decided · 1 picked · 1 answered in text')
  })
})

/**
 * 343 (founder, 6 Oct 19:05, via Lena: "every decide option presented by agents [must] also have the option of sending a
 * commentary / no pick with commentary"): one row per kind of decision card the viewer shows. On each: (a) the first choice
 * carries the typed text as its note; (b) the text alone is sent as the answer. The inline Needs-you item (Home's badge
 * pop-out) is covered in views/home/NeedsYouItem.test.tsx; the Work panel's Decide opens this viewer.
 */
describe('343: every decision surface takes a pick with a note, or the text alone', () => {
  const tile = { id: 'acct_a', label: 'Default Claude', email: 'new@example.com', plan: null, weekLeftPercent: 95, resetsAt: null, stale: false, agents: 3, signedInJustNow: true, signedInNowhere: false }
  const surfaces: Array<[string, Partial<JudgeCard>, string]> = [
    ['Approve / Reject (a picture)', { choices: { approve: true, reject: true, pick: [] }, artifacts: [{ kind: 'image', source: '/r/a.png', snapshot: '/ud/a.png', label: 'a.png' }] }, 'Approve'],
    ['pick-only', {}, 'Ship this week'],
    ['before / after slider approval', { choices: { approve: true, reject: true, pick: [] }, artifacts: [{ kind: 'pair', label: 'Header', before: { source: '/r/b.png', snapshot: '/ud/b.png' }, after: { source: '/r/a.png', snapshot: '/ud/a.png' } }] }, 'Approve'],
    ['document pair (options are the sides)', { choices: { approve: false, reject: false, pick: ['Ticket', 'Draft'] }, artifacts: [{ kind: 'pair', format: 'document', beforeLabel: 'Ticket', afterLabel: 'Draft', before: { source: '/r/t.md', snapshot: '/ud/t.md' }, after: { source: '/r/d.md', snapshot: '/ud/d.md' } } as never] }, 'Ticket'],
    ['a document (markdown) card', { choices: { approve: true, reject: true, pick: [] }, artifacts: [{ kind: 'markdown', source: '/r/PLAN.md', snapshot: '/ud/PLAN.md', label: 'PLAN.md' }] }, 'Approve'],
    ['a command approval (permission hook)', { choices: { approve: true, reject: true, pick: [] }, artifacts: [{ kind: 'command', command: 'npm test', tool: 'Bash', cwd: '/w/hw', intent: 'Run the tests' } as never] }, 'Allow (this time)'],
    ['an account (login) decision', { choices: { approve: false, reject: false, pick: ['Keep', 'Move back'] }, artifacts: [{ kind: 'accounts', from: { ...tile, id: 'acct_b', label: 'Claude MAX2', email: 'old@example.com' }, to: tile, fact: 'You signed in to new@example.com.' } as never] }, 'Keep'],
  ]

  it.each(surfaces)('%s: the first choice carries the note', async (_name, over, first) => {
    render(<JudgeViewer card={card(over)} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.change(box(), { target: { value: 'with a note' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: first })) })
    expect(decide).toHaveBeenCalledTimes(1)
    expect(decide.mock.calls[0][0]).toMatchObject({ id: 'c343a', comment: 'with a note', ...(first === 'Approve' || first === 'Allow (this time)' ? { choice: 'approve' } : { choice: 'pick', pick: first }) })
  })

  it.each(surfaces)('%s: the text alone is sent as the answer (↵), never as a choice', async (_name, over) => {
    render(<JudgeViewer card={card(over)} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.change(box(), { target: { value: 'neither, see my note' } })
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }) })
    expect(decide).toHaveBeenCalledTimes(1)
    expect(decide.mock.calls[0][0]).toEqual({ id: 'c343a', choice: 'answer', pick: undefined, comment: 'neither, see my note' })
  })
})
