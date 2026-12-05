import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../shared/types'
import type { SplitNode } from '../shared/splitTree'

/**
 * 359 N1 round 1 (review 359/VERDICT-N1-R1.md): sidebar search, a component on the stage, a waiting switch whose pane
 * closes. Setup from the reviewer's probes (359/N1-R1-review-probes.tsx); the stage here is the REAL ComponentStage.
 *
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

const stageOpen = () => document.querySelector('.component-stage[aria-modal="true"]')

/** The human picks a result in sidebar search (⌘K). */
async function pick(query: string, title: string) {
  fireEvent.keyDown(window, { key: 'k', metaKey: true })
  const search = await screen.findByPlaceholderText('Search projects, tabs, views…')
  fireEvent.change(search, { target: { value: query } })
  const row = [...document.querySelectorAll<HTMLButtonElement>('.cp-row')].find(r => r.textContent?.includes(title))!
  expect(row).toBeTruthy()
  fireEvent.click(row)
  await settle()
}

describe('R1 a: an agent picked through sidebar search (⌘K)', () => {

  it('from the full tab view: docks beside the map, no tab visit; the dock\'s ⤢ still opens its full view', async () => {
    await launch()
    await inFullTabView()
    const stack = useNavigationHistory.getState().stack.entries.map(e => e.tabId)
    await pick('billy worker', 'billy worker')
    expect(docked()).toBe('billy-agent-p')
    noTabVisit(stack)
    fireEvent.click(screen.getByRole('button', { name: /full view/i }))
    await settle()
    expect(useHome.getState().open).toBe(false)
    expect(grid()).toHaveAttribute('data-domain', 'd-billy')
    expect(called('tabs.setActiveTab')).toEqual([['tabs.setActiveTab', ['d-billy', 'billy-agent', 'human']]])
  })

  it('on Home: docks it there too', async () => {
    await launch()
    await pick('billy worker', 'billy worker')
    expect(docked()).toBe('billy-agent-p')
    expect(called('tabs.setActiveTab')).toEqual([])
  })

  it('a shell result keeps the tab route', async () => {
    await launch()
    await pick('robo zsh', 'robo zsh')
    await waitFor(() => expect(useHome.getState().open).toBe(false))
    expect(grid()).toHaveAttribute('data-domain', 'd-robo')
    expect(called('tabs.setActiveTab')).toContainEqual(['tabs.setActiveTab', ['d-robo', 'robo-shell', 'human']])
  })

  it('a view result keeps the tab route', async () => {
    await launch()
    await pick('tracker', 'tracker')
    await waitFor(() => expect(useHome.getState().open).toBe(false))
    expect(called('tabs.setActiveTab')).toContainEqual(['tabs.setActiveTab', ['d-robo', 'robo-view', 'human']])
  })
})

describe('R1 b: a switch to an agent while a component is on the stage', () => {
  it('closes the stage so the docked agent can be reached; Back puts the stage back', async () => {
    await launch()
    await agentSwitch({ tabId: 'robo-view' })
    expect(stageOpen()).toBeTruthy()
    await agentSwitch({ tabId: 'billy-agent', navigationId: 'from-stage' })
    expect(reported('from-stage')[0]).toMatchObject({ ok: true })
    expect(docked()).toBe('billy-agent-p')
    expect(stageOpen()).toBeNull()
    await back()
    expect(useComponentStage.getState().staged?.paneId).toBe('robo-view-p')
    expect(stageOpen()).toBeTruthy()
    expect(useHome.getState()).toMatchObject({ open: true, terminal: undefined })
  })

  it('the human\'s own dock (a sidebar agent row) closes it too, and Back restores it', async () => {
    localStorage.setItem('hw.sidebar.expanded.d-billy', '1')
    await launch()
    await agentSwitch({ tabId: 'robo-view' })
    expect(stageOpen()).toBeTruthy()
    await act(async () => { (await import('./layouts/WorkspaceLayout')).inspectInHome('billy-agent') })
    await settle()
    expect(docked()).toBe('billy-agent-p')
    expect(stageOpen()).toBeNull()
    await back()
    expect(stageOpen()).toBeTruthy()
  })
})

