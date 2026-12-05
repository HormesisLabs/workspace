import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ResizableSidebarSection } from './ResizableSidebarSection'

beforeEach(() => { localStorage.clear(); Object.defineProperty(window, 'innerWidth', { value: 1512, configurable: true, writable: true }) })
afterEach(cleanup)
const mount = (collapsed = false, onCollapsedChange = vi.fn()) => render(<ResizableSidebarSection label="Projects" collapsed={collapsed} onCollapsedChange={onCollapsedChange}><header>Projects</header><nav className="sidebar-projects">Tree</nav></ResizableSidebarSection>)
it('persists keyboard changes per window width, restoring the previous width on return', () => {
  mount()
  const handle = screen.getByRole('separator')
  fireEvent.keyDown(handle, { key: 'ArrowDown' })
  expect(localStorage.getItem('workspace.sidebar.height.1512.Projects')).toBe('52')
  window.innerWidth = 1024; fireEvent(window, new Event('resize'))
  fireEvent.keyDown(handle, { key: 'ArrowDown' })
  fireEvent.keyDown(handle, { key: 'ArrowDown' })
  expect(localStorage.getItem('workspace.sidebar.height.1024.Projects')).toBe('68')
  window.innerWidth = 1512; fireEvent(window, new Event('resize'))
  expect(handle).toHaveAttribute('aria-valuenow', '52')
})
it('collapses to the header at the minimum, and reopens with a usable viewport', () => {
  const change = vi.fn(), view = mount(false, change)
  fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowUp' })
  expect(change).toHaveBeenCalledWith(true)
  view.rerender(<ResizableSidebarSection label="Projects" collapsed={false} onCollapsedChange={change}><header>Projects</header></ResizableSidebarSection>)
  expect(view.container.firstElementChild).toHaveStyle('--section-height: 24vh')
})
it('auto-fits to content height and ignores malformed saved values', () => {
  localStorage.setItem('workspace.sidebar.height.1512.Projects', 'Infinity')
  const view = mount()
  Object.defineProperty(view.container.querySelector('nav'), 'scrollHeight', { value: 120 })
  fireEvent.doubleClick(screen.getByRole('separator'))
  expect(localStorage.getItem('workspace.sidebar.height.1512.Projects')).toBe('156')
})
it('undoes and redoes a committed keyboard resize', () => {
  mount()
  const handle = screen.getByRole('separator')
  fireEvent.keyDown(handle, { key: 'ArrowDown' })
  fireEvent.keyDown(handle, { key: 'z', metaKey: true })
  expect(localStorage.getItem('workspace.sidebar.height.1512.Projects')).toBeNull()
  fireEvent.keyDown(handle, { key: 'z', metaKey: true, shiftKey: true })
  expect(localStorage.getItem('workspace.sidebar.height.1512.Projects')).toBe('52')
})
