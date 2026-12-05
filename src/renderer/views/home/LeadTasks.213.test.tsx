/** 213 E (founder: "how can I expand the tasks?"). The card never grows (§4); the list opens in Work, filtered to this
 *  card's tasks, from the header count in every form and from `+N more` — and each says so in its tooltip (§32.6: "a count
 *  that doesn't open" is a bug). Before: the collapsed header was a number that did nothing, and `+N more` selected one row. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HomeTaskRow } from '../home-task-rows'
import { LeadTasks } from './LeadTasks'

afterEach(cleanup)
const row = (i: number, state: HomeTaskRow['state'] = 'In review'): HomeTaskRow => ({
  id: `delivery:r${i}`, workRowIds: [`delivery:r${i}`], title: `Verify lane ${i}`, state, glyph: state === 'Done today' ? 'done' : 'review',
  direction: state === 'Done today' ? 'in' : 'out', hostPaneId: 'pm', assignees: [], orderKey: i,
})
const rows = [...Array.from({ length: 11 }, (_, i) => row(i)), ...Array.from({ length: 30 }, (_, i) => row(11 + i, 'Done today'))]

describe('LeadTasks opens the whole list in Work (213 E)', () => {
  for (const mode of ['count', 'rows'] as const) it(`${mode}: the header opens it, by click and by keyboard, with a tooltip`, () => {
    const onShowAll = vi.fn()
    render(<LeadTasks rows={rows} mode={mode} shown={mode === 'rows' ? 3 : 0} agents={[]} now={0} hostName="Lena T." onShowAll={onShowAll} />)
    const head = screen.getByRole('button', { name: "Open Lena T.'s 41 tasks in Work" })
    expect(head.getAttribute('title')).toBe("Open Lena T.'s 41 tasks in Work")
    fireEvent.click(head)
    fireEvent.keyDown(head, { key: 'Enter' })
    expect(onShowAll).toHaveBeenCalledTimes(2)
    expect(onShowAll.mock.calls[0][0]).toHaveLength(41)
  })

  it('+N more opens the same filtered list, and its tooltip says where', () => {
    const onShowAll = vi.fn()
    render(<LeadTasks rows={rows} mode="rows" shown={3} agents={[]} now={0} hostName="Lena T." onShowAll={onShowAll} />)
    const more = screen.getByRole('button', { name: 'Show the 38 remaining tasks' })
    expect(more.getAttribute('title')).toBe("Open Lena T.'s 41 tasks in Work, filtered to this card")
    fireEvent.click(more)
    expect(onShowAll).toHaveBeenCalledWith(rows)
  })

  it('the chip opens it too', () => {
    const onShowAll = vi.fn()
    const { container } = render(<LeadTasks rows={rows} mode="chip" shown={0} agents={[]} now={0} onShowAll={onShowAll} />)
    fireEvent.click(container.querySelector('.home-tasks-chip')!)
    expect(onShowAll).toHaveBeenCalledTimes(1)
  })

  it('the count is OPEN work; today\'s closed ones are named beside it (213 B)', () => {
    const { container } = render(<LeadTasks rows={rows} mode="count" shown={0} agents={[]} now={0} onShowAll={vi.fn()} />)
    expect(container.querySelector('.home-tasks-count')!.textContent).toBe('11')
    expect(container.querySelector('.home-tasks-done')!.textContent).toBe('· 30 done')
  })
})
