import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import type { SplitNode } from '../../shared/splitTree'
import { KEYS_PAGE_TITLE } from '../../shared/secrets'

/**
 * 439 (D3): the organisation's row sits in the sidebar's top rows, above the projects, through the REAL
 * WorkspaceLayout. It opens (or focuses) the one Org page. Its name is neutral in the public build (D5).
 * N6 (359): the row and its tab say what the page holds, "Keys", in both builds (KeysRow.n6); the org's name heads the page.
 */
vi.mock('../components/terminal/TerminalGrid', () => ({ TerminalGrid: () => <div data-testid="grid" /> }))
vi.mock('../components/terminal/PreviewPanel', () => ({ PreviewPanel: () => null }))
vi.mock('../components/shared/ActiveAgentsPill', () => ({ ActiveAgentsPill: () => null, useAgentCounts: () => ({ total: 0, workspace: 0, external: 0, firstScanDone: true }) }))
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
    get: (_t, p) => (p === 'then' || typeof p === 'symbol' || p === 'agentPanesPoll' ? undefined : workspaceApi(data, [...path, p])),
    apply: (_t, _this, args) => {
      const key = path.join('.')
      if (/^on[A-Z]/.test(path[path.length - 1] ?? '')) return () => {}
      return Promise.resolve(data[key]?.(...(args as never[])))
    },
  })
}

const { WorkspaceLayout } = await import('./WorkspaceLayout')
const { useHome } = await import('../lib/open-home')
const { useTerminalStore } = await import('../stores/terminalStore')
type TerminalTab = import('../stores/terminalStore').TerminalTab

const ROBO = { id: 'd-robo', name: 'Roboshop', isActive: true, projectPath: '/robo' } as Domain
const agentTab: TerminalTab = { id: 'robo-1', domainId: 'd-robo', cwd: '/robo', title: 'robo lead', activePaneId: 'robo-1-p',
  tree: { kind: 'leaf', id: 'robo-1-p', sessionId: 'robo-1-s', paneKind: 'claude' } as SplitNode }
let created: unknown[]

beforeEach(() => {
  localStorage.clear()
  created = []
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  useTerminalStore.getState().hydrate({ tabs: { 'robo-1': agentTab }, tabsByDomain: { 'd-robo': ['robo-1'] }, activeTabByDomain: { 'd-robo': 'robo-1' } })
  ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({
    'settings.get': () => ({ ui: {} }),
    'tabs.createViewPane': ((args: unknown) => { created.push(args); return { id: 'tab-org' } }) as (...a: never[]) => unknown,
  })
  useHome.setState({ open: false, terminal: undefined })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('the org row is in the top rows, above the Projects header, and opens the Org page', async () => {
  render(<WorkspaceLayout domains={[ROBO]} activeDomain={ROBO} onSelectDomain={() => {}} />)
  await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  const row = screen.getByText(KEYS_PAGE_TITLE, { selector: '.sb-nav-label' }).closest('button')!
  expect(row.closest('.sb-nav')).not.toBeNull()
  const projects = screen.getAllByText('Projects')[0]
  expect(row.compareDocumentPosition(projects) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  await act(async () => { fireEvent.click(row) })
  expect(created).toEqual([{ viewKind: 'org', domainId: 'd-robo', title: KEYS_PAGE_TITLE }])
})
