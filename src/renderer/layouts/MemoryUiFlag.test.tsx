import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import type { SplitNode } from '../../shared/splitTree'

/**
 * 201: "for now the 'Memory' part isn't being used, so let's hide that from the
 * frontend." One flag, FEATURES.memoryUi, through the REAL WorkspaceLayout
 * sidebar and ⌘K palette. Off: no Memory row, no Memory entry in the palette.
 * On: both exactly as before. (The restored-tab half is main-side:
 * tab-store.test.ts "201: Memory UI hidden".)
 */

const flags = vi.hoisted(() => ({ memoryUi: false }))
vi.mock('../../shared/feature-flags', async (original) => {
  const real = (await original()) as { FEATURES: Record<string, unknown> }
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, p) => (p === 'memoryUi' ? flags.memoryUi : t[p as string]) }) }
})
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

/** window.workspace: every call resolves (undefined unless `data` answers), `on*` returns an unsubscribe. */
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
// A Memory tab an agent opened (workspace.layout.createViewPane) — the view stays registered.
const memoryTab: TerminalTab = { id: 'robo-mem', domainId: 'd-robo', cwd: '/robo', title: 'Memory', activePaneId: 'robo-mem-p',
  tree: { kind: 'leaf', id: 'robo-mem-p', sessionId: 'robo-mem-s', paneKind: 'view', viewKind: 'memory', viewState: {} } as SplitNode }

beforeEach(() => {
  localStorage.clear()
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  useTerminalStore.getState().hydrate({ tabs: { 'robo-1': agentTab, 'robo-mem': memoryTab }, tabsByDomain: { 'd-robo': ['robo-1', 'robo-mem'] }, activeTabByDomain: { 'd-robo': 'robo-1' } })
  ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({ 'settings.get': () => ({ ui: {} }) })
  useHome.setState({ open: false, terminal: undefined })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); flags.memoryUi = false })

async function mount() {
  render(<WorkspaceLayout domains={[ROBO]} activeDomain={ROBO} onSelectDomain={() => {}} />)
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
}
const sidebarMemoryRows = () => [...document.querySelectorAll('.sb-label')].filter(el => el.textContent === 'Memory')
async function paletteTitles() {
  fireEvent.click(screen.getAllByTitle(/^Search/)[0])
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  return [...document.querySelectorAll('button[data-idx]')].map(b => b.textContent ?? '')
}

it('flag OFF: the project has no Memory row and the ⌘K palette offers no Memory entry', async () => {
  flags.memoryUi = false
  await mount()
  expect(screen.getAllByText('Roboshop').length).toBeGreaterThan(0)
  expect(sidebarMemoryRows()).toHaveLength(0)
  const titles = await paletteTitles()
  expect(titles.some(t => t.includes('robo lead'))).toBe(true)
  expect(titles.filter(t => /memory/i.test(t))).toEqual([])
})

it('flag ON: the Memory row and the palette entry are there, as today', async () => {
  flags.memoryUi = true
  await mount()
  expect(sidebarMemoryRows()).toHaveLength(1)
  const titles = await paletteTitles()
  expect(titles.some(t => t.includes('Memory'))).toBe(true)
})
