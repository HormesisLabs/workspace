import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Domain } from '../shared/types'
import type { SplitNode } from '../shared/splitTree'

/**
 * founder.136 — "We should always start with home as default when the app is
 * starting". Boots the REAL App (restore sequence) around the REAL
 * WorkspaceLayout and stores; only the terminal grid, preview panel, agents
 * pill and the panel library (no layout engine in happy-dom) are stubbed. The
 * grid stub reports whether it is visible, which is what "no terminal is
 * stolen" means on screen.
 */

vi.mock('./components/terminal/TerminalGrid', () => ({
  TerminalGrid: (p: { visible?: boolean; domain: { id: string } }) => <div data-testid="grid" data-visible={String(p.visible)} data-domain={p.domain.id} />,
}))
vi.mock('./components/terminal/PreviewPanel', () => ({ PreviewPanel: () => null }))
vi.mock('./components/shared/ActiveAgentsPill', () => ({ ActiveAgentsPill: () => null, useAgentCounts: () => ({ total: 0, workspace: 0, external: 0, firstScanDone: true }) }))
vi.mock('./lib/perf-probe', () => ({ startPerfProbe: () => () => {} }))
vi.mock('react-resizable-panels', async () => {
  const React = await import('react')
  const Panel = React.forwardRef((p: { children?: React.ReactNode }, ref) => {
    React.useImperativeHandle(ref, () => ({ isCollapsed: () => false, expand() {}, collapse() {}, resize() {}, getSize: () => 30 }))
    return <div>{p.children}</div>
  })
  return { Panel, PanelGroup: (p: { children?: React.ReactNode }) => <div>{p.children}</div>, PanelResizeHandle: () => <div /> }
})

/** window.workspace: every call resolves, `on*` subscriptions return an
 *  unsubscribe, and every call is recorded; `data` supplies the answers. */
function workspaceApi(data: Record<string, (...args: never[]) => unknown>, calls: Array<[string, unknown[]]>, path: string[] = []): unknown {
  return new Proxy(() => {}, {
    get: (_t, p) => (p === 'then' || typeof p === 'symbol' ? undefined : workspaceApi(data, calls, [...path, p])),
    apply: (_t, _this, args) => {
      const key = path.join('.')
      if (/^on[A-Z]/.test(path[path.length - 1] ?? '')) { data[key]?.(...(args as never[])); return () => {} }
      calls.push([key, args])
      return Promise.resolve(data[key]?.(...(args as never[])))
    },
  })
}

const { App } = await import('./App')
const { useHome } = await import('./lib/open-home')
const { useTerminalStore } = await import('./stores/terminalStore')
const { useNavigationHistory } = await import('./stores/navigationHistory')
const { emptyStack } = await import('./lib/visit-stack')
type TerminalTab = import('./stores/terminalStore').TerminalTab

const leaf = (id: string, paneKind: string) => ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind }) as SplitNode
const tab = (id: string, domainId: string, title: string, paneKind = 'claude'): TerminalTab =>
  ({ id, domainId, cwd: '/w', title, tree: leaf(`${id}-p`, paneKind), activePaneId: `${id}-p` })

const ROBO = { id: 'd-robo', name: 'Roboshop', isActive: true, projectPath: '/robo' } as Domain
const BILLY = { id: 'd-billy', name: 'BirdBite', isActive: true, projectPath: '/billy' } as Domain

let calls: Array<[string, unknown[]]>
/** main's WINDOW_REQUEST_NAVIGATE, i.e. an agent's workspace.layout.activateTab. */
let requestNavigate: (payload: { domainId?: string; tabId?: string; navigationId?: string }) => void
const called = (key: string) => calls.filter(([k]) => k === key)

