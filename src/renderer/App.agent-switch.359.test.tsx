import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../shared/types'
import type { SplitNode } from '../shared/splitTree'

/**
 * 359 N1 — the founder (5 Dec): "switches to agents done by other agents should always be in the workspace view, not
 * directly tab view, also switching in projects to an agent should be the same (workspace view not terminal big view)
 * … with agent to the right as always".
 *
 * Boots the REAL App (restore, navigation handler, back/forward input) around the REAL WorkspaceLayout, sidebar and
 * Home dock; only the terminal grid, the preview panel, the agents pill and the panel library are stubbed (as in
 * App.home-default.test.tsx). "Docked right" is Home open with the agent in `useHome().terminal`; "the full tab view"
 * is Home closed with the grid visible.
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
// The stage's own view is not what these tests read (the stage store is); keep it out of happy-dom.
vi.mock('./components/surfaces/ComponentStage', async (orig) => ({ ...(await orig<typeof import('./components/surfaces/ComponentStage')>()), ComponentStage: () => null }))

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
const { useComponentStage } = await import('./components/surfaces/ComponentStage')
const { emptyStack } = await import('./lib/visit-stack')
type TerminalTab = import('./stores/terminalStore').TerminalTab

const leaf = (id: string, paneKind: string, extra: Record<string, unknown> = {}) => ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind, ...extra }) as SplitNode
const tab = (id: string, domainId: string, title: string, paneKind = 'claude', extra: Record<string, unknown> = {}): TerminalTab =>
  ({ id, domainId, cwd: '/w', title, tree: leaf(`${id}-p`, paneKind, extra), activePaneId: `${id}-p` })

const ROBO = { id: 'd-robo', name: 'Roboshop', isActive: true, projectPath: '/robo' } as Domain
const BILLY = { id: 'd-billy', name: 'BirdBite', isActive: true, projectPath: '/billy' } as Domain

let calls: Array<[string, unknown[]]>
/** main's WINDOW_REQUEST_NAVIGATE: an agent's activateTab, a graph or component it opens, a fleet it tiles. */
let requestNavigate: (payload: { domainId?: string; tabId?: string; paneId?: string; navigationId?: string }) => void
const called = (key: string) => calls.filter(([k]) => k === key)
const reported = (id: string) => called('reportNavigationResult').filter(([, a]) => a[0] === id).map(([, a]) => a[1])

beforeEach(() => {
  localStorage.clear()
  calls = []
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  useHome.setState(useHome.getInitialState(), true)
  useComponentStage.setState({ staged: null })
  useNavigationHistory.setState({ stack: emptyStack() })
  useTerminalStore.getState().hydrate({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} })
  const tabs = [
    tab('robo-agent', 'd-robo', 'robo lead'),
    tab('robo-shell', 'd-robo', 'robo zsh', 'shell'),
    tab('robo-view', 'd-robo', 'tracker', 'view', { viewKind: 'dynamic' }),
    tab('billy-agent', 'd-billy', 'billy worker'),
  ]
  const tabsByDomain: Record<string, string[]> = {}
  for (const t of tabs) (tabsByDomain[t.domainId!] ??= []).push(t.id)
  ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({
    listDomains: () => [ROBO, BILLY],
    'settings.get': () => ({ session: { lastFocusedDomainId: 'd-robo' }, ui: {} }),
    'tabs.snapshot': () => ({ tabs: Object.fromEntries(tabs.map(t => [t.id, t])), tabsByDomain, activeTabByDomain: { 'd-robo': 'robo-shell', 'd-billy': 'billy-agent' } }),
    'tabs.get': ((id: string) => useTerminalStore.getState().tabs[id] ?? null) as never,
    agentPanes: () => [],
    agentInteractions: () => [],
    recentAgentTabs: () => [],
    onRequestNavigate: ((cb: typeof requestNavigate) => { requestNavigate = cb }) as never,
  }, calls)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.querySelectorAll('[data-test-extra]').forEach(n => n.remove()) })

async function launch() {
  const view = render(<App />)
  await screen.findByTestId('grid')
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  return view
}
const grid = () => screen.getByTestId('grid')
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 30)) })
const docked = () => (useHome.getState().open ? useHome.getState().terminal?.paneId : undefined)

/** The human leaves Home for Roboshop's full tab view (its restored tab is the shell). */
async function inFullTabView() {
  fireEvent.click(screen.getAllByText('Roboshop').map(n => n.closest('button')).find(Boolean)!)
  await waitFor(() => expect(useHome.getState().open).toBe(false))
  expect(grid()).toHaveAttribute('data-visible', 'true')
  expect(grid()).toHaveAttribute('data-domain', 'd-robo')
  calls.length = 0
}
async function agentSwitch(payload: Parameters<typeof requestNavigate>[0]) {
  await act(async () => { requestNavigate(payload) })
  await settle()
}
const back = () => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', metaKey: true, altKey: true, bubbles: true })); await new Promise(r => setTimeout(r, 30)) })
/** Nothing an agent switch does may count as the human visiting a tab (Recent, boot revival order, the visit stack). */
function noTabVisit(stackBefore: string[]) {
  expect(called('tabs.setActiveTab')).toEqual([])
  expect(useNavigationHistory.getState().stack.entries.map(e => e.tabId)).toEqual(stackBefore)
}

