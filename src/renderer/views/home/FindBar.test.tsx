import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { FindBar, FIND_RESULTS_ROWS, type FindBarHandle } from './FindBar'
import { kbd } from '../../lib/platform'

afterEach(cleanup)

describe('FindBar', () => {
  it('shows the count, ↵ / ⇧↵ / ↑ / ↓ step, Esc clears through the host, and the handle focuses the field', () => {
    const onQuery = vi.fn(), onStep = vi.fn(), onClear = vi.fn(), ref = createRef<FindBarHandle>()
    const r = render(<FindBar ref={ref} query="" onQuery={onQuery} matches={0} current={-1} onStep={onStep} onClear={onClear} />)
    expect(screen.getByText(kbd('⌘F'))).toBeInTheDocument()
    const input = screen.getByLabelText('Search Home')
    fireEvent.change(input, { target: { value: 'nora' } })
    expect(onQuery).toHaveBeenCalledWith('nora')
    // 477 §1.6: before the first ↵ the count alone; after it, the index of the match on screen.
    r.rerender(<FindBar ref={ref} query="nora" onQuery={onQuery} matches={3} current={-1} onStep={onStep} onClear={onClear} />)
    expect(screen.getByText('3 · ↵')).toBeInTheDocument()
    r.rerender(<FindBar ref={ref} query="nora" onQuery={onQuery} matches={3} current={1} onStep={onStep} onClear={onClear} />)
    expect(screen.getByText('2 of 3 · ↵')).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(onStep.mock.calls.map(c => c[0])).toEqual([1, -1, 1, -1])
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClear).toHaveBeenCalledTimes(1)
    r.rerender(<FindBar ref={ref} query="zzz" onQuery={onQuery} matches={0} current={-1} onStep={onStep} onClear={onClear} />)
    expect(screen.getByText('No match')).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onStep).toHaveBeenCalledTimes(4)
    ref.current!.focus()
    expect(document.activeElement).toBe(input)
  })

  it('the results list (477 §1.9): shown while the field has focus, at most 8 rows around the current one, a row picks', () => {
    const onPick = vi.fn()
    const results = Array.from({ length: 12 }, (_, i) => ({ key: `k${i}`, name: `Agent ${i}`, where: 'Project 2 › Ops', ...(i === 11 ? { held: 'in “+6 more”' } : {}) }))
    const r = render(<FindBar query="agent" onQuery={vi.fn()} matches={12} current={-1} onStep={vi.fn()} onClear={vi.fn()} results={results} onPick={onPick} />)
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.focus(screen.getByLabelText('Search Home'))
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(Array.from({ length: FIND_RESULTS_ROWS }, (_, i) => `${i + 1}Agent ${i}Project 2 › Ops`))
    r.rerender(<FindBar query="agent" onQuery={vi.fn()} matches={12} current={11} onStep={vi.fn()} onClear={vi.fn()} results={results} onPick={onPick} />)
    const rows = screen.getAllByRole('option')
    expect(rows).toHaveLength(FIND_RESULTS_ROWS)
    expect(rows.at(-1)).toHaveAttribute('aria-selected', 'true')
    expect(rows.at(-1)!.textContent).toBe('12Agent 11Project 2 › Ops · in “+6 more”')
    fireEvent.click(rows[0])
    expect(onPick).toHaveBeenCalledWith('k4')
    fireEvent.blur(screen.getByLabelText('Search Home'))
    expect(screen.queryByRole('listbox')).toBeNull()
  })
})
