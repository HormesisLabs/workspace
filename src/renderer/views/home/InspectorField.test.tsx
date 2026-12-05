import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InspectorField } from './InspectorField'

/** L8: Enter / blur commit, Esc reverts, ↑↓ ±1 and ⇧ ±10 commit at once, a mixed value is "—" and disabled. */
afterEach(cleanup)
describe('InspectorField', () => {
  it('Enter and blur commit a typed integer; Esc reverts; an unchanged or invalid value commits nothing', () => {
    const onCommit = vi.fn(); render(<InspectorField name="x" value={48} onCommit={onCommit} />)
    const box = screen.getByRole('textbox', { name: 'X (world units)' }) as HTMLInputElement
    expect(box.value).toBe('48')
    fireEvent.change(box, { target: { value: '60' } }); fireEvent.keyDown(box, { key: 'Enter' })
    expect(onCommit).toHaveBeenLastCalledWith(60)
    fireEvent.change(box, { target: { value: '72' } }); fireEvent.blur(box)
    expect(onCommit).toHaveBeenLastCalledWith(72)
    fireEvent.change(box, { target: { value: '99' } }); fireEvent.keyDown(box, { key: 'Escape' })
    expect(box.value).toBe('48'); expect(onCommit).toHaveBeenCalledTimes(2)
    fireEvent.change(box, { target: { value: 'abc' } }); fireEvent.blur(box)
    expect(box.value).toBe('48'); expect(onCommit).toHaveBeenCalledTimes(2)
  })
  it('↑ / ↓ step ±1, ⇧ ±10, and commit at once', () => {
    const onCommit = vi.fn(); render(<InspectorField name="y" value={100} onCommit={onCommit} />)
    const box = screen.getByRole('textbox', { name: 'Y (world units)' })
    fireEvent.keyDown(box, { key: 'ArrowUp' }); expect(onCommit).toHaveBeenLastCalledWith(101)
    fireEvent.keyDown(box, { key: 'ArrowDown', shiftKey: true }); expect(onCommit).toHaveBeenLastCalledWith(91) // steps from the shown 101
  })
  it('a mixed value shows "—" and is disabled', () => {
    render(<InspectorField name="w" value={NaN} onCommit={() => {}} />)
    const box = screen.getByRole('textbox', { name: 'W (world units)' }) as HTMLInputElement
    expect(box.value).toBe('—'); expect(box).toBeDisabled()
  })
})