describe('1. a switch to an agent made by another agent lands on Home, the agent docked right', () => {
  it('from the full tab view: Home opens first, the agent is docked, the project and its tab stay', async () => {
    await launch()
    await inFullTabView()
    const stack = useNavigationHistory.getState().stack.entries.map(e => e.tabId)
    await agentSwitch({ domainId: 'd-billy', tabId: 'billy-agent', navigationId: 'n-full' })
    expect(docked()).toBe('billy-agent-p')
    expect(grid()).toHaveAttribute('data-domain', 'd-robo')
    expect(useTerminalStore.getState().activeTabByDomain['d-robo']).toBe('robo-shell')
    noTabVisit(stack)
    expect(reported('n-full')).toEqual([{ ok: true, reason: undefined }])
  })

  it('at launch (the startup Home): stays on Home and docks the agent, never the full tab view', async () => {
    await launch()
    await agentSwitch({ domainId: 'd-billy', tabId: 'billy-agent', navigationId: 'n-boot' })
    expect(docked()).toBe('billy-agent-p')
    expect(grid()).toHaveAttribute('data-domain', 'd-robo')
    noTabVisit(['robo-shell'])
    expect(reported('n-boot')).toEqual([{ ok: true, reason: undefined }])
  })

  it('Home the human opened: the agent is docked instead of the switch being refused', async () => {
    await launch()
    await inFullTabView()
    act(() => useHome.getState().show())
    const stack = useNavigationHistory.getState().stack.entries.map(e => e.tabId)
    await agentSwitch({ domainId: 'd-billy', tabId: 'billy-agent', navigationId: 'n-chosen' })
    expect(docked()).toBe('billy-agent-p')
    noTabVisit(stack)
    expect(reported('n-chosen')).toEqual([{ ok: true, reason: undefined }])
  })

  it('a named pane (component renders, notices) docks that very agent pane', async () => {
    await launch()
    await inFullTabView()
    await agentSwitch({ domainId: 'd-robo', tabId: 'robo-agent', paneId: 'robo-agent-p' })
    expect(docked()).toBe('robo-agent-p')
    expect(called('tabs.setActiveTab')).toEqual([])
  })
})

describe('3. shell, view and preview panes', () => {
  it('a view pane goes to the map\'s stage, on Home', async () => {
    await launch()
    await inFullTabView()
    await agentSwitch({ domainId: 'd-robo', tabId: 'robo-view', navigationId: 'n-view' })
    expect(useHome.getState().open).toBe(true)
    expect(useComponentStage.getState().staged?.paneId).toBe('robo-view-p')
    expect(called('tabs.setActiveTab')).toEqual([])
    expect(reported('n-view')).toEqual([{ ok: true, reason: undefined }])
  })

  it('a shell keeps today\'s route: from the full tab view it opens the shell\'s tab', async () => {
    await launch()
    fireEvent.click(screen.getAllByText('BirdBite').map(n => n.closest('button')).find(Boolean)!)
    await waitFor(() => expect(useHome.getState().open).toBe(false))
    calls.length = 0
    await agentSwitch({ domainId: 'd-robo', tabId: 'robo-shell' })
    expect(useHome.getState().open).toBe(false)
    expect(grid()).toHaveAttribute('data-domain', 'd-robo')
    expect(called('tabs.setActiveTab')).toEqual([['tabs.setActiveTab', ['d-robo', 'robo-shell', 'agent']]])
  })

  it('a shell keeps today\'s route: Home the human opened is not left, and the agent is told why', async () => {
    await launch()
    act(() => useHome.getState().show())
    await agentSwitch({ domainId: 'd-robo', tabId: 'robo-shell', navigationId: 'n-shell' })
    expect(useHome.getState().open).toBe(true)
    expect(reported('n-shell')).toEqual([{ ok: false, reason: 'Home is open by your choice. Leave Home, then try activating the tab again.' }])
  })
})