beforeEach(() => {
  localStorage.clear()
  calls = []
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  // A fresh launch: nothing carried over from another test's navigation.
  useHome.setState(useHome.getInitialState(), true)
  useNavigationHistory.setState({ stack: emptyStack() })
  useTerminalStore.getState().hydrate({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} })
  const tabs = [tab('robo-agent', 'd-robo', 'robo lead'), tab('robo-shell', 'd-robo', 'robo zsh', 'shell'), tab('billy-agent', 'd-billy', 'billy worker')]
  const tabsByDomain: Record<string, string[]> = {}
  for (const t of tabs) (tabsByDomain[t.domainId!] ??= []).push(t.id)
  ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({
    listDomains: () => [ROBO, BILLY],
    // The user was last on Roboshop, looking at its shell tab.
    'settings.get': () => ({ session: { lastFocusedDomainId: 'd-robo' }, ui: {} }),
    'tabs.snapshot': () => ({ tabs: Object.fromEntries(tabs.map(t => [t.id, t])), tabsByDomain, activeTabByDomain: { 'd-robo': 'robo-shell', 'd-billy': 'billy-agent' } }),
    'tabs.get': ((id: string) => useTerminalStore.getState().tabs[id] ?? null) as never,
    agentPanes: () => [],
    agentInteractions: () => [],
    recentAgentTabs: () => [],
    onRequestNavigate: ((cb: typeof requestNavigate) => { requestNavigate = cb }) as never,
  }, calls)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function launch() {
  const view = render(<App />)
  await screen.findByTestId('grid')
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  return view
}
const grid = () => screen.getByTestId('grid')

it('starts on Home: the store opens by default', () => {
  expect(useHome.getInitialState().open).toBe(true)
})

it('561b: explicit agent navigation opens a collapsed group and reveals its tab, including repeat activation', async () => {
  localStorage.setItem('hw.sidebar.groups.d-billy', JSON.stringify(['Research']))
  await launch()
  const t = useTerminalStore.getState().tabs['billy-agent']
  act(() => useTerminalStore.setState(s => ({ tabs: { ...s.tabs, [t.id]: { ...t, group: 'Research' } } })))
  const scroll = vi.fn()
  Element.prototype.scrollIntoView = scroll
  await act(async () => requestNavigate({ domainId: 'd-billy', tabId: t.id, navigationId: 'nav-561b' }))
  await waitFor(() => expect(localStorage.getItem('hw.sidebar.groups.d-billy')).toBe('[]'))
  await waitFor(() => expect(document.querySelector('[data-tab-row="billy-agent"]')).not.toBeNull())
  await waitFor(() => expect(scroll).toHaveBeenCalled())
  await waitFor(() => expect(called('reportNavigationResult')).toContainEqual(['reportNavigationResult', ['nav-561b', { ok: true, reason: undefined }]]))
  scroll.mockClear()
  await act(async () => requestNavigate({ domainId: 'd-billy', tabId: t.id }))
  await waitFor(() => expect(scroll).toHaveBeenCalled())
})

// 359 N1: an agent's switch to an AGENT docks it in Home (App.agent-switch.359.test.tsx); a shell keeps this refusal.
it('561b: reports why explicit activation of a shell cannot leave deliberately opened Home', async () => {
  await launch()
  act(() => useHome.setState({ open: true, bootDefault: false }))
  await act(async () => requestNavigate({ domainId: 'd-robo', tabId: 'robo-shell', navigationId: 'blocked-nav' }))
  expect(called('reportNavigationResult')).toContainEqual(['reportNavigationResult', ['blocked-nav', {
    ok: false, reason: 'Home is open by your choice. Leave Home, then try activating the tab again.',
  }]])
})

it('restores tabs behind Home at launch without navigating or showing a terminal', async () => {
  await launch()
  expect(useHome.getState().open).toBe(true)
  expect(grid()).toHaveAttribute('data-visible', 'false')
  // The restore landed exactly where it did before: project, active tab, history seed.
  expect(grid()).toHaveAttribute('data-domain', 'd-robo')
  expect(useTerminalStore.getState().activeTabByDomain['d-robo']).toBe('robo-shell')
  expect(Object.keys(useTerminalStore.getState().tabs)).toHaveLength(3)
  expect(useNavigationHistory.getState().stack.entries.map(e => e.tabId)).toEqual(['robo-shell'])
  // Nothing was focused on the way in.
  expect(called('tabs.setActiveTab')).toEqual([])
  expect(called('tabs.setActivePane')).toEqual([])
  expect(called('setLastFocusedProject')).toEqual([['setLastFocusedProject', ['d-robo']]])
})

it('leaving Home through the project returns to the tab restored as active', async () => {
  await launch()
  const projectRow = screen.getAllByText('Roboshop').map(n => n.closest('button')).find(Boolean)!
  fireEvent.click(projectRow)
  await waitFor(() => expect(useHome.getState().open).toBe(false))
  expect(grid()).toHaveAttribute('data-visible', 'true')
  expect(grid()).toHaveAttribute('data-domain', 'd-robo')
  expect(useTerminalStore.getState().activeTabByDomain['d-robo']).toBe('robo-shell')
})

it('leaving Home by clicking the restored tab lands on it', async () => {
  localStorage.setItem('hw.sidebar.expanded.d-robo', '1')
  await launch()
  fireEvent.click(document.querySelector<HTMLElement>('[data-tab-row="robo-shell"]')!)
  await waitFor(() => expect(useHome.getState().open).toBe(false))
  expect(grid()).toHaveAttribute('data-visible', 'true')
  expect(useTerminalStore.getState().activeTabByDomain['d-robo']).toBe('robo-shell')
})

it('a tab opened after startup still navigates normally', async () => {
  await launch()
  await act(async () => {
    window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: 'd-billy', tabId: 'billy-agent' } }))
    await new Promise(r => setTimeout(r, 20))
  })
  expect(useHome.getState().open).toBe(false)
  expect(grid()).toHaveAttribute('data-visible', 'true')
  expect(grid()).toHaveAttribute('data-domain', 'd-billy')
  expect(called('tabs.setActiveTab')).toEqual([['tabs.setActiveTab', ['d-billy', 'billy-agent', 'human']]])
  expect(useNavigationHistory.getState().stack.entries.map(e => e.tabId)).toEqual(['robo-shell', 'billy-agent'])
})

