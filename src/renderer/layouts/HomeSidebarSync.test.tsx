import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectTabTree, inspectInHome } from './WorkspaceLayout'
import { RecentAgents } from '../components/sidebar/RecentAgents'
import { HomeActivityMap } from '../views/HomeActivityMap'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useGraphSelection } from '../stores/graphSelection'
import { useHome, useInspectedPaneGuard, INSPECTED_PANE_GRACE_MS, type HomeTerminal } from '../lib/open-home'
import type { Domain } from '../../shared/types'
import type { SplitNode } from '../../shared/splitTree'

/**
 * WS-017 — while Home is open, the sidebar and Home's dock agree on ONE agent:
 * the pane in the dock. Reported as "in home I have an agent selected yet in
 * the project pane another appears selected".
 */

const TIER2_FILL = 'bg-[rgb(var(--bg-selected-weak))]'
const RAIL = 'bg-[rgb(var(--selection))]' // 424: the rail is the map ring's colour

const domain = (id: string, name: string) => ({ id, name, isActive: true }) as Domain
const agentLeaf = (id: string, sessionId = `${id}-s`) => ({ kind: 'leaf', id, sessionId, paneKind: 'claude' }) as SplitNode
function tab(id: string, domainId: string, title: string, extra: Partial<TerminalTab> = {}): TerminalTab {
  return { id, domainId, cwd: '/w', title, tree: agentLeaf(`${id}-p`), activePaneId: `${id}-p`, ...extra }
}
const inspectTab = (tabId: string, paneId = `${tabId}-p`): HomeTerminal => ({ tabId, paneId, title: tabId })

const tier1 = (c: HTMLElement) =>
  [...c.querySelectorAll<HTMLElement>('button')]
    .filter(b => [...b.querySelectorAll('span')].some(s => s.className.includes('w-[3px]') && s.className.includes(RAIL)))
    .map(b => b.getAttribute('data-tab-row') ?? b.getAttribute('data-recent-row'))
const tier2 = (c: HTMLElement) =>
  [...c.querySelectorAll<HTMLElement>('[data-tab-row]')].filter(b => b.className.includes(TIER2_FILL)).map(b => b.getAttribute('data-tab-row'))

function seed(tabs: TerminalTab[], activeTabByDomain: Record<string, string | null>) {
  const tabsByDomain: Record<string, string[]> = {}
  for (const t of tabs) (tabsByDomain[t.domainId!] ??= []).push(t.id)
  useTerminalStore.getState().hydrate({ tabs: Object.fromEntries(tabs.map(t => [t.id, t])), tabsByDomain, activeTabByDomain })
}

function renderTrees(onSelectProject = vi.fn(), billyActive = true) {
  return render(<>
    <ProjectTabTree domain={domain('d-billy', 'BirdBite')} isActiveProject={billyActive} onSelectProject={onSelectProject} />
    <ProjectTabTree domain={domain('d-robo', 'Roboshop')} isActiveProject={false} onSelectProject={onSelectProject} />
  </>)
}

