import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NeedsYouItem } from './NeedsYouItem'
import { judgeItemData, needsYouMeta } from './needs-you-data'
import type { HumanAction } from './human-actions'

afterEach(cleanup)
const item = (over: Partial<HumanAction> = {}): HumanAction => ({ id: 'i', kind: 'approval', paneId: 'nora', owner: 'Nora', text: 'Nora needs approval', verb: 'Approve in pane', projectKey: 'bb', groupKey: 'bb::Backend', ...over })

describe('Needs-you item (sheet shape)', () => {
  it('shows headline, age, project · group, and opens the pane to answer a native prompt', () => {
    const onPrimary = vi.fn()
    render(<NeedsYouItem item={item()} age="2 min" meta="BirdBite · Backend" onPrimary={onPrimary} onOpen={vi.fn()} />)
    expect(screen.getByText('Nora needs approval')).toBeInTheDocument()
    expect(screen.getByText('BirdBite · Backend')).toBeInTheDocument()
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Approve in pane'])
    fireEvent.click(screen.getByRole('button', { name: 'Approve in pane' }))
    expect(onPrimary).toHaveBeenCalled()
  })
  it('renders a judge card as the same item: thumbnail, Approve, Reject with a comment, Open', async () => {
    const decide = vi.fn(async () => ({ ok: true as const }))
    const onOpen = vi.fn()
    const judge = judgeItemData({ judgeCardId: 'c1' }, [{ judge: { cardId: 'c1', thumbnail: '/ud/judge/c1/01-after.png', choices: ['Approve', 'Reject'] } }], decide)!
    render(<NeedsYouItem item={item({ kind: 'decision', judgeCardId: 'c1', text: 'Ada needs a decision: Approve the new export menu?' })} judge={judge} onOpen={onOpen} />)
    expect(document.querySelector('.needs-you-thumbs img')).toHaveAttribute('src', 'hw-file://local/ud/judge/c1/01-after.png')
    expect(document.querySelector('.needs-you-item')).toHaveAttribute('data-kind', 'decision')
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Approve', 'Reject', 'Reply', 'Open'])
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment for Nora' }), { target: { value: 'Too dense' } })
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Reject', 'Cancel'])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reject' })) })
    expect(decide).toHaveBeenCalledWith({ id: 'c1', choice: 'reject', comment: 'Too dense' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Approve' })) })
    expect(decide).toHaveBeenLastCalledWith({ id: 'c1', choice: 'approve', comment: 'Too dense' })
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(onOpen).toHaveBeenCalled()
  })
  it('343 (founder, 6 Oct): Reply on an approve/reject item answers in text alone (↵ sends, ⇧↵ is a new line) or approves with the text as its note', async () => {
    const decide = vi.fn(async () => ({ ok: true as const }))
    const judge = judgeItemData({ judgeCardId: 'c1' }, [{ judge: { cardId: 'c1', choices: ['Approve', 'Reject'] } }], decide)!
    render(<NeedsYouItem item={item({ kind: 'decision', judgeCardId: 'c1' })} judge={judge} onOpen={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
    const box = screen.getByRole('textbox', { name: 'Answer Nora' })
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Send', 'Approve', 'Cancel'])
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    fireEvent.change(box, { target: { value: 'Ship Venus first,' } })
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    expect(decide).not.toHaveBeenCalled()
    fireEvent.change(box, { target: { value: 'Ship Venus first,\nMercur after the 20th.' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(decide).toHaveBeenCalledWith({ id: 'c1', choice: 'answer', comment: 'Ship Venus first,\nMercur after the 20th.' })
    // the same box approves with the text as its note
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer Nora' }), { target: { value: 'nice, ship it' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Approve' })) })
    expect(decide).toHaveBeenLastCalledWith({ id: 'c1', choice: 'approve', comment: 'nice, ship it' })
  })
  it('343: a pick-only item (no Approve, no Reject inline) still takes a text answer; picking with a note happens on the card (Open)', async () => {
    const decide = vi.fn(async () => ({ ok: true as const }))
    const judge = judgeItemData({ judgeCardId: 'c2' }, [{ judge: { cardId: 'c2', choices: ['Ship this week', 'Wait for index'] } }], decide)!
    render(<NeedsYouItem item={item({ kind: 'decision', judgeCardId: 'c2' })} judge={judge} onOpen={vi.fn()} />)
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Reply', 'Open'])
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Send', 'Cancel'])
    const box = screen.getByRole('textbox', { name: 'Answer Nora' })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(decide).not.toHaveBeenCalled() // an empty answer is never sent
    fireEvent.change(box, { target: { value: 'neither: wait for the hub page' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })) })
    expect(decide).toHaveBeenCalledWith({ id: 'c2', choice: 'answer', comment: 'neither: wait for the hub page' })
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Answer Nora' }), { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()
  })
  it('says plainly when a decision could not be sent, and keeps the item', async () => {
    const judge = judgeItemData({ judgeCardId: 'c1' }, [], async () => ({ ok: false as const, error: 'A comment is required to reject' }))!
    render(<NeedsYouItem item={item({ kind: 'decision', judgeCardId: 'c1' })} judge={judge} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Approve' })) })
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't send the decision. A comment is required to reject")
  })
  it('holds open the run and still offers the agent', () => {
    render(<NeedsYouItem item={item({ kind: 'hold', text: 'Release contracts is waiting for your sign-off at Sign off' })} onPrimary={vi.fn()} onOpen={vi.fn()} />)
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Open run', 'Open'])
  })
  it('builds the meta line from names, with glossary words for missing parts', () => {
    const names = (k: string) => ({ bb: 'BirdBite' } as Record<string, string>)[k]
    expect(needsYouMeta({ projectKey: 'bb', groupKey: 'bb::Backend' }, names)).toBe('BirdBite · Backend')
    expect(needsYouMeta({ projectKey: 'bb', groupKey: 'bb::Ungrouped' }, names)).toBe('BirdBite · Other agents')
    expect(needsYouMeta({ projectKey: 'Unassigned' }, names)).toBe('No project')
  })
})
