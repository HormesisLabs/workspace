import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Domain } from '../shared/types'

/**
 * 557 (526 REPORT rank 4): onboarding explains the map, then "Start Claude" used to hide Home and show a full-window
 * terminal, with a cut-off "Hormesi…" brand as the only way back. Now the map stays in view: the project is recorded
 * without leaving Home and the new agent is asked for in Home's dock (the view a card click gives). The REAL App and
 * WorkspaceLayout run; the wizard is reduced to its result (OnboardingWizard.test.tsx covers its steps) and the grid
 * to a stub that reports what it was asked to show.
 */
vi.mock('./components/onboarding/OnboardingWizard', () => ({
  OnboardingWizard: (p: { onDone: (r: { domainId: string; start?: 'claude'; browse?: 'sessions' | 'agents' } | null) => void }) => <div>
    <button data-testid="finish-start" onClick={() => p.onDone({ domainId: 'd-first', start: 'claude' })} />
    <button data-testid="finish-sessions" onClick={() => p.onDone({ domainId: 'd-first', browse: 'sessions' })} />
    <button data-testid="finish-agents" onClick={() => p.onDone({ domainId: 'd-first', browse: 'agents' })} />
    <button data-testid="finish-no-agent" onClick={() => p.onDone({ domainId: 'd-first' })} />
  </div>,
  shouldShowOnboarding: () => true,
  markOnboarded: () => {},
}))
vi.mock('./components/terminal/TerminalGrid', () => ({
  TerminalGrid: (p: { visible?: boolean; domain: { id: string } }) => <div data-testid="grid" data-visible={String(p.visible)} data-domain={p.domain.id} />,
}))
vi.mock('./components/terminal/PreviewPanel', () => ({ PreviewPanel: () => null }))
vi.mock('./components/shared/ActiveAgentsPill', () => ({ ActiveAgentsPill: ({ openTrigger }: { openTrigger: number }) => openTrigger ? <div data-testid="running-agents-browser" /> : null, useAgentCounts: () => ({ total: 0, workspace: 0, external: 0, firstScanDone: true }) }))
vi.mock('./components/shared/ClaudeSessionBrowser', () => ({ ClaudeSessionBrowser: () => <div data-testid="session-browser" /> }))
vi.mock('./lib/perf-probe', () => ({ startPerfProbe: () => () => {} }))
vi.mock('react-resizable-panels', async () => {
  const React = await import('react')
  const Panel = React.forwardRef((p: { children?: React.ReactNode }, ref) => {
    React.useImperativeHandle(ref, () => ({ isCollapsed: () => false, expand() {}, collapse() {}, resize() {}, getSize: () => 30 }))
    return <div>{p.children}</div>
  })
  return { Panel, PanelGroup: (p: { children?: React.ReactNode }) => <div>{p.children}</div>, PanelResizeHandle: () => <div /> }
})

function workspaceApi(data: Record<string, (...args: never[]) => unknown>, path: string[] = []): unknown {
  return new Proxy(() => {}, {
    get: (_t, p) => (p === 'then' || typeof p === 'symbol' ? undefined : workspaceApi(data, [...path, p])),
    apply: (_t, _this, args) => {
      const key = path.join('.')
      if (/^on[A-Z]/.test(path[path.length - 1] ?? '')) { data[key]?.(...(args as never[])); return () => {} }
      return Promise.resolve(data[key]?.(...(args as never[])))
    },
  })
}

const { App } = await import('./App')
const { useHome } = await import('./lib/open-home')
const { useTerminalStore } = await import('./stores/terminalStore')
const { consumeAgentSpawn, AGENT_SPAWN_EVENT } = await import('./lib/spawn-request')

const FIRST = { id: 'd-first', name: 'My First Project', isActive: true, projectPath: '/Users/new/Projects/My First Project' } as Domain
let domains: Domain[]
let navigations: unknown[]
const onNavigate = (e: Event) => { navigations.push((e as CustomEvent).detail) }

beforeEach(() => {
  localStorage.clear()
  domains = [] // a fresh install: onboarding creates the first project
  navigations = []
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  useHome.setState(useHome.getInitialState(), true)
  useTerminalStore.getState().hydrate({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} })
  consumeAgentSpawn('d-first')
  window.addEventListener('workspace-navigate', onNavigate)
  ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({
    listDomains: () => domains,
    'settings.get': () => ({ session: { lastFocusedDomainId: null }, ui: {} }),
    'tabs.snapshot': () => ({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} }),
    agentPanes: () => [],
    agentInteractions: () => [],
    recentAgentTabs: () => [],
  })
})
afterEach(() => { window.removeEventListener('workspace-navigate', onNavigate); cleanup(); vi.unstubAllGlobals() })

async function finish(testId: string) {
  render(<App />)
  const button = await screen.findByTestId(testId)
  domains = [FIRST] // step 4 added the folder
  await act(async () => { fireEvent.click(button); await new Promise(r => setTimeout(r, 30)) })
}

it('"Start Claude": Home stays open on the new project and the agent is asked for in its dock', async () => {
  const asked: unknown[] = []
  const seen = (e: Event) => asked.push((e as CustomEvent).detail)
  window.addEventListener(AGENT_SPAWN_EVENT, seen)
  await finish('finish-start')
  window.removeEventListener(AGENT_SPAWN_EVENT, seen)
  await waitFor(() => expect(screen.getByTestId('grid')).toHaveAttribute('data-domain', 'd-first'))
  expect(useHome.getState().open, 'the map stays in view').toBe(true)
  expect(useHome.getState().bootDefault, 'Home is now the human\'s choice: an agent\'s navigation does not take it away').toBe(false)
  expect(asked).toEqual([{ domainId: 'd-first', paneKind: 'claude', dock: true }])
  expect(navigations, 'no navigation that would leave Home').toEqual([])
  // No dock until the pane exists; the grid behind Home is not shown full-window.
  expect(screen.getByTestId('grid')).toHaveAttribute('data-visible', 'false')
})

it('finishing without an agent still opens the project, as before', async () => {
  await finish('finish-no-agent')
  await waitFor(() => expect(useHome.getState().open).toBe(false))
  expect(screen.getByTestId('grid')).toHaveAttribute('data-domain', 'd-first')
  expect(consumeAgentSpawn('d-first')).toBeNull()
})

it.each([['sessions', 'session-browser'], ['agents', 'running-agents-browser']])('onboarding opens the existing %s browser and does not spawn an agent', async (action, browser) => {
  await finish(`finish-${action}`)
  expect(await screen.findByTestId(browser)).toBeTruthy()
  expect(document.querySelector('.sidebar-type [data-onboarding-target="sessions"]')).toHaveTextContent('Claude sessions')
  expect(useHome.getState().open).toBe(true)
  expect(consumeAgentSpawn('d-first')).toBeNull()
})
