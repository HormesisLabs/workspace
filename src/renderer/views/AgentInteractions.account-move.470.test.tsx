import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentInteractions } from './AgentInteractions'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useDomainStore } from '../stores/domainStore'
import { __resetAgentPaneStates } from '../stores/agentPaneStates'
import type { HomeAgent } from './home-map-model'

const now = Date.now()
const lead: HomeAgent = { paneId: 'lena', sessionId: 'pty-before', tabId: 'lena-tab', title: 'Lena T.', projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Lead', state: 'working', agentIdentity: null }
const peers: HomeAgent[] = Array.from({ length: 60 }, (_, i) => ({ paneId: `p${i}`, sessionId: `s${i}`, tabId: `t${i}`, title: `Worker ${i}`, projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Testing', state: 'working' }))
let rows: HomeAgent[]
const observers: Array<(e: Array<{ contentRect: { width: number; height: number } }>) => void> = []
const tabs = (agents: HomeAgent[]) => Object.fromEntries(agents.map(a => [a.tabId, { id: a.tabId, title: a.title, domainId: a.projectId, group: a.group, cwd: '/fixture', activePaneId: a.paneId, tree: { id: a.paneId, kind: 'leaf', paneKind: 'claude', sessionId: a.sessionId, cwd: '/fixture', agentIdentity: null } }])) as Record<string, TerminalTab>
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(now); localStorage.clear(); __resetAgentPaneStates(); observers.length = 0
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  rows = [lead, ...peers]
  useDomainStore.setState({ domains: [{ id: 'hw', name: 'HormesisWorkspace' }] as never })
  useTerminalStore.setState({ tabs: tabs(rows) })
  Object.assign(window.workspace, {
    agentPanes: vi.fn(async () => rows), agentInteractions: vi.fn(async () => []), recentAgentTabs: vi.fn(async () => []),
    graph: { status: vi.fn(async () => ({ runs: [] })) }, archive: { counts: async () => ({ total: 0 }) },
    judge: { list: vi.fn(async () => ({ cards: [] })), onUpdated: () => () => {} },
  })
})
afterEach(() => { cleanup(); __resetAgentPaneStates(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const card = () => [...document.querySelectorAll('[data-home-agent]')].find(e => e.getAttribute('data-layout-key') === 'node:["pane","lena"]')
const position = () => [card()?.getAttribute('data-world-x'), card()?.getAttribute('data-world-y')]
it('polls a role-null lead through two full-budget relaunches without losing its saved card', async () => {
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); for (const cb of observers) cb([{ contentRect: { width: 1512, height: 900 } }]) })
  fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!)
  // Mature Home, outside the startup skeleton hold.
  await act(async () => { await vi.advanceTimersByTimeAsync(65000) })
  expect(card()).toBeDefined()
  const before = position()
  for (const accountProfileId of ['first-account', 'second-account']) {
    const moved: HomeAgent & { nativeSessionId: string } = { ...lead, sessionId: `pty-${accountProfileId}`, accountProfileId, nativeSessionId: 'same-conversation', state: 'queued', availability: 'launch-deferred', budget: { live: 60, budget: 60 } }
    for (const row of [moved, { ...moved, state: 'starting', availability: 'pending' as const }, { ...moved, state: 'working', availability: undefined }, { ...moved, state: 'monitoring', availability: undefined }]) {
      rows = [row, ...peers]
      act(() => useTerminalStore.setState({ tabs: tabs(rows) }))
      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      expect(card(), `${accountProfileId}: ${row.state}`).toBeDefined()
      expect(position(), `${accountProfileId}: ${row.state}`).toEqual(before)
    }
  }
})
