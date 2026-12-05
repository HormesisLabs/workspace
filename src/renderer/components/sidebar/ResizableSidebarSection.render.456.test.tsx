/** 456 s3 (c): the sidebar renders on every tab change, and the section's handle computed its aria range in render:
 *  maximum() queries every section and reads their rects (353 ms per 120 tab changes on the 2,061-tab rig). The range is
 *  measured when the section's own size inputs change and when the handle takes focus; a render with new children reads
 *  no layout. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ResizableSidebarSection } from './ResizableSidebarSection'

beforeEach(() => { localStorage.clear(); Object.defineProperty(window, 'innerWidth', { value: 1512, configurable: true, writable: true }) })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const section = (rows: number) => (
  <aside className="sidebar-type">
    <ResizableSidebarSection label="Projects" collapsed={false} onCollapsedChange={() => {}}>
      <nav className="sidebar-projects">{Array.from({ length: rows }, (_, i) => <div key={i}>row {i}</div>)}</nav>
    </ResizableSidebarSection>
  </aside>
)

it('a render with new children (a tab change) reads no layout; the aria range is there, and refreshed on focus', () => {
  const view = render(section(10))
  const handle = screen.getByRole('separator')
  expect(handle.getAttribute('aria-valuemax')).not.toBeNull()
  expect(handle.getAttribute('aria-valuenow')).not.toBeNull()

  const rects = vi.spyOn(Element.prototype, 'getClientRects')
  const box = vi.spyOn(Element.prototype, 'getBoundingClientRect')
  const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get')
  view.rerender(section(11))
  view.rerender(section(12))
  expect(rects.mock.calls.length + box.mock.calls.length + height.mock.calls.length, 'layout reads during render').toBe(0)

  // Focus measures again: a screen reader reads the range when the handle is focused.
  height.mockReturnValue(300)
  act(() => { fireEvent.focus(handle) })
  expect(handle.getAttribute('aria-valuenow')).toBe('300')
})
