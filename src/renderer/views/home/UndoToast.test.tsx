import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { UNDO_TOAST_MS, UndoToast } from './UndoToast'

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('UndoToast', () => {
  it('leaves by itself after 5 s and Undo / Dismiss call the host', () => {
    vi.useFakeTimers()
    const onUndo = vi.fn(), onDismiss = vi.fn()
    render(<UndoToast message="Arranged 18 items in BirdBite" onUndo={onUndo} onDismiss={onDismiss} />)
    expect(screen.getByRole('status')).toHaveTextContent('Arranged 18 items in BirdBite')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(onUndo).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(UNDO_TOAST_MS - 10) })
    expect(onDismiss).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(20) })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
  it('pauses while hovered and resumes with the time it had left', () => {
    vi.useFakeTimers()
    const onDismiss = vi.fn()
    render(<UndoToast message="Arranged" onUndo={vi.fn()} onDismiss={onDismiss} />)
    act(() => { vi.advanceTimersByTime(3_000) })
    fireEvent.pointerEnter(screen.getByRole('status'))
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(onDismiss).not.toHaveBeenCalled()
    fireEvent.pointerLeave(screen.getByRole('status'))
    act(() => { vi.advanceTimersByTime(1_900) })
    expect(onDismiss).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(200) })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
