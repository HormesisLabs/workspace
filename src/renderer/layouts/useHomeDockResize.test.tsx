import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useHomeDockResize, HOME_DOCK_WIDTH_KEY } from './useHomeDockResize'

let available = 1000
let measure: () => void
function Dock({ open = true }: { open?: boolean }) {
  const resize = useHomeDockResize(open)
  return <main ref={resize.containerRef}>
    <div data-testid="terminal" style={{ width: resize.width, display: open ? undefined : 'none' }}>
      <textarea aria-label="Agent draft" />
      {open && <div {...resize.separatorProps} />}
    </div>
  </main>
}
beforeEach(() => {
  localStorage.clear()
  available = 1000
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: available }) as DOMRect)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { measure = callback }
    observe() {}
    disconnect() {}
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('Home terminal divider', () => {
  it('drags laterally, remembers width after reopening and preserves a draft DOM node', () => {
    const view = render(<Dock />)
    const draft = screen.getByRole('textbox')
    fireEvent.change(draft, { target: { value: 'Unsent agent instruction' } })
    fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 520 })
    fireEvent.mouseMove(window, { clientX: 400 })
    fireEvent.mouseUp(window)
    expect(screen.getByTestId('terminal')).toHaveStyle({ width: '600px' })
    expect(localStorage.getItem(HOME_DOCK_WIDTH_KEY)).toBe('600')
    view.rerender(<Dock open={false} />)
    view.rerender(<Dock />)
    expect(screen.getByRole('textbox')).toBe(draft)
    expect(draft).toHaveValue('Unsent agent instruction')
    view.unmount()
    render(<Dock />)
    expect(screen.getByTestId('terminal')).toHaveStyle({ width: '600px' })
  })

  it('keeps both sides usable and restores the preference after a temporary narrow layout', () => {
    localStorage.setItem(HOME_DOCK_WIDTH_KEY, '600')
    render(<Dock />)
    act(() => { available = 800; measure() })
    expect(screen.getByTestId('terminal')).toHaveStyle({ width: '480px' })
    act(() => { available = 500; measure() })
    expect(screen.getByTestId('terminal')).toHaveStyle({ width: '250px' })
    act(() => { available = 1000; measure() })
    expect(screen.getByTestId('terminal')).toHaveStyle({ width: '600px' })
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'End' })
    expect(screen.getByTestId('terminal')).toHaveStyle({ width: '680px' })
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'Home' })
    expect(screen.getByTestId('terminal')).toHaveStyle({ width: '320px' })
    fireEvent.doubleClick(screen.getByRole('separator'))
    expect(screen.getByTestId('terminal')).toHaveStyle({ width: '480px' })
    expect(localStorage.getItem(HOME_DOCK_WIDTH_KEY)).toBeNull()
  })

  it('cleans up an interrupted drag and ignores later movement', () => {
    document.body.style.cursor = 'default'
    const view = render(<Dock />)
    fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 520 })
    fireEvent.mouseMove(window, { clientX: 400 })
    view.rerender(<Dock open={false} />)
    expect(document.body.style.cursor).toBe('default')
    fireEvent.mouseMove(window, { clientX: 300 })
    expect(localStorage.getItem(HOME_DOCK_WIDTH_KEY)).toBe('600')
    expect(screen.getByTestId('terminal')).toHaveStyle({ width: '600px' })
    document.body.style.cursor = ''
  })
})