describe('1. it never pulls the human away mid-gesture: it waits', () => {
  /** A terminal's input (xterm's helper textarea) inside the Home dock, focused and typed in. */
  function typeInDock() {
    const dock = document.querySelector('[data-home-dock]') ?? document.body
    const term = document.createElement('div'); term.className = 'xterm'; term.setAttribute('data-test-extra', '')
    const input = document.createElement('textarea'); input.className = 'xterm-helper-textarea'
    term.appendChild(input); dock.appendChild(term); input.focus()
    fireEvent.keyDown(input, { key: 'h' })
    return input
  }

  it('typing in the docked agent\'s composer: the dock keeps that agent until the human stops (leaves the field)', async () => {
    await launch()
    act(() => { useHome.getState().show(); useHome.getState().inspect({ tabId: 'robo-agent', paneId: 'robo-agent-p', title: 'robo lead' }) })
    const input = typeInDock()
    await agentSwitch({ domainId: 'd-billy', tabId: 'billy-agent', navigationId: 'n-typing' })
    expect(docked()).toBe('robo-agent-p')
    fireEvent.keyDown(input, { key: 'i' })
    await settle()
    expect(docked()).toBe('robo-agent-p')
    act(() => input.blur())
    await waitFor(() => expect(docked()).toBe('billy-agent-p'))
    expect(reported('n-typing')).toEqual([{ ok: true, reason: undefined }])
  })

  it('mid-drag on the map: nothing changes until the pointer is released', async () => {
    await launch()
    act(() => useHome.getState().show())
    const shell = document.createElement('div'); shell.className = 'home-map-shell'; shell.setAttribute('data-test-extra', '')
    document.body.appendChild(shell)
    fireEvent.pointerDown(shell, { button: 0, buttons: 1 })
    await agentSwitch({ domainId: 'd-billy', tabId: 'billy-agent' })
    expect(useHome.getState().terminal).toBeUndefined()
    fireEvent.pointerUp(shell, { button: 0 })
    await waitFor(() => expect(docked()).toBe('billy-agent-p'))
  })
})

describe('1. Back undoes the agent\'s switch', () => {
  it('from the full tab view: Back leaves the Home it opened and returns to the tab', async () => {
    await launch()
    await inFullTabView()
    await agentSwitch({ domainId: 'd-billy', tabId: 'billy-agent' })
    expect(docked()).toBe('billy-agent-p')
    await back()
    expect(useHome.getState().open).toBe(false)
    expect(grid()).toHaveAttribute('data-visible', 'true')
    expect(grid()).toHaveAttribute('data-domain', 'd-robo')
    expect(useTerminalStore.getState().activeTabByDomain['d-robo']).toBe('robo-shell')
  })

  it('on Home: Back puts the agent the human had docked back in the dock', async () => {
    await launch()
    act(() => { useHome.getState().show(); useHome.getState().inspect({ tabId: 'robo-agent', paneId: 'robo-agent-p', title: 'robo lead' }) })
    await agentSwitch({ domainId: 'd-billy', tabId: 'billy-agent' })
    expect(docked()).toBe('billy-agent-p')
    await back()
    expect(docked()).toBe('robo-agent-p')
  })
})

describe('2. clicking an agent in a project in the sidebar', () => {
  it('from the full tab view: Home opens with that agent docked; the full view stays one step away in the dock', async () => {
    localStorage.setItem('hw.sidebar.expanded.d-billy', '1')
    await launch()
    await inFullTabView()
    fireEvent.click(document.querySelector<HTMLElement>('[data-tab-row="billy-agent"]')!)
    await settle()
    expect(docked()).toBe('billy-agent-p')
    expect(called('tabs.setActiveTab')).toEqual([])
    // The dock's own control: the full terminal view of this agent.
    fireEvent.click(screen.getByRole('button', { name: /full view/i }))
    await settle()
    expect(useHome.getState().open).toBe(false)
    expect(grid()).toHaveAttribute('data-visible', 'true')
    expect(grid()).toHaveAttribute('data-domain', 'd-billy')
    expect(called('tabs.setActiveTab')).toEqual([['tabs.setActiveTab', ['d-billy', 'billy-agent', 'human']]])
  })

  it('Back after the click returns to the full tab view the human came from', async () => {
    localStorage.setItem('hw.sidebar.expanded.d-billy', '1')
    await launch()
    await inFullTabView()
    fireEvent.click(document.querySelector<HTMLElement>('[data-tab-row="billy-agent"]')!)
    await settle()
    expect(docked()).toBe('billy-agent-p')
    await back()
    expect(useHome.getState().open).toBe(false)
    expect(grid()).toHaveAttribute('data-domain', 'd-robo')
  })

  it('a sidebar badge that points at an agent docks it on Home too', async () => {
    const { navigateToPane } = await import('./components/sidebar/SidebarBadges')
    await launch()
    await inFullTabView()
    await act(async () => { navigateToPane('billy-agent-p') })
    await settle()
    expect(docked()).toBe('billy-agent-p')
    expect(called('tabs.setActiveTab')).toEqual([])
  })

  it('a shell row still opens its tab', async () => {
    localStorage.setItem('hw.sidebar.expanded.d-robo', '1')
    await launch()
    await inFullTabView()
    act(() => useHome.getState().show())
    fireEvent.click(document.querySelector<HTMLElement>('[data-tab-row="robo-shell"]')!)
    await waitFor(() => expect(useHome.getState().open).toBe(false))
    expect(grid()).toHaveAttribute('data-domain', 'd-robo')
  })
})