// 359 N1: an agent's switch to an AGENT stays on Home with the agent docked (App.agent-switch.359.test.tsx); a shell
// still leaves the startup Home for its tab.
it('an agent activateTab of a shell at launch leaves the startup Home and lands on the target', async () => {
  await launch()
  act(() => { useTerminalStore.getState().hydrate({ tabs: useTerminalStore.getState().tabs, tabsByDomain: { 'd-robo': ['robo-agent', 'robo-shell'], 'd-billy': ['billy-agent'] }, activeTabByDomain: { 'd-robo': 'robo-agent', 'd-billy': 'billy-agent' } }) })
  await act(async () => {
    requestNavigate({ domainId: 'd-robo', tabId: 'robo-shell' })
    await new Promise(r => setTimeout(r, 20))
  })
  expect(useHome.getState().open).toBe(false)
  expect(grid()).toHaveAttribute('data-visible', 'true')
  expect(grid()).toHaveAttribute('data-domain', 'd-robo')
  expect(useTerminalStore.getState().activeTabByDomain['d-robo']).toBe('robo-shell')
  expect(called('tabs.setActiveTab')).toEqual([['tabs.setActiveTab', ['d-robo', 'robo-shell', 'agent']]])
})

it('an agent activateTab does not pull the user out of a Home they opened (359: the agent is docked there)', async () => {
  await launch()
  // The user opens Home explicitly (the brand button / palette → openHome).
  act(() => useHome.getState().show())
  await act(async () => {
    requestNavigate({ domainId: 'd-billy', tabId: 'billy-agent' })
    await new Promise(r => setTimeout(r, 20))
  })
  expect(useHome.getState().open).toBe(true)
  expect(useHome.getState().terminal?.paneId).toBe('billy-agent-p')
  expect(grid()).toHaveAttribute('data-domain', 'd-robo')
  expect(called('tabs.setActiveTab')).toEqual([])
})

it('an agent activateTab respects Home reopened after the user left it', async () => {
  await launch()
  fireEvent.click(screen.getAllByText('Roboshop').map(n => n.closest('button')).find(Boolean)!)
  await waitFor(() => expect(useHome.getState().open).toBe(false))
  act(() => useHome.getState().show())
  await act(async () => {
    requestNavigate({ domainId: 'd-billy', tabId: 'billy-agent' })
    await new Promise(r => setTimeout(r, 20))
  })
  expect(useHome.getState().open).toBe(true)
  expect(called('tabs.setActiveTab')).toEqual([])
})

it('a notification click at launch stays on Home and inspects the agent in the dock', async () => {
  await launch()
  await act(async () => {
    window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: 'd-billy', tabId: 'billy-agent', paneId: 'billy-agent-p', origin: 'notification' } }))
    await new Promise(r => setTimeout(r, 20))
  })
  expect(useHome.getState().open).toBe(true)
  expect(useHome.getState().terminal?.paneId).toBe('billy-agent-p')
  expect(grid()).toHaveAttribute('data-domain', 'd-robo')
  expect(called('tabs.setActiveTab')).toEqual([])
})