describe('R1 c: a waiting switch is planned again when it lands', () => {
  function pressMap() {
    const shell = document.createElement('div'); shell.className = 'home-map-shell'; shell.setAttribute('data-test-extra', '')
    document.body.appendChild(shell)
    fireEvent.pointerDown(shell, { button: 0, buttons: 1 })
    return () => fireEvent.pointerUp(shell, { button: 0 })
  }
  const closeTab = (id: string) => act(() => {
    const { [id]: _gone, ...rest } = useTerminalStore.getState().tabs
    useTerminalStore.setState({ tabs: rest })
  })

  it('its pane closed while the human held the map: nothing lands, no empty dock, the agent hears why', async () => {
    await launch()
    await inFullTabView()
    const release = pressMap()
    await agentSwitch({ tabId: 'billy-agent', navigationId: 'closed' })
    expect(reported('closed')).toHaveLength(0)
    await closeTab('billy-agent')
    release()
    await settle()
    expect(reported('closed')).toEqual([{ ok: false, reason: 'The pane closed before it could be shown.' }])
    expect(useHome.getState().open).toBe(false)
    expect(useHome.getState().terminal).toBeUndefined()
    expect(grid()).toHaveAttribute('data-domain', 'd-robo')
  })

  it('on Home: the dock keeps what it had', async () => {
    await launch()
    act(() => { useHome.getState().show(); useHome.getState().inspect({ tabId: 'robo-agent', paneId: 'robo-agent-p', title: 'robo lead' }) })
    const release = pressMap()
    await agentSwitch({ tabId: 'billy-agent', navigationId: 'closed-home' })
    await closeTab('billy-agent')
    release()
    await settle()
    expect(reported('closed-home')[0]).toMatchObject({ ok: false })
    expect(docked()).toBe('robo-agent-p')
  })
})

describe('R2: re-picking the agent already docked while a component is on the stage', () => {
  it('⌘K: the stage closes, the dock keeps the pane the human chose in a split, Back restores the stage', async () => {
    await launch()
    act(() => {
      const s = useTerminalStore.getState()
      const pair: TerminalTab = { id: 'pair', domainId: 'd-billy', cwd: '/w', title: 'billy pair', activePaneId: 'pair-a',
        tree: { kind: 'branch', id: 'br-pair', direction: 'right', a: leaf('pair-a', 'claude'), b: leaf('pair-b', 'claude') } as SplitNode }
      useTerminalStore.setState({ tabs: { ...s.tabs, pair }, tabsByDomain: { ...s.tabsByDomain, 'd-billy': [...(s.tabsByDomain['d-billy'] ?? []), 'pair'] } })
      useHome.getState().show()
      useHome.getState().inspect({ tabId: 'pair', paneId: 'pair-b', title: 'billy pair' })
    })
    await agentSwitch({ tabId: 'robo-view' })
    expect(stageOpen()).toBeTruthy()
    await pick('billy pair', 'billy pair')
    expect(stageOpen()).toBeNull()
    expect(docked()).toBe('pair-b')
    expect(called('tabs.setActiveTab')).toEqual([])
    await back()
    expect(stageOpen()).toBeTruthy()
    expect(docked()).toBe('pair-b')
  })

  it('its sidebar row: the same', async () => {
    localStorage.setItem('hw.sidebar.expanded.d-billy', '1')
    await launch()
    fireEvent.click(document.querySelector<HTMLElement>('[data-tab-row="billy-agent"]')!)
    await settle()
    expect(docked()).toBe('billy-agent-p')
    await agentSwitch({ tabId: 'robo-view' })
    expect(stageOpen()).toBeTruthy()
    fireEvent.click(document.querySelector<HTMLElement>('[data-tab-row="billy-agent"]')!)
    await settle()
    expect(stageOpen()).toBeNull()
    expect(docked()).toBe('billy-agent-p')
    await back()
    expect(stageOpen()).toBeTruthy()
    expect(docked()).toBe('billy-agent-p')
  })
})
