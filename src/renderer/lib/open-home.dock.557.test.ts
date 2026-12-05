import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dockInHome, useHome } from './open-home'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import type { SplitNode } from '../utils/splitTree'

/** 557: the pane onboarding's "Start Claude" opened goes into Home's dock beside the map, as a card click puts it. */
const tab = (id: string, paneKind: string, title = 'My First Project • claude'): TerminalTab =>
  ({ id, domainId: 'd-first', cwd: '/w', title, tree: { kind: 'leaf', id: `${id}-p`, sessionId: `${id}-s`, paneKind } as SplitNode, activePaneId: `${id}-p` })

afterEach(() => { vi.useRealTimers() })
beforeEach(() => {
  useHome.setState(useHome.getInitialState(), true)
  useTerminalStore.getState().hydrate({ tabs: { t1: tab('t1', 'claude'), sh: tab('sh', 'shell', 'zsh') }, tabsByDomain: { 'd-first': ['t1', 'sh'] }, activeTabByDomain: { 'd-first': 't1' } })
})

describe('557 dockInHome', () => {
  it('Home open: the new agent pane is inspected in the dock, with a map reveal', () => {
    useHome.getState().show()
    const before = useHome.getState().inspectionRequest
    dockInHome('t1')
    expect(useHome.getState().terminal).toEqual({ tabId: 't1', paneId: 't1-p', title: 'My First Project • claude' })
    expect(useHome.getState().inspectionRequest).toBe(before + 1)
    expect(useHome.getState().open).toBe(true)
  })

  it('Home left meanwhile: nothing changes (the pane is already the active tab there)', () => {
    useHome.getState().hide()
    dockInHome('t1')
    expect(useHome.getState().terminal).toBeUndefined()
    expect(useHome.getState().open).toBe(false)
  })

  it('the tab arrives after the spawn returns (tabs.add is not optimistic): docked when it lands', () => {
    useHome.getState().show()
    dockInHome('t2')
    expect(useHome.getState().terminal).toBeUndefined()
    const { tabs } = useTerminalStore.getState()
    useTerminalStore.setState({ tabs: { ...tabs, t2: tab('t2', 'claude') } })
    expect(useHome.getState().terminal).toEqual({ tabId: 't2', paneId: 't2-p', title: 'My First Project • claude' })
  })

  it('Home left before the tab lands: nothing is docked later', () => {
    useHome.getState().show()
    dockInHome('t3')
    useHome.getState().hide()
    const { tabs } = useTerminalStore.getState()
    useTerminalStore.setState({ tabs: { ...tabs, t3: tab('t3', 'claude') } })
    expect(useHome.getState().terminal).toBeUndefined()
  })

  it('a tab that never lands: the wait ends at its limit', () => {
    vi.useFakeTimers()
    useHome.getState().show()
    dockInHome('never', 1_000)
    vi.advanceTimersByTime(1_000)
    const { tabs } = useTerminalStore.getState()
    useTerminalStore.setState({ tabs: { ...tabs, never: tab('never', 'claude') } })
    expect(useHome.getState().terminal).toBeUndefined()
  })

  it('a shell tab or an unknown tab never goes into the dock', () => {
    useHome.getState().show()
    dockInHome('sh')
    dockInHome('gone', 0)
    expect(useHome.getState().terminal).toBeUndefined()
  })
})
