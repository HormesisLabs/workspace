import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HomeDockHeader } from './HomeDockHeader'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useHome } from '../lib/open-home'

let resized: () => void
function setup() {
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb } observe() {} disconnect() {} })
  const row: TerminalTab = { id: 't', domainId: null, cwd: '/synthetic', title: 'provider', activePaneId: 'p', tree: { kind: 'leaf', id: 'p', sessionId: 's', paneKind: 'claude', userTitle: 'Stable name' } }
  useTerminalStore.getState().hydrate({ tabs: { t: row }, tabsByDomain: { '': ['t'] }, activeTabByDomain: {} })
  useHome.setState({ open: true, terminal: undefined })
  const terminal = { tabId: 't', paneId: 'p', title: 'Stable name' }
  const view = render(<HomeDockHeader terminal={terminal} />)
  const width = vi.fn(() => 900)
  Object.defineProperty(view.container.querySelector('header')!, 'clientWidth', { configurable: true, get: width })
  return { view, terminal, width }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('does not synchronously remeasure the dock for unrelated tab churn or parent renders', () => {
  const { view, terminal, width } = setup()
  for (let i = 0; i < 40; i++) {
    act(() => { const state = useTerminalStore.getState(); useTerminalStore.setState({ tabs: { ...state.tabs, t: { ...state.tabs.t, title: `OSC title ${i}` } } }) })
    view.rerender(<HomeDockHeader terminal={{ ...terminal }} />)
  }
  expect(width).not.toHaveBeenCalled()
})

it('remeasures when the shown name changes and when the observer reports a resize', () => {
  const { width } = setup()
  act(() => { const state = useTerminalStore.getState(), tab = state.tabs.t; useTerminalStore.setState({ tabs: { ...state.tabs, t: { ...tab, tree: { ...tab.tree, userTitle: 'A longer actual name' } as typeof tab.tree } } }) })
  expect(width).toHaveBeenCalled()
  width.mockClear()
  act(() => resized())
  expect(width).toHaveBeenCalledTimes(1)
})
