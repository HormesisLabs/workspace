import { act, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Domain } from '../../../shared/types'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { TerminalGrid } from './TerminalGrid'

vi.mock('./TerminalPane', () => ({ TerminalPane: ({ paneId, userTitle }: { paneId: string; userTitle?: string }) => <span data-pane={paneId}>{userTitle}</span> }))
vi.mock('../../lib/agent-availability', () => ({ useAgentAvailable: () => true }))
vi.mock('../../lib/show-groups-in-strip', () => ({ useShowGroupsInTabStrip: () => false }))
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('unrelated project updates do not read tab-strip layout or recreate its observer', async () => {
  let observers = 0
  vi.stubGlobal('ResizeObserver', class {
    constructor() { observers++ }
    observe() {} disconnect() {} unobserve() {}
  })
  const tabs: Record<string, TerminalTab> = {}
  for (let i = 0; i < 1201; i++) tabs[`t${i}`] = {
    id: `t${i}`, domainId: i ? 'other' : 'shown', cwd: '/w', title: `Agent ${i}`, activePaneId: `p${i}`,
    tree: { kind: 'leaf', id: `p${i}`, sessionId: `s${i}`, paneKind: 'codex' },
  }
  useTerminalStore.getState().hydrate({ tabs, tabsByDomain: { shown: ['t0'], other: Object.keys(tabs).slice(1) }, activeTabByDomain: { shown: 't0' } })
  const view = render(<TerminalGrid domain={{ id: 'shown', name: 'Shown' } as Domain} />)
  await act(async () => {})
  const strip = view.container.querySelector('.tab-strip .scrollbar-none')!
  let reads = 0
  Object.defineProperty(strip, 'scrollWidth', { configurable: true, get: () => { reads++; return 500 } })
  Object.defineProperty(strip, 'clientWidth', { configurable: true, get: () => 400 })
  const before = observers
  for (let i = 0; i < 20; i++) act(() => {
    const state = useTerminalStore.getState()
    useTerminalStore.setState({ tabs: { ...state.tabs, t1200: { ...state.tabs.t1200,
      tree: { ...state.tabs.t1200.tree, userTitle: `Hidden update ${i}` } as TerminalTab['tree'] } } })
  })
  console.log(JSON.stringify({ agents: 1201, updates: 20, reads, newObservers: observers - before }))
  expect(view.container.querySelector('[data-pane="p1200"]')).toHaveTextContent('Hidden update 19')
  expect(reads).toBe(0)
  expect(observers).toBe(before)
  // A sweep can update this project's pane metadata without changing a tab's
  // title, icon or count. It must not force the next style/layout flush either.
  for (let i = 0; i < 20; i++) act(() => {
    const state = useTerminalStore.getState()
    useTerminalStore.setState({ tabs: { ...state.tabs, t0: { ...state.tabs.t0,
      tree: { ...state.tabs.t0.tree, lastWorkAt: i + 1 } as TerminalTab['tree'] } } })
  })
  expect(reads).toBe(0)
  act(() => {
    const state = useTerminalStore.getState()
    useTerminalStore.setState({ tabs: { ...state.tabs, t0: { ...state.tabs.t0, title: 'Changed shown title' } } })
  })
  expect(reads).toBe(1)
  expect(observers).toBe(before)
})