beforeEach(() => {
  localStorage.clear()
  useGraphSelection.setState({ panes: {} })
  useHome.setState({ open: false, terminal: undefined })
  seed([
    tab('billy-1', 'd-billy', 'ingest'),
    tab('billy-2', 'd-billy', 'dedupe'),
    tab('robo-1', 'd-robo', 'scraper'),
    tab('robo-2', 'd-robo', 'reels'),
    tab('robo-shell', 'd-robo', 'zsh', { tree: { kind: 'leaf', id: 'robo-shell-p', sessionId: 'x', paneKind: 'shell' } as SplitNode, activePaneId: 'robo-shell-p' }),
  ], { 'd-billy': 'billy-2', 'd-robo': 'robo-2' })
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('sidebar selection while Home is open', () => {
  it('same project: the docked agent is the one selection, not the project’s last-active tab', () => {
    useHome.setState({ open: true, terminal: inspectTab('billy-1') })
    const { container } = renderTrees()
    expect(tier1(container)).toEqual(['billy-1'])
    expect(tier2(container)).toEqual([])
  })

  it('cross project: selection follows the dock into another project and nothing else looks selected', () => {
    useHome.setState({ open: true, terminal: inspectTab('robo-1') })
    const { container } = renderTrees()
    expect(tier1(container)).toEqual(['robo-1'])
    expect(tier2(container)).toEqual([])
  })

  it('no dock: no row is selected and no return hints compete with Home', () => {
    useHome.setState({ open: true, terminal: undefined })
    const { container } = renderTrees()
    expect(tier1(container)).toEqual([])
    expect(tier2(container)).toEqual([])
  })

  it('Home closed: the ordinary tiers come back', () => {
    useHome.setState({ open: false, terminal: inspectTab('robo-1') })
    const { container } = renderTrees()
    expect(tier1(container)).toEqual(['billy-2'])
    expect(tier2(container)).toEqual(['robo-2'])
  })

  it('split tab: the tab holding the docked pane is selected, whichever pane that is', () => {
    const split = tab('robo-split', 'd-robo', 'pair', {
      tree: { kind: 'branch', id: 'b', direction: 'right', a: agentLeaf('left'), b: agentLeaf('right') } as SplitNode,
      activePaneId: 'left',
    })
    seed([...Object.values(useTerminalStore.getState().tabs), split], { 'd-billy': 'billy-2', 'd-robo': 'robo-2' })
    useHome.setState({ open: true, terminal: { tabId: 'robo-split', paneId: 'right', title: 'right' } })
    const { container } = renderTrees()
    expect(tier1(container)).toEqual(['robo-split'])
    // Re-clicking that tab keeps the pane the user picked, not the tab's active one.
    fireEvent.click(container.querySelector('[data-tab-row="robo-split"]')!)
    expect(useHome.getState().terminal?.paneId).toBe('right')
  })

  it('collapsed group: the hidden row is not replaced by another selection', () => {
    const grouped = { ...tab('robo-1', 'd-robo', 'scraper'), group: 'Backend' }
    seed([...Object.values(useTerminalStore.getState().tabs).filter(t => t.id !== 'robo-1'), grouped], { 'd-billy': 'billy-2', 'd-robo': 'robo-2' })
    localStorage.setItem('hw.sidebar.groups.d-robo', JSON.stringify(['Backend']))
    useHome.setState({ open: true, terminal: inspectTab('robo-1') })
    const { container } = renderTrees()
    expect(container.querySelector('[data-tab-row="robo-1"]')).toBeNull()
    expect(tier1(container)).toEqual([])
    expect(tier2(container)).toEqual([])
    // The group still says it contains the selection, by weight alone.
    expect(screen.getByTitle('Backend').className).toContain('font-medium')
  })

  it('Recent marks the docked agent, not the project’s active tab', async () => {
    useHome.setState({ open: true, terminal: inspectTab('robo-1') })
    const w = window.workspace as unknown as Record<string, unknown>
    w.recentAgentTabs = vi.fn(async () => [
      { tabId: 'billy-2', domainId: 'd-billy', projectName: 'BirdBite', title: 'dedupe', lastInteractionAt: 2, sessionIds: ['a'] },
      { tabId: 'robo-1', domainId: 'd-robo', projectName: 'Roboshop', title: 'scraper', lastInteractionAt: 1, sessionIds: ['b'] },
    ])
    w.agentPanes = vi.fn(async () => [])
    w.tabs = { onChange: vi.fn(() => () => {}) }
    w.settings = { get: vi.fn(async () => ({ ui: {} })), setUi: vi.fn(async () => ({ ok: true })) }
    // WorkspaceLayout hands Recent the dock's tab while Home is open.
    const onOpen = vi.fn((row: { tabId: string }) => { inspectInHome(row.tabId) })
    const { container } = render(<RecentAgents domains={[]} activeTabId="robo-1" onOpen={onOpen} />)
    await screen.findByText('dedupe')
    expect(tier1(container)).toEqual(['robo-1'])
    fireEvent.click(container.querySelector('[data-recent-row="billy-2"]')!)
    expect(useHome.getState()).toMatchObject({ open: true, terminal: { tabId: 'billy-2', paneId: 'billy-2-p' } })
  })
})

describe('sidebar clicks while Home is open', () => {
  it('an agent row goes into the dock: Home stays, no navigation, no project switch', () => {
    useHome.setState({ open: true, terminal: inspectTab('billy-1') })
    const setActiveTab = vi.fn(async () => {})
    useTerminalStore.setState({ setActiveTab })
    const navigate = vi.fn()
    window.addEventListener('workspace-navigate', navigate)
    const onSelectProject = vi.fn()
    try {
      const { container } = renderTrees(onSelectProject, false)
      fireEvent.click(container.querySelector('[data-tab-row="robo-2"]')!)
      expect(useHome.getState()).toMatchObject({ open: true, terminal: { tabId: 'robo-2', paneId: 'robo-2-p', title: 'reels' } })
      expect(tier1(container)).toEqual(['robo-2'])
      expect(onSelectProject).not.toHaveBeenCalled()
      expect(setActiveTab).not.toHaveBeenCalled()
      expect(navigate).not.toHaveBeenCalled()
    } finally { window.removeEventListener('workspace-navigate', navigate) }
  })

  it('a shell row keeps ordinary navigation', () => {
    useHome.setState({ open: true, terminal: inspectTab('billy-1') })
    const setActiveTab = vi.fn(async () => {})
    useTerminalStore.setState({ setActiveTab })
    const onSelectProject = vi.fn()
    const { container } = renderTrees(onSelectProject, false)
    fireEvent.click(container.querySelector('[data-tab-row="robo-shell"]')!)
    expect(onSelectProject).toHaveBeenCalledWith(expect.objectContaining({ id: 'd-robo' }))
    expect(setActiveTab).toHaveBeenCalledWith('d-robo', 'robo-shell')
    expect(useHome.getState().terminal?.tabId).toBe('billy-1')
  })

  // 359 N1 (founder: "switching in projects to an agent should be the same, workspace view not terminal big view"):
  // was 'with Home closed, an agent row navigates as before'.
  it('with Home closed, an agent row opens Home with the agent docked; no project switch, no tab activation', () => {
    const setActiveTab = vi.fn(async () => {})
    useTerminalStore.setState({ setActiveTab })
    const onSelectProject = vi.fn()
    const { container } = renderTrees(onSelectProject)
    fireEvent.click(container.querySelector('[data-tab-row="robo-1"]')!)
    expect(useHome.getState()).toMatchObject({ open: true, terminal: { tabId: 'robo-1', paneId: 'robo-1-p' } })
    expect(setActiveTab).not.toHaveBeenCalled()
    expect(onSelectProject).not.toHaveBeenCalled()
  })

  it('with Home closed, a shell row still navigates to its tab', () => {
    const setActiveTab = vi.fn(async () => {})
    useTerminalStore.setState({ setActiveTab })
    const onSelectProject = vi.fn()
    const { container } = renderTrees(onSelectProject)
    fireEvent.click(container.querySelector('[data-tab-row="robo-shell"]')!)
    expect(setActiveTab).toHaveBeenCalledWith('d-robo', 'robo-shell')
    expect(useHome.getState()).toMatchObject({ open: false, terminal: undefined })
  })

  it('hover changes nothing', () => {
    useHome.setState({ open: true, terminal: inspectTab('billy-1') })
    const before = useHome.getState()
    const { container } = renderTrees()
    const row = container.querySelector('[data-tab-row="robo-2"]')!
    fireEvent.mouseEnter(row)
    fireEvent.mouseOver(row)
    fireEvent.mouseLeave(row)
    expect(useHome.getState()).toBe(before)
  })

  it('no feedback loop: re-selecting the docked agent does not notify subscribers', () => {
    useHome.setState({ open: true, terminal: inspectTab('robo-1') })
    const listener = vi.fn()
    const unsub = useHome.subscribe(listener)
    const { container } = renderTrees()
    fireEvent.click(container.querySelector('[data-tab-row="robo-1"]')!)
    useHome.getState().inspect({ ...inspectTab('robo-1'), title: 'robo-1' })
    expect(listener).not.toHaveBeenCalled()
    unsub()
  })
})

describe('the inspected pane is an identity, not a tab id or a PTY session', () => {
  it('restart (new sessionId, same paneId) keeps the dock and the selection untouched', () => {
    vi.useFakeTimers()
    useHome.setState({ open: true, terminal: inspectTab('robo-1') })
    const before = useHome.getState().terminal
    renderHook(() => useInspectedPaneGuard())
    const { container } = renderTrees()
    act(() => {
      const t = useTerminalStore.getState().tabs['robo-1']
      useTerminalStore.setState(s => ({ tabs: { ...s.tabs, 'robo-1': { ...t, tree: agentLeaf('robo-1-p', 'fresh-session') } } }))
    })
    act(() => { vi.advanceTimersByTime(INSPECTED_PANE_GRACE_MS * 2) })
    expect(useHome.getState().terminal).toBe(before)
    expect(tier1(container)).toEqual(['robo-1'])
  })

  it('a pane moved into another tab is followed at once', () => {
    useHome.setState({ open: true, terminal: inspectTab('robo-1') })
    renderHook(() => useInspectedPaneGuard())
    act(() => {
      const s = useTerminalStore.getState()
      const target = s.tabs['billy-1']
      useTerminalStore.setState({ tabs: { ...s.tabs,
        'robo-1': { ...s.tabs['robo-1'], tree: agentLeaf('other') },
        'billy-1': { ...target, tree: { kind: 'branch', id: 'b', direction: 'down', a: target.tree, b: agentLeaf('robo-1-p') } as SplitNode } } })
    })
    expect(useHome.getState().terminal).toMatchObject({ tabId: 'billy-1', paneId: 'robo-1-p' })
  })

  it('closing the inspected tab empties the dock — after the move grace, not on the gap', () => {
    vi.useFakeTimers()
    useHome.setState({ open: true, terminal: inspectTab('robo-1') })
    renderHook(() => useInspectedPaneGuard())
    act(() => { void useTerminalStore.getState().reconcileTab('robo-1', 'removed') })
    act(() => { vi.advanceTimersByTime(INSPECTED_PANE_GRACE_MS - 50) })
    expect(useHome.getState().terminal?.paneId).toBe('robo-1-p')
    act(() => { vi.advanceTimersByTime(100) })
    expect(useHome.getState()).toMatchObject({ open: true, terminal: undefined })
  })
})

describe('filtered Home', () => {
  it('a search that hides the docked agent from the map leaves the dock and the sidebar alone', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    try {
      useHome.setState({ open: true, terminal: inspectTab('robo-1') })
      const agents = ['robo-1', 'billy-1'].map(id => ({ sessionId: `${id}-s`, paneId: `${id}-p`, tabId: id, title: id, projectId: id.startsWith('robo') ? 'd-robo' : 'd-billy', state: 'working' as const }))
      const onInspect = (a?: { paneId?: string; tabId?: string; title: string }) => {
        if (a?.paneId && a.tabId) useHome.getState().inspect({ paneId: a.paneId, tabId: a.tabId, title: a.title })
        else useHome.getState().inspect(undefined)
      }
      const props = { runs: [], receipts: [], agents, onInspect, onAgent: vi.fn(), onRun: vi.fn() }
      const map = render(<HomeActivityMap {...props} query="" selectedPaneId="robo-1-p" />)
      map.rerender(<HomeActivityMap {...props} query="billy" selectedPaneId="robo-1-p" />)
      expect(useHome.getState().terminal?.paneId).toBe('robo-1-p')
      const { container } = renderTrees()
      expect(tier1(container)).toEqual(['robo-1'])
    } finally { vi.unstubAllGlobals() }
  })
})
